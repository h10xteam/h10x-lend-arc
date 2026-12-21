// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuenteManual} from "../src/oraculo/FuenteManual.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {TokenArcPrueba} from "./mocks/TokenArcPrueba.sol";

/// @notice v0.6: el mercado de demostración (contracts/script/DemoArc.s.sol) con sus mismos parámetros, y las dos
/// subastas holandesas tal como las usa el keeper (scripts/lib/keeper.mjs): una bajada del 3 % o del 4,5 % mete la
/// posición en la franja y se pre-liquida (en el tope de la curva o al 1 %); una caída del 15 % frena el oráculo y, en la exclusiva, se liquida
/// por la subasta del liquidador por debajo de la LIF de Morpho y el resto de la garantía vuelve al prestatario.
contract DemoTest is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant WAD = 1e18;
    uint256 internal constant LLTV = 0.625e18;
    uint256 internal constant PRE_LLTV = 0.575e18;
    uint256 internal constant VENTANA = 120;
    uint256 internal constant EXCLUSIVA = 180;

    address internal OWNER = makeAddr("owner");
    address internal PRESTAMISTA = makeAddr("prestamista");
    address internal PRESTATARIO = makeAddr("prestatario");
    address internal KEEPER = makeAddr("keeper");

    IMorpho internal morpho;
    TokenArcPrueba internal usdc;
    TokenArcPrueba internal demo;
    FuenteManual internal fuente;
    LiquidadorSubasta internal liq;
    H10XOracle internal oraculo;
    PreLiquidacionSubasta internal pre;
    MarketParams internal mp;
    Id internal id;

    function setUp() public {
        vm.warp(INICIO);
        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(OWNER)));
        vm.startPrank(OWNER);
        morpho.enableIrm(address(0)); // sin interés: cifras exactas
        morpho.enableLltv(LLTV);
        vm.stopPrank();

        usdc = new TokenArcPrueba("Test USDC", "tUSDC", 6);
        demo = new TokenArcPrueba("H10X Demo Stock", "tDEMO", 8);
        fuente = new FuenteManual(address(this));
        fuente.fijar(10e18);
        liq = new LiquidadorSubasta(address(morpho), 0.005e18);

        // La misma configuración que DemoArc.s.sol.
        H10XOracle.Config memory c;
        c.fuentes = new IFuente[](1);
        c.fuentes[0] = IFuente(address(fuente));
        c.minFuentes = 1;
        c.maxEdad = 7 days;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 600;
        c.ventana = VENTANA;
        c.maxConfirmable = 0.45e18;
        c.multiplicador = WAD;
        c.decimalesPrestamo = 6;
        c.decimalesGarantia = 8;
        c.guardian = address(this);
        c.subasta = address(liq);
        c.exclusiva = EXCLUSIVA;
        c.tokenPrestamo = address(usdc);
        c.tokenGarantia = address(demo);
        c.gracia = 600;
        oraculo = new H10XOracle(c);
        oraculo.actualizar();

        mp = MarketParams(address(usdc), address(demo), address(oraculo), address(0), LLTV);
        id = mp.id();
        morpho.createMarket(mp);
        pre = new PreLiquidacionSubasta(
            address(morpho), id, PreLiquidationParams(PRE_LLTV, 0.1e18, 0.5e18, WAD, 1.05e18, address(oraculo)), 300, 600
        );
        liq.prepararToken(address(usdc));
        liq.prepararToken(address(demo));

        usdc.mint(PRESTAMISTA, 7e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), 7e6);
        morpho.supply(mp, 7e6, 0, PRESTAMISTA, "");
        vm.stopPrank();

        // La posición de la demo: 1 tDEMO a 10 $, 5,6 USDC de deuda (LTV 56 %), pre-liquidación autorizada.
        demo.mint(PRESTATARIO, 1e8);
        vm.startPrank(PRESTATARIO);
        demo.approve(address(morpho), 1e8);
        morpho.supplyCollateral(mp, 1e8, PRESTATARIO, "");
        morpho.borrow(mp, 5.6e6, 0, PRESTATARIO, PRESTATARIO);
        morpho.setAuthorization(address(pre), true);
        vm.stopPrank();

        usdc.mint(KEEPER, 100e6);
        vm.startPrank(KEEPER);
        usdc.approve(address(pre), type(uint256).max);
        usdc.approve(address(liq), type(uint256).max);
        vm.stopPrank();
    }

    function _deuda() internal view returns (uint256) {
        return morpho.market(id).totalBorrowAssets;
    }

    function test_demo_sanaAlEmpezar() public {
        assertEq(oraculo.price(), 10e18 * 1e16, "10 $ en la escala de Morpho (6 y 8 decimales)");
        vm.expectRevert();
        pre.abrir(PRESTATARIO); // LTV 56 % < preLLTV 57,5 %: fuera de la franja
    }

    /// @dev Abre la subasta tras bajar el precio a `precio18`, espera `espera` segundos y pre-liquida como el keeper
    /// (límite de cierre lineal en la franja, menos un 1 % de margen). Devuelve la bonificación aplicada.
    function _preLiquidar(uint256 precio18, uint256 espera) internal returns (uint256 lif, uint256 tope) {
        vm.warp(INICIO + 60);
        fuente.fijar(precio18);
        oraculo.actualizar();
        assertEq(oraculo.price(), precio18 * 1e16, "menos de un 5 %: no frena");

        vm.prank(KEEPER);
        pre.abrir(PRESTATARIO);
        bool abierta;
        (lif,, abierta) = pre.bonusActual(PRESTATARIO);
        assertTrue(abierta);
        assertEq(lif, WAD, "la subasta empieza en el 0 %");

        vm.warp(INICIO + 60 + espera);
        (lif,,) = pre.bonusActual(PRESTATARIO);
        // El contrato nunca da más que la curva fija para ese LTV.
        uint256 ltv = (5.6e6 * WAD + precio18 / 1e12 - 1) / (precio18 / 1e12);
        uint256 cociente = ((ltv - PRE_LLTV) * WAD) / (LLTV - PRE_LLTV);
        tope = WAD + (cociente * 0.05e18) / WAD;
        assertLe(lif, tope);

        Position memory p = morpho.position(id, PRESTATARIO);
        uint256 preLcf = (cociente * (0.5e18 - 0.1e18)) / WAD + 0.1e18;
        uint256 partes = (((uint256(p.borrowShares) * preLcf) / WAD) * 99) / 100;

        uint256 deudaAntes = _deuda();
        vm.prank(KEEPER);
        (uint256 incautado, uint256 devuelto) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertGt(devuelto, 0);
        assertEq(_deuda(), deudaAntes - devuelto, "la deuda baja lo devuelto");
        assertEq(demo.balanceOf(KEEPER), incautado, "el keeper recibe la garantia");
        // Valor de lo incautado = lo devuelto con la bonificación de ese momento (nunca el 5 % de la curva fija).
        uint256 valor = (incautado * precio18) / 1e20;
        assertApproxEqRel(valor, (devuelto * lif) / WAD, 0.001e18);
        assertLt(valor, (devuelto * 1.05e18) / WAD);
    }

    /// @notice Un 3 %: la posición entra justo en la franja y la bonificación se queda en el tope de la curva para
    /// ese LTV (0,23 %) aunque pase el tiempo; el keeper pre-liquida en el tope.
    function test_demo_bajada3_preLiquidaEnElTopeDeLaCurva() public {
        (uint256 lif, uint256 tope) = _preLiquidar(9.7e18, 72);
        assertApproxEqAbs(lif, tope, 1e3, "72 s darian el 1,2 %: manda el tope");
        assertApproxEqAbs(lif, 1.00232e18, 0.00001e18);
    }

    /// @notice Un 4,5 %: el tope es el 1,14 % y la bonificación sube con el tiempo; al minuto va por el 1 %.
    function test_demo_bajada45_preLiquidaAl1() public {
        (uint256 lif, uint256 tope) = _preLiquidar(9.55e18, 60);
        assertEq(lif, 1.01e18, "60 s de 300: 1 %");
        assertGt(tope, 1.011e18);
    }

    function test_demo_caida15_subastaDelLiquidadorEnLaExclusiva() public {
        vm.warp(INICIO + 60);
        fuente.fijar(8.5e18);
        oraculo.actualizar();
        uint256 t = INICIO + 60;

        // Freno: nadie usa el precio durante 2 minutos.
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, t + VENTANA));
        oraculo.price();
        (,, uint256 inicio, uint256 fin) = liq.bonusActual(mp);
        assertEq(inicio, t + VENTANA);
        assertEq(fin, t + VENTANA + EXCLUSIVA);

        // En la exclusiva, a los 36 s, la bonificación va por debajo de la LIF de Morpho (12,68 % con LLTV 62,5 %).
        vm.warp(t + VENTANA + 36);
        (uint256 bonus, uint256 bonusMaximo,,) = liq.bonusActual(mp);
        assertGt(bonus, 0.005e18);
        assertLt(bonus, bonusMaximo);

        Position memory p = morpho.position(id, PRESTATARIO);
        uint256 garantiaAntes = demo.balanceOf(PRESTATARIO);
        vm.prank(KEEPER);
        liq.liquidar(mp, PRESTATARIO, 0, p.borrowShares, KEEPER);
        assertEq(morpho.position(id, PRESTATARIO).borrowShares, 0, "toda la deuda devuelta");
        uint256 recibido = demo.balanceOf(KEEPER);
        assertGt(recibido, 0);
        // El keeper cobra menos de lo que daría Morpho, y el resto de la garantía vuelve al prestatario.
        uint256 conMorpho = (((5.6e6 * (WAD + bonusMaximo)) / WAD) * 1e20) / 8.5e18;
        assertLt(recibido, conMorpho);
        assertGt(demo.balanceOf(PRESTATARIO) + uint256(morpho.position(id, PRESTATARIO).collateral), garantiaAntes);
    }
}

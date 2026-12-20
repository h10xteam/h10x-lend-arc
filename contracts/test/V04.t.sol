// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuenteManual} from "../src/oraculo/FuenteManual.sol";
import {FuenteCruzada} from "../src/oraculo/FuenteCruzada.sol";
import {FuenteChainlink} from "../src/oraculo/FuenteChainlink.sol";
import {EscudoH10X} from "../src/proteccion/EscudoH10X.sol";
import {OraculoPrueba} from "./mocks/OraculoPrueba.sol";
import {TokenPrueba} from "./mocks/TokenPrueba.sol";

/// @notice Feed de Chainlink de prueba.
contract FeedPrueba {
    uint8 public decimals;
    int256 public respuesta;
    uint256 public actualizado;
    bool public fallar;

    constructor(uint8 d) {
        decimals = d;
    }

    function fijar(int256 r, uint256 t) external {
        respuesta = r;
        actualizado = t;
    }

    function romper(bool v) external {
        fallar = v;
    }

    function description() external pure returns (string memory) {
        return "EURC / USD";
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(!fallar, "feed roto");
        return (1, respuesta, actualizado, actualizado, 1);
    }
}

/// @notice v0.4: mercados en EURC (FuenteCruzada), Chainlink en Arc (FuenteChainlink) y EscudoH10X. Morpho y el IRM
/// (0.8.19) se despliegan por artefacto, como en las demás pruebas en 0.8.27.
contract V04Test is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant LLTV = 0.625e18;
    // 100 $ por acción de 8 decimales en un préstamo de 6: 100 * 1e36 * 1e6 / 1e8.
    uint256 internal constant PRECIO_100 = 100e34;

    address internal constant OWNER = address(0xA11CE);
    address internal constant PRESTAMISTA = address(0xB0B);
    address internal constant PRESTATARIO = address(0xCA7);
    address internal constant AGENTE = address(0xA6E);
    address internal constant OTRO = address(0x0770);

    IMorpho internal morpho;
    address internal irm;
    TokenPrueba internal usdc;
    TokenPrueba internal nvda;
    OraculoPrueba internal oraculo;
    MarketParams internal mp;
    EscudoH10X internal escudo;

    function setUp() public {
        vm.warp(INICIO);
        usdc = new TokenPrueba("Test USDC", "tUSDC", 6);
        nvda = new TokenPrueba("Test NVDA", "tNVDA", 8);
        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(OWNER)));
        irm = deployCode("AdaptiveCurveIrm.sol:AdaptiveCurveIrm", abi.encode(address(morpho)));
        oraculo = new OraculoPrueba();
        oraculo.fijar(PRECIO_100);
        vm.startPrank(OWNER);
        morpho.enableIrm(irm);
        morpho.enableLltv(LLTV);
        vm.stopPrank();
        mp = MarketParams(address(usdc), address(nvda), address(oraculo), irm, LLTV);
        morpho.createMarket(mp);
        escudo = new EscudoH10X(address(morpho));

        usdc.mint(PRESTAMISTA, 10_000e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.supply(mp, 10_000e6, 0, PRESTAMISTA, "");
        vm.stopPrank();

        // 10 acciones a 100 $ (1.000 $; puede pedir 625) y pide 500: factor de salud 1,25.
        nvda.mint(PRESTATARIO, 10e8);
        usdc.mint(PRESTATARIO, 1_000e6);
        vm.startPrank(PRESTATARIO);
        nvda.approve(address(morpho), type(uint256).max);
        usdc.approve(address(escudo), type(uint256).max);
        morpho.supplyCollateral(mp, 10e8, PRESTATARIO, "");
        morpho.borrow(mp, 500e6, 0, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();
    }

    /* FUENTE CRUZADA */

    function _fuentes() internal returns (FuenteManual accion, FuenteManual moneda, FuenteCruzada cruzada) {
        accion = new FuenteManual(address(this));
        moneda = new FuenteManual(address(this));
        cruzada = new FuenteCruzada(address(accion), address(moneda), 1 days, 0.5e18, 2e18);
    }

    function test_cruzada_divideYConservaLaFechaDeLaAccion() public {
        (FuenteManual accion, FuenteManual moneda, FuenteCruzada cruzada) = _fuentes();
        moneda.fijar(1.08e18);
        vm.warp(INICIO + 600);
        accion.fijar(108e18);
        (uint256 p, uint256 f) = cruzada.leer();
        assertEq(p, 100e18, "108 $ / 1,08 $ por euro = 100 EUR");
        assertEq(f, INICIO + 600, "la fecha es la de la accion");
    }

    function test_cruzada_sinMonedaValidaDevuelveCero() public {
        (FuenteManual accion, FuenteManual moneda, FuenteCruzada cruzada) = _fuentes();
        accion.fijar(108e18);
        (uint256 p,) = cruzada.leer();
        assertEq(p, 0, "sin precio de la moneda");

        moneda.fijar(3e18);
        (p,) = cruzada.leer();
        assertEq(p, 0, "moneda fuera de rango");

        moneda.fijar(1.08e18);
        vm.warp(INICIO + 1 days + 1);
        accion.fijar(108e18);
        (p,) = cruzada.leer();
        assertEq(p, 0, "moneda demasiado vieja");

        moneda.fijar(1.08e18);
        accion.fijar(0);
        (p,) = cruzada.leer();
        assertEq(p, 0, "sin precio de la accion");
    }

    function test_cruzada_limitesDelConstructor() public {
        FuenteManual a = new FuenteManual(address(this));
        vm.expectRevert(FuenteCruzada.DireccionCero.selector);
        new FuenteCruzada(address(0), address(a), 1, 1, 2);
        vm.expectRevert(FuenteCruzada.LimitesInvalidos.selector);
        new FuenteCruzada(address(a), address(a), 1, 1, 2);
        FuenteManual b = new FuenteManual(address(this));
        vm.expectRevert(FuenteCruzada.LimitesInvalidos.selector);
        new FuenteCruzada(address(a), address(b), 1, 2, 2);
    }

    function test_cruzada_enUnH10XOracleDeEurc() public {
        (FuenteManual accion, FuenteManual moneda, FuenteCruzada cruzada) = _fuentes();
        moneda.fijar(1.25e18);
        accion.fijar(125e18);
        H10XOracle.Config memory c;
        c.fuentes = new IFuente[](1);
        c.fuentes[0] = IFuente(address(cruzada));
        c.minFuentes = 1;
        c.maxEdad = 900;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 3600;
        c.ventana = 900;
        c.maxConfirmable = 0.45e18;
        c.multiplicador = 1e18;
        c.decimalesPrestamo = 6; // EURC
        c.decimalesGarantia = 8;
        c.guardian = address(this);
        c.gracia = 900;
        H10XOracle o = new H10XOracle(c);
        o.actualizar();
        assertEq(o.price(), PRECIO_100, "125 $ / 1,25 = 100 EUR por accion, en la escala de Morpho");

        // La acción sin publicar 15 minutos: el mercado en EURC se cierra igual que el de USDC.
        vm.warp(INICIO + 901);
        moneda.fijar(1.25e18);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();
    }

    /* FUENTE CHAINLINK */

    function test_chainlink_escalaA18Decimales() public {
        FeedPrueba feed = new FeedPrueba(8);
        feed.fijar(108_000_000, INICIO);
        FuenteChainlink f = new FuenteChainlink(address(feed), 1 days);
        (uint256 p, uint256 t) = f.leer();
        assertEq(p, 1.08e18);
        assertEq(t, INICIO);
    }

    function test_chainlink_casosQueDevuelvenCero() public {
        FeedPrueba feed = new FeedPrueba(8);
        FuenteChainlink f = new FuenteChainlink(address(feed), 1 hours);
        (uint256 p,) = f.leer();
        assertEq(p, 0, "sin ronda");
        feed.fijar(-1, INICIO);
        (p,) = f.leer();
        assertEq(p, 0, "negativo");
        feed.fijar(108_000_000, INICIO + 10);
        (p,) = f.leer();
        assertEq(p, 0, "en el futuro");
        feed.fijar(108_000_000, INICIO - 1 hours - 1);
        (p,) = f.leer();
        assertEq(p, 0, "viejo");
        feed.fijar(108_000_000, INICIO);
        feed.romper(true);
        (p,) = f.leer();
        assertEq(p, 0, "el feed revierte");
    }

    function test_chainlink_rechazaMasDe18Decimales() public {
        FeedPrueba feed = new FeedPrueba(19);
        vm.expectRevert(FuenteChainlink.ParametrosInvalidos.selector);
        new FuenteChainlink(address(feed), 1 days);
    }

    /* ESCUDO */

    function _deposito(uint256 importe) internal {
        vm.prank(PRESTATARIO);
        escudo.depositar(mp, importe, 1.15e18, 1.4e18);
    }

    function test_escudo_noActuaConFactorSano() public {
        _deposito(200e6);
        vm.expectRevert(abi.encodeWithSelector(EscudoH10X.Sano.selector, 1.25e18));
        vm.prank(AGENTE);
        escudo.proteger(PRESTATARIO, mp);
    }

    function test_escudo_devuelveHastaElObjetivoYCobraLaComision() public {
        _deposito(200e6);
        oraculo.fijar(90e34); // 900 $ de garantía: puede pedir 562,5 y debe 500 → 1,125
        (,,,,, bool conPrecio, bool activable) = escudo.estado(PRESTATARIO, mp);
        assertTrue(conPrecio && activable, "estado: activable");

        vm.prank(AGENTE);
        (uint256 devuelto, uint256 comision) = escudo.proteger(PRESTATARIO, mp);
        // 500 - 562,5 / 1,4 = 98,214286 USDC
        assertApproxEqAbs(devuelto, 98_214_286, 2, "devuelto");
        assertEq(comision, devuelto * 20 / 10_000, "comision del 0,2 %");
        assertEq(usdc.balanceOf(AGENTE), comision, "la comision va a quien llama");
        (uint128 presupuesto,,) = escudo.protecciones(PRESTATARIO, mp.id());
        assertEq(presupuesto, 200e6 - devuelto - comision, "presupuesto restante");

        (,,,, uint256 factor,, bool otraVez) = escudo.estado(PRESTATARIO, mp);
        assertApproxEqRel(factor, 1.4e18, 1e12, "factor de salud en el objetivo");
        assertFalse(otraVez, "ya no es activable");
    }

    function test_escudo_presupuestoCorto() public {
        _deposito(10e6);
        oraculo.fijar(90e34);
        vm.prank(AGENTE);
        (uint256 devuelto, uint256 comision) = escudo.proteger(PRESTATARIO, mp);
        assertEq(devuelto, uint256(10e6) * 10_000 / 10_020, "todo lo que alcanza");
        (uint128 presupuesto,,) = escudo.protecciones(PRESTATARIO, mp.id());
        assertEq(presupuesto, 10e6 - devuelto - comision);
        assertLe(devuelto + comision, 10e6);
    }

    function test_escudo_devuelveTodaLaDeudaSinRestos() public {
        _deposito(600e6);
        oraculo.fijar(1); // la garantía no vale casi nada
        vm.prank(AGENTE);
        (uint256 devuelto,) = escudo.proteger(PRESTATARIO, mp);
        assertEq(devuelto, 500e6, "toda la deuda");
        Position memory pos = morpho.position(mp.id(), PRESTATARIO);
        assertEq(pos.borrowShares, 0, "sin restos de deuda");
    }

    function test_escudo_conMercadoCerradoRevierte() public {
        _deposito(200e6);
        oraculo.fijar(90e34);
        oraculo.cerrar(true);
        vm.expectRevert(OraculoPrueba.MercadoCerrado.selector);
        escudo.proteger(PRESTATARIO, mp);
        (,,,,, bool conPrecio, bool activable) = escudo.estado(PRESTATARIO, mp);
        assertFalse(conPrecio || activable);
    }

    function test_escudo_soloElDuenoRetira() public {
        _deposito(200e6);
        vm.prank(OTRO);
        vm.expectRevert(EscudoH10X.SinPresupuesto.selector);
        escudo.retirar(mp, 1);

        uint256 antes = usdc.balanceOf(PRESTATARIO);
        vm.prank(PRESTATARIO);
        escudo.retirar(mp, type(uint256).max);
        assertEq(usdc.balanceOf(PRESTATARIO), antes + 200e6);
        vm.expectRevert(EscudoH10X.SinPresupuesto.selector);
        escudo.proteger(PRESTATARIO, mp);
    }

    function test_escudo_parametros() public {
        vm.startPrank(PRESTATARIO);
        vm.expectRevert(EscudoH10X.ParametrosInvalidos.selector);
        escudo.depositar(mp, 1e6, 1.01e18, 1.4e18);
        vm.expectRevert(EscudoH10X.ParametrosInvalidos.selector);
        escudo.depositar(mp, 1e6, 1.2e18, 1.2e18);
        vm.expectRevert(EscudoH10X.ParametrosInvalidos.selector);
        escudo.depositar(mp, 0, 1.15e18, 1.4e18);
        MarketParams memory falso = MarketParams(address(usdc), address(nvda), address(oraculo), irm, 0.5e18);
        vm.expectRevert(EscudoH10X.SinMercado.selector);
        escudo.depositar(falso, 1e6, 1.15e18, 1.4e18);
        vm.stopPrank();
    }

    function testFuzz_escudo_nuncaGastaMasQueElPresupuesto(uint256 presupuesto, uint256 precio) public {
        presupuesto = bound(presupuesto, 1, 1_000e6);
        precio = bound(precio, 1, 80e34);
        _deposito(presupuesto);
        oraculo.fijar(precio);
        uint256 antes = usdc.balanceOf(address(escudo));
        vm.prank(AGENTE);
        try escudo.proteger(PRESTATARIO, mp) returns (uint256 devuelto, uint256 comision) {
            assertLe(devuelto + comision, presupuesto);
            assertEq(usdc.balanceOf(address(escudo)), antes - devuelto - comision);
        } catch {}
    }
}

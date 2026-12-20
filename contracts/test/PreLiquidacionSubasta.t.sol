// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";
import {ErrorsLib as PreErrorsLib} from "morpho-blue/periphery/pre-liquidation/libraries/ErrorsLib.sol";

import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {TokenArcPrueba} from "./mocks/TokenArcPrueba.sol";
import {OraculoPrueba} from "./mocks/OraculoPrueba.sol";

/// @notice Pre-liquidación con la bonificación en subasta holandesa (sube con el tiempo), sobre Morpho sin modificar
/// y tokens ERC-20 como los de Arc (TokenArcPrueba). Grupo C: LLTV 50 %, preLLTV 45 %, bonificación del 0 % al 5 %
/// en 5 minutos, con el tope de la curva original de Morpho según el LTV (v0.6).
/// Morpho se despliega desde su artefacto: si filtras con --match-*, haz antes un forge build completo.
contract PreLiquidacionSubastaTest is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant LLTV = 0.5e18;
    uint256 internal constant DURACION = 300;
    uint256 internal constant CADUCIDAD = 1800;
    uint256 internal constant PRECIO_180 = 180e34; // LTV 44,5 %: sana
    uint256 internal constant PRECIO_174 = 174e34; // LTV 46,03 %: en la franja 45–50 % (tope de la curva: 1,03 %)
    uint256 internal constant PRECIO_162 = 162e34; // LTV 49,44 %: al fondo de la franja (tope de la curva: 4,44 %)
    uint256 internal constant DEUDA = 801e6;

    address internal OWNER = makeAddr("owner");
    address internal PRESTAMISTA = makeAddr("prestamista");
    address internal PRESTATARIO = makeAddr("prestatario");
    address internal BOT = makeAddr("bot");

    IMorpho internal morpho;
    TokenArcPrueba internal usdc;
    TokenArcPrueba internal mstr;
    OraculoPrueba internal oraculo;
    MarketParams internal mp;
    Id internal id;
    PreLiquidacionSubasta internal pre;

    function setUp() public {
        vm.warp(INICIO);

        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(OWNER)));
        vm.startPrank(OWNER);
        morpho.enableIrm(address(0));
        morpho.enableLltv(LLTV);
        vm.stopPrank();

        usdc = new TokenArcPrueba("Test USDC", "tUSDC", 6);
        mstr = new TokenArcPrueba("Test MSTR", "tMSTR", 8);
        oraculo = new OraculoPrueba();
        oraculo.fijar(PRECIO_180);
        mp = MarketParams(address(usdc), address(mstr), address(oraculo), address(0), LLTV);
        id = mp.id();
        morpho.createMarket(mp);

        usdc.mint(PRESTAMISTA, 10_000e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), 10_000e6);
        morpho.supply(mp, 10_000e6, 0, PRESTAMISTA, "");
        vm.stopPrank();

        mstr.mint(PRESTATARIO, 10e8);
        vm.startPrank(PRESTATARIO);
        mstr.approve(address(morpho), 10e8);
        morpho.supplyCollateral(mp, 10e8, PRESTATARIO, "");
        morpho.borrow(mp, DEUDA, 0, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();

        pre = new PreLiquidacionSubasta(address(morpho), id, _params(), DURACION, CADUCIDAD);
        vm.prank(PRESTATARIO);
        morpho.setAuthorization(address(pre), true);

        usdc.mint(BOT, 2_000e6);
        vm.prank(BOT);
        usdc.approve(address(pre), 2_000e6);
    }

    function _params() internal view returns (PreLiquidationParams memory) {
        return PreLiquidationParams({
            preLltv: 0.45e18,
            preLCF1: 0.1e18,
            preLCF2: 0.5e18,
            preLIF1: 1e18, // la subasta empieza sin bonificación…
            preLIF2: 1.05e18, // …y llega al 5 % en DURACION segundos
            preLiquidationOracle: address(oraculo)
        });
    }

    /// @dev preLIF de la curva original para la posición del prestatario a un precio (sin interés: IRM 0).
    function _curva(uint256 precio) internal view returns (uint256) {
        uint256 deuda = DEUDA;
        uint256 valor = uint256(morpho.position(id, PRESTATARIO).collateral) * precio / 1e36;
        uint256 ltv = (deuda * 1e18 + valor - 1) / valor; // hacia arriba, como wDivUp
        uint256 cociente = (ltv - 0.45e18) * 1e18 / (LLTV - 0.45e18);
        return cociente * 0.05e18 / 1e18 + 1e18;
    }

    function _partes(uint256 porcentaje) internal view returns (uint256) {
        return uint256(morpho.position(id, PRESTATARIO).borrowShares) * porcentaje / 100;
    }

    /* ABRIR Y CERRAR */

    function test_pre_abrir_soloEnLaFranja() public {
        vm.expectRevert(PreErrorsLib.NotPreLiquidatablePosition.selector);
        pre.abrir(PRESTATARIO);

        oraculo.fijar(155e34); // LTV 51,7 %: ya es liquidable en Morpho
        vm.expectRevert(PreErrorsLib.LiquidatablePosition.selector);
        pre.abrir(PRESTATARIO);

        oraculo.fijar(PRECIO_174);
        pre.abrir(PRESTATARIO);
        assertEq(pre.inicio(PRESTATARIO), INICIO);
        vm.warp(INICIO + 10);
        pre.abrir(PRESTATARIO); // ya abierta: no cambia
        assertEq(pre.inicio(PRESTATARIO), INICIO);
    }

    function test_pre_bonusSubeConElTiempo() public {
        (uint256 preLIF, uint256 desde, bool abierta) = pre.bonusActual(PRESTATARIO);
        assertEq(preLIF, 1e18);
        assertEq(desde, 0);
        assertFalse(abierta);

        oraculo.fijar(PRECIO_162);
        pre.abrir(PRESTATARIO);
        vm.warp(INICIO + DURACION / 2);
        (preLIF,, abierta) = pre.bonusActual(PRESTATARIO);
        assertTrue(abierta);
        assertEq(preLIF, 1.025e18, "por debajo del tope: manda el tiempo");
        vm.warp(INICIO + DURACION);
        (preLIF,,) = pre.bonusActual(PRESTATARIO);
        assertEq(preLIF, _curva(PRECIO_162), "arriba manda el tope de la curva");
        assertApproxEqAbs(preLIF, 1.0444e18, 0.0001e18);
        vm.warp(INICIO + CADUCIDAD);
        (preLIF,,) = pre.bonusActual(PRESTATARIO);
        assertEq(preLIF, _curva(PRECIO_162), "se queda en el maximo hasta caducar");
        vm.warp(INICIO + CADUCIDAD + 1);
        (preLIF,, abierta) = pre.bonusActual(PRESTATARIO);
        assertFalse(abierta);
        assertEq(preLIF, 1e18, "caducada: la siguiente empieza abajo");
    }

    function test_pre_bonusConElTopeDeLaCurva() public {
        // Cerca del preLLTV, la bonificación nunca pasa de la de la PreLiquidation original a ese LTV, aunque la
        // subasta lleve abierta más que DURACION.
        oraculo.fijar(PRECIO_174);
        pre.abrir(PRESTATARIO);
        vm.warp(INICIO + DURACION);
        (uint256 preLIF,,) = pre.bonusActual(PRESTATARIO);
        assertEq(preLIF, _curva(PRECIO_174));
        assertApproxEqAbs(preLIF, 1.0103e18, 0.0001e18);

        uint256 tope = _curva(PRECIO_174); // antes: la pre-liquidación cambia la posición
        uint256 partes = _partes(2);
        vm.prank(BOT);
        (uint256 incautado, uint256 devuelto) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertApproxEqRel(incautado * PRECIO_174 / 1e36 * 1e18 / devuelto, tope, 0.0001e18);
    }

    function test_pre_cerrar_soloSiSanaOCaducada() public {
        oraculo.fijar(PRECIO_174);
        pre.abrir(PRESTATARIO);
        vm.expectRevert(PreLiquidacionSubasta.PosicionEnRiesgo.selector);
        pre.cerrar(PRESTATARIO);

        oraculo.fijar(PRECIO_180); // vuelve a estar sana
        pre.cerrar(PRESTATARIO);
        assertEq(pre.inicio(PRESTATARIO), 0);

        // Una subasta caducada la cierra cualquiera aunque la posición siga en la franja.
        oraculo.fijar(PRECIO_174);
        pre.abrir(PRESTATARIO);
        vm.warp(INICIO + CADUCIDAD + 1);
        pre.cerrar(PRESTATARIO);
        assertEq(pre.inicio(PRESTATARIO), 0);
    }

    /* PRE-LIQUIDAR */

    function test_pre_preLiquidaConLaBonificacionDelMomento_ySeCierraSiQuedaSana() public {
        oraculo.fijar(PRECIO_162);
        pre.abrir(PRESTATARIO);
        vm.warp(INICIO + 120); // 2 %, por debajo del tope (4,44 %)

        uint256 partes = _partes(20); // antes del prank: _partes hace una llamada a Morpho
        vm.prank(BOT);
        (uint256 incautado, uint256 devuelto) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertEq(mstr.balanceOf(BOT), incautado);
        assertEq(usdc.balanceOf(BOT), 2_000e6 - devuelto);
        assertApproxEqRel(incautado * PRECIO_162 / 1e36 * 1e18 / devuelto, 1.02e18, 0.0001e18);

        // LTV después: 640,8 / (8,9913 · 162) = 44 %, por debajo del preLLTV: la subasta se cierra.
        assertEq(pre.inicio(PRESTATARIO), 0);
    }

    function test_pre_sinAbrir_empiezaSinBonificacion() public {
        oraculo.fijar(PRECIO_174);
        uint256 partes = _partes(2);
        vm.prank(BOT);
        (uint256 incautado, uint256 devuelto) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertApproxEqRel(incautado * PRECIO_174 / 1e36 * 1e18 / devuelto, 1e18, 0.0001e18);
        // Con el 2 % devuelto sigue en la franja (45,5 %): la subasta queda abierta desde ahora.
        assertEq(pre.inicio(PRESTATARIO), INICIO);
    }

    function test_pre_caducada_vuelveAEmpezar() public {
        oraculo.fijar(PRECIO_174);
        pre.abrir(PRESTATARIO);
        uint256 t = INICIO + CADUCIDAD + 1;
        vm.warp(t);
        uint256 partes = _partes(2);
        vm.prank(BOT);
        (uint256 incautado, uint256 devuelto) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertApproxEqRel(incautado * PRECIO_174 / 1e36 * 1e18 / devuelto, 1e18, 0.0001e18);
        assertEq(pre.inicio(PRESTATARIO), t);
    }

    function test_pre_respetaElLimiteDeCierre() public {
        oraculo.fijar(PRECIO_174);
        // LTV 46,03 % → preLCF ≈ 18,2 %: devolver el 30 % de la deuda de una vez no se puede.
        uint256 demasiado = _partes(30);
        vm.prank(BOT);
        vm.expectPartialRevert(PreErrorsLib.PreLiquidationTooLarge.selector);
        pre.preLiquidate(PRESTATARIO, 0, demasiado, "");
    }

    function test_pre_autorizaAMorphoAlCrearse_ySinAutorizacionDelPrestatario() public {
        PreLiquidacionSubasta otra = new PreLiquidacionSubasta(address(morpho), id, _params(), DURACION, CADUCIDAD);
        // Como la original: al crearse ya autoriza a Morpho en el token del préstamo, sin prepararla.
        assertEq(usdc.allowance(address(otra), address(morpho)), type(uint256).max);

        // Sin la autorización del prestatario en Morpho: Morpho no la deja retirar su garantía.
        oraculo.fijar(PRECIO_174);
        vm.prank(BOT);
        usdc.approve(address(otra), 100e6);
        uint256 partes = _partes(2);
        vm.prank(BOT);
        vm.expectRevert(bytes("unauthorized"));
        otra.preLiquidate(PRESTATARIO, 0, partes, "");
    }

    function test_pre_constructor() public {
        vm.expectRevert(PreLiquidacionSubasta.SubastaInvalida.selector);
        new PreLiquidacionSubasta(address(morpho), id, _params(), 0, CADUCIDAD);
        vm.expectRevert(PreLiquidacionSubasta.SubastaInvalida.selector);
        new PreLiquidacionSubasta(address(morpho), id, _params(), DURACION, DURACION - 1);
        PreLiquidationParams memory p = _params();
        p.preLIF2 = 2.01e18; // más que 1 / LLTV
        vm.expectRevert(PreErrorsLib.PreLIFTooHigh.selector);
        new PreLiquidacionSubasta(address(morpho), id, p, DURACION, CADUCIDAD);
    }
}

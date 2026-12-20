// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuenteManual} from "../src/oraculo/FuenteManual.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {TokenArcPrueba} from "./mocks/TokenArcPrueba.sol";
import {BotPrueba} from "./mocks/BotPrueba.sol";

/// @notice Subasta de las liquidaciones tras una caída brusca: ventana exclusiva de H10XOracle y LiquidadorSubasta,
/// con Morpho sin modificar y tokens ERC-20 como los de Arc (TokenArcPrueba).
/// Morpho se despliega desde su artefacto: si filtras con --match-*, haz antes un forge build completo.
contract SubastaTest is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant EXCLUSIVA = 300;
    uint256 internal constant GRACIA = 900;
    uint256 internal constant LLTV = 0.5e18; // grupo C: la LIF de Morpho topa en el 15 %
    uint256 internal constant APROB_MAX = type(uint256).max;

    address internal OWNER = makeAddr("owner");
    address internal GUARDIAN = makeAddr("guardian");
    address internal PRESTAMISTA = makeAddr("prestamista");
    address internal PRESTATARIO = makeAddr("prestatario");
    address internal BOT = makeAddr("bot");
    address internal BOT2 = makeAddr("bot2");

    IMorpho internal morpho;
    TokenArcPrueba internal usdc;
    TokenArcPrueba internal mstr;
    FuenteManual internal f1;
    FuenteManual internal f2;
    LiquidadorSubasta internal liq;
    H10XOracle internal oraculo;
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
        mstr = new TokenArcPrueba("Test MSTR", "tMSTR", 8);
        f1 = new FuenteManual(address(this));
        f2 = new FuenteManual(address(this));

        // El liquidador va antes que el oráculo: el oráculo guarda su dirección.
        liq = new LiquidadorSubasta(address(morpho), 0);
        oraculo = new H10XOracle(_config(address(liq)));
        _precio(180);
        oraculo.actualizar();

        mp = MarketParams(address(usdc), address(mstr), address(oraculo), address(0), LLTV);
        id = mp.id();
        morpho.createMarket(mp);
        liq.prepararToken(address(usdc));
        liq.prepararToken(address(mstr));

        usdc.mint(PRESTAMISTA, 10_000e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), 10_000e6);
        morpho.supply(mp, 10_000e6, 0, PRESTAMISTA, "");
        vm.stopPrank();

        mstr.mint(PRESTATARIO, 10e8);
        vm.startPrank(PRESTATARIO);
        mstr.approve(address(morpho), 10e8);
        morpho.supplyCollateral(mp, 10e8, PRESTATARIO, "");
        morpho.borrow(mp, 850e6, 0, PRESTATARIO, PRESTATARIO); // LTV 47,2 % a 180 $
        vm.stopPrank();

        address[2] memory bots = [BOT, BOT2];
        for (uint256 i; i < bots.length; ++i) {
            usdc.mint(bots[i], 5_000e6);
            vm.startPrank(bots[i]);
            usdc.approve(address(liq), 5_000e6);
            usdc.approve(address(morpho), 5_000e6);
            vm.stopPrank();
        }
    }

    /* AYUDAS */

    function _config(address subasta) internal view returns (H10XOracle.Config memory c) {
        c.fuentes = new IFuente[](2);
        c.fuentes[0] = f1;
        c.fuentes[1] = f2;
        c.minFuentes = 2;
        c.maxEdad = 120;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 3600;
        c.ventana = VENTANA;
        c.maxConfirmable = 0.45e18;
        c.multiplicador = 1e18;
        c.decimalesPrestamo = 6;
        c.decimalesGarantia = 8;
        c.guardian = GUARDIAN;
        c.gracia = GRACIA;
        if (subasta != address(0)) {
            c.subasta = subasta;
            c.exclusiva = EXCLUSIVA;
            c.tokenPrestamo = address(usdc);
            c.tokenGarantia = address(mstr);
        }
    }

    function _precio(uint256 dolares) internal {
        f1.fijar(dolares * 1e18);
        f2.fijar(dolares * 1e18);
    }

    /// @dev Pone el freno con una caída a `dolares` y devuelve el inicio de la ventana exclusiva.
    function _caida(uint256 dolares) internal returns (uint256 inicio) {
        _precio(dolares);
        oraculo.actualizar();
        inicio = block.timestamp + VENTANA;
    }

    /// @dev Avanza el reloj a `t` con las fuentes frescas a `dolares`.
    function _irA(uint256 t, uint256 dolares) internal {
        vm.warp(t);
        _precio(dolares);
    }

    /* EL ORÁCULO: VENTANA EXCLUSIVA */

    function test_oraculo_exclusiva_soloLaSubastaUsaElPrecio() public {
        uint256 t = _caida(162); // −10 %: LTV 52,5 %, liquidable
        (uint256 inicio, uint256 fin) = oraculo.ventanaExclusiva();
        assertEq(inicio, t);
        assertEq(fin, t + EXCLUSIVA);

        // Dentro del freno, nadie.
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, t));
        morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");

        // En la exclusiva: ni liquidar directamente ni pedir prestado; devolver, sí.
        _irA(t, 162);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.SoloSubasta.selector, t + EXCLUSIVA));
        morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");
        vm.prank(PRESTATARIO);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.SoloSubasta.selector, t + EXCLUSIVA));
        morpho.borrow(mp, 1e6, 0, PRESTATARIO, PRESTATARIO);
        vm.startPrank(PRESTATARIO);
        usdc.approve(address(morpho), 10e6);
        morpho.repay(mp, 10e6, 0, PRESTATARIO, "");
        vm.stopPrank();

        // actualizar() no acepta el precio hasta el final de la exclusiva, y nadie más abre la puerta.
        oraculo.actualizar();
        assertEq(oraculo.ema(), 180e18);
        assertEq(oraculo.frenoDesde(), INICIO);
        vm.prank(BOT);
        vm.expectRevert(H10XOracle.SoloSubastador.selector);
        oraculo.abrirPuerta();

        // Acabada la exclusiva, el precio vale para todos.
        _irA(t + EXCLUSIVA, 162);
        vm.prank(BOT);
        (uint256 incautado,) = morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");
        assertEq(incautado, 1e8);
        oraculo.actualizar();
        assertEq(oraculo.ema(), 162e18);
        assertEq(oraculo.frenoDesde(), 0);
    }

    function test_oraculo_configDeLaExclusiva() public {
        H10XOracle.Config memory c = _config(address(0));
        c.exclusiva = 60;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "exclusiva sin subasta"));
        new H10XOracle(c);

        c = _config(address(liq));
        c.exclusiva = 0;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "exclusiva"));
        new H10XOracle(c);

        c = _config(address(liq));
        c.exclusiva = 1 days + 1;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "exclusiva"));
        new H10XOracle(c);

        c = _config(address(liq));
        c.tokenGarantia = address(usdc);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "tokens del par"));
        new H10XOracle(c);

        // Sin subasta, el oráculo se comporta como en la v0.3: pasada la ventana, el precio vale para todos.
        H10XOracle sin = new H10XOracle(_config(address(0)));
        sin.actualizar();
        _precio(162);
        sin.actualizar();
        (uint256 inicio, uint256 fin) = sin.ventanaExclusiva();
        assertEq(inicio + fin, 0);
        _irA(block.timestamp + VENTANA, 162);
        assertEq(sin.price(), 162e34);
        vm.prank(address(liq));
        vm.expectRevert(H10XOracle.SoloSubastador.selector);
        sin.abrirPuerta();
    }

    /* LA SUBASTA */

    function test_subasta_bonusSubeEnLineaRecta() public {
        uint256 t = _caida(162);
        (uint256 bonus, uint256 maximo, uint256 inicio, uint256 fin) = liq.bonusActual(mp);
        assertEq(bonus, 0, "antes de la exclusiva");
        assertEq(maximo, 0.15e18, "la LIF de Morpho con LLTV 50 %");
        assertEq(inicio, t);
        assertEq(fin, t + EXCLUSIVA);

        _irA(t, 162);
        (bonus,,,) = liq.bonusActual(mp);
        assertEq(bonus, 0, "empieza en BONUS_INICIAL");
        _irA(t + EXCLUSIVA / 3, 162);
        (bonus,,,) = liq.bonusActual(mp);
        assertEq(bonus, 0.05e18, "un tercio");
        _irA(t + EXCLUSIVA - 1, 162);
        (bonus,,,) = liq.bonusActual(mp);
        assertEq(bonus, 0.15e18 * (EXCLUSIVA - 1) / EXCLUSIVA, "casi al final");
        _irA(t + EXCLUSIVA, 162);
        (bonus,,,) = liq.bonusActual(mp);
        assertEq(bonus, 0, "fuera de la ventana");

        // Con bonificación inicial.
        LiquidadorSubasta otro = new LiquidadorSubasta(address(morpho), 0.01e18);
        assertEq(otro.BONUS_INICIAL(), 0.01e18);
    }

    function test_subasta_reparto_elRestoVuelveAlPrestatario() public {
        uint256 t = _caida(162);
        _irA(t + EXCLUSIVA / 3, 162); // bonificación del 5 %

        uint256 garantiaAntes = morpho.position(id, PRESTATARIO).collateral;
        uint256 usdcAntes = usdc.balanceOf(BOT);
        vm.prank(BOT);
        (uint256 paraBot, uint256 pagado, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);

        // Morpho: 1 tMSTR a 162 $ con la LIF del 15 % → se pagan 162 / 1,15 = 140,869566 tUSDC (redondeo arriba).
        assertEq(pagado, 140_869_566);
        assertEq(usdcAntes - usdc.balanceOf(BOT), pagado, "el bot paga lo que Morpho cobra");
        // Subasta: el bot se lleva 1,05 / 1,15 del tMSTR y el resto vuelve al prestatario.
        assertEq(paraBot, uint256(1e8) * 1.05e18 / 1.15e18);
        assertEq(devuelto, 1e8 - paraBot);
        assertEq(mstr.balanceOf(BOT), paraBot);
        assertEq(morpho.position(id, PRESTATARIO).collateral, garantiaAntes - 1e8 + devuelto);
        // El bot gana el 5 % sobre lo que paga.
        assertApproxEqRel(paraBot * 162e34 / 1e36 * 1e18 / pagado, 1.05e18, 1e-6 * 1e18);
        // El contrato no se queda nada y la puerta queda cerrada.
        assertEq(mstr.balanceOf(address(liq)), 0);
        assertEq(usdc.balanceOf(address(liq)), 0);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.SoloSubasta.selector, t + EXCLUSIVA));
        oraculo.price();
    }

    function test_subasta_ganaQuienAceptaMenos() public {
        uint256 t = _caida(162);
        // BOT acepta desde el 3 %; BOT2 quiere el 6 %. El reloj avanza de 5 en 5 segundos.
        uint256 s;
        uint256 bonus;
        while (bonus < 0.03e18) {
            s += 5;
            _irA(t + s, 162);
            (bonus,,,) = liq.bonusActual(mp);
        }
        assertEq(s, 60);
        uint256 deuda = morpho.position(id, PRESTATARIO).borrowShares;
        vm.prank(BOT);
        (uint256 paraBot, uint256 pagado, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 0, deuda, BOT);
        assertEq(pagado, 850e6, "BOT liquida toda la deuda");
        assertGt(devuelto, 0);
        assertApproxEqRel(paraBot * 162e34 / 1e36 * 1e18 / pagado, 1.03e18, 1e-6 * 1e18);

        // Cuando la bonificación llega al 6 %, ya no queda nada que liquidar.
        _irA(t + 120, 162);
        vm.prank(BOT2);
        vm.expectRevert(bytes("position is healthy"));
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT2);
    }

    function testFuzz_subasta_reparto(uint256 espera, uint256 incautar) public {
        espera = bound(espera, 0, EXCLUSIVA - 1);
        incautar = bound(incautar, 1e6, 5e8);
        uint256 t = _caida(162);
        _irA(t + espera, 162);
        (uint256 bonus,,,) = liq.bonusActual(mp);
        uint256 garantiaAntes = morpho.position(id, PRESTATARIO).collateral;

        vm.prank(BOT);
        (uint256 paraBot,, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, incautar, 0, BOT);
        assertEq(paraBot + devuelto, incautar);
        assertEq(paraBot, incautar * (1e18 + bonus) / 1.15e18);
        assertEq(morpho.position(id, PRESTATARIO).collateral, garantiaAntes - incautar + devuelto);
        assertEq(mstr.balanceOf(address(liq)), 0);
        assertEq(usdc.balanceOf(address(liq)), 0);
    }

    function test_subasta_deudaIncobrable_sinDevolucion() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 48e6, 0, PRESTATARIO, PRESTATARIO); // 898 tUSDC: LTV 49,9 % a 180 $
        uint256 t = _caida(100); // −44,4 %: LTV 89,8 %, por encima de 1 / 1,15
        // Al final de la exclusiva la bonificación es del 12,5 %: la garantía (1.000 tUSDC) vale menos que la deuda
        // con esa bonificación (898 · 1,125 = 1.010): la deuda incobrable es inevitable.
        _irA(t + 250, 100);

        vm.prank(BOT);
        (uint256 paraBot, uint256 pagado, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);
        assertEq(paraBot, 10e8, "sin garantia que proteger, el bot recibe lo mismo que en Morpho");
        assertEq(devuelto, 0);
        assertEq(pagado, 869_565_218); // 1.000 / 1,15
        Position memory p = morpho.position(id, PRESTATARIO);
        assertEq(p.collateral, 0);
        assertEq(p.borrowShares, 0, "Morpho reparte la deuda incobrable entre los prestamistas");
    }

    function test_subasta_deudaIncobrableEvitable_revierte() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 48e6, 0, PRESTATARIO, PRESTATARIO); // 898 tUSDC
        uint256 t = _caida(100); // LTV 89,8 %
        // A mitad de la exclusiva la bonificación es del 7,5 %: 1.000 / 1,075 = 930 > 898, la garantía alcanza.
        _irA(t + 150, 100);
        uint256 depositado = morpho.market(id).totalSupplyAssets;

        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.DeudaIncobrableEvitable.selector);
        liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);

        // Pidiendo menos, la subasta reparte, el prestatario recupera garantía y nadie pierde.
        vm.prank(BOT);
        (, , uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 9.9e8, 0, BOT);
        assertGt(devuelto, 0);
        assertEq(morpho.market(id).totalSupplyAssets, depositado, "sin deuda incobrable");
        assertGt(morpho.position(id, PRESTATARIO).collateral, 0);
    }

    function test_subasta_soloDentroDeLaVentana() public {
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.FueraDeVentana.selector, 0, 0));
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);

        uint256 t = _caida(162);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.FueraDeVentana.selector, t, t + EXCLUSIVA));
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);

        _irA(t + EXCLUSIVA, 162);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.FueraDeVentana.selector, t, t + EXCLUSIVA));
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);
    }

    function test_subasta_unSplitNoSeSubasta() public {
        uint256 t = _caida(16); // split 10:1 simulado
        _irA(t + 10, 16);
        vm.prank(BOT);
        vm.expectPartialRevert(H10XOracle.EventoCorporativo.selector);
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);
    }

    function test_subasta_soloMercadosDelParDelOraculo() public {
        // Otro token de garantía con el mismo oráculo: podría tener código que se ejecute con la puerta abierta.
        TokenArcPrueba raro = new TokenArcPrueba("Raro", "RARO", 8);
        MarketParams memory otro = MarketParams(address(usdc), address(raro), address(oraculo), address(0), LLTV);
        morpho.createMarket(otro);
        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.MercadoNoValido.selector);
        liq.liquidar(otro, PRESTATARIO, 1e8, 0, BOT);

        // Un oráculo sin subasta (o con otra).
        H10XOracle sin = new H10XOracle(_config(address(0)));
        MarketParams memory conSin = MarketParams(address(usdc), address(mstr), address(sin), address(0), LLTV);
        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.MercadoNoValido.selector);
        liq.liquidar(conSin, PRESTATARIO, 1e8, 0, BOT);
    }

    function test_subasta_laPuertaSeCierraAntesDeVolverAlBot() public {
        BotPrueba bot = new BotPrueba();
        usdc.mint(address(bot), 1_000e6);
        bot.aprobar(usdc, address(liq), 1_000e6);
        bot.aprobar(usdc, address(morpho), 1_000e6);

        uint256 t = _caida(162);
        _irA(t + 30, 162);
        // La subasta funciona, pero la liquidación directa de después, en la misma transacción, no.
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.SoloSubasta.selector, t + EXCLUSIVA));
        bot.subastaYLuegoDirecto(liq, morpho, mp, PRESTATARIO);
    }

    function test_subasta_callbackSoloDeMorphoYEnUnaLiquidacion() public {
        vm.expectRevert(LiquidadorSubasta.SoloMorpho.selector);
        liq.onMorphoLiquidate(1, abi.encode(address(oraculo), address(usdc)));
        vm.prank(address(morpho));
        vm.expectRevert(LiquidadorSubasta.SinLiquidacionEnCurso.selector);
        liq.onMorphoLiquidate(1, abi.encode(address(oraculo), address(usdc)));
    }

    function test_subasta_prepararToken() public {
        LiquidadorSubasta nuevo = new LiquidadorSubasta(address(morpho), 0);
        H10XOracle o2 = new H10XOracle(_config(address(nuevo)));
        MarketParams memory mp2 = MarketParams(address(usdc), address(mstr), address(o2), address(0), LLTV);
        morpho.createMarket(mp2);

        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.TokenSinPreparar.selector, address(usdc)));
        nuevo.liquidar(mp2, PRESTATARIO, 1e8, 0, BOT);

        nuevo.prepararToken(address(usdc));
        assertTrue(nuevo.preparado(address(usdc)));
        assertEq(usdc.allowance(address(nuevo), address(morpho)), APROB_MAX);
        nuevo.prepararToken(address(usdc)); // la segunda vez no hace nada

        // Una dirección sin código no se da por preparada (un approve a una cuenta sin código no hace nada).
        address sinCodigo = makeAddr("sinCodigo");
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.AutorizacionFallida.selector, sinCodigo));
        nuevo.prepararToken(sinCodigo);
        assertFalse(nuevo.preparado(sinCodigo));
    }

    function test_subasta_constructor() public {
        vm.expectRevert(LiquidadorSubasta.ConfigInvalida.selector);
        new LiquidadorSubasta(address(0), 0);
        vm.expectRevert(LiquidadorSubasta.ConfigInvalida.selector);
        new LiquidadorSubasta(address(morpho), 0.15e18);
    }
}

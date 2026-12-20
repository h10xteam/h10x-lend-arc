// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {ErrorsLib as PreErrorsLib} from "morpho-blue/periphery/pre-liquidation/libraries/ErrorsLib.sol";

import {H10XOracle} from "../../src/oraculo/H10XOracle.sol";
import {FuenteManual} from "../../src/oraculo/FuenteManual.sol";
import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../../src/subasta/PreLiquidacionSubasta.sol";
import {BaseSeguridad} from "./BaseSeguridad.sol";
import {AtacantePuerta, PreLiquidadorReentrante} from "./Atacantes.sol";

/// @notice Ataques que las defensas tienen que parar. Si alguna de estas pruebas falla, hay una vulnerabilidad.
contract AtaquesTest is BaseSeguridad {
    function setUp() public {
        _montar();
    }

    /* PERMISOS */

    function test_ataque_nadieAjenoTocaLaPuerta() public {
        vm.startPrank(ATACANTE);
        vm.expectRevert(H10XOracle.SoloSubastador.selector);
        oraculo.abrirPuerta();
        vm.expectRevert(H10XOracle.SoloSubastador.selector);
        oraculo.cerrarPuerta();
        vm.stopPrank();
    }

    function test_ataque_nadieAjenoPublicaPrecios() public {
        vm.prank(ATACANTE);
        vm.expectRevert(FuenteManual.SoloOwner.selector);
        f1.fijar(1e18);
    }

    function test_ataque_soloElGuardianYNuncaUnPrecio() public {
        vm.startPrank(ATACANTE);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        oraculo.cerrarPorEmergencia(true);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        oraculo.ajustarMultiplicador(10e18);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        oraculo.aceptarMovimiento();
        vm.stopPrank();

        // Ni el guardián puede ajustar o aceptar sin un evento corporativo en curso.
        vm.startPrank(GUARDIAN);
        vm.expectRevert(H10XOracle.SinEventoCorporativo.selector);
        oraculo.ajustarMultiplicador(2e18);
        vm.expectRevert(H10XOracle.SinEventoCorporativo.selector);
        oraculo.aceptarMovimiento();
        vm.stopPrank();
    }

    /// @dev Con un split 10:1, ningún multiplicador deja el precio a más del 5 % de la media: el guardián no puede
    /// usar el ajuste para forzar liquidaciones ni para inflar la garantía.
    function testFuzz_ataque_guardianNoEligeElPrecio(uint256 nuevo) public {
        nuevo = bound(nuevo, 1, 1e24);
        uint256 emaAntes = oraculo.ema();
        _caida(18); // −90 %
        _irA(block.timestamp + VENTANA, 18);
        vm.prank(GUARDIAN);
        try oraculo.ajustarMultiplicador(nuevo) {
            uint256 p = oraculo.price() / 1e16; // USD por token con 18 decimales
            uint256 d = p > emaAntes ? p - emaAntes : emaAntes - p;
            assertLe(d * 1e18 / emaAntes, 0.05e18, "precio dentro del 5 % de la media anterior");
        } catch {}
    }

    /* CALLBACKS: SOLO MORPHO, Y SOLO EN UNA OPERACIÓN EN CURSO */

    function test_ataque_callbackDeLaSubastaDirecto() public {
        bytes memory datos = abi.encode(address(oraculo), address(usdc));
        vm.prank(ATACANTE);
        vm.expectRevert(LiquidadorSubasta.SoloMorpho.selector);
        liq.onMorphoLiquidate(1e6, datos);
        // Aunque llegue desde la dirección de Morpho, sin una liquidación en curso no cobra a nadie.
        vm.prank(address(morpho));
        vm.expectRevert(LiquidadorSubasta.SinLiquidacionEnCurso.selector);
        liq.onMorphoLiquidate(1e6, datos);
    }

    function test_ataque_callbackDeLaPreLiquidacionDirecto() public {
        // Datos que harían pagar a BOT y entregar la garantía del prestatario al atacante.
        bytes memory datos = abi.encode(uint256(1e8), PRESTATARIO, BOT, bytes(""));
        vm.prank(ATACANTE);
        vm.expectRevert(PreErrorsLib.NotMorpho.selector);
        pre.onMorphoRepay(1e6, datos);
    }

    /* LA PUERTA DE LA EXCLUSIVA */

    function test_ataque_laPuertaNoQuedaAbiertaSiLaLiquidacionRevierte() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 49e6, 0, PRESTATARIO, PRESTATARIO); // 850 tUSDC
        uint256 t = _caida(162);
        _irA(t + 10, 162);
        AtacantePuerta a = new AtacantePuerta();
        _financiar(address(a));
        a.aprobar(usdc, address(liq));
        (bool liquidoOk, bool precioOk) = a.liquidacionFallidaYPrecio(liq, mp, PRESTATARIO);
        assertFalse(liquidoOk, "la liquidacion revierte");
        assertFalse(precioOk, "y la puerta se cierra con ella");
    }

    function test_ataque_trasLaSubastaNoSeUsaElPrecio() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 49e6, 0, PRESTATARIO, PRESTATARIO);
        uint256 t = _caida(162);
        _irA(t + 10, 162);
        AtacantePuerta a = new AtacantePuerta();
        _financiar(address(a));
        a.aprobar(usdc, address(liq));
        a.aprobar(usdc, address(morpho));
        (bool precioOk, bool directaOk) = a.liquidacionYDespues(liq, morpho, mp, PRESTATARIO);
        assertFalse(precioOk, "precio cerrado tras la subasta");
        assertFalse(directaOk, "sin liquidacion directa con la LIF completa");
    }

    function test_ataque_preLiquidarDuranteElFrenoYLaExclusiva() public {
        uint256 t = _caida(170); // −5,6 %: freno. LTV 47,1 %: franja de pre-liquidación
        uint256 partes = morpho.position(id, PRESTATARIO).borrowShares / 10;

        _irA(t - VENTANA + 60, 170);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, t));
        pre.preLiquidate(PRESTATARIO, 0, partes, "");

        _irA(t + 60, 170);
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.SoloSubasta.selector, t + EXCLUSIVA));
        pre.preLiquidate(PRESTATARIO, 0, partes, "");

        _irA(t + EXCLUSIVA, 170);
        vm.prank(BOT);
        pre.preLiquidate(PRESTATARIO, 0, partes, "");
    }

    /* SUBASTAS: REENTRADA Y BLOQUEOS */

    /// @dev Volver a entrar desde el callback no da más bonificación que dos llamadas seguidas.
    function test_ataque_reentradaEnLaPreLiquidacion() public {
        _irA(INICIO + 60, 172); // LTV 46,6 %
        oraculo.actualizar();
        vm.prank(BOT);
        pre.abrir(PRESTATARIO);
        _irA(block.timestamp + DURACION, 172); // bonificación máxima: 5 %

        PreLiquidadorReentrante r = new PreLiquidadorReentrante(pre, PRESTATARIO);
        _financiar(address(r));
        r.aprobar(usdc, address(pre));
        uint256 partes = morpho.position(id, PRESTATARIO).borrowShares;
        (uint256 incautado, uint256 repagado) = r.atacar(partes / 50, partes / 50);
        uint256 totalIncautado = incautado + r.segundaIncautado();
        uint256 totalRepagado = repagado + r.segundaRepagado();
        assertGt(r.segundaRepagado(), 0, "la segunda entrada se ejecuta");

        // Valor de la garantía incautada a 172 $ frente a lo pagado: como mucho un 5 % más (más redondeo).
        uint256 valor = totalIncautado * 172 / 1e2;
        assertLe(valor, totalRepagado * 105 / 100 + 2, "sin bonificacion extra por reentrar");
        assertLe(_ltv(PRESTATARIO, 172e34), LLTV, "la posicion no queda liquidable");
    }

    function test_ataque_nadieCierraUnaSubastaEnCurso() public {
        _irA(INICIO + 60, 172);
        oraculo.actualizar();
        vm.prank(BOT);
        pre.abrir(PRESTATARIO);
        // Cerrarla reiniciaría la bonificación y perjudicaría a los liquidadores.
        vm.prank(ATACANTE);
        vm.expectRevert(PreLiquidacionSubasta.PosicionEnRiesgo.selector);
        pre.cerrar(PRESTATARIO);
    }

    function test_ataque_subastaSoloConMercadosDelOraculo() public {
        MarketParams memory falso = mp;
        falso.lltv = 0.625e18;
        vm.prank(BOT);
        vm.expectRevert();
        liq.liquidar(falso, PRESTATARIO, 1e8, 0, BOT);

        falso = mp;
        falso.collateralToken = address(usdc);
        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.MercadoNoValido.selector);
        liq.liquidar(falso, PRESTATARIO, 1e8, 0, BOT);
    }

    /* EL PRESTATARIO SIEMPRE PUEDE SALIR */

    function test_ataque_conElMercadoCerradoSeDevuelveYSeAnadeGarantia() public {
        vm.warp(block.timestamp + MAX_EDAD + 1); // fuentes viejas: mercado cerrado
        vm.prank(PRESTATARIO);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        morpho.borrow(mp, 1e6, 0, PRESTATARIO, PRESTATARIO);

        vm.prank(GUARDIAN);
        oraculo.cerrarPorEmergencia(true);
        usdc.mint(PRESTATARIO, 100e6);
        mstr.mint(PRESTATARIO, 1e8);
        vm.startPrank(PRESTATARIO);
        morpho.repay(mp, 100e6, 0, PRESTATARIO, "");
        morpho.supplyCollateral(mp, 1e8, PRESTATARIO, "");
        vm.stopPrank();
    }

    /// @dev Con fuentes viejas, ni Morpho ni la subasta ni la pre-liquidación pueden liquidar.
    function test_ataque_sinPrecioNadieLiquida() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 99e6, 0, PRESTATARIO, PRESTATARIO);
        vm.warp(block.timestamp + MAX_EDAD + 1);
        uint256 partes = morpho.position(id, PRESTATARIO).borrowShares / 10;
        vm.startPrank(BOT);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        pre.preLiquidate(PRESTATARIO, 0, partes, "");
        vm.expectRevert(abi.encodeWithSelector(LiquidadorSubasta.FueraDeVentana.selector, 0, 0));
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);
        vm.stopPrank();
    }

    /* ORÁCULO: VALORES EXTREMOS */

    /// @dev Precios extremos (de 1e-6 $ a 1e9 $ por token) no desbordan ni dan precios fuera de escala.
    function testFuzz_ataque_preciosExtremos(uint256 p) public {
        p = bound(p, 1e12, 1e27);
        vm.warp(block.timestamp + 3600);
        _precio18(p);
        oraculo.actualizar(); // puede poner el freno: no importa
        vm.warp(block.timestamp + VENTANA + EXCLUSIVA);
        _precio18(p);
        oraculo.actualizar();
        try oraculo.price() returns (uint256 escala) {
            assertEq(escala, p * 1e16, "escala: 18 decimales de USD por token a Morpho (1e36, 6 y 8 decimales)");
        } catch {}
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {console2} from "forge-std/console2.sol";

import {MarketParams, Id} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {H10XOracle} from "../../src/oraculo/H10XOracle.sol";
import {IFuente} from "../../src/oraculo/IFuente.sol";
import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {BaseSeguridad} from "../seguridad/BaseSeguridad.sol";

/// @notice Fuente que firma sus precios con una hora futura (un proveedor con el reloj mal o un adaptador que no
/// comprueba la hora del informe).
contract FuenteConHoraFutura is IFuente {
    uint256 public immutable PRECIO;
    uint256 public immutable FECHA;

    constructor(uint256 precio, uint256 fecha) {
        PRECIO = precio;
        FECHA = fecha;
    }

    function leer() external view returns (uint256, uint256) {
        return (PRECIO, FECHA);
    }
}

/// @notice Pruebas de la revisión del 13 de diciembre de 2026 sobre la v0.7.0 (docs/SEGURIDAD.md, R-1 a R-4), más
/// una demostración para el pitch (D-1). Van sobre el mismo montaje que contracts/test/seguridad.
///  - R-1, R-2 y R-3 siguen abiertos: las pruebas enseñan el comportamiento de hoy, con cifras.
///  - R-4 está arreglado desde la v0.7.1: la prueba comprueba que una fuente con la hora en el futuro ya no cuenta.
contract RevisionTest is BaseSeguridad {
    using MarketParamsLib for MarketParams;

    function setUp() public {
        _montar();
    }

    /* R-1. CON DEUDA INCOBRABLE, LA SUBASTA NO SE APLICA: EL LIQUIDADOR COBRA LA LIF ENTERA Y LO PAGAN LOS PRESTAMISTAS */

    /// Mismo escenario que test_H1_deudaIncobrableInevitable_comoMorpho (deuda 898, garantía 1.000 a 100 $), dos
    /// segundos después del instante en que la bonificación de la subasta deja de cubrir la deuda.
    ///  A) Con LiquidadorSubasta tal cual: el bot se lleva toda la garantía pagando 1.000 / 1,15.
    ///  B) Lo mismo con Morpho sin tocar, pero devolviendo antes una parte (repay) para que el pago total sea
    ///     1.000 / (1 + bonificación de la subasta): el bot cobra su bonificación y la deuda incobrable casi desaparece.
    /// B simula el arreglo abriendo la puerta en una llamada y liquidando en otra. La puerta vive en el almacenamiento
    /// transitorio, que el modo aislado de forge (cada llamada, una transacción) borra entre llamadas; por eso esta
    /// prueba no se aísla. El arreglo de verdad lo hará todo dentro de LiquidadorSubasta, en una sola transacción.
    /// forge-config: default.isolate = false
    function test_R1_grupoC_laDeudaIncobrableSeMultiplica() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 97e6, 0, PRESTATARIO, PRESTATARIO); // 898 tUSDC
        uint256 t = _caida(100); // −44,4 %: garantía 1.000 tUSDC, LTV 89,8 %

        // Un segundo antes del salto: pedirlo todo revierte (la subasta aún manda).
        _irA(t + 226, 100);
        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.DeudaIncobrableEvitable.selector);
        liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);

        _irA(t + 228, 100);
        (uint256 bonus,,,) = liq.bonusActual(mp);
        uint256 foto = vm.snapshotState();

        // A) Tal cual.
        uint256 depositado = _depositado();
        vm.prank(BOT);
        (uint256 paraBot, uint256 pagadoA,) = liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);
        uint256 perdidaA = depositado - _depositado();
        uint256 beneficioA = paraBot * 100e6 / 1e8 - pagadoA;

        // B) Devolver y después liquidar, con la puerta abierta por la subasta (aquí, suplantándola).
        vm.revertToState(foto);
        depositado = _depositado();
        uint256 total = uint256(1_000e6) * 1e18 / (1e18 + bonus); // lo que paga quien acepta la bonificación de la subasta
        uint256 antes = total - uint256(1_000e6) * 1e18 / uint256(1.15e18); // la parte que Morpho no cobraría en la liquidación
        vm.prank(address(liq));
        oraculo.abrirPuerta();
        vm.startPrank(BOT);
        morpho.repay(mp, antes, 0, PRESTATARIO, "");
        (, uint256 pagadoLiq) = morpho.liquidate(mp, PRESTATARIO, 10e8, 0, "");
        vm.stopPrank();
        vm.prank(address(liq));
        oraculo.cerrarPuerta();
        uint256 perdidaB = depositado - _depositado();
        uint256 beneficioB = 1_000e6 - antes - pagadoLiq;

        console2.log("R-1 (grupo C) bonificacion de la subasta, en bps:", bonus / 1e14);
        console2.log("  A) tal cual:  perdida de los prestamistas (tUSDC, 6 dec) / beneficio del bot", perdidaA, beneficioA);
        console2.log("  B) repay + liquidate: perdida de los prestamistas / beneficio del bot      ", perdidaB, beneficioB);
        assertGt(perdidaA, 28e6, "tal cual, los prestamistas pierden mas de 28 tUSDC");
        assertLt(perdidaB, 1e6, "devolviendo antes, menos de 1 tUSDC");
        assertGt(beneficioA, beneficioB + 27e6, "la diferencia se la lleva el liquidador");
    }

    /// Grupo A (LLTV 62,5 %, LIF 1,1268) con una caída del 43,9 %: la posición queda con menos garantía que deuda.
    /// Desde el primer segundo de la exclusiva el bot se lleva la LIF entera; la subasta no llega a actuar.
    /// No se aísla, por lo mismo que la anterior.
    /// forge-config: default.isolate = false
    function test_R1_grupoA_posicionInsolvente() public {
        MarketParams memory mpA = MarketParams(address(usdc), address(mstr), address(oraculo), address(0), 0.625e18);
        vm.prank(OWNER);
        morpho.enableLltv(0.625e18);
        morpho.createMarket(mpA);
        usdc.mint(PRESTAMISTA, 10_000e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), 10_000e6);
        morpho.supply(mpA, 10_000e6, 0, PRESTAMISTA, "");
        vm.stopPrank();
        address p2 = makeAddr("prestatarioA");
        mstr.mint(p2, 10e8);
        vm.startPrank(p2);
        mstr.approve(address(morpho), APROB_MAX);
        morpho.supplyCollateral(mpA, 10e8, p2, "");
        morpho.borrow(mpA, 1_120e6, 0, p2, p2); // LTV 62,2 % a 180 $
        vm.stopPrank();
        Id idA = mpA.id();

        uint256 t = _caida(101); // −43,9 %: garantía 1.010 tUSDC, deuda 1.120 (LTV 110,9 %)
        _irA(t + 47, 101); // 47 s de exclusiva: bonificación de la subasta ≈ 2 %
        (uint256 bonus,,,) = liq.bonusActual(mpA);
        uint256 foto = vm.snapshotState();

        // A) Tal cual: toda la garantía por 1.010 / 1,1268.
        uint256 depositado = morpho.market(idA).totalSupplyAssets;
        vm.prank(BOT);
        (, uint256 pagadoA,) = liq.liquidar(mpA, p2, 10e8, 0, BOT);
        uint256 perdidaA = depositado - morpho.market(idA).totalSupplyAssets;

        // B) Devolver y después liquidar: el bot paga 1.010 / (1 + bonificación).
        vm.revertToState(foto);
        uint256 total = uint256(1_010e6) * 1e18 / (1e18 + bonus);
        uint256 antes = total - uint256(1_010e6) * 1e18 / uint256(1.126760563380281690e18);
        vm.prank(address(liq));
        oraculo.abrirPuerta();
        vm.startPrank(BOT);
        morpho.repay(mpA, antes, 0, p2, "");
        (, uint256 pagadoLiq) = morpho.liquidate(mpA, p2, 10e8, 0, "");
        vm.stopPrank();
        vm.prank(address(liq));
        oraculo.cerrarPuerta();
        uint256 perdidaB = depositado - morpho.market(idA).totalSupplyAssets;

        console2.log("R-1 (grupo A) bonificacion de la subasta, en bps:", bonus / 1e14);
        console2.log("  A) tal cual:  perdida de los prestamistas / beneficio del bot", perdidaA, 1_010e6 - pagadoA);
        console2.log("  B) repay + liquidate: perdida / beneficio                   ", perdidaB, 1_010e6 - antes - pagadoLiq);
        assertGt(perdidaA, 220e6);
        assertLt(perdidaB, 131e6);
    }

    /* R-2. FRENO EN ESCALERA: CADA TRAMO DE MÁS DEL 5 % VUELVE A EMPEZAR EL RELOJ Y NO SE PUEDE LIQUIDAR */

    /// Caída del 42,8 % en seis tramos de un 9 % cada 14 minutos, con el alimentador publicando y llamando a
    /// actualizar() al momento. En 85 minutos no hay un solo instante en que se pueda liquidar, subastar ni
    /// pre-liquidar, y la posición pasa de un LTV del 49,9 % a uno por encima de 1 / LIF.
    function test_R2_frenoEnEscalera() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 97e6, 0, PRESTATARIO, PRESTATARIO); // 898 tUSDC: LTV 49,9 %
        uint256[6] memory tramos = [uint256(164), 149, 136, 124, 113, 103];
        uint256 frenos;
        uint256 ultimoFreno;
        for (uint256 i; i < tramos.length; ++i) {
            _irA(INICIO + i * 840, tramos[i]);
            oraculo.actualizar();
            if (oraculo.frenoDesde() != ultimoFreno) {
                ultimoFreno = oraculo.frenoDesde();
                frenos++;
            }
            // Justo antes del tramo siguiente (14 minutos después), con las fuentes frescas: nada funciona.
            _irA(INICIO + i * 840 + 839, tramos[i]);
            vm.expectRevert();
            oraculo.price();
            vm.startPrank(BOT);
            vm.expectRevert();
            morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");
            vm.expectRevert();
            liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);
            vm.expectRevert();
            pre.preLiquidate(PRESTATARIO, 1e8, 0, "");
            vm.stopPrank();
        }
        assertEq(frenos, 6, "un freno nuevo por tramo");
        uint256 ltv = _ltv(PRESTATARIO, 103e34);
        console2.log("R-2 frenos seguidos:", frenos, "LTV final en bps:", ltv / 1e14);
        assertGt(ltv, uint256(1e36) / 1.15e18, "ya por encima de 1 / LIF: deuda incobrable con la LIF de Morpho");
        // La primera subasta posible llega 15 minutos después del último tramo: 85 minutos después del primero.
        (uint256 inicio,) = oraculo.ventanaExclusiva();
        assertEq(inicio - INICIO, 5 * 840 + VENTANA);
    }

    /* R-3. SPLIT Y MOVIMIENTO DE MÁS DEL 5 % EL MISMO DÍA: EL GUARDIÁN SOLO PUEDE ELEGIR ENTRE DOS MALES */

    /// Split 10:1 con una caída real del 8 % esa mañana. El multiplicador correcto (10) queda fuera de la banda y se
    /// rechaza; uno falso (10,4) sí entra, y deja la garantía sobrevalorada un 4 % sin forma de corregirlo después.
    function test_R3_splitConMovimientoElMismoDia() public {
        _precio18(16.56e18); // 180 $ / 10 y un 8 % menos
        oraculo.actualizar();
        _irA(INICIO + VENTANA + 1, 1);
        _precio18(16.56e18);

        vm.startPrank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.FueraDeBanda.selector, 0.08e18));
        oraculo.ajustarMultiplicador(10e18); // el correcto

        oraculo.ajustarMultiplicador(10.4e18); // uno falso que sí entra en la banda del 5 %
        vm.stopPrank();

        uint256 real = 165.6e18;
        uint256 oraculoDice = oraculo.price() / 1e16;
        console2.log("R-3 precio real por token / precio del oraculo (18 dec):", real, oraculoDice);
        assertEq(oraculoDice, 172.224e18, "la garantia queda sobrevalorada un 4 %");

        // Y ya no hay evento corporativo: no se puede volver a ajustar.
        vm.prank(GUARDIAN);
        vm.expectRevert(H10XOracle.SinEventoCorporativo.selector);
        oraculo.ajustarMultiplicador(10e18);
    }

    /* R-4. UNA FUENTE CON LA HORA EN EL FUTURO CONTABA COMO FRESCA PARA SIEMPRE (ARREGLADO EN LA v0.7.1) */

    /// En la v0.7.0 este precio seguía valiendo un mes después sin una sola publicación. Desde la v0.7.1, una fecha
    /// más de MAX_ADELANTO (60 s) por delante del bloque no cuenta: el oráculo ni se inicia con ella.
    function test_R4_horaFuturaYaNoCuenta() public {
        IFuente futura = new FuenteConHoraFutura(180e18, block.timestamp + 365 days);
        H10XOracle.Config memory c = _config();
        c.fuentes = new IFuente[](1);
        c.fuentes[0] = futura;
        c.minFuentes = 1;
        H10XOracle o = new H10XOracle(c);
        o.actualizar();
        assertEq(o.ema(), 0, "sin iniciar");

        vm.warp(block.timestamp + 30 days); // un mes sin una sola publicación
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();
    }

    /* D-1. PARA EL PITCH: EL ATAQUE DE JULIO DE 2026 CONTRA H10X ORACLE */

    /// Un precio inflado 10^12 veces (lo que aceptó el oráculo del incidente de julio) no saca un solo tUSDC:
    /// con una fuente comprometida las dos no coinciden y el mercado se cierra; con las dos, es un salto de más del
    /// 45 % que nunca se acepta solo.
    function test_D1_precioInflado_noSePuedePedirPrestado() public {
        _financiar(ATACANTE);
        mstr.mint(ATACANTE, 1); // una unidad mínima de garantía
        vm.startPrank(ATACANTE);
        mstr.approve(address(morpho), APROB_MAX);
        morpho.supplyCollateral(mp, 1, ATACANTE, "");
        vm.stopPrank();

        // Una fuente comprometida.
        f1.fijar(180e18 * 1e12);
        vm.prank(ATACANTE);
        vm.expectRevert(H10XOracle.FuentesEnDesacuerdo.selector);
        morpho.borrow(mp, 1_000e6, 0, ATACANTE, ATACANTE);

        // Las dos comprometidas: freno, y pasado el freno, evento corporativo a la espera del guardián.
        f2.fijar(180e18 * 1e12);
        oraculo.actualizar();
        vm.prank(ATACANTE);
        vm.expectRevert();
        morpho.borrow(mp, 1_000e6, 0, ATACANTE, ATACANTE);

        vm.warp(block.timestamp + VENTANA + EXCLUSIVA + 1);
        f1.fijar(180e18 * 1e12);
        f2.fijar(180e18 * 1e12);
        oraculo.actualizar();
        vm.prank(ATACANTE);
        vm.expectRevert();
        morpho.borrow(mp, 1_000e6, 0, ATACANTE, ATACANTE);
        assertEq(usdc.balanceOf(ATACANTE), 100_000e6, "el atacante no ha sacado nada");
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {H10XOracle} from "../../src/oraculo/H10XOracle.sol";
import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {BaseSeguridad} from "./BaseSeguridad.sol";

/// @notice Hallazgos H-1, H-2 y H-3 de la revisión de seguridad del 12 de diciembre de 2026 (docs/SEGURIDAD.md),
/// arreglados en la v0.6. Hasta la v0.5.3 estas pruebas demostraban el problema; ahora exigen el comportamiento
/// seguro con los mismos escenarios.
contract HallazgosTest is BaseSeguridad {
    function setUp() public {
        _montar();
    }

    /// H-1. El liquidador ya no puede llevarse toda la garantía para saltarse la subasta cuando la garantía alcanza
    /// para la deuda con la bonificación de la subasta.
    function test_H1_incautarTodoYaNoSaltaLaSubasta() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 97e6, 0, PRESTATARIO, PRESTATARIO); // 898 tUSDC: LTV 49,9 % a 180 $
        uint256 t = _caida(100); // −44,4 %: LTV 89,8 %, por encima de 1 / 1,15
        _irA(t + 150, 100); // mitad de la exclusiva: bonificación de la subasta del 7,5 %

        uint256 depositadoAntes = _depositado();

        // A) Pedir toda la garantía revierte: con un 7,5 % la garantía (1.000 tUSDC) cubre la deuda (898 · 1,075).
        vm.prank(BOT);
        vm.expectRevert(LiquidadorSubasta.DeudaIncobrableEvitable.selector);
        liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);

        // B) Pidiendo el 99,9 %: sin deuda incobrable, el prestatario recupera garantía y la posición queda sana.
        vm.prank(BOT);
        (, , uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 9.99e8, 0, BOT);
        assertEq(depositadoAntes, _depositado(), "sin deuda incobrable");
        assertGt(devuelto, 0.6e8, "el prestatario recupera garantia");
        assertLt(_ltv(PRESTATARIO, 100e34), LLTV, "la posicion queda sana");
    }

    /// H-1. Si la deuda incobrable es inevitable (ni con la bonificación de la subasta alcanza la garantía), se puede
    /// incautar todo, como en Morpho.
    function test_H1_deudaIncobrableInevitable_comoMorpho() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 97e6, 0, PRESTATARIO, PRESTATARIO);
        uint256 t = _caida(100);
        _irA(t + 250, 100); // bonificación del 12,5 %: 1.000 / 1,125 = 889 < 898

        vm.prank(BOT);
        (uint256 paraBot,, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 10e8, 0, BOT);
        assertEq(paraBot, 10e8);
        assertEq(devuelto, 0);
        assertEq(_garantia(PRESTATARIO), 0);
    }

    /// H-2. Un freno viejo ya no deja pasar una caída nueva aunque nadie haya llamado a actualizar() en medio.
    function test_H2_frenoViejoYaNoDejaPasarUnaCaidaNueva() public {
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 49e6, 0, PRESTATARIO, PRESTATARIO); // 850 tUSDC
        _caida(165); // −8,3 %: freno puesto
        assertEq(oraculo.frenoDesde(), INICIO);

        _irA(INICIO + 1200, 179); // el precio vuelve; nadie llama a actualizar()
        assertEq(oraculo.frenoDesde(), INICIO, "el freno sigue puesto con su hora antigua");

        // Una hora después, caída nueva del 22 %: price() ya no la da por buena.
        _irA(INICIO + 3600, 140);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        oraculo.price();
        vm.prank(BOT);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        morpho.liquidate(mp, PRESTATARIO, 1e8, 0, "");

        // El siguiente actualizar() pone un freno nuevo, con su ventana y su exclusiva.
        oraculo.actualizar();
        assertEq(oraculo.frenoDesde(), INICIO + 3600, "freno nuevo");
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, INICIO + 3600 + VENTANA));
        oraculo.price();
        (uint256 inicio, uint256 fin) = oraculo.ventanaExclusiva();
        assertEq(inicio, INICIO + 3600 + VENTANA);
        assertEq(fin, INICIO + 3600 + VENTANA + EXCLUSIVA);
    }

    /// H-2. También dentro del plazo de gracia: un salto que el freno no vio necesita su propio freno.
    function test_H2_saltoDentroDeLaGracia() public {
        _caida(165);
        _irA(INICIO + VENTANA + EXCLUSIVA + 60, 179); // acabado el freno, el precio vuelve; nadie llama a actualizar()
        _irA(INICIO + VENTANA + EXCLUSIVA + 300, 140); // y cae un 15 % desde lo que vio el freno
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        oraculo.price();
    }

    /// H-3. Una subasta de pre-liquidación que siguió abierta mientras la posición se recuperaba ya no da la
    /// bonificación máxima: el tope es la curva original de Morpho a ese LTV.
    function test_H3_subastaAbiertaConTopeDeLaCurva() public {
        _irA(INICIO + 60, 174); // LTV 46 %: franja de pre-liquidación
        oraculo.actualizar();
        vm.prank(BOT);
        pre.abrir(PRESTATARIO);
        uint256 abierta = pre.inicio(PRESTATARIO);

        _irA(abierta + 60, 180); // se recupera: LTV 44,5 %, sana. Nadie llama a cerrar().
        oraculo.actualizar();

        _irA(abierta + 400, 174); // vuelve a la franja con la subasta aún abierta (caduca a los 10 minutos)
        oraculo.actualizar();
        (uint256 preLIF,, bool sigueAbierta) = pre.bonusActual(PRESTATARIO);
        assertTrue(sigueAbierta);
        assertLt(preLIF, 1.011e18, "como mucho la curva a un LTV del 46 % (1,03 %), no el 5 %");

        uint256 deuda = _deuda(PRESTATARIO);
        uint256 partes = morpho.position(id, PRESTATARIO).borrowShares / 50; // antes del prank
        vm.prank(BOT);
        (uint256 incautado, uint256 repagado) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertLt(incautado * 174e34 / 1e36, repagado * 1.011e18 / 1e18, "bonificacion aplicada con el tope");
        assertLt(_deuda(PRESTATARIO), deuda);
    }

    /// H-3. Caducidad de 10 minutos: pasada, la subasta vuelve a empezar en el 0 %.
    function test_H3_caducaALosDiezMinutos() public {
        _irA(INICIO + 60, 174);
        oraculo.actualizar();
        pre.abrir(PRESTATARIO);
        uint256 abierta = pre.inicio(PRESTATARIO);
        _irA(abierta + CADUCIDAD + 1, 174);
        oraculo.actualizar();
        (uint256 preLIF,, bool sigueAbierta) = pre.bonusActual(PRESTATARIO);
        assertFalse(sigueAbierta);
        assertEq(preLIF, 1e18);
    }

    /* FUZZING DE LOS ARREGLOS */

    /// H-1 con cualquier deuda, caída, momento de la exclusiva y cantidad: una subasta solo deja deuda incobrable si
    /// era inevitable (la garantía, con la bonificación del momento, no alcanzaba para la deuda).
    function testFuzz_H1_nuncaDeudaIncobrableEvitable(uint256 extra, uint256 caida, uint256 momento, uint256 incautar, bool todo)
        public
    {
        extra = bound(extra, 0, 98e6); // deuda de 801 a 899 tUSDC: LTV hasta el 49,9 % a 180 $
        if (extra > 0) {
            vm.prank(PRESTATARIO);
            morpho.borrow(mp, extra, 0, PRESTATARIO, PRESTATARIO);
        }
        uint256 precio = bound(caida, 99, 170); // caída del 5,6 % al 45 %
        uint256 t = _caida(precio);
        _irA(t + bound(momento, 0, EXCLUSIVA - 1), precio);
        uint256 garantia = _garantia(PRESTATARIO);
        incautar = todo ? garantia : bound(incautar, 1, garantia);

        uint256 deuda = _deuda(PRESTATARIO);
        (uint256 bonus,,,) = liq.bonusActual(mp);
        uint256 valor = garantia * (precio * 1e34) / 1e36;
        uint256 depositado = _depositado();
        vm.prank(BOT);
        try liq.liquidar(mp, PRESTATARIO, incautar, 0, BOT) returns (uint256, uint256, uint256) {
            if (_depositado() < depositado) {
                assertLt(valor * 1e18 / (1e18 + bonus), deuda, "deuda incobrable evitable");
            }
        } catch {}
    }

    /// H-3 con cualquier posición en la franja, recuperación o no, vuelta y precio: la bonificación de la
    /// pre-liquidación nunca pasa de la curva original a ese LTV.
    function testFuzz_H3_bonusNuncaPasaDeLaCurva(uint256 extra, bool recuperar, uint256 vuelta, uint256 precio2, uint256 porcentaje)
        public
    {
        extra = bound(extra, 10e6, 95e6); // a 180 $, LTV del 45,1 % al 49,8 %: en la franja
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, extra, 0, PRESTATARIO, PRESTATARIO);
        pre.abrir(PRESTATARIO);
        if (recuperar) {
            vm.prank(PRESTATARIO);
            morpho.repay(mp, extra, 0, PRESTATARIO, ""); // vuelve a estar sana y nadie cierra la subasta
        }
        uint256 p = bound(precio2, 172, 188); // sin freno
        _irA(INICIO + bound(vuelta, 1, CADUCIDAD + 60), p);
        oraculo.actualizar();

        uint256 deuda = _deuda(PRESTATARIO);
        uint256 cotizada = _garantia(PRESTATARIO) * (p * 1e34) / 1e36;
        uint256 ltv = (deuda * 1e18 + cotizada - 1) / cotizada;
        if (ltv <= PRE_LLTV || ltv > LLTV) return;
        uint256 tope = (ltv - PRE_LLTV) * 1e18 / (LLTV - PRE_LLTV) * 0.05e18 / 1e18 + 1e18;
        (uint256 preLIF,,) = pre.bonusActual(PRESTATARIO);
        assertLe(preLIF, tope, "bonusActual por encima de la curva");

        uint256 partes = morpho.position(id, PRESTATARIO).borrowShares * bound(porcentaje, 1, 10) / 100;
        if (partes == 0) return;
        vm.prank(BOT);
        (uint256 incautado, uint256 repagado) = pre.preLiquidate(PRESTATARIO, 0, partes, "");
        assertLe(incautado * (p * 1e34) / 1e36, repagado * tope / 1e18 + 2, "bonificacion por encima de la curva");
    }
}

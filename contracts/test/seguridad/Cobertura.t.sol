// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {console2} from "forge-std/console2.sol";

import {BaseSeguridad} from "./BaseSeguridad.sol";
import {Manejador, IPrecios} from "./Invariantes.t.sol";

/// @notice Campaña guiada con mínimos de cobertura (v0.7.1, P-1 de la revisión del 13 de diciembre de 2026).
/// Mismas acciones que el Manejador de Invariantes.t.sol, elegidas con secuencias fijas (siempre las mismas), y al
/// final de cada secuencia las mismas comprobaciones que las invariantes. Mide dos campañas:
///  - «al azar»: solo las 13 acciones de antes. Sirve de referencia: casi nunca llega a una subasta.
///  - «guiada»: las 13 más las dos guiadas (caída, freno, exclusiva y subasta; franja de pre-liquidación).
/// La guiada tiene que llegar a un mínimo de subastas, de subastas con deuda incobrable y de pre-liquidaciones: si un
/// cambio la deja sin llegar, la prueba falla, en vez de dar por buena una invariante que nunca se puso a prueba.
///   COB_SECUENCIAS=1000 FOUNDRY_GAS_LIMIT=18446744073709551615 forge test --match-test test_cobertura -vv
///   (más secuencias; los mínimos crecen con ellas)
contract CoberturaTest is BaseSeguridad, IPrecios {
    Manejador internal manejador;

    struct Cuenta {
        uint256 subastas;
        uint256 subastasConTodo;
        uint256 preLiquidaciones;
        uint256 liquidacionesDirectas;
        uint256 evitablesRechazadas;
        uint256 sinSubasta;
    }

    function setUp() public {
        _montar();
        manejador = new Manejador(morpho, oraculo, liq, pre, usdc, mstr, this, PRESTATARIO, BOT, mp);
    }

    function fijarPrecio(uint256 p) external {
        require(msg.sender == address(manejador));
        _precio18(p);
    }

    /// Sin aislar: en modo aislado cada llamada paga una transacción entera y la campaña no cabe en el límite de gas
    /// de una prueba. Lo que se mide (a dónde llegan las secuencias) es igual en los dos modos.
    /// forge-config: default.isolate = false
    function test_cobertura() public {
        uint256 secuencias = vm.envOr("COB_SECUENCIAS", uint256(60));
        uint256 profundidad = vm.envOr("COB_PROFUNDIDAD", uint256(200));

        Cuenta memory azar = _campana(secuencias, profundidad, false);
        Cuenta memory guiada = _campana(secuencias, profundidad, true);

        console2.log("secuencias / llamadas por secuencia:", secuencias, profundidad);
        console2.log("al azar  - subastas / con deuda incobrable:", azar.subastas, azar.subastasConTodo);
        console2.log("al azar  - pre-liquidaciones / liquidaciones directas:", azar.preLiquidaciones, azar.liquidacionesDirectas);
        console2.log("al azar  - secuencias sin ninguna subasta:", azar.sinSubasta);
        console2.log("guiada   - subastas / con deuda incobrable:", guiada.subastas, guiada.subastasConTodo);
        console2.log("guiada   - pre-liquidaciones / liquidaciones directas:", guiada.preLiquidaciones, guiada.liquidacionesDirectas);
        console2.log("guiada   - subastas de todo rechazadas por deuda evitable (H-1):", guiada.evitablesRechazadas);
        console2.log("guiada   - secuencias sin ninguna subasta:", guiada.sinSubasta);

        // Mínimos de la campaña guiada, proporcionales al número de secuencias (más o menos la mitad de lo que hace
        // hoy). Con 60 secuencias: 180 subastas, 10 con deuda incobrable, 60 rechazadas por H-1 y 90 pre-liquidaciones.
        assertGe(guiada.subastas, secuencias * 3, "la campana guiada no llega a las subastas");
        assertGe(guiada.subastasConTodo, secuencias / 6, "ni a las subastas con deuda incobrable");
        assertGe(guiada.evitablesRechazadas, secuencias, "ni al rechazo de la deuda incobrable evitable");
        assertGe(guiada.preLiquidaciones, secuencias * 3 / 2, "ni a la franja de pre-liquidacion");
        assertLe(guiada.sinSubasta, secuencias / 10, "demasiadas secuencias sin subasta");
    }

    function _campana(uint256 secuencias, uint256 profundidad, bool conGuiadas) internal returns (Cuenta memory c) {
        uint256 foto = vm.snapshotState();
        uint256 acciones = conGuiadas ? 15 : 13;
        for (uint256 s; s < secuencias; ++s) {
            vm.revertToState(foto);
            uint256 azar = _h(s, 0xC0B);
            for (uint256 k; k < profundidad; ++k) {
                azar = _h(azar, 0);
                _accion(azar, azar % acciones);
            }
            _comprobar();
            c.subastas += manejador.subastas();
            c.subastasConTodo += manejador.subastasConTodo();
            c.preLiquidaciones += manejador.preLiquidaciones();
            c.liquidacionesDirectas += manejador.liquidacionesDirectas();
            c.evitablesRechazadas += manejador.evitablesRechazadas();
            if (manejador.subastas() == 0) c.sinSubasta++;
        }
        vm.revertToState(foto);
    }

    function _accion(uint256 azar, uint256 f) internal {
        uint256 a = _h(azar, 1);
        uint256 b2 = _h(azar, 2);
        uint256 c3 = _h(azar, 3);
        bool b = (azar >> 8) & 1 == 1;
        if (f == 0) manejador.moverPrecio(a, b);
        else if (f == 1) manejador.pasarTiempo(a, b);
        else if (f == 2) manejador.actualizar();
        else if (f == 3) manejador.irAExclusiva(a);
        else if (f == 4) manejador.pedir(a);
        else if (f == 5) manejador.pedirAlMaximo(a);
        else if (f == 6) manejador.devolver(a);
        else if (f == 7) manejador.depositar(a);
        else if (f == 8) manejador.liquidarSubasta(a, b);
        else if (f == 9) manejador.liquidarDirecto(a);
        else if (f == 10) manejador.abrirPre();
        else if (f == 11) manejador.cerrarPre();
        else if (f == 12) manejador.preLiquidar(a);
        else if (f == 13) manejador.caidaYSubasta(a, b2, c3, b);
        else manejador.franjaPreLiquidacion(a, b2, c3, azar);
    }

    /// @dev keccak256(x, y) en la zona de trabajo de la memoria: miles de secuencias sin hacer crecer la memoria.
    function _h(uint256 x, uint256 y) internal pure returns (uint256 r) {
        assembly ("memory-safe") {
            mstore(0x00, x)
            mstore(0x20, y)
            r := keccak256(0x00, 0x40)
        }
    }

    /// @dev Las comprobaciones de InvariantesTest al final de cada secuencia.
    function _comprobar() internal view {
        assertEq(manejador.fantasmaReparto(), 0, "reparto de la subasta");
        assertEq(manejador.fantasmaSaldos(), 0, "saldos del liquidador");
        assertEq(manejador.fantasmaBonusPre(), 0, "bonificacion de la pre-liquidacion");
        assertEq(manejador.fantasmaIncobrable(), 0, "deuda incobrable evitable");
        assertEq(usdc.balanceOf(address(liq)), 0);
        assertEq(mstr.balanceOf(address(liq)), 0);
        assertEq(usdc.balanceOf(address(pre)), 0);
        assertEq(mstr.balanceOf(address(pre)), 0);
        assertGe(usdc.balanceOf(address(morpho)), morpho.market(id).totalSupplyAssets - morpho.market(id).totalBorrowAssets);
        assertGe(mstr.balanceOf(address(morpho)), morpho.position(id, PRESTATARIO).collateral);
    }
}

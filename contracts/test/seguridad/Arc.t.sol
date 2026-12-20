// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";

import {PreLiquidacionSubasta} from "../../src/subasta/PreLiquidacionSubasta.sol";
import {BaseSeguridad} from "./BaseSeguridad.sol";

/// @notice Lo propio de Arc (docs/ARC.md), sobre el montaje de las pruebas de seguridad. El USDC de Arc tiene lista
/// de bloqueo: una cuenta bloqueada no puede enviar ni recibir USDC. Ni la subasta ni la pre-liquidación mueven USDC
/// del prestatario (la devolución de la subasta vuelve como garantía dentro de Morpho), así que un prestatario
/// bloqueado no puede frenar su propia liquidación, y un liquidador bloqueado solo se deja fuera a sí mismo.
contract ArcTest is BaseSeguridad {
    using MarketParamsLib for MarketParams;

    function setUp() public {
        _montar();
    }

    /// La subasta tras una caída liquida igual a un prestatario bloqueado en USDC, y le devuelve el sobrante.
    function test_arc_prestatarioBloqueadoEnUsdc_laSubastaSigue() public {
        usdc.bloquear(PRESTATARIO, true);
        uint256 t = _caida(150); // −16,7 %: LTV 53,4 %, liquidable al acabar el freno
        _irA(t + 30, 150); // exclusiva: bonificación de la subasta del 1,5 %
        uint256 garantiaAntes = _garantia(PRESTATARIO);
        uint256 deudaAntes = _deuda(PRESTATARIO);

        vm.prank(BOT);
        (uint256 paraBot, uint256 pagado, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);

        assertEq(paraBot + devuelto, 1e8, "todo lo incautado se reparte");
        assertGt(devuelto, 0, "el sobrante vuelve como garantia, sin enviarle USDC");
        assertGt(pagado, 0);
        assertEq(_garantia(PRESTATARIO), garantiaAntes - 1e8 + devuelto);
        assertApproxEqAbs(_deuda(PRESTATARIO), deudaAntes - pagado, 1, "la deuda baja lo pagado (redondeo de Morpho)");
    }

    /// Un liquidador bloqueado en USDC no puede pagar su subasta; otro sí, en la misma ventana.
    function test_arc_liquidadorBloqueadoEnUsdc_otroPuedeEntrar() public {
        address bot2 = makeAddr("bot2");
        _financiar(bot2);
        usdc.bloquear(BOT, true);
        uint256 t = _caida(150);
        _irA(t + 30, 150);

        vm.prank(BOT);
        vm.expectRevert(); // el cobro del préstamo al liquidador revierte, y con él toda la liquidación
        liq.liquidar(mp, PRESTATARIO, 1e8, 0, BOT);

        vm.prank(bot2);
        (,, uint256 devuelto) = liq.liquidar(mp, PRESTATARIO, 1e8, 0, bot2);
        assertGt(devuelto, 0);
    }

    /// La pre-liquidación por subasta tampoco mueve USDC del prestatario: funciona aunque esté bloqueado.
    function test_arc_prestatarioBloqueadoEnUsdc_laPreLiquidacionSigue() public {
        usdc.bloquear(PRESTATARIO, true);
        _precio(174); // −3,3 %, sin freno: LTV 46 %, dentro de la franja (45 %–50 %)
        uint256 parte = uint256(morpho.position(id, PRESTATARIO).borrowShares) / 20; // el 5 % de la deuda
        uint256 deudaAntes = _deuda(PRESTATARIO);
        uint256 garantiaAntes = _garantia(PRESTATARIO);

        vm.prank(BOT);
        (uint256 incautado, uint256 devueltoAMorpho) = pre.preLiquidate(PRESTATARIO, 0, parte, "");

        assertGt(incautado, 0);
        assertGt(devueltoAMorpho, 0);
        assertLt(_deuda(PRESTATARIO), deudaAntes);
        assertEq(_garantia(PRESTATARIO), garantiaAntes - incautado);
    }

    /// Como la original de Morpho: la pre-liquidación autoriza a Morpho en el USDC al crearse, sin pasos aparte.
    function test_arc_autorizacionesAMorpho() public view {
        assertEq(usdc.allowance(address(pre), address(morpho)), type(uint256).max);
        assertEq(usdc.allowance(address(liq), address(morpho)), type(uint256).max);
        assertEq(mstr.allowance(address(liq), address(morpho)), type(uint256).max);
    }

    /// Un token del préstamo sin código (una dirección equivocada) no sirve para crear la pre-liquidación.
    function test_arc_preLiquidacion_tokenSinCodigo() public {
        MarketParams memory otro = mp;
        otro.loanToken = makeAddr("sinCodigo");
        morpho.createMarket(otro);
        vm.expectRevert(PreLiquidacionSubasta.AutorizacionFallida.selector);
        new PreLiquidacionSubasta(address(morpho), otro.id(), _paramsPre(), DURACION, CADUCIDAD);
    }
}

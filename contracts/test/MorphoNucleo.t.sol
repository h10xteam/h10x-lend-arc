// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.19;

import {Test} from "forge-std/Test.sol";

import {Morpho} from "morpho-blue/Morpho.sol";
import {IMorpho, Id, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {AdaptiveCurveIrm} from "morpho-blue/periphery/adaptive-curve-irm/AdaptiveCurveIrm.sol";

import {ManualOracle} from "../src/ManualOracle.sol";
import {TokenPrueba} from "./mocks/TokenPrueba.sol";
import {PrestatarioFlash} from "./mocks/PrestatarioFlash.sol";

/// @notice Pruebas del núcleo: Morpho Blue sin modificar + AdaptiveCurveIrm + ManualOracle,
/// con un préstamo de 6 decimales (el USDC de Arc por su interfaz ERC-20) y una garantía de 8 (acción tokenizada).
contract MorphoNucleoTest is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant LLTV_ACCIONES = 0.625e18;
    uint256 internal constant LLTV_FONDOS = 0.77e18; // SPY, QQQ
    uint256 internal constant PRECIO_INICIAL = 180e8; // 180 $ con 8 decimales

    address internal OWNER = makeAddr("owner");
    address internal PRESTAMISTA = makeAddr("prestamista");
    address internal PRESTATARIO = makeAddr("prestatario");
    address internal LIQUIDADOR = makeAddr("liquidador");
    address internal EXTRANO = makeAddr("extrano");

    IMorpho internal morpho;
    AdaptiveCurveIrm internal irm;
    ManualOracle internal oracle;
    TokenPrueba internal usdc;
    TokenPrueba internal nvda;
    MarketParams internal mp;
    Id internal id;

    function setUp() public {
        usdc = new TokenPrueba("Test USDC", "tUSDC", 6);
        nvda = new TokenPrueba("Test NVDA", "tNVDA", 8);

        morpho = IMorpho(address(new Morpho(OWNER)));
        irm = new AdaptiveCurveIrm(address(morpho));
        oracle = new ManualOracle(OWNER, 6, 8, 1 hours);

        vm.startPrank(OWNER);
        morpho.enableIrm(address(irm));
        morpho.enableLltv(LLTV_ACCIONES);
        morpho.enableLltv(LLTV_FONDOS);
        oracle.setPrice(PRECIO_INICIAL);
        oracle.setStatus(ManualOracle.Status.OpenFresh);
        vm.stopPrank();

        mp = MarketParams({
            loanToken: address(usdc),
            collateralToken: address(nvda),
            oracle: address(oracle),
            irm: address(irm),
            lltv: LLTV_ACCIONES
        });
        morpho.createMarket(mp);
        id = mp.id();

        _aprobarTodo(PRESTAMISTA);
        _aprobarTodo(PRESTATARIO);
        _aprobarTodo(LIQUIDADOR);
    }

    /* ESCALA DEL ORÁCULO */

    function test_escalaDelOraculo() public view {
        // 180 $ con USDC (6) y una acción (8): precio36 = 180 × 1e34
        assertEq(oracle.price(), 180 * 1e34);
        // 10 acciones valen 1.800 USDC
        assertEq(uint256(10e8) * oracle.price() / 1e36, 1_800e6);
    }

    function testFuzz_escalaConDecimales(uint8 decPrestamo, uint8 decGarantia, uint64 precioE8) public {
        // uint256(...) explícito: con uint8/uint64 la llamada a bound sería ambigua (versiones uint256 e int256).
        decPrestamo = uint8(bound(uint256(decPrestamo), 0, 18));
        decGarantia = uint8(bound(uint256(decGarantia), 0, 18));
        precioE8 = uint64(bound(uint256(precioE8), 1, 1e14));

        ManualOracle o = new ManualOracle(OWNER, decPrestamo, decGarantia, 1 hours);
        vm.startPrank(OWNER);
        o.setPrice(precioE8);
        o.setStatus(ManualOracle.Status.OpenFresh);
        vm.stopPrank();

        uint256 esperado = uint256(precioE8) * 10 ** (36 + uint256(decPrestamo) - uint256(decGarantia) - 8);
        assertEq(o.price(), esperado);
    }

    /* PERMISOS */

    function test_soloElOwnerConfiguraMorpho() public {
        vm.prank(EXTRANO);
        vm.expectRevert(bytes("not owner"));
        morpho.enableLltv(0.86e18);

        MarketParams memory m = mp;
        m.lltv = 0.7e18;
        vm.expectRevert(bytes("LLTV not enabled"));
        morpho.createMarket(m);
    }

    function test_soloElOwnerFijaElPrecio() public {
        vm.prank(EXTRANO);
        vm.expectRevert(ManualOracle.NotOwner.selector);
        oracle.setPrice(1e8);

        vm.prank(EXTRANO);
        vm.expectRevert(ManualOracle.NotOwner.selector);
        oracle.setStatus(ManualOracle.Status.OpenFresh);
    }

    /* PRESTAR, DEVOLVER Y RETIRAR */

    function test_prestarDevolverYRetirar() public {
        _depositar(50_000e6);
        _abrirPrestamo(10e8, 1_000e6);
        assertEq(usdc.balanceOf(PRESTATARIO), 1_000e6);

        // Máximo: 1.800 × 62,5 % = 1.125 USDC. Pedir 200 más (1.200) no se puede.
        vm.prank(PRESTATARIO);
        vm.expectRevert(bytes("insufficient collateral"));
        morpho.borrow(mp, 200e6, 0, PRESTATARIO, PRESTATARIO);

        // El interés corre con el IRM adaptativo.
        vm.warp(block.timestamp + 30 days);
        morpho.accrueInterest(mp);
        assertGt(uint256(morpho.market(id).totalBorrowAssets), 1_000e6);

        // Devolver todo por shares y retirar la garantía (el precio ya es viejo y no importa).
        usdc.mint(PRESTATARIO, 10e6);
        Position memory p = morpho.position(id, PRESTATARIO);
        vm.startPrank(PRESTATARIO);
        morpho.repay(mp, 0, p.borrowShares, PRESTATARIO, "");
        morpho.withdrawCollateral(mp, 10e8, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();

        p = morpho.position(id, PRESTATARIO);
        assertEq(uint256(p.borrowShares), 0);
        assertEq(uint256(p.collateral), 0);
        assertEq(nvda.balanceOf(PRESTATARIO), 10e8);
    }

    /* ESTADOS DEL ORÁCULO */

    function test_oraculoCerradoSoloDejaDevolverYAnadir() public {
        _depositar(50_000e6);
        _abrirPrestamo(10e8, 1_000e6);
        _estadoOraculo(ManualOracle.Status.Closed);

        // Pedir prestado y retirar garantía con deuda: bloqueado.
        vm.startPrank(PRESTATARIO);
        vm.expectRevert(ManualOracle.MarketClosed.selector);
        morpho.borrow(mp, 1e6, 0, PRESTATARIO, PRESTATARIO);
        vm.expectRevert(ManualOracle.MarketClosed.selector);
        morpho.withdrawCollateral(mp, 1, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();

        // Liquidar: bloqueado.
        vm.prank(LIQUIDADOR);
        vm.expectRevert(ManualOracle.MarketClosed.selector);
        morpho.liquidate(mp, PRESTATARIO, 0, 1, "");

        // Devolver y añadir garantía: permitido.
        nvda.mint(PRESTATARIO, 1e8);
        vm.startPrank(PRESTATARIO);
        morpho.repay(mp, 100e6, 0, PRESTATARIO, "");
        morpho.supplyCollateral(mp, 1e8, PRESTATARIO, "");
        vm.stopPrank();

        // Los prestamistas pueden retirar la liquidez libre.
        vm.prank(PRESTAMISTA);
        morpho.withdraw(mp, 1_000e6, 0, PRESTAMISTA, PRESTAMISTA);

        // Sin deuda, la garantía se retira aunque el oráculo siga cerrado.
        usdc.mint(PRESTATARIO, 10e6);
        Position memory p = morpho.position(id, PRESTATARIO);
        vm.startPrank(PRESTATARIO);
        morpho.repay(mp, 0, p.borrowShares, PRESTATARIO, "");
        morpho.withdrawCollateral(mp, 11e8, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();
        assertEq(nvda.balanceOf(PRESTATARIO), 11e8);
    }

    function test_oraculoSospechosoYViejo() public {
        _depositar(50_000e6);
        nvda.mint(PRESTATARIO, 10e8);
        vm.prank(PRESTATARIO);
        morpho.supplyCollateral(mp, 10e8, PRESTATARIO, "");

        _estadoOraculo(ManualOracle.Status.Suspicious);
        vm.prank(PRESTATARIO);
        vm.expectRevert(ManualOracle.PriceSuspicious.selector);
        morpho.borrow(mp, 100e6, 0, PRESTATARIO, PRESTATARIO);

        _estadoOraculo(ManualOracle.Status.OpenFresh);
        vm.warp(oracle.updatedAt() + 2 hours);
        vm.prank(PRESTATARIO);
        vm.expectRevert(abi.encodeWithSelector(ManualOracle.StalePrice.selector, uint256(2 hours), uint256(1 hours)));
        morpho.borrow(mp, 100e6, 0, PRESTATARIO, PRESTATARIO);

        // Con un precio nuevo vuelve a funcionar.
        _precio(PRECIO_INICIAL);
        vm.prank(PRESTATARIO);
        morpho.borrow(mp, 100e6, 0, PRESTATARIO, PRESTATARIO);
        assertEq(usdc.balanceOf(PRESTATARIO), 100e6);
    }

    /* LIQUIDACIÓN */

    function test_noSeLiquidaUnaPosicionSana() public {
        _depositar(50_000e6);
        _abrirPrestamo(10e8, 1_000e6);
        Position memory p = morpho.position(id, PRESTATARIO);

        vm.prank(LIQUIDADOR);
        vm.expectRevert(bytes("position is healthy"));
        morpho.liquidate(mp, PRESTATARIO, 0, p.borrowShares, "");
    }

    function test_liquidacionPagaLaLIF_acciones() public {
        uint256 ratio = _medirLIF(LLTV_ACCIONES);
        assertApproxEqRel(ratio, _lif(LLTV_ACCIONES), 1e14);
        assertApproxEqAbs(_lif(LLTV_ACCIONES) - 1e18, 0.1268e18, 0.0001e18); // 12,68 %
    }

    function test_liquidacionPagaLaLIF_fondos() public {
        uint256 ratio = _medirLIF(LLTV_FONDOS);
        assertApproxEqRel(ratio, _lif(LLTV_FONDOS), 1e14);
        assertApproxEqAbs(_lif(LLTV_FONDOS) - 1e18, 0.0741e18, 0.0001e18); // 7,41 %
    }

    function test_deudaIncobrableSeReparteEntrePrestamistas() public {
        _depositar(50_000e6);
        _abrirPrestamo(10e8, 1_100e6);
        _precio(50e8); // la garantía pasa a valer 500 $

        uint256 suministroAntes = uint256(morpho.market(id).totalSupplyAssets);
        usdc.mint(LIQUIDADOR, 2_000e6);
        vm.prank(LIQUIDADOR);
        (, uint256 devuelto) = morpho.liquidate(mp, PRESTATARIO, 10e8, 0, "");

        Position memory p = morpho.position(id, PRESTATARIO);
        assertEq(uint256(p.collateral), 0);
        assertEq(uint256(p.borrowShares), 0);

        uint256 perdida = suministroAntes - uint256(morpho.market(id).totalSupplyAssets);
        assertApproxEqAbs(perdida, 1_100e6 - devuelto, 2);
        assertGt(perdida, 600e6);
    }

    /* PRÉSTAMO FLASH */

    function test_prestamoFlashSinComision() public {
        _depositar(50_000e6);
        PrestatarioFlash fb = new PrestatarioFlash(morpho);
        uint256 antes = usdc.balanceOf(address(morpho));

        fb.pedir(address(usdc), 10_000e6);

        assertEq(fb.saldoDurante(), 10_000e6);
        assertEq(usdc.balanceOf(address(morpho)), antes);
        assertEq(usdc.balanceOf(address(fb)), 0);
    }

    /* AYUDAS */

    function _aprobarTodo(address quien) internal {
        vm.startPrank(quien);
        usdc.approve(address(morpho), type(uint256).max);
        nvda.approve(address(morpho), type(uint256).max);
        vm.stopPrank();
    }

    function _depositar(uint256 cantidad) internal {
        usdc.mint(PRESTAMISTA, cantidad);
        vm.prank(PRESTAMISTA);
        morpho.supply(mp, cantidad, 0, PRESTAMISTA, "");
    }

    function _abrirPrestamo(uint256 garantia, uint256 prestamo) internal {
        nvda.mint(PRESTATARIO, garantia);
        vm.startPrank(PRESTATARIO);
        morpho.supplyCollateral(mp, garantia, PRESTATARIO, "");
        morpho.borrow(mp, prestamo, 0, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();
    }

    function _estadoOraculo(ManualOracle.Status s) internal {
        vm.prank(OWNER);
        oracle.setStatus(s);
    }

    function _precio(uint256 precioE8) internal {
        vm.prank(OWNER);
        oracle.setPrice(precioE8);
    }

    /// @dev LIF de Morpho: min(1,15; 1 / (1 − 0,3 · (1 − LLTV))).
    function _lif(uint256 lltv) internal pure returns (uint256) {
        uint256 lif = uint256(1e36) / (1e18 - (0.3e18 * (1e18 - lltv)) / 1e18);
        return lif < 1.15e18 ? lif : 1.15e18;
    }

    /// @dev Abre un préstamo al 95 % del máximo, baja el precio un 10 % y liquida toda la deuda.
    /// Devuelve el valor de la garantía incautada dividido entre lo devuelto (en WAD).
    function _medirLIF(uint256 lltv) internal returns (uint256 ratio) {
        MarketParams memory m = mp;
        m.lltv = lltv;
        if (morpho.market(m.id()).lastUpdate == 0) morpho.createMarket(m);

        usdc.mint(PRESTAMISTA, 50_000e6);
        vm.prank(PRESTAMISTA);
        morpho.supply(m, 50_000e6, 0, PRESTAMISTA, "");

        // 10 acciones a 180 $ = 1.800 $ de garantía
        nvda.mint(PRESTATARIO, 10e8);
        uint256 maximo = uint256(1_800e6) * lltv / 1e18;
        vm.startPrank(PRESTATARIO);
        morpho.supplyCollateral(m, 10e8, PRESTATARIO, "");
        morpho.borrow(m, maximo * 95 / 100, 0, PRESTATARIO, PRESTATARIO);
        vm.stopPrank();

        _precio(PRECIO_INICIAL * 90 / 100);

        Position memory p = morpho.position(m.id(), PRESTATARIO);
        usdc.mint(LIQUIDADOR, 5_000e6);
        vm.prank(LIQUIDADOR);
        (uint256 incautado, uint256 devuelto) = morpho.liquidate(m, PRESTATARIO, 0, p.borrowShares, "");

        assertEq(nvda.balanceOf(LIQUIDADOR), incautado);
        uint256 valorIncautado = incautado * oracle.price() / 1e36;
        ratio = valorIncautado * 1e18 / devuelto;
    }
}

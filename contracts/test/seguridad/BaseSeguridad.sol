// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams, Market, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../../src/oraculo/H10XOracle.sol";
import {IFuente} from "../../src/oraculo/IFuente.sol";
import {FuenteManual} from "../../src/oraculo/FuenteManual.sol";
import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../../src/subasta/PreLiquidacionSubasta.sol";
import {TokenArcPrueba} from "../mocks/TokenArcPrueba.sol";

/// @notice Montaje común de las pruebas de seguridad: Morpho sin modificar, H10X Oracle con dos fuentes y subasta,
/// LiquidadorSubasta y PreLiquidacionSubasta sobre el mismo oráculo, con tokens ERC-20 como los de Arc (TokenArcPrueba).
/// Mercado del grupo C: LLTV 50 % (LIF de Morpho 1,15), preLLTV 45 %, bonificación de la pre-liquidación 0 → 5 %.
/// Deuda inicial de 801 tUSDC con 10 tMSTR: LTV 44,5 % a 180 $ (sana); la franja de pre-liquidación empieza por
/// debajo de 178 $ y la liquidación de Morpho por debajo de 160,2 $.
abstract contract BaseSeguridad is Test {
    using MarketParamsLib for MarketParams;
    using SharesMathLib for uint256;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant EXCLUSIVA = 300;
    uint256 internal constant GRACIA = 900;
    uint256 internal constant MAX_EDAD = 900;
    uint256 internal constant LLTV = 0.5e18;
    uint256 internal constant PRE_LLTV = 0.45e18;
    uint256 internal constant DURACION = 300;
    uint256 internal constant CADUCIDAD = 600;
    uint256 internal constant DEUDA = 801e6;
    uint256 internal constant APROB_MAX = type(uint256).max;

    address internal OWNER = makeAddr("owner");
    address internal GUARDIAN = makeAddr("guardian");
    address internal PRESTAMISTA = makeAddr("prestamista");
    address internal PRESTATARIO = makeAddr("prestatario");
    address internal BOT = makeAddr("bot");
    address internal ATACANTE = makeAddr("atacante");

    IMorpho internal morpho;
    TokenArcPrueba internal usdc;
    TokenArcPrueba internal mstr;
    FuenteManual internal f1;
    FuenteManual internal f2;
    LiquidadorSubasta internal liq;
    H10XOracle internal oraculo;
    PreLiquidacionSubasta internal pre;
    MarketParams internal mp;
    Id internal id;

    function _montar() internal {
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

        liq = new LiquidadorSubasta(address(morpho), 0);
        oraculo = new H10XOracle(_config());
        _precio(180);
        oraculo.actualizar();

        mp = MarketParams(address(usdc), address(mstr), address(oraculo), address(0), LLTV);
        id = mp.id();
        morpho.createMarket(mp);
        liq.prepararToken(address(usdc));
        liq.prepararToken(address(mstr));

        pre = new PreLiquidacionSubasta(address(morpho), id, _paramsPre(), DURACION, CADUCIDAD);

        usdc.mint(PRESTAMISTA, 10_000e6);
        vm.startPrank(PRESTAMISTA);
        usdc.approve(address(morpho), 10_000e6);
        morpho.supply(mp, 10_000e6, 0, PRESTAMISTA, "");
        vm.stopPrank();

        mstr.mint(PRESTATARIO, 10e8);
        vm.startPrank(PRESTATARIO);
        mstr.approve(address(morpho), APROB_MAX);
        usdc.approve(address(morpho), APROB_MAX);
        morpho.supplyCollateral(mp, 10e8, PRESTATARIO, "");
        morpho.borrow(mp, DEUDA, 0, PRESTATARIO, PRESTATARIO);
        morpho.setAuthorization(address(pre), true);
        vm.stopPrank();

        _financiar(BOT);
    }

    function _financiar(address quien) internal {
        usdc.mint(quien, 100_000e6);
        vm.startPrank(quien);
        usdc.approve(address(liq), APROB_MAX);
        usdc.approve(address(pre), APROB_MAX);
        usdc.approve(address(morpho), APROB_MAX);
        vm.stopPrank();
    }

    function _config() internal view returns (H10XOracle.Config memory c) {
        c.fuentes = new IFuente[](2);
        c.fuentes[0] = f1;
        c.fuentes[1] = f2;
        c.minFuentes = 2;
        c.maxEdad = MAX_EDAD;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 3600;
        c.ventana = VENTANA;
        c.maxConfirmable = 0.45e18;
        c.multiplicador = 1e18;
        c.decimalesPrestamo = 6;
        c.decimalesGarantia = 8;
        c.guardian = GUARDIAN;
        c.subasta = address(liq);
        c.exclusiva = EXCLUSIVA;
        c.tokenPrestamo = address(usdc);
        c.tokenGarantia = address(mstr);
        c.gracia = GRACIA;
    }

    function _paramsPre() internal view returns (PreLiquidationParams memory) {
        return PreLiquidationParams({
            preLltv: PRE_LLTV,
            preLCF1: 0.1e18,
            preLCF2: 0.5e18,
            preLIF1: 1e18,
            preLIF2: 1.05e18,
            preLiquidationOracle: address(oraculo)
        });
    }

    /* AYUDAS */

    function _precio(uint256 dolares) internal {
        _precio18(dolares * 1e18);
    }

    function _precio18(uint256 p) internal {
        f1.fijar(p);
        f2.fijar(p);
    }

    /// @dev Pone el freno con una caída a `dolares` y devuelve el inicio de la ventana exclusiva.
    function _caida(uint256 dolares) internal returns (uint256 inicioExclusiva) {
        _precio(dolares);
        oraculo.actualizar();
        // Desde el almacenamiento y no desde block.timestamp: con via-IR el compilador puede volver a leer la hora
        // más tarde, ya cambiada por vm.warp.
        inicioExclusiva = oraculo.frenoDesde() + VENTANA;
    }

    /// @dev Avanza el reloj a `t` con las fuentes frescas a `dolares` (como haría el alimentador).
    function _irA(uint256 t, uint256 dolares) internal {
        vm.warp(t);
        _precio(dolares);
    }

    function _deuda(address quien) internal view returns (uint256) {
        Market memory m = morpho.market(id);
        return uint256(morpho.position(id, quien).borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
    }

    function _garantia(address quien) internal view returns (uint256) {
        return morpho.position(id, quien).collateral;
    }

    /// @dev LTV de la posición (18 decimales) con un precio en la escala de Morpho (1e36).
    function _ltv(address quien, uint256 precioMorpho) internal view returns (uint256) {
        uint256 g = _garantia(quien);
        if (g == 0) return type(uint256).max;
        return _deuda(quien) * 1e54 / (g * precioMorpho);
    }

    function _depositado() internal view returns (uint256) {
        return morpho.market(id).totalSupplyAssets;
    }
}

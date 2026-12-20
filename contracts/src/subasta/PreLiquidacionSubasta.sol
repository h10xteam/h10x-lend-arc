// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

// Basada en src/periphery/pre-liquidation/PreLiquidation.sol de Morpho (morpho-org/morpho-blue, commit eea7831,
// licencia MIT, Copyright (c) 2023-2026 Morpho Association; ver contracts/vendor/morpho-blue/LICENSE-MIT). Es la
// misma PreLiquidacionSubasta de la versión de Hedera sin lo propio de HTS. Cambios respecto a la original:
//  1. La bonificación (preLIF) ya no depende del LTV sino del tiempo: sube en línea recta de preLIF1 a preLIF2 en
//     DURACION segundos desde que se abre la subasta de la posición (subasta holandesa: gana el liquidador que acepta
//     menos bonificación, no el más rápido). El límite de cierre (preLCF) sigue dependiendo del LTV.
//  2. abrir(), cerrar() y CADUCIDAD. preLiquidate abre la subasta si no estaba abierta (con la bonificación inicial)
//     y la cierra si la posición queda por debajo del preLLTV.
//  3. Transferencias con la SafeTransferLib del núcleo de Morpho (MIT) en vez de la de Solmate, y la autorización a
//     Morpho con una llamada propia, en el constructor como la original (en Arc los tokens son ERC-20 normales).
//  4. (v0.6) La bonificación del tiempo tiene como tope la de la curva original (de preLIF1 en el preLLTV a preLIF2 en
//     el LLTV): una subasta que siguió abierta mientras la posición se recuperaba no da más que la PreLiquidation
//     original de Morpho a ese LTV.
// La lógica de la pre-liquidación (franja, límite de cierre, redondeos, callbacks y evento PreLiquidate) no cambia.

import {Id, MarketParams, IMorpho, Position, Market} from "morpho-blue/interfaces/IMorpho.sol";
import {IMorphoRepayCallback} from "morpho-blue/interfaces/IMorphoCallbacks.sol";
import {IPreLiquidation, PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";
import {IPreLiquidationCallback} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidationCallback.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

import {ORACLE_PRICE_SCALE} from "morpho-blue/libraries/ConstantsLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";
import {SafeTransferLib} from "morpho-blue/libraries/SafeTransferLib.sol";
import {WAD, MathLib} from "morpho-blue/libraries/MathLib.sol";
import {UtilsLib} from "morpho-blue/libraries/UtilsLib.sol";
import {IERC20} from "morpho-blue/interfaces/IERC20.sol";
import {EventsLib} from "morpho-blue/periphery/pre-liquidation/libraries/EventsLib.sol";
import {ErrorsLib} from "morpho-blue/periphery/pre-liquidation/libraries/ErrorsLib.sol";

/// @title PreLiquidacionSubasta
/// @author Morpho Labs (original); H10X team (subasta por tiempo)
/// @notice Pre-liquidación de Morpho con la bonificación en subasta holandesa. Cuando una posición
/// entra en la franja entre el preLLTV y el LLTV, cualquiera abre su subasta; la bonificación empieza en preLIF1 y
/// sube con el tiempo hasta preLIF2. El primer liquidador al que le compensa se la lleva, así que la bonificación
/// queda en lo mínimo que acepta el mercado en vez de en lo que fija la curva. La curva de la original (según el LTV)
/// es el tope: nunca da más que la PreLiquidation de Morpho.
/// @dev Como la original, el prestatario la activa con Morpho.setAuthorization(este contrato, true).
contract PreLiquidacionSubasta is IPreLiquidation, IMorphoRepayCallback {
    using SharesMathLib for uint256;
    using MathLib for uint256;
    using SafeTransferLib for IERC20;

    /* IMMUTABLE */

    IMorpho public immutable MORPHO;
    Id public immutable ID;

    address internal immutable LOAN_TOKEN;
    address internal immutable COLLATERAL_TOKEN;
    address internal immutable ORACLE;
    address internal immutable IRM;
    uint256 internal immutable LLTV;

    uint256 internal immutable PRE_LLTV;
    uint256 internal immutable PRE_LCF_1;
    uint256 internal immutable PRE_LCF_2;
    uint256 internal immutable PRE_LIF_1;
    uint256 internal immutable PRE_LIF_2;
    address internal immutable PRE_LIQUIDATION_ORACLE;

    /// @notice Segundos que tarda la bonificación en ir de preLIF1 a preLIF2.
    uint256 public immutable DURACION;
    /// @notice Segundos tras los que una subasta abierta caduca: la siguiente vuelve a empezar en preLIF1.
    uint256 public immutable CADUCIDAD;

    /* SUBASTAS */

    /// @notice Hora a la que se abrió la subasta de cada prestatario (0: sin subasta).
    mapping(address => uint256) public inicio;

    event SubastaAbierta(address indexed borrower, uint256 inicio);
    event SubastaCerrada(address indexed borrower);
    event BonusAplicado(address indexed borrower, address indexed liquidator, uint256 preLIF);

    error SubastaInvalida();
    error PosicionEnRiesgo();
    error AutorizacionFallida();

    function marketParams() public view returns (MarketParams memory) {
        return
            MarketParams({
                loanToken: LOAN_TOKEN, collateralToken: COLLATERAL_TOKEN, oracle: ORACLE, irm: IRM, lltv: LLTV
            });
    }

    function preLiquidationParams() external view returns (PreLiquidationParams memory) {
        return PreLiquidationParams({
            preLltv: PRE_LLTV,
            preLCF1: PRE_LCF_1,
            preLCF2: PRE_LCF_2,
            preLIF1: PRE_LIF_1,
            preLIF2: PRE_LIF_2,
            preLiquidationOracle: PRE_LIQUIDATION_ORACLE
        });
    }

    /* CONSTRUCTOR */

    /// @dev Mismos requisitos que la original (preLltv < LLTV; preLCF1 <= preLCF2; preLCF1 <= 1;
    /// 1 <= preLIF1 <= preLIF2 <= 1 / LLTV), y además 0 < duracion <= caducidad.
    constructor(address morpho, Id id, PreLiquidationParams memory p, uint256 duracion, uint256 caducidad) {
        require(IMorpho(morpho).market(id).lastUpdate != 0, ErrorsLib.NonexistentMarket());
        MarketParams memory _marketParams = IMorpho(morpho).idToMarketParams(id);
        require(p.preLltv < _marketParams.lltv, ErrorsLib.PreLltvTooHigh());
        require(p.preLCF1 <= p.preLCF2, ErrorsLib.PreLCFDecreasing());
        require(p.preLCF1 <= WAD, ErrorsLib.PreLCFTooHigh());
        require(WAD <= p.preLIF1, ErrorsLib.PreLIFTooLow());
        require(p.preLIF1 <= p.preLIF2, ErrorsLib.PreLIFDecreasing());
        require(p.preLIF2 <= WAD.wDivDown(_marketParams.lltv), ErrorsLib.PreLIFTooHigh());
        if (duracion == 0 || caducidad < duracion) revert SubastaInvalida();

        MORPHO = IMorpho(morpho);
        ID = id;

        LOAN_TOKEN = _marketParams.loanToken;
        COLLATERAL_TOKEN = _marketParams.collateralToken;
        ORACLE = _marketParams.oracle;
        IRM = _marketParams.irm;
        LLTV = _marketParams.lltv;

        PRE_LLTV = p.preLltv;
        PRE_LCF_1 = p.preLCF1;
        PRE_LCF_2 = p.preLCF2;
        PRE_LIF_1 = p.preLIF1;
        PRE_LIF_2 = p.preLIF2;
        PRE_LIQUIDATION_ORACLE = p.preLiquidationOracle;

        DURACION = duracion;
        CADUCIDAD = caducidad;

        // Como la original: Morpho cobra a este contrato el préstamo que devuelve el liquidador. Este contrato no
        // guarda tokens entre transacciones, así que la autorización máxima solo cubre lo que pasa por él dentro de
        // un preLiquidate.
        address loanToken = _marketParams.loanToken;
        require(loanToken.code.length > 0, AutorizacionFallida());
        (bool ok, bytes memory result) =
            loanToken.call(abi.encodeWithSignature("approve(address,uint256)", morpho, type(uint256).max));
        require(ok && (result.length == 0 || abi.decode(result, (bool))), AutorizacionFallida());
    }

    /* SUBASTA */

    /// @notice Bonificación (preLIF) que se aplicaría ahora a `borrower`, desde cuándo y si su subasta está abierta.
    /// Sin subasta abierta, la de un preLiquidate ahora: preLIF1. Con el tope de la curva según el LTV si el oráculo
    /// da precio y la posición está en la franja (sin interés pendiente: puede quedarse un poco corta).
    function bonusActual(address borrower) external view returns (uint256 preLIF, uint256 desde, bool abierta) {
        desde = inicio[borrower];
        abierta = desde != 0 && block.timestamp <= desde + CADUCIDAD;
        preLIF = abierta ? _preLIF(desde) : PRE_LIF_1;
        try IOracle(PRE_LIQUIDATION_ORACLE).price() returns (uint256 precio) {
            (uint256 borrowed, uint256 collateralQuoted,) = _deudaA(borrower, precio);
            if (borrowed > collateralQuoted.wMulDown(PRE_LLTV) && borrowed <= collateralQuoted.wMulDown(LLTV)) {
                preLIF = UtilsLib.min(preLIF, _preLIFCurva(_cociente(borrowed, collateralQuoted)));
            }
        } catch {}
    }

    /// @notice Abre la subasta de una posición que está en la franja (preLLTV < LTV <= LLTV). Cualquiera.
    /// @dev Si ya está abierta y no ha caducado, no hace nada.
    function abrir(address borrower) external {
        MORPHO.accrueInterest(marketParams());
        (uint256 borrowed, uint256 collateralQuoted,) = _deuda(borrower);
        require(borrowed <= collateralQuoted.wMulDown(LLTV), ErrorsLib.LiquidatablePosition());
        require(borrowed > collateralQuoted.wMulDown(PRE_LLTV), ErrorsLib.NotPreLiquidatablePosition());
        _abrirSiHaceFalta(borrower);
    }

    /// @notice Cierra la subasta de una posición que ya no está en riesgo (LTV <= preLLTV), o que ha caducado.
    /// Cualquiera: así una subasta vieja no deja la bonificación alta para la próxima caída.
    function cerrar(address borrower) external {
        uint256 desde = inicio[borrower];
        if (desde == 0) return;
        if (block.timestamp <= desde + CADUCIDAD) {
            MORPHO.accrueInterest(marketParams());
            (uint256 borrowed, uint256 collateralQuoted,) = _deuda(borrower);
            if (borrowed > collateralQuoted.wMulDown(PRE_LLTV)) revert PosicionEnRiesgo();
        }
        delete inicio[borrower];
        emit SubastaCerrada(borrower);
    }

    /* PRE-LIQUIDATION */

    /// @notice Pre-liquida `borrower` con la bonificación de este momento de su subasta (la abre si hace falta).
    /// @dev Como la original: exactamente uno de `seizedAssets` y `repaidShares` es cero; el límite de cierre sube
    /// con el LTV de preLCF1 a preLCF2; revierte si la posición ya es liquidable en Morpho.
    function preLiquidate(address borrower, uint256 seizedAssets, uint256 repaidShares, bytes calldata data)
        external
        returns (uint256, uint256)
    {
        require(UtilsLib.exactlyOneZero(seizedAssets, repaidShares), ErrorsLib.InconsistentInput());

        MORPHO.accrueInterest(marketParams());

        Market memory market = MORPHO.market(ID);
        Position memory position = MORPHO.position(ID, borrower);

        uint256 collateralPrice = IOracle(PRE_LIQUIDATION_ORACLE).price();
        uint256 collateralQuoted = uint256(position.collateral).mulDivDown(collateralPrice, ORACLE_PRICE_SCALE);
        uint256 borrowed = uint256(position.borrowShares).toAssetsUp(market.totalBorrowAssets, market.totalBorrowShares);

        require(borrowed <= collateralQuoted.wMulDown(LLTV), ErrorsLib.LiquidatablePosition());
        require(borrowed > collateralQuoted.wMulDown(PRE_LLTV), ErrorsLib.NotPreLiquidatablePosition());

        // Límite de cierre y tope de la bonificación según el LTV, como en la original.
        uint256 quotient = _cociente(borrowed, collateralQuoted);
        uint256 preLIF = UtilsLib.min(_preLIF(_abrirSiHaceFalta(borrower)), _preLIFCurva(quotient));

        if (seizedAssets > 0) {
            uint256 seizedAssetsQuoted = seizedAssets.mulDivUp(collateralPrice, ORACLE_PRICE_SCALE);
            repaidShares =
                seizedAssetsQuoted.wDivUp(preLIF).toSharesUp(market.totalBorrowAssets, market.totalBorrowShares);
        } else {
            seizedAssets = repaidShares.toAssetsDown(market.totalBorrowAssets, market.totalBorrowShares)
                .wMulDown(preLIF)
                .mulDivDown(ORACLE_PRICE_SCALE, collateralPrice);
        }

        uint256 preLCF = quotient.wMulDown(PRE_LCF_2 - PRE_LCF_1) + PRE_LCF_1;
        uint256 repayableShares = uint256(position.borrowShares).wMulDown(preLCF);
        require(repaidShares <= repayableShares, ErrorsLib.PreLiquidationTooLarge(repaidShares, repayableShares));

        bytes memory callbackData = abi.encode(seizedAssets, borrower, msg.sender, data);
        (uint256 repaidAssets,) = MORPHO.repay(marketParams(), 0, repaidShares, borrower, callbackData);

        emit EventsLib.PreLiquidate(ID, msg.sender, borrower, repaidAssets, repaidShares, seizedAssets);
        emit BonusAplicado(borrower, msg.sender, preLIF);

        // Si la posición queda por debajo del preLLTV, su subasta se cierra: la próxima empezará de nuevo abajo.
        (uint256 borrowedAfter, uint256 quotedAfter,) = _deudaA(borrower, collateralPrice);
        if (borrowedAfter <= quotedAfter.wMulDown(PRE_LLTV)) {
            delete inicio[borrower];
            emit SubastaCerrada(borrower);
        }

        return (seizedAssets, repaidAssets);
    }

    /// @notice Callback de Morpho dentro de repay: entrega la garantía y cobra el préstamo al liquidador.
    function onMorphoRepay(uint256 repaidAssets, bytes calldata callbackData) external {
        require(msg.sender == address(MORPHO), ErrorsLib.NotMorpho());
        (uint256 seizedAssets, address borrower, address liquidator, bytes memory data) =
            abi.decode(callbackData, (uint256, address, address, bytes));

        MORPHO.withdrawCollateral(marketParams(), seizedAssets, borrower, liquidator);

        if (data.length > 0) {
            IPreLiquidationCallback(liquidator).onPreLiquidate(repaidAssets, data);
        }

        IERC20(LOAN_TOKEN).safeTransferFrom(liquidator, address(this), repaidAssets);
    }

    /* INTERNAS */

    function _abrirSiHaceFalta(address borrower) internal returns (uint256 desde) {
        desde = inicio[borrower];
        if (desde == 0 || block.timestamp > desde + CADUCIDAD) {
            desde = block.timestamp;
            inicio[borrower] = desde;
            emit SubastaAbierta(borrower, desde);
        }
    }

    function _preLIF(uint256 desde) internal view returns (uint256) {
        uint256 t = block.timestamp - desde;
        if (t >= DURACION) return PRE_LIF_2;
        return PRE_LIF_1 + (PRE_LIF_2 - PRE_LIF_1) * t / DURACION;
    }

    /// @dev Posición en la franja (0 en el preLLTV, 1 en el LLTV), como la calcula la original.
    function _cociente(uint256 borrowed, uint256 collateralQuoted) internal view returns (uint256) {
        uint256 ltv = borrowed.wDivUp(collateralQuoted);
        return (ltv - PRE_LLTV).wDivDown(LLTV - PRE_LLTV);
    }

    /// @dev preLIF de la PreLiquidation original para esa posición en la franja.
    function _preLIFCurva(uint256 quotient) internal view returns (uint256) {
        return quotient.wMulDown(PRE_LIF_2 - PRE_LIF_1) + PRE_LIF_1;
    }

    /// @dev Deuda (redondeada hacia arriba) y garantía valorada con el oráculo de pre-liquidación.
    function _deuda(address borrower) internal view returns (uint256, uint256, uint256) {
        return _deudaA(borrower, IOracle(PRE_LIQUIDATION_ORACLE).price());
    }

    function _deudaA(address borrower, uint256 collateralPrice)
        internal
        view
        returns (uint256 borrowed, uint256 collateralQuoted, uint256 price)
    {
        Market memory market = MORPHO.market(ID);
        Position memory position = MORPHO.position(ID, borrower);
        collateralQuoted = uint256(position.collateral).mulDivDown(collateralPrice, ORACLE_PRICE_SCALE);
        borrowed = uint256(position.borrowShares).toAssetsUp(market.totalBorrowAssets, market.totalBorrowShares);
        price = collateralPrice;
    }
}

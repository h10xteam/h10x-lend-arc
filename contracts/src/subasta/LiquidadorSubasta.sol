// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Id, IMorpho, Market, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {IMorphoLiquidateCallback} from "morpho-blue/interfaces/IMorphoCallbacks.sol";
import {IERC20} from "morpho-blue/interfaces/IERC20.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {MathLib, WAD} from "morpho-blue/libraries/MathLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";
import {UtilsLib} from "morpho-blue/libraries/UtilsLib.sol";
import {SafeTransferLib} from "morpho-blue/libraries/SafeTransferLib.sol";
import {
    LIQUIDATION_CURSOR,
    MAX_LIQUIDATION_INCENTIVE_FACTOR,
    ORACLE_PRICE_SCALE
} from "morpho-blue/libraries/ConstantsLib.sol";

import {IOraculoSubasta} from "../oraculo/IOraculoSubasta.sol";

/// @title LiquidadorSubasta
/// @author H10X team
/// @notice Subasta holandesa de las liquidaciones que deja una caída brusca, sobre Morpho Blue sin modificar.
/// Cuando H10XOracle frena un movimiento grande, al acabar la ventana del freno abre una ventana exclusiva en la que
/// solo este contrato puede usar el precio nuevo. Durante esa ventana:
/// - la bonificación del liquidador empieza en BONUS_INICIAL y sube en línea recta hasta la de Morpho (LIF − 1) al
///   final de la ventana: gana el liquidador que acepta la bonificación más baja, no el más rápido;
/// - este contrato liquida en Morpho (que entrega la garantía con su LIF completa), da al liquidador la parte que
///   corresponde a su bonificación y devuelve el resto al prestatario como garantía en el mismo mercado;
/// - si la liquidación se lleva toda la garantía (deuda incobrable), no hay devolución: el liquidador recibe lo
///   mismo que con Morpho directamente, porque el prestatario ya no tiene deuda que proteger. Solo se permite cuando
///   la deuda incobrable es inevitable (v0.6): si con la bonificación de la subasta la garantía alcanza para la deuda,
///   revierte y el liquidador tiene que pedir menos (si no, podría elegir la deuda incobrable para saltarse la subasta).
/// Acabada la ventana, el precio vale para todos y se liquida en Morpho como siempre.
/// @dev Sin dueño y sin parámetros que cambiar. Cualquiera puede preparar los tokens (la autorización a Morpho) y
/// cualquiera puede liquidar. El liquidador paga el préstamo devuelto: autoriza antes a este contrato en el token del
/// préstamo (en Arc, el USDC de la red por su interfaz ERC-20, de 6 decimales). Si no tiene capital, puede envolver la
/// llamada en un préstamo flash de Morpho.
/// Versión para Arc: igual que la de Hedera salvo que los tokens son ERC-20 normales (sin asociación ni cantidades
/// int64). La seguridad de la puerta del oráculo pasa a depender de que el token de garantía no ejecute código de
/// terceros al transferirse: ver docs/ARC.md («La puerta y los tokens»).
contract LiquidadorSubasta is IMorphoLiquidateCallback {
    using MarketParamsLib for MarketParams;
    using MathLib for uint256;
    using SharesMathLib for uint256;
    using SafeTransferLib for IERC20;

    /// @dev Hueco transitorio (EIP-1153) con quien paga la liquidación en curso; 0 fuera de una liquidación.
    uint256 internal constant PAGADOR = 0;

    /* INMUTABLES */

    IMorpho public immutable MORPHO;
    /// @notice Bonificación del liquidador al abrir la ventana exclusiva, con 18 decimales (0,005e18 = 0,5 %).
    uint256 public immutable BONUS_INICIAL;

    /// @notice Tokens en los que Morpho ya tiene la autorización de este contrato.
    mapping(address => bool) public preparado;

    event TokenPreparado(address indexed token);
    event Subastada(
        Id indexed id,
        address indexed prestatario,
        address indexed liquidador,
        uint256 bonus,
        uint256 incautado,
        uint256 pagado,
        uint256 paraLiquidador,
        uint256 devuelto
    );

    error ConfigInvalida();
    error MercadoNoValido();
    error TokenSinPreparar(address token);
    error AutorizacionFallida(address token);
    error FueraDeVentana(uint256 inicio, uint256 fin);
    error LiquidacionEnCurso();
    error SinLiquidacionEnCurso();
    error SoloMorpho();
    error DeudaIncobrableEvitable();

    constructor(address morpho, uint256 bonusInicial) {
        if (morpho == address(0) || bonusInicial >= MAX_LIQUIDATION_INCENTIVE_FACTOR - WAD) revert ConfigInvalida();
        MORPHO = IMorpho(morpho);
        BONUS_INICIAL = bonusInicial;
    }

    /* PREPARAR (CUALQUIERA) */

    /// @notice Autoriza a Morpho a cobrar a este contrato en `token`. Hace falta una vez por token (el del préstamo y
    /// el de la garantía de cada mercado). Si ya está hecho, no hace nada.
    /// @dev Este contrato no guarda tokens entre transacciones (invariante 4), así que la autorización máxima solo
    /// cubre lo que entra y sale dentro de una liquidación.
    function prepararToken(address token) external {
        if (preparado[token]) return;
        if (token.code.length == 0) revert AutorizacionFallida(token);
        (bool ok, bytes memory r) =
            token.call(abi.encodeWithSignature("approve(address,uint256)", address(MORPHO), type(uint256).max));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert AutorizacionFallida(token);
        preparado[token] = true;
        emit TokenPreparado(token);
    }

    /* VISTAS */

    /// @notice Bonificación que se aplicaría ahora en el mercado, la máxima (la de Morpho) y la ventana exclusiva.
    /// Fuera de la ventana, bonus = 0.
    function bonusActual(MarketParams memory mp)
        public
        view
        returns (uint256 bonus, uint256 bonusMaximo, uint256 inicio, uint256 fin)
    {
        bonusMaximo = _lif(mp.lltv) - WAD;
        (inicio, fin) = IOraculoSubasta(mp.oracle).ventanaExclusiva();
        if (inicio == 0 || block.timestamp < inicio || block.timestamp >= fin) return (0, bonusMaximo, inicio, fin);
        uint256 b0 = UtilsLib.min(BONUS_INICIAL, bonusMaximo);
        bonus = b0 + (bonusMaximo - b0) * (block.timestamp - inicio) / (fin - inicio);
    }

    /* LIQUIDAR (CUALQUIERA, DENTRO DE LA VENTANA EXCLUSIVA) */

    /// @notice Liquida `prestatario` en el mercado `mp` con la bonificación de este momento.
    /// @param incautar Garantía que incauta Morpho (o 0 y usar `sharesADevolver`).
    /// @param sharesADevolver Participaciones de deuda que se devuelven (o 0 y usar `incautar`).
    /// @param receptor Quien recibe la parte del liquidador.
    /// @return paraLiquidador Garantía para el liquidador.
    /// @return pagado Préstamo que paga el liquidador (lo que Morpho cobra).
    /// @return devuelto Garantía que vuelve al prestatario, depositada en el mismo mercado a su nombre.
    function liquidar(
        MarketParams calldata mp,
        address prestatario,
        uint256 incautar,
        uint256 sharesADevolver,
        address receptor
    ) external returns (uint256 paraLiquidador, uint256 pagado, uint256 devuelto) {
        if (_pagador() != address(0)) revert LiquidacionEnCurso();
        IOraculoSubasta oraculo = IOraculoSubasta(mp.oracle);
        // Solo los mercados del par del oráculo: los dos tokens que se revisaron al crearlo, cuya transferencia no
        // llama a código de terceros mientras la puerta está abierta (la garantía llega a este contrato dentro de la
        // liquidación). En Arc todos los tokens son contratos: ver docs/ARC.md («La puerta y los tokens»).
        if (oraculo.SUBASTA() != address(this) || oraculo.PRESTAMO() != mp.loanToken || oraculo.GARANTIA() != mp.collateralToken) {
            revert MercadoNoValido();
        }
        if (!preparado[mp.loanToken]) revert TokenSinPreparar(mp.loanToken);
        if (!preparado[mp.collateralToken]) revert TokenSinPreparar(mp.collateralToken);

        (uint256 bonus, uint256 bonusMaximo, uint256 inicio, uint256 fin) = bonusActual(mp);
        if (inicio == 0 || block.timestamp < inicio || block.timestamp >= fin) revert FueraDeVentana(inicio, fin);

        // La posición antes de liquidar, con el interés al día (Morpho no vuelve a sumar nada en esta transacción).
        Id id = mp.id();
        MORPHO.accrueInterest(mp);
        Market memory mercado = MORPHO.market(id);
        Position memory antes = MORPHO.position(id, prestatario);

        _fijarPagador(msg.sender);
        // La cierra onMorphoLiquidate, antes de que el liquidador recupere el control. Morpho ya habrá enviado la
        // garantía a este contrato: es seguro porque el token de garantía es un ERC-20 sin ganchos (no llama a nadie
        // al transferirse). Un token con ganchos no puede ser garantía de un mercado con subasta.
        oraculo.abrirPuerta();
        uint256 precio = IOracle(mp.oracle).price(); // el mismo que usará Morpho
        uint256 incautado;
        (incautado, pagado) =
            MORPHO.liquidate(mp, prestatario, incautar, sharesADevolver, abi.encode(address(oraculo), mp.loanToken));
        _fijarPagador(address(0));

        if (MORPHO.position(id, prestatario).collateral == 0) {
            // Toda la garantía: hay deuda incobrable y el prestatario ya no tiene deuda. Como Morpho, pero solo si la
            // deuda incobrable es inevitable: si la garantía, valorada con la bonificación de la subasta, alcanza para
            // la deuda, el liquidador tiene que dejar garantía (pedir menos) y la subasta hace su reparto.
            uint256 deuda = uint256(antes.borrowShares).toAssetsUp(mercado.totalBorrowAssets, mercado.totalBorrowShares);
            uint256 valor = uint256(antes.collateral).mulDivDown(precio, ORACLE_PRICE_SCALE);
            if (valor.wDivDown(WAD + bonus) >= deuda) revert DeudaIncobrableEvitable();
            paraLiquidador = incautado;
        } else {
            paraLiquidador = incautado.mulDivDown(WAD + bonus, WAD + bonusMaximo);
            devuelto = incautado - paraLiquidador;
        }

        IERC20(mp.collateralToken).safeTransfer(receptor, paraLiquidador);
        if (devuelto > 0) MORPHO.supplyCollateral(mp, devuelto, prestatario, "");

        emit Subastada(id, prestatario, msg.sender, bonus, incautado, pagado, paraLiquidador, devuelto);
    }

    /// @notice Callback de Morpho dentro de liquidate: cierra la puerta y cobra el préstamo al liquidador.
    function onMorphoLiquidate(uint256 pagado, bytes calldata datos) external {
        if (msg.sender != address(MORPHO)) revert SoloMorpho();
        address pagador = _pagador();
        if (pagador == address(0)) revert SinLiquidacionEnCurso();
        (address oraculo, address prestamo) = abi.decode(datos, (address, address));
        IOraculoSubasta(oraculo).cerrarPuerta();
        IERC20(prestamo).safeTransferFrom(pagador, address(this), pagado);
        // Morpho cobra `pagado` a este contrato con la autorización de prepararToken.
    }

    /* INTERNAS */

    /// @dev LIF de Morpho para un LLTV: min(1,15; 1 / (1 − 0,3 · (1 − LLTV))), con el mismo redondeo.
    function _lif(uint256 lltv) internal pure returns (uint256) {
        return UtilsLib.min(MAX_LIQUIDATION_INCENTIVE_FACTOR, WAD.wDivDown(WAD - LIQUIDATION_CURSOR.wMulDown(WAD - lltv)));
    }

    function _pagador() internal view returns (address p) {
        assembly ("memory-safe") {
            p := tload(PAGADOR)
        }
    }

    function _fijarPagador(address p) internal {
        assembly ("memory-safe") {
            tstore(PAGADOR, p)
        }
    }
}

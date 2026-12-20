// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Id, IMorpho, Market, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {IERC20} from "morpho-blue/interfaces/IERC20.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {MathLib, WAD} from "morpho-blue/libraries/MathLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";
import {SafeTransferLib} from "morpho-blue/libraries/SafeTransferLib.sol";
import {ORACLE_PRICE_SCALE} from "morpho-blue/libraries/ConstantsLib.sol";
import {MorphoBalancesLib} from "morpho-blue/libraries/periphery/MorphoBalancesLib.sol";

/// @title EscudoH10X
/// @author H10X team
/// @notice v0.4. Protección automática de préstamos de Morpho. El prestatario deja aquí, por mercado, un presupuesto en
/// el token del préstamo (USDC o EURC), un umbral y un objetivo de factor de salud. Si su factor de salud baja del
/// umbral, cualquiera puede llamar a proteger(): el contrato devuelve deuda en Morpho en nombre del prestatario, con ese
/// presupuesto, hasta dejar el factor de salud en el objetivo (o hasta donde llegue el presupuesto). Quien llama, en la
/// práctica el agente protector de H10X, cobra del presupuesto una comisión de COMISION_BPS sobre lo devuelto, que
/// paga su gas.
/// Garantías para el prestatario: el presupuesto solo puede salir de aquí para devolver su propia deuda (más la
/// comisión) o de vuelta a él con retirar(), cuando quiera; nadie más puede tocarlo. El contrato no tiene dueño ni
/// nada que se pueda cambiar, y no necesita ninguna autorización en Morpho: devolver deuda en nombre de otro es
/// abierto en Morpho y solo puede mejorar su posición.
/// @dev Factor de salud = garantía × precio × LLTV / deuda, como en Morpho (con 18 decimales). proteger() acumula el
/// interés antes de medirlo. Si el oráculo no da precio (mercado cerrado o frenado), proteger() revierte: entonces
/// tampoco se puede liquidar.
contract EscudoH10X {
    using MarketParamsLib for MarketParams;
    using MathLib for uint256;
    using SharesMathLib for uint256;
    using SafeTransferLib for IERC20;
    using MorphoBalancesLib for IMorpho;

    error DireccionCero();
    error ParametrosInvalidos();
    error SinMercado();
    error SinPresupuesto();
    error SinDeuda();
    error Sano(uint256 factorSalud);
    error AprobacionFallida();
    error Reentrada();

    event Configurado(address indexed usuario, Id indexed id, uint256 umbral, uint256 objetivo);
    event Depositado(address indexed usuario, Id indexed id, uint256 importe, uint256 presupuesto);
    event Retirado(address indexed usuario, Id indexed id, uint256 importe, uint256 presupuesto);
    event Protegido(
        address indexed usuario,
        Id indexed id,
        address indexed agente,
        uint256 devuelto,
        uint256 comision,
        uint256 factorAntes,
        uint256 factorDespues
    );

    /// @notice Comisión para quien llama a proteger(): 0,2 % de lo devuelto.
    uint256 public constant COMISION_BPS = 20;
    uint256 internal constant BPS = 10_000;
    /// @notice El umbral más bajo que se acepta (por debajo de 1,0 ya se puede liquidar).
    uint256 public constant MIN_UMBRAL = 1.02e18;
    uint256 public constant MAX_OBJETIVO = 5e18;

    struct Proteccion {
        uint128 presupuesto;
        uint64 umbral;
        uint64 objetivo;
    }

    IMorpho public immutable MORPHO;

    mapping(address usuario => mapping(Id id => Proteccion)) public protecciones;
    mapping(address token => bool) public aprobado;
    uint256 private _bloqueo = 1;

    modifier sinReentrada() {
        if (_bloqueo != 1) revert Reentrada();
        _bloqueo = 2;
        _;
        _bloqueo = 1;
    }

    constructor(address morpho) {
        if (morpho == address(0)) revert DireccionCero();
        MORPHO = IMorpho(morpho);
    }

    /* DEL PRESTATARIO */

    /// @notice Fija el umbral (1,02 o más) y el objetivo (mayor que el umbral, 5 como mucho) de un mercado.
    function configurar(MarketParams calldata mp, uint256 umbral, uint256 objetivo) public {
        if (umbral < MIN_UMBRAL || objetivo <= umbral || objetivo > MAX_OBJETIVO) revert ParametrosInvalidos();
        Id id = mp.id();
        if (MORPHO.market(id).lastUpdate == 0) revert SinMercado();
        Proteccion storage p = protecciones[msg.sender][id];
        p.umbral = uint64(umbral);
        p.objetivo = uint64(objetivo);
        emit Configurado(msg.sender, id, umbral, objetivo);
    }

    /// @notice Añade presupuesto (en el token del préstamo del mercado) y fija umbral y objetivo.
    function depositar(MarketParams calldata mp, uint256 importe, uint256 umbral, uint256 objetivo) external sinReentrada {
        if (importe == 0) revert ParametrosInvalidos();
        configurar(mp, umbral, objetivo);
        Id id = mp.id();
        Proteccion storage p = protecciones[msg.sender][id];
        uint256 nuevo = uint256(p.presupuesto) + importe;
        if (nuevo > type(uint128).max) revert ParametrosInvalidos();
        p.presupuesto = uint128(nuevo);
        IERC20(mp.loanToken).safeTransferFrom(msg.sender, address(this), importe);
        emit Depositado(msg.sender, id, importe, nuevo);
    }

    /// @notice Saca presupuesto (type(uint256).max: todo). Siempre se puede.
    function retirar(MarketParams calldata mp, uint256 importe) external sinReentrada {
        Id id = mp.id();
        Proteccion storage p = protecciones[msg.sender][id];
        uint256 presupuesto = p.presupuesto;
        if (importe == type(uint256).max) importe = presupuesto;
        if (importe == 0 || importe > presupuesto) revert SinPresupuesto();
        p.presupuesto = uint128(presupuesto - importe);
        IERC20(mp.loanToken).safeTransfer(msg.sender, importe);
        emit Retirado(msg.sender, id, importe, presupuesto - importe);
    }

    /* DE CUALQUIERA (EL AGENTE) */

    /// @notice Devuelve deuda de `usuario` en el mercado `mp` con su presupuesto si su factor de salud está por debajo
    /// de su umbral. Devuelve lo justo para dejarlo en su objetivo (o todo el presupuesto si no llega) y paga a quien
    /// llama la comisión.
    function proteger(address usuario, MarketParams calldata mp)
        external
        sinReentrada
        returns (uint256 devuelto, uint256 comision)
    {
        Id id = mp.id();
        Proteccion storage p = protecciones[usuario][id];
        uint256 presupuesto = p.presupuesto;
        if (presupuesto == 0) revert SinPresupuesto();

        MORPHO.accrueInterest(mp);
        Position memory pos = MORPHO.position(id, usuario);
        if (pos.borrowShares == 0) revert SinDeuda();
        Market memory m = MORPHO.market(id);
        uint256 deuda = uint256(pos.borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
        uint256 maxPrestamo =
            uint256(pos.collateral).mulDivDown(IOracle(mp.oracle).price(), ORACLE_PRICE_SCALE).wMulDown(mp.lltv);
        uint256 antes = maxPrestamo.wDivDown(deuda);
        if (antes >= p.umbral) revert Sano(antes);

        // Lo que deja la deuda en maxPrestamo / objetivo, limitado a lo que paga el presupuesto con su comisión.
        uint256 aDevolver = deuda - maxPrestamo.wDivDown(p.objetivo);
        uint256 alcanza = presupuesto * BPS / (BPS + COMISION_BPS);
        if (aDevolver > alcanza) aDevolver = alcanza;
        if (aDevolver == 0) revert SinPresupuesto();

        _aprobar(mp.loanToken);
        if (aDevolver >= deuda) {
            // Toda la deuda: por participaciones, para no dejar restos.
            (devuelto,) = MORPHO.repay(mp, 0, pos.borrowShares, usuario, "");
        } else {
            (devuelto,) = MORPHO.repay(mp, aDevolver, 0, usuario, "");
        }
        comision = devuelto * COMISION_BPS / BPS;
        // devuelto <= alcanza, así que devuelto + comision <= presupuesto.
        p.presupuesto = uint128(presupuesto - devuelto - comision);
        if (comision > 0) IERC20(mp.loanToken).safeTransfer(msg.sender, comision);

        uint256 resto = deuda > devuelto ? deuda - devuelto : 0;
        uint256 despues = resto == 0 ? type(uint256).max : maxPrestamo.wDivDown(resto);
        emit Protegido(usuario, id, msg.sender, devuelto, comision, antes, despues);
    }

    /* VISTAS (PARA EL AGENTE Y LA WEB) */

    /// @notice Protección y factor de salud de `usuario` en `mp`, con el interés acumulado hasta ahora. factor es
    /// type(uint256).max sin deuda; conPrecio es false si el oráculo no da precio (entonces factor es 0 y activable,
    /// false). activable dice si proteger() actuaría ahora.
    function estado(address usuario, MarketParams calldata mp)
        external
        view
        returns (
            uint256 presupuesto,
            uint256 umbral,
            uint256 objetivo,
            uint256 deuda,
            uint256 factor,
            bool conPrecio,
            bool activable
        )
    {
        Proteccion memory p = protecciones[usuario][mp.id()];
        (presupuesto, umbral, objetivo) = (p.presupuesto, p.umbral, p.objetivo);
        deuda = MORPHO.expectedBorrowAssets(mp, usuario);
        if (deuda == 0) return (presupuesto, umbral, objetivo, 0, type(uint256).max, true, false);
        try IOracle(mp.oracle).price() returns (uint256 precio) {
            uint256 garantia = MORPHO.position(mp.id(), usuario).collateral;
            factor = garantia.mulDivDown(precio, ORACLE_PRICE_SCALE).wMulDown(mp.lltv).wDivDown(deuda);
            conPrecio = true;
            activable = presupuesto > 0 && factor < umbral;
        } catch {}
    }

    function _aprobar(address token) internal {
        if (aprobado[token]) return;
        if (token.code.length == 0) revert AprobacionFallida();
        (bool ok, bytes memory r) =
            token.call(abi.encodeWithSignature("approve(address,uint256)", address(MORPHO), type(uint256).max));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert AprobacionFallida();
        aprobado[token] = true;
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IERC20} from "morpho-blue/interfaces/IERC20.sol";
import {SafeTransferLib} from "morpho-blue/libraries/SafeTransferLib.sol";

/// @title GrifoPorToken
/// @author H10X team
/// @notice SOLO TESTNET. Reparte tokens de prueba sin valor: cada cuenta elige qué tokens quiere y puede pedir cada
/// uno una vez cada ESPERA segundos. No tiene dueño ni nada que cambiar: los tokens se le envían con una transferencia
/// normal y, cuando se acaban, pedir() revierte hasta que alguien lo recargue.
/// @dev En Arc los tokens de prueba son ERC-20 normales: no hay que asociarse a nada para recibirlos. Si la
/// transferencia falla, toda la llamada revierte y no se gasta el turno. El USDC de testnet no se reparte aquí: es el
/// de Circle (faucet.circle.com).
contract GrifoPorToken {
    using SafeTransferLib for IERC20;

    uint256 public constant MAX_TOKENS = 64;

    /// @notice Segundos entre dos peticiones del mismo token por la misma cuenta.
    uint256 public immutable ESPERA;

    address[] internal _tokens;
    /// @notice Cantidad por petición de cada token, en unidades mínimas (0: no lo reparte).
    mapping(address => uint256) public cantidad;
    /// @notice Hora de la última petición de cada cuenta para cada token (0 si nunca ha pedido).
    mapping(address => mapping(address => uint256)) public ultimaPeticion;

    event Pedido(address indexed cuenta, address indexed token, uint256 cantidad);

    error ConfigInvalida();
    error TokenDesconocido(address token);
    error EsperaHasta(address token, uint256 fecha);

    constructor(address[] memory tokens_, uint256[] memory cantidades_, uint256 espera) {
        uint256 n = tokens_.length;
        if (n == 0 || n > MAX_TOKENS || n != cantidades_.length || espera == 0) revert ConfigInvalida();
        for (uint256 i; i < n; ++i) {
            address t = tokens_[i];
            // cantidad[t] != 0 descarta tokens repetidos.
            if (t == address(0) || cantidades_[i] == 0 || cantidad[t] != 0) revert ConfigInvalida();
            cantidad[t] = cantidades_[i];
            _tokens.push(t);
        }
        ESPERA = espera;
    }

    /* PEDIR (CUALQUIERA) */

    /// @notice Envía a quien llama la cantidad fija de `token`, si ya le toca.
    function pedir(address token) public {
        uint256 c = cantidad[token];
        if (c == 0) revert TokenDesconocido(token);
        uint256 desde = siguientePeticion(msg.sender, token);
        if (block.timestamp < desde) revert EsperaHasta(token, desde);
        ultimaPeticion[msg.sender][token] = block.timestamp;
        IERC20(token).safeTransfer(msg.sender, c);
        emit Pedido(msg.sender, token, c);
    }

    /// @notice Varios tokens en una transacción. Si alguno no se puede, no se envía ninguno.
    function pedirVarios(address[] calldata tokens) external {
        uint256 n = tokens.length;
        for (uint256 k; k < n; ++k) {
            pedir(tokens[k]);
        }
    }

    /* VISTAS */

    /// @notice Hora a partir de la cual `cuenta` puede volver a pedir `token` (0: ya puede).
    function siguientePeticion(address cuenta, address token) public view returns (uint256) {
        uint256 ultima = ultimaPeticion[cuenta][token];
        return ultima == 0 ? 0 : ultima + ESPERA;
    }

    /// @notice Tokens que reparte y cantidad de cada uno por petición (en unidades mínimas).
    function reparto() external view returns (address[] memory tokens, uint256[] memory cantidades) {
        uint256 n = _tokens.length;
        tokens = _tokens;
        cantidades = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            cantidades[i] = cantidad[_tokens[i]];
        }
    }
}

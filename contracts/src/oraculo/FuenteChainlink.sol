// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IFuente} from "./IFuente.sol";

/// @notice Lo que se usa de un feed de Chainlink (AggregatorV3Interface).
interface IAgregadorChainlink {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @title FuenteChainlink
/// @author H10X team
/// @notice v0.4. Fuente de H10XOracle que lee un feed de Chainlink desplegado en la propia Arc (Data Feeds está en Arc
/// desde 2026). Pasa la respuesta a 18 decimales y devuelve su updatedAt como fecha. Sirve para la moneda de los
/// mercados en EURC (EURC/USD o EUR/USD) y, cuando Chainlink publique en Arc los feeds de acciones tokenizadas, como
/// fuente directa de la acción.
/// Devuelve 0 (el oráculo la ignora) si el feed falla, responde 0 o negativo, no tiene fecha, la tiene en el futuro o
/// es más vieja que MAX_EDAD. Ojo: un feed de acciones de horario NYSE se queda quieto de noche y en fin de semana;
/// eso lo resuelve el oráculo con su MAX_EDAD (sin precio fresco, mercado cerrado), no esta fuente.
/// @dev Sin estado ni dueño. Los decimales se leen una vez al crearla.
contract FuenteChainlink is IFuente {
    error DireccionCero();
    error ParametrosInvalidos();

    IAgregadorChainlink public immutable FEED;
    uint256 public immutable MAX_EDAD;
    uint256 public immutable FACTOR;

    constructor(address feed, uint256 maxEdad) {
        if (feed == address(0)) revert DireccionCero();
        if (maxEdad == 0) revert ParametrosInvalidos();
        uint8 decimales = IAgregadorChainlink(feed).decimals();
        if (decimales > 18) revert ParametrosInvalidos();
        FEED = IAgregadorChainlink(feed);
        MAX_EDAD = maxEdad;
        FACTOR = 10 ** (18 - uint256(decimales));
    }

    function leer() external view returns (uint256 precio18, uint256 fecha) {
        try FEED.latestRoundData() returns (uint80, int256 respuesta, uint256, uint256 actualizado, uint80) {
            if (respuesta <= 0 || actualizado == 0 || actualizado > block.timestamp) return (0, 0);
            if (block.timestamp - actualizado > MAX_EDAD) return (0, 0);
            // Respuesta de un feed de precios: muy por debajo de 2**192 tras escalar.
            if (uint256(respuesta) > type(uint192).max / FACTOR) return (0, 0);
            return (uint256(respuesta) * FACTOR, actualizado);
        } catch {
            return (0, 0);
        }
    }
}

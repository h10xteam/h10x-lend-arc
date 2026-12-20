// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IFuente} from "./IFuente.sol";

/// @notice Precio de Pyth tal como lo devuelve su contrato (misma disposición que PythStructs.Price).
struct PrecioPyth {
    int64 price;
    uint64 conf;
    int32 expo;
    uint256 publishTime;
}

/// @notice La única función de Pyth que se usa. El precio lo actualiza quien quiera con updatePriceFeeds (modelo
/// pull); aquí solo se lee, y H10XOracle descarta los precios viejos.
interface IPythMinimo {
    function getPriceUnsafe(bytes32 id) external view returns (PrecioPyth memory);
}

/// @title FuentePyth
/// @author H10X team
/// @notice Fuente para H10XOracle que lee un precio de Pyth (Core o Pro, el mismo formato) y lo pasa a USD con 18
/// decimales. Devuelve precio 0, y el oráculo la ignora, si el feed no existe, el precio no es positivo o el
/// intervalo de confianza es más ancho que MAX_CONF_BPS.
contract FuentePyth is IFuente {
    error DireccionCero();
    error ConfianzaFueraDeRango();

    IPythMinimo public immutable PYTH;
    bytes32 public immutable ID;
    /// @notice Ancho máximo del intervalo de confianza respecto al precio, en puntos básicos (100 = 1 %).
    uint256 public immutable MAX_CONF_BPS;

    constructor(address pyth, bytes32 id, uint256 maxConfBps) {
        if (pyth == address(0)) revert DireccionCero();
        if (maxConfBps == 0 || maxConfBps > 10_000) revert ConfianzaFueraDeRango();
        PYTH = IPythMinimo(pyth);
        ID = id;
        MAX_CONF_BPS = maxConfBps;
    }

    function leer() external view returns (uint256 precio18, uint256 fecha) {
        try PYTH.getPriceUnsafe(ID) returns (PrecioPyth memory p) {
            if (p.price <= 0 || p.expo < -36 || p.expo > 18) return (0, 0);
            uint256 precio = uint256(uint64(p.price));
            if (uint256(p.conf) * 10_000 > precio * MAX_CONF_BPS) return (0, 0);
            int256 exponente = int256(p.expo) + 18;
            precio18 = exponente >= 0 ? precio * 10 ** uint256(exponente) : precio / 10 ** uint256(-exponente);
            return (precio18, p.publishTime);
        } catch {
            return (0, 0);
        }
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IFuente} from "./IFuente.sol";

/// @title FuenteCruzada
/// @author H10X team
/// @notice v0.4. Fuente de H10XOracle para mercados cuyo préstamo no es el dólar (EURC): divide el precio en USD de
/// una fuente de la acción por el precio en USD de la moneda del préstamo (EUR/USD). Devuelve el precio de la acción en
/// esa moneda con 18 decimales y la fecha de la acción, así que la edad la sigue marcando la acción (como en los
/// mercados en USDC).
/// La moneda cuenta solo si su precio está entre MIN_MONEDA y MAX_MONEDA y tiene como mucho MAX_EDAD_MONEDA segundos
/// (un feed de divisas de Chainlink se actualiza por desviación o una vez al día). Si no, devuelve 0 y el oráculo la
/// ignora, igual que una fuente sin precio.
/// @dev Sin estado ni dueño: las dos fuentes y los límites se fijan al crearla.
contract FuenteCruzada is IFuente {
    error DireccionCero();
    error LimitesInvalidos();

    /// @notice Lo que admite el oráculo de adelanto en una fecha (H10XOracle.MAX_ADELANTO).
    uint256 public constant MAX_ADELANTO = 60;

    IFuente public immutable ACCION;
    IFuente public immutable MONEDA;
    uint256 public immutable MAX_EDAD_MONEDA;
    uint256 public immutable MIN_MONEDA;
    uint256 public immutable MAX_MONEDA;

    constructor(address accion, address moneda, uint256 maxEdadMoneda, uint256 minMoneda, uint256 maxMoneda) {
        if (accion == address(0) || moneda == address(0)) revert DireccionCero();
        if (accion == moneda || maxEdadMoneda == 0 || minMoneda == 0 || maxMoneda <= minMoneda) revert LimitesInvalidos();
        ACCION = IFuente(accion);
        MONEDA = IFuente(moneda);
        MAX_EDAD_MONEDA = maxEdadMoneda;
        MIN_MONEDA = minMoneda;
        MAX_MONEDA = maxMoneda;
    }

    function leer() external view returns (uint256 precio18, uint256 fecha) {
        (uint256 accion, uint256 fechaAccion) = ACCION.leer();
        if (accion == 0) return (0, 0);
        (uint256 moneda, uint256 fechaMoneda) = MONEDA.leer();
        if (moneda < MIN_MONEDA || moneda > MAX_MONEDA) return (0, 0);
        if (fechaMoneda == 0 || fechaMoneda > block.timestamp + MAX_ADELANTO) return (0, 0);
        if (block.timestamp > fechaMoneda && block.timestamp - fechaMoneda > MAX_EDAD_MONEDA) return (0, 0);
        // accion < 2**192 (PizarraPrecios) y moneda >= MIN_MONEDA > 0: sin desbordamiento.
        return (accion * 1e18 / moneda, fechaAccion);
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IFuente} from "./IFuente.sol";

/// @title FuenteManual
/// @author H10X team
/// @notice SOLO TESTNET Y PRUEBAS. Fuente cuyo precio fija su owner. Sirve para simular proveedores que coinciden,
/// discrepan o dejan de publicar (precio 0) sin depender todavía de Pyth o Chainlink.
contract FuenteManual is IFuente {
    error SoloOwner();
    error DireccionCero();

    event Precio(uint256 precio18, uint256 fecha);

    address public immutable OWNER;
    uint256 public precio18;
    uint256 public fecha;

    constructor(address owner) {
        if (owner == address(0)) revert DireccionCero();
        OWNER = owner;
    }

    /// @notice Fija el precio en USD con 18 decimales y renueva su hora. Con 0, la fuente deja de tener precio.
    function fijar(uint256 nuevoPrecio18) external {
        if (msg.sender != OWNER) revert SoloOwner();
        precio18 = nuevoPrecio18;
        fecha = block.timestamp;
        emit Precio(nuevoPrecio18, block.timestamp);
    }

    function leer() external view returns (uint256, uint256) {
        return (precio18, fecha);
    }
}

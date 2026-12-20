// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.19;

import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

/// @notice Oráculo mínimo para las pruebas de la pre-liquidación: precio fijo y un interruptor de mercado cerrado.
contract OraculoPrueba is IOracle {
    uint256 public precio;
    bool public cerrado;

    error MercadoCerrado();

    function fijar(uint256 nuevoPrecio) external {
        precio = nuevoPrecio;
    }

    function cerrar(bool valor) external {
        cerrado = valor;
    }

    function price() external view returns (uint256) {
        if (cerrado) revert MercadoCerrado();
        return precio;
    }
}

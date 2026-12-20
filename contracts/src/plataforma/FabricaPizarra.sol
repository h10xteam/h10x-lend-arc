// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {FuentePizarra} from "../oraculo/FuentePizarra.sol";
import {PizarraPrecios} from "../oraculo/PizarraPrecios.sol";

/// @title FabricaPizarra
/// @author H10X team
/// @notice Crea pizarras de precios y sus fuentes (una por valor, varias por llamada) con el mismo código que si se
/// desplegaran solas (ver FabricaOraculos).
/// @dev Sin estado ni dueño: cualquiera puede crear lo que quiera. Quien la use comprueba lo creado (es público e
/// inmutable).
contract FabricaPizarra {
    uint256 public constant MAX_POR_LLAMADA = 16;

    event PizarraCreada(address indexed pizarra, address indexed owner);
    event FuentePizarraCreada(address indexed fuente, address indexed pizarra, uint256 indexed indice);

    error Demasiadas();

    function crearPizarra(address owner) external returns (address pizarra) {
        pizarra = address(new PizarraPrecios(owner));
        emit PizarraCreada(pizarra, owner);
    }

    function crearFuentes(address pizarra, uint256[] calldata indices) external returns (address[] memory fuentes) {
        uint256 n = indices.length;
        if (n > MAX_POR_LLAMADA) revert Demasiadas();
        fuentes = new address[](n);
        for (uint256 k; k < n; ++k) {
            fuentes[k] = address(new FuentePizarra(pizarra, indices[k]));
            emit FuentePizarraCreada(fuentes[k], pizarra, indices[k]);
        }
    }
}

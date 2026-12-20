// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IFuente} from "./IFuente.sol";
import {PizarraPrecios} from "./PizarraPrecios.sol";

/// @title FuentePizarra
/// @author H10X team
/// @notice Fuente de H10XOracle que lee un valor de una PizarraPrecios. Sin estado ni dueño: la pizarra y el índice
/// se fijan al crearla.
contract FuentePizarra is IFuente {
    error DireccionCero();

    PizarraPrecios public immutable PIZARRA;
    uint256 public immutable INDICE;

    constructor(address pizarra, uint256 indice) {
        if (pizarra == address(0)) revert DireccionCero();
        PIZARRA = PizarraPrecios(pizarra);
        INDICE = indice;
    }

    function leer() external view returns (uint256, uint256) {
        return PIZARRA.leer(INDICE);
    }
}

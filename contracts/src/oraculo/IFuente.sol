// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

/// @title IFuente
/// @author H10X team
/// @notice Una fuente de precio para H10XOracle: el precio del activo subyacente (una acción) en USD con 18
/// decimales y la hora en que se publicó. Si no tiene un precio válido devuelve precio 0, y el oráculo la ignora.
interface IFuente {
    function leer() external view returns (uint256 precio18, uint256 fecha);
}

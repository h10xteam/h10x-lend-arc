// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity >=0.8.24;

/// @title IOraculoSubasta
/// @author H10X team
/// @notice Lo que el LiquidadorSubasta necesita de un oráculo con ventana exclusiva (H10XOracle desde la v0.4).
interface IOraculoSubasta {
    /// @notice Contrato que puede abrir la puerta durante la ventana exclusiva (0: sin subasta).
    function SUBASTA() external view returns (address);

    /// @notice Token del préstamo del par que valora este oráculo.
    function PRESTAMO() external view returns (address);

    /// @notice Token de la garantía del par que valora este oráculo.
    function GARANTIA() external view returns (address);

    /// @notice Ventana exclusiva en curso o pendiente tras un freno: [inicio, fin). (0, 0) sin freno.
    function ventanaExclusiva() external view returns (uint256 inicio, uint256 fin);

    /// @notice Durante la ventana exclusiva, price() solo responde con la puerta abierta. Solo SUBASTA.
    /// @dev La puerta vive en el almacenamiento transitorio (EIP-1153): se borra al acabar la transacción.
    function abrirPuerta() external;

    /// @notice Cierra la puerta. Solo SUBASTA.
    function cerrarPuerta() external;
}

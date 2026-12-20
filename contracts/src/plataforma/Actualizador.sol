// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

interface IActualizable {
    function actualizar() external;
}

/// @title Actualizador
/// @author H10X team
/// @notice Llama a actualizar() de varios H10XOracle en una sola transacción. Sin estado, sin dueño y sin permisos:
/// actualizar() ya lo puede llamar cualquiera. Si uno falla, sigue con los demás.
contract Actualizador {
    /// @return fallidos Cuántos no se pudieron actualizar (sin código o revirtieron).
    function actualizar(address[] calldata oraculos) external returns (uint256 fallidos) {
        uint256 n = oraculos.length;
        for (uint256 k; k < n; ++k) {
            address o = oraculos[k];
            // Una llamada a una dirección sin código revierte antes de entrar en try/catch: se descarta aquí.
            if (o.code.length == 0) {
                ++fallidos;
                continue;
            }
            try IActualizable(o).actualizar() {}
            catch {
                ++fallidos;
            }
        }
    }
}

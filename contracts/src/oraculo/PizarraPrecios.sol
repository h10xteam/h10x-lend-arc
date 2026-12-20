// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

/// @title PizarraPrecios
/// @author H10X team
/// @notice SOLO TESTNET Y PRUEBAS. Los precios de muchos valores en un solo contrato, publicados por su owner por
/// lotes: una transacción para todos los que han cambiado, en vez de una por valor. Cada mercado lee el suyo a través
/// de una FuentePizarra (un índice por valor). Como FuenteManual, sirve para simular un proveedor de precios mientras
/// no hay uno firmado; en mainnet las fuentes serán firmadas (docs/SEGURIDAD.md, H-4).
/// @dev Cada entrada de `publicar` lleva el índice en los 64 bits altos y el precio en USD con 18 decimales en los 192
/// bajos: entrada = indice << 192 | precio18. Cada valor guarda su precio y la hora del bloque en una sola palabra.
/// Un precio 0 quita el precio de ese valor (el oráculo lo ignora).
contract PizarraPrecios {
    error SoloOwner();
    error DireccionCero();

    /// @notice Las entradas publicadas en este bloque, tal cual (historial de precios desde los registros).
    event Publicado(uint256[] entradas);

    address public immutable OWNER;

    /// @dev indice => precio18 << 64 | fecha.
    mapping(uint256 => uint256) internal _datos;

    constructor(address owner) {
        if (owner == address(0)) revert DireccionCero();
        OWNER = owner;
    }

    /// @notice Publica un lote de precios con la hora de este bloque.
    function publicar(uint256[] calldata entradas) external {
        if (msg.sender != OWNER) revert SoloOwner();
        uint256 fecha = block.timestamp;
        uint256 n = entradas.length;
        for (uint256 k; k < n; ++k) {
            uint256 e = entradas[k];
            _datos[e >> 192] = (e & type(uint192).max) << 64 | fecha;
        }
        emit Publicado(entradas);
    }

    /// @notice Precio en USD con 18 decimales y hora de publicación del valor `indice` (0 y 0 si nunca se publicó).
    function leer(uint256 indice) public view returns (uint256 precio18, uint256 fecha) {
        uint256 d = _datos[indice];
        return (d >> 64, uint64(d));
    }

    /// @notice Varios a la vez, para el alimentador y la web.
    function leerVarios(uint256[] calldata indices)
        external
        view
        returns (uint256[] memory precios18, uint256[] memory fechas)
    {
        uint256 n = indices.length;
        precios18 = new uint256[](n);
        fechas = new uint256[](n);
        for (uint256 k; k < n; ++k) {
            (precios18[k], fechas[k]) = leer(indices[k]);
        }
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {PrecioPyth} from "../../src/oraculo/FuentePyth.sol";

/// @notice Imita el contrato de Pyth en lo que usa FuentePyth: getPriceUnsafe revierte si el feed no existe.
contract PythPrueba {
    error PriceFeedNotFound();

    mapping(bytes32 => PrecioPyth) internal _precios;
    mapping(bytes32 => bool) internal _existe;

    function fijar(bytes32 id, int64 price, uint64 conf, int32 expo, uint256 publishTime) external {
        _precios[id] = PrecioPyth(price, conf, expo, publishTime);
        _existe[id] = true;
    }

    function getPriceUnsafe(bytes32 id) external view returns (PrecioPyth memory) {
        if (!_existe[id]) revert PriceFeedNotFound();
        return _precios[id];
    }
}

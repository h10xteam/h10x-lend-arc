// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IMorpho, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";

import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {TokenArcPrueba} from "./TokenArcPrueba.sol";

/// @notice Un bot que intenta aprovechar la puerta: liquida por la subasta y, en la misma transacción, directamente
/// en Morpho con la LIF completa. La segunda liquidación tiene que revertir.
contract BotPrueba {
    function aprobar(TokenArcPrueba token, address gastador, uint256 cantidad) external {
        token.approve(gastador, cantidad);
    }

    function subastaYLuegoDirecto(LiquidadorSubasta liquidador, IMorpho morpho, MarketParams calldata mp, address prestatario)
        external
    {
        liquidador.liquidar(mp, prestatario, 1e8, 0, address(this));
        morpho.liquidate(mp, prestatario, 1e8, 0, "");
    }
}

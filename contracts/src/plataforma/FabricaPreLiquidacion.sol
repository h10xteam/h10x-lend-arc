// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Id} from "morpho-blue/interfaces/IMorpho.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {PreLiquidacionSubasta} from "../subasta/PreLiquidacionSubasta.sol";

/// @title FabricaPreLiquidacion
/// @author H10X team
/// @notice Crea PreLiquidacionSubasta con el mismo código que si se desplegara sola (ver FabricaOraculos).
/// @dev Sin estado ni dueño. La pre-liquidación creada ya autoriza a Morpho en su constructor: no hay que prepararla.
contract FabricaPreLiquidacion {
    event PreLiquidacionCreada(address indexed preLiquidacion, Id indexed id);

    function crear(address morpho, Id id, PreLiquidationParams calldata p, uint256 duracion, uint256 caducidad)
        external
        returns (address preLiquidacion)
    {
        preLiquidacion = address(new PreLiquidacionSubasta(morpho, id, p, duracion, caducidad));
        emit PreLiquidacionCreada(preLiquidacion, id);
    }
}

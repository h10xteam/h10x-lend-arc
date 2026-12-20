// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

// Hace que `forge build` compile la PreLiquidation de Morpho (sin modificar) y su fábrica con solc 0.8.27, para que
// los scripts de testnet encuentren sus artefactos en contracts/out. En Arc los tokens son ERC-20 normales: la
// variante para HTS de la versión de Hedera no hace falta.
import {PreLiquidationFactory} from "morpho-blue/periphery/pre-liquidation/PreLiquidationFactory.sol";
import {PreLiquidation} from "morpho-blue/periphery/pre-liquidation/PreLiquidation.sol";

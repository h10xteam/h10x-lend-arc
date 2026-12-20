// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.19;

// Hace que `forge build` compile siempre el núcleo de Morpho y el IRM con la configuración oficial,
// para que los scripts de despliegue encuentren sus artefactos en contracts/out.
import {Morpho} from "morpho-blue/Morpho.sol";
import {AdaptiveCurveIrm} from "morpho-blue/periphery/adaptive-curve-irm/AdaptiveCurveIrm.sol";

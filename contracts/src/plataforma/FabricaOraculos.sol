// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {FuenteManual} from "../oraculo/FuenteManual.sol";
import {FuentePyth} from "../oraculo/FuentePyth.sol";
import {H10XOracle} from "../oraculo/H10XOracle.sol";

/// @title FabricaOraculos
/// @author H10X team
/// @notice Crea fuentes y H10XOracle con el mismo código que si se desplegaran uno a uno. Viene de la versión de
/// Hedera, donde abarataba el despliegue; en Arc solo agrupa la creación y deja un evento por oráculo.
/// @dev Sin estado ni dueño: cualquiera puede crear lo que quiera, y lo creado no depende de la fábrica para nada.
/// Quien la use comprueba los parámetros de lo creado (son públicos e inmutables).
contract FabricaOraculos {
    event FuenteManualCreada(address indexed fuente, address indexed owner);
    event FuentePythCreada(address indexed fuente, bytes32 indexed id);
    event OraculoCreado(address indexed oraculo, address indexed prestamo, address indexed garantia);

    function crearFuenteManual(address owner) external returns (address fuente) {
        fuente = address(new FuenteManual(owner));
        emit FuenteManualCreada(fuente, owner);
    }

    function crearFuentePyth(address pyth, bytes32 id, uint256 maxConfBps) external returns (address fuente) {
        fuente = address(new FuentePyth(pyth, id, maxConfBps));
        emit FuentePythCreada(fuente, id);
    }

    function crearOraculo(H10XOracle.Config calldata c) external returns (address oraculo) {
        oraculo = address(new H10XOracle(c));
        emit OraculoCreado(oraculo, c.tokenPrestamo, c.tokenGarantia);
    }
}

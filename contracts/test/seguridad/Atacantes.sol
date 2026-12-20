// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IMorpho, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {IOracle} from "morpho-blue/interfaces/IOracle.sol";
import {IPreLiquidationCallback} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidationCallback.sol";

import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../../src/subasta/PreLiquidacionSubasta.sol";
import {TokenArcPrueba} from "../mocks/TokenArcPrueba.sol";

/// @notice Intenta dejar abierta la puerta del oráculo para usar el precio de la exclusiva fuera de la subasta.
contract AtacantePuerta {
    function aprobar(TokenArcPrueba token, address gastador) external {
        token.approve(gastador, type(uint256).max);
    }

    /// @dev Una liquidación que revierte dentro (pide más garantía de la que hay) y, en la misma transacción, el precio.
    function liquidacionFallidaYPrecio(LiquidadorSubasta liq, MarketParams calldata mp, address prestatario)
        external
        returns (bool liquidoOk, bool precioOk)
    {
        try liq.liquidar(mp, prestatario, 1_000e8, 0, address(this)) {
            liquidoOk = true;
        } catch {}
        try IOracle(mp.oracle).price() returns (uint256) {
            precioOk = true;
        } catch {}
    }

    /// @dev Una liquidación buena y, en la misma transacción, el precio y una liquidación directa en Morpho.
    function liquidacionYDespues(LiquidadorSubasta liq, IMorpho morpho, MarketParams calldata mp, address prestatario)
        external
        returns (bool precioOk, bool directaOk)
    {
        liq.liquidar(mp, prestatario, 1e8, 0, address(this));
        try IOracle(mp.oracle).price() returns (uint256) {
            precioOk = true;
        } catch {}
        try morpho.liquidate(mp, prestatario, 1e8, 0, "") {
            directaOk = true;
        } catch {}
    }
}

/// @notice Liquidador de la pre-liquidación que vuelve a entrar desde su callback.
contract PreLiquidadorReentrante is IPreLiquidationCallback {
    PreLiquidacionSubasta internal immutable PRE;
    address internal immutable PRESTATARIO;
    uint256 internal sharesSegunda;
    bool internal dentro;
    uint256 public segundaRepagado;
    uint256 public segundaIncautado;

    constructor(PreLiquidacionSubasta pre, address prestatario) {
        PRE = pre;
        PRESTATARIO = prestatario;
    }

    function aprobar(TokenArcPrueba token, address gastador) external {
        token.approve(gastador, type(uint256).max);
    }

    function atacar(uint256 sharesPrimera, uint256 _sharesSegunda) external returns (uint256 incautado, uint256 repagado) {
        sharesSegunda = _sharesSegunda;
        (incautado, repagado) = PRE.preLiquidate(PRESTATARIO, 0, sharesPrimera, hex"01");
    }

    function onPreLiquidate(uint256, bytes calldata) external {
        if (dentro || sharesSegunda == 0) return;
        dentro = true;
        (segundaIncautado, segundaRepagado) = PRE.preLiquidate(PRESTATARIO, 0, sharesSegunda, "");
    }
}

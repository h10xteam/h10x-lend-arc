// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.19;

import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

/// @title ManualOracle
/// @author H10X team
/// @notice SOLO TESTNET. Oráculo compatible con Morpho Blue cuyo precio y estado fija el owner a mano.
/// Sirve para probar el núcleo sin depender todavía de Pyth.
/// @dev Imita los estados del StockOracle: price() solo devuelve un valor con el mercado abierto y un precio
/// fresco. Cerrado, sospechoso, sin precio o con un precio viejo, revierte. Con el oráculo revirtiendo, Morpho no
/// deja pedir prestado, retirar garantía con deuda ni liquidar, y sí deja devolver y añadir garantía.
contract ManualOracle is IOracle {
    enum Status {
        OpenFresh,
        Closed,
        Suspicious
    }

    error NotOwner();
    error ZeroAddress();
    error ZeroPrice();
    error NoPrice();
    error MarketClosed();
    error PriceSuspicious();
    error StalePrice(uint256 age, uint256 maxAge);

    event OwnerSet(address indexed owner);
    event PriceSet(uint256 priceE8, uint256 timestamp);
    event StatusSet(Status status);

    /// @notice Decimales del precio que recibe setPrice (8, como Pyth con expo -8).
    uint256 public constant PRICE_DECIMALS = 8;

    /// @notice price36 = priceE8 * SCALE, con SCALE = 10^(36 + decimales del préstamo - decimales de la garantía - 8).
    uint256 public immutable SCALE;

    /// @notice Antigüedad máxima del precio, en segundos.
    uint256 public immutable MAX_AGE;

    address public owner;
    Status public status;
    uint256 public priceE8;
    uint256 public updatedAt;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address initialOwner, uint8 loanDecimals, uint8 collateralDecimals, uint256 maxAge) {
        if (initialOwner == address(0)) revert ZeroAddress();
        SCALE = 10 ** (36 + uint256(loanDecimals) - uint256(collateralDecimals) - PRICE_DECIMALS);
        MAX_AGE = maxAge;
        owner = initialOwner;
        status = Status.Closed;
        emit OwnerSet(initialOwner);
        emit StatusSet(Status.Closed);
    }

    /// @notice Precio de 1 unidad mínima de garantía en unidades mínimas del préstamo, escalado por 1e36.
    function price() external view returns (uint256) {
        if (status == Status.Closed) revert MarketClosed();
        if (status == Status.Suspicious) revert PriceSuspicious();
        if (priceE8 == 0) revert NoPrice();
        uint256 age = block.timestamp - updatedAt;
        if (age > MAX_AGE) revert StalePrice(age, MAX_AGE);
        return priceE8 * SCALE;
    }

    /// @notice Fija el precio de la acción en USD con 8 decimales y renueva su hora.
    function setPrice(uint256 newPriceE8) external onlyOwner {
        if (newPriceE8 == 0) revert ZeroPrice();
        priceE8 = newPriceE8;
        updatedAt = block.timestamp;
        emit PriceSet(newPriceE8, block.timestamp);
    }

    function setStatus(Status newStatus) external onlyOwner {
        status = newStatus;
        emit StatusSet(newStatus);
    }

    function setOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        owner = newOwner;
        emit OwnerSet(newOwner);
    }
}

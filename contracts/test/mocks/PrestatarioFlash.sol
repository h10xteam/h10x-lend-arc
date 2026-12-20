// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.19;

import {IMorpho} from "morpho-blue/interfaces/IMorpho.sol";
import {IMorphoFlashLoanCallback} from "morpho-blue/interfaces/IMorphoCallbacks.sol";

import {TokenPrueba} from "./TokenPrueba.sol";

/// @notice Pide un préstamo flash a Morpho, apunta el saldo que recibe y lo devuelve en el callback.
contract PrestatarioFlash is IMorphoFlashLoanCallback {
    IMorpho public immutable morpho;
    uint256 public saldoDurante;

    constructor(IMorpho morpho_) {
        morpho = morpho_;
    }

    function pedir(address token, uint256 assets) external {
        morpho.flashLoan(token, assets, abi.encode(token));
    }

    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        require(msg.sender == address(morpho), "solo Morpho");
        address token = abi.decode(data, (address));
        saldoDurante = TokenPrueba(token).balanceOf(address(this));
        TokenPrueba(token).approve(address(morpho), assets);
    }
}

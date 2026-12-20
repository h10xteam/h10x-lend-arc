// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

/// @title AccionPrueba
/// @author H10X team
/// @notice SOLO TESTNET. Token de prueba sin valor que hace de acción tokenizada en la plataforma de Arc testnet
/// (tNVDA, tAAPL…). ERC-20 mínimo, sin ganchos ni dueño: todo el suministro se crea de una vez al desplegarlo y nadie
/// puede crear más, pausar ni congelar. 8 decimales, como los tokens de acciones de la versión de Hedera.
/// @dev Sin ganchos de transferencia: es lo que exige la puerta del oráculo a la garantía de un mercado con subasta
/// (docs/ARC.md).
contract AccionPrueba {
    string public name;
    string public symbol;
    uint8 public constant decimals = 8;
    uint256 public immutable totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    error DireccionCero();
    error SaldoInsuficiente();
    error AutorizacionInsuficiente();

    constructor(string memory name_, string memory symbol_, address destino, uint256 suministro) {
        if (destino == address(0)) revert DireccionCero();
        name = name_;
        symbol = symbol_;
        totalSupply = suministro;
        balanceOf[destino] = suministro;
        emit Transfer(address(0), destino, suministro);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 permitido = allowance[from][msg.sender];
        if (permitido != type(uint256).max) {
            if (permitido < amount) revert AutorizacionInsuficiente();
            allowance[from][msg.sender] = permitido - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0)) revert DireccionCero();
        uint256 saldo = balanceOf[from];
        if (saldo < amount) revert SaldoInsuficiente();
        unchecked {
            balanceOf[from] = saldo - amount;
        }
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

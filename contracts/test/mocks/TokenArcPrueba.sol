// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.19;

/// @notice Token de prueba con las reglas que importan en Arc. Sustituye al TokenHtsPrueba de la versión de Hedera:
/// - ERC-20 normal: no hay que asociarse para recibir y las cantidades son uint256;
/// - sin ganchos: transferir no llama a nadie (es lo que exige la puerta del oráculo, docs/ARC.md);
/// - la autorización se descuenta siempre al gastarla, también la máxima, como en el USDC de Circle (FiatToken);
/// - lista de bloqueo: con bloquear(cuenta, true), aprobar o transferir desde o hacia esa cuenta revierte, como en
///   el USDC de Arc;
/// - enviar a la dirección 0 revierte (en Arc, un envío de USDC a 0x0 revierte).
contract TokenArcPrueba {
    string public name;
    string public symbol;
    uint8 public immutable decimals;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public bloqueada;

    error SaldoInsuficiente();
    error AutorizacionInsuficiente();
    error CuentaBloqueada(address cuenta);
    error DireccionCero();

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint8 decimals_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
    }

    /* AYUDAS DE PRUEBA */

    function mint(address to, uint256 amount) external {
        if (to == address(0)) revert DireccionCero();
        if (bloqueada[to]) revert CuentaBloqueada(to);
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    /// @notice Como la lista de bloqueo de Circle.
    function bloquear(address cuenta, bool si) external {
        bloqueada[cuenta] = si;
    }

    /* ERC-20 */

    function approve(address spender, uint256 amount) external returns (bool) {
        if (bloqueada[msg.sender]) revert CuentaBloqueada(msg.sender);
        if (bloqueada[spender]) revert CuentaBloqueada(spender);
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (bloqueada[msg.sender]) revert CuentaBloqueada(msg.sender);
        uint256 permitido = allowance[from][msg.sender];
        if (permitido < amount) revert AutorizacionInsuficiente();
        allowance[from][msg.sender] = permitido - amount;
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0)) revert DireccionCero();
        if (bloqueada[from]) revert CuentaBloqueada(from);
        if (bloqueada[to]) revert CuentaBloqueada(to);
        if (balanceOf[from] < amount) revert SaldoInsuficiente();
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

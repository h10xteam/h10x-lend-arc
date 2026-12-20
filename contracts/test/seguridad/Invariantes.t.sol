// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, MarketParams, Market, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {SharesMathLib} from "morpho-blue/libraries/SharesMathLib.sol";

import {H10XOracle} from "../../src/oraculo/H10XOracle.sol";
import {LiquidadorSubasta} from "../../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../../src/subasta/PreLiquidacionSubasta.sol";
import {TokenArcPrueba} from "../mocks/TokenArcPrueba.sol";
import {BaseSeguridad} from "./BaseSeguridad.sol";

interface IPrecios {
    function fijarPrecio(uint256 p) external;
}

/// @notice Secuencias al azar de movimientos de precio, paso del tiempo, préstamos, devoluciones, subastas,
/// pre-liquidaciones y liquidaciones directas. Cuenta en «fantasmas» cualquier resultado que no debería ocurrir.
contract Manejador is Test {
    using MarketParamsLib for MarketParams;
    using SharesMathLib for uint256;

    IMorpho internal immutable morpho;
    H10XOracle internal immutable oraculo;
    LiquidadorSubasta internal immutable liq;
    PreLiquidacionSubasta internal immutable pre;
    TokenArcPrueba internal immutable usdc;
    TokenArcPrueba internal immutable mstr;
    IPrecios internal immutable precios;
    address internal immutable PRESTATARIO;
    address internal immutable BOT;
    MarketParams internal mp;

    uint256 public precio = 180e18;
    uint256 public fantasmaReparto;
    uint256 public fantasmaSaldos;
    uint256 public fantasmaBonusPre;
    /// @dev H-1: deuda incobrable en una subasta cuando la garantía alcanzaba con la bonificación de la subasta.
    uint256 public fantasmaIncobrable;
    /// @dev H-2: último precio que leyó el oráculo en un actualizar() con lectura válida.
    uint256 public precioVisto;
    uint256 public subastas;
    uint256 public preLiquidaciones;
    uint256 public liquidacionesDirectas;
    uint256 public subastasConTodo;
    /// @dev Subastas de toda la garantía rechazadas porque la deuda incobrable era evitable (H-1).
    uint256 public evitablesRechazadas;

    constructor(
        IMorpho _morpho,
        H10XOracle _oraculo,
        LiquidadorSubasta _liq,
        PreLiquidacionSubasta _pre,
        TokenArcPrueba _usdc,
        TokenArcPrueba _mstr,
        IPrecios _precios,
        address prestatario,
        address bot,
        MarketParams memory _mp
    ) {
        morpho = _morpho;
        oraculo = _oraculo;
        liq = _liq;
        pre = _pre;
        usdc = _usdc;
        mstr = _mstr;
        precios = _precios;
        PRESTATARIO = prestatario;
        BOT = bot;
        mp = _mp;
    }

    /* MERCADO */

    function moverPrecio(uint256 semilla, bool actualizarDespues) external {
        uint256 factor = bound(semilla, 55, 145); // de −45 % a +45 % de golpe
        precio = bound(precio * factor / 100, 10e18, 2_000e18);
        precios.fijarPrecio(precio);
        if (actualizarDespues) _actualizar();
    }

    function pasarTiempo(uint256 segundos, bool alimentar) external {
        vm.warp(block.timestamp + bound(segundos, 1, 2 hours));
        if (alimentar) precios.fijarPrecio(precio); // como el alimentador; si no, las fuentes envejecen
    }

    function actualizar() external {
        _actualizar();
    }

    /// @dev Salta a un momento al azar de la ventana exclusiva en curso (si la hay), con las fuentes frescas.
    function irAExclusiva(uint256 semilla) external {
        _irAExclusiva(semilla);
    }

    function _irAExclusiva(uint256 semilla) internal {
        (uint256 inicio, uint256 fin) = oraculo.ventanaExclusiva();
        if (inicio == 0 || block.timestamp >= fin) return;
        uint256 t = bound(semilla, inicio, fin - 1);
        if (t > block.timestamp) vm.warp(t);
        precios.fijarPrecio(precio);
    }

    function _actualizar() internal {
        (uint256 p, H10XOracle.Lectura l,,) = oraculo.consultar();
        oraculo.actualizar();
        if (l == H10XOracle.Lectura.Ok) precioVisto = p;
    }

    /* PRESTATARIO */

    function pedir(uint256 cantidad) external {
        cantidad = bound(cantidad, 1e6, 2_000e6);
        vm.prank(PRESTATARIO);
        try morpho.borrow(mp, cantidad, 0, PRESTATARIO, PRESTATARIO) {} catch {}
    }

    /// @dev Pide casi todo lo que permite el LLTV al precio de ahora (deja un margen de 0 a 2 %).
    function pedirAlMaximo(uint256 margenBps) external {
        uint256 p;
        try oraculo.price() returns (uint256 precioMorpho) {
            p = precioMorpho;
        } catch {
            return;
        }
        Market memory m = morpho.market(mp.id());
        Position memory pos = morpho.position(mp.id(), PRESTATARIO);
        uint256 deuda = uint256(pos.borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
        uint256 limite = uint256(pos.collateral) * p / 1e36 * 0.5e18 / 1e18;
        limite = limite * (10_000 - bound(margenBps, 0, 200)) / 10_000;
        if (limite <= deuda + 1) return;
        vm.prank(PRESTATARIO);
        try morpho.borrow(mp, limite - deuda - 1, 0, PRESTATARIO, PRESTATARIO) {} catch {}
    }

    function devolver(uint256 cantidad) external {
        cantidad = bound(cantidad, 1e6, 2_000e6);
        usdc.mint(PRESTATARIO, cantidad);
        vm.prank(PRESTATARIO);
        try morpho.repay(mp, cantidad, 0, PRESTATARIO, "") {} catch {}
    }

    function depositar(uint256 cantidad) external {
        cantidad = bound(cantidad, 1e6, 10e8);
        mstr.mint(PRESTATARIO, cantidad);
        vm.prank(PRESTATARIO);
        try morpho.supplyCollateral(mp, cantidad, PRESTATARIO, "") {} catch {}
    }

    /* LIQUIDADORES */

    function liquidarSubasta(uint256 cantidad, bool todo) external {
        _liquidarSubasta(cantidad, todo);
    }

    function _liquidarSubasta(uint256 cantidad, bool todo) internal {
        uint256 garantia = morpho.position(mp.id(), PRESTATARIO).collateral;
        if (garantia == 0) return;
        cantidad = todo ? garantia : bound(cantidad, 1, garantia);
        usdc.mint(BOT, 5_000e6);
        uint256 u0 = usdc.balanceOf(BOT);
        uint256 m0 = mstr.balanceOf(BOT);
        // Lo que hace falta para saber si una deuda incobrable era evitable (H-1), con el mismo redondeo que el contrato.
        Market memory m = morpho.market(mp.id());
        Position memory pos = morpho.position(mp.id(), PRESTATARIO);
        uint256 deuda = uint256(pos.borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
        (uint256 p18,,,) = oraculo.consultar();
        uint256 valor = uint256(pos.collateral) * (p18 * 1e16) / 1e36; // ESCALA = 1e16 (6 y 8 decimales)
        (uint256 bonus,,,) = liq.bonusActual(mp);
        vm.prank(BOT);
        try liq.liquidar(mp, PRESTATARIO, cantidad, 0, BOT) returns (uint256 paraBot, uint256 pagado, uint256 devuelto) {
            subastas++;
            if (paraBot + devuelto != cantidad || paraBot > cantidad) fantasmaReparto++;
            if (mstr.balanceOf(BOT) != m0 + paraBot || usdc.balanceOf(BOT) + pagado != u0) fantasmaSaldos++;
            if (morpho.market(mp.id()).totalSupplyAssets < m.totalSupplyAssets) {
                subastasConTodo++;
                if (valor * 1e18 / (1e18 + bonus) >= deuda) fantasmaIncobrable++;
            }
        } catch (bytes memory motivo) {
            if (bytes4(motivo) == LiquidadorSubasta.DeudaIncobrableEvitable.selector) evitablesRechazadas++;
        }
    }

    function liquidarDirecto(uint256 cantidad) external {
        uint256 garantia = morpho.position(mp.id(), PRESTATARIO).collateral;
        if (garantia == 0) return;
        cantidad = bound(cantidad, 1, garantia);
        vm.prank(BOT);
        try morpho.liquidate(mp, PRESTATARIO, cantidad, 0, "") {
            liquidacionesDirectas++;
        } catch {}
    }

    function abrirPre() external {
        try pre.abrir(PRESTATARIO) {} catch {}
    }

    function cerrarPre() external {
        try pre.cerrar(PRESTATARIO) {} catch {}
    }

    function preLiquidar(uint256 porcentaje) external {
        _preLiquidar(porcentaje);
    }

    function _preLiquidar(uint256 porcentaje) internal {
        uint256 partes = morpho.position(mp.id(), PRESTATARIO).borrowShares;
        if (partes == 0) return;
        partes = partes * bound(porcentaje, 1, 50) / 100;
        if (partes == 0) return;
        uint256 p;
        try oraculo.price() returns (uint256 precioMorpho) {
            p = precioMorpho;
        } catch {
            return;
        }
        // Tope de la curva original según el LTV (H-3), con el mismo redondeo que el contrato.
        uint256 tope;
        {
            Market memory m = morpho.market(mp.id());
            Position memory pos = morpho.position(mp.id(), PRESTATARIO);
            uint256 deuda = uint256(pos.borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
            uint256 cotizada = uint256(pos.collateral) * p / 1e36;
            if (cotizada == 0) return;
            uint256 ltv = (deuda * 1e18 + cotizada - 1) / cotizada;
            if (ltv <= 0.45e18) return; // fuera de la franja: preLiquidate revierte
            tope = (ltv - 0.45e18) * 1e18 / 0.05e18 * 0.05e18 / 1e18 + 1e18;
        }
        vm.prank(BOT);
        try pre.preLiquidate(PRESTATARIO, 0, partes, "") returns (uint256 incautado, uint256 repagado) {
            preLiquidaciones++;
            // Valor de lo incautado frente a lo pagado: como mucho el tope de la curva (y el 5 %) más el redondeo.
            uint256 valor = incautado * p / 1e36;
            if (valor > repagado * 105 / 100 + 2 || valor > repagado * tope / 1e18 + 2) fantasmaBonusPre++;
        } catch {}
    }

    /* ACCIONES GUIADAS (v0.7.1, P-1 de la revisión del 13 de diciembre de 2026) */

    // Al azar, una secuencia casi nunca recorre entera una caída real (posición cerca del LLTV, caída fuerte, freno,
    // exclusiva y subasta), y las subastas con deuda incobrable no aparecían nunca. Estas dos acciones hacen ese
    // camino de una vez, con la caída, la posición y el momento al azar, para que las invariantes se pongan a prueba
    // donde importan. Si el mercado no se puede abrir, no hacen nada.

    /// Caída de entre el 10 % y el 45 % con la posición entre el 40 % y el 49,9 % de LTV: freno, un momento al azar
    /// de la exclusiva y subasta (parcial o de toda la garantía).
    function caidaYSubasta(uint256 semillaLtv, uint256 semillaCaida, uint256 semillaMomento, bool todo) external {
        uint256 p = _abrirMercado();
        if (p == 0) return;
        // Para llevarse toda la garantía, el tramo donde puede haber deuda incobrable en el grupo C: posición cerca
        // del LLTV y caída de más del 42 % (LTV por encima de 1 / LIF). Ahí, según el momento, la subasta revierte
        // (deuda evitable, H-1) o se lleva todo.
        _llevarA(bound(semillaLtv, todo ? 0.48e18 : 0.4e18, 0.499e18), p);
        precio = bound(precio * (100 - bound(semillaCaida, todo ? 42 : 10, 45)) / 100, 10e18, 2_000e18);
        precios.fijarPrecio(precio);
        _actualizar();
        _irAExclusiva(semillaMomento);
        _liquidarSubasta(uint256(keccak256(abi.encode(semillaMomento))), todo);
    }

    /// Posición justo por debajo del preLLTV y una bajada de menos del 5 % (sin freno) que la mete en la franja de
    /// pre-liquidación; se abre la subasta, pasa un rato al azar y se pre-liquida.
    function franjaPreLiquidacion(uint256 semillaLtv, uint256 semillaCaida, uint256 segundos, uint256 porcentaje)
        external
    {
        uint256 p = _abrirMercado();
        if (p == 0) return;
        _llevarA(bound(semillaLtv, 0.43e18, 0.449e18), p);
        precio = bound(precio * (1000 - bound(semillaCaida, 10, 49)) / 1000, 10e18, 2_000e18);
        precios.fijarPrecio(precio);
        _actualizar();
        try pre.abrir(PRESTATARIO) {} catch {}
        vm.warp(block.timestamp + bound(segundos, 0, 400));
        precios.fijarPrecio(precio);
        _preLiquidar(porcentaje);
    }

    /// @dev Vuelve al precio de la media (el mercado se calma): sin freno ni evento corporativo. Devuelve el precio de
    /// Morpho, o 0 si aun así no hay precio (cierre del guardián).
    function _abrirMercado() internal returns (uint256 p) {
        uint256 e = oraculo.ema();
        if (e == 0) return 0;
        precio = e;
        precios.fijarPrecio(precio);
        _actualizar();
        try oraculo.price() returns (uint256 precioMorpho) {
            p = precioMorpho;
        } catch {}
    }

    /// @dev Pide o devuelve hasta dejar la posición en `ltv` al precio `pMorpho` (con al menos 1 tMSTR de garantía).
    function _llevarA(uint256 ltv, uint256 pMorpho) internal {
        Position memory pos = morpho.position(mp.id(), PRESTATARIO);
        if (pos.collateral < 1e8) {
            uint256 falta = 10e8 - pos.collateral;
            mstr.mint(PRESTATARIO, falta);
            vm.prank(PRESTATARIO);
            try morpho.supplyCollateral(mp, falta, PRESTATARIO, "") {} catch {}
            pos = morpho.position(mp.id(), PRESTATARIO);
        }
        Market memory m = morpho.market(mp.id());
        uint256 deuda = uint256(pos.borrowShares).toAssetsUp(m.totalBorrowAssets, m.totalBorrowShares);
        uint256 objetivo = uint256(pos.collateral) * pMorpho / 1e36 * ltv / 1e18;
        if (objetivo > deuda + 1) {
            vm.prank(PRESTATARIO);
            try morpho.borrow(mp, objetivo - deuda - 1, 0, PRESTATARIO, PRESTATARIO) {} catch {}
        } else if (deuda > objetivo + 1) {
            uint256 sobra = deuda - objetivo;
            usdc.mint(PRESTATARIO, sobra);
            vm.prank(PRESTATARIO);
            try morpho.repay(mp, sobra, 0, PRESTATARIO, "") {} catch {}
        }
    }
}

/// @notice Invariantes del conjunto: oráculo, subasta, pre-liquidación y Morpho.
/// Más vueltas en el VPS: FOUNDRY_INVARIANT_RUNS=1000 FOUNDRY_INVARIANT_DEPTH=200 (npm run seguridad).
contract InvariantesTest is BaseSeguridad, IPrecios {
    Manejador internal manejador;

    function setUp() public {
        _montar();
        manejador = new Manejador(morpho, oraculo, liq, pre, usdc, mstr, this, PRESTATARIO, BOT, mp);
        targetContract(address(manejador));
    }

    /// @dev Las fuentes son de este contrato: el manejador publica a través de aquí.
    function fijarPrecio(uint256 p) external {
        require(msg.sender == address(manejador));
        _precio18(p);
    }

    /// Los contratos de subasta nunca se quedan tokens entre transacciones.
    function invariant_subastasSinSaldo() public view {
        assertEq(usdc.balanceOf(address(liq)), 0);
        assertEq(mstr.balanceOf(address(liq)), 0);
        assertEq(usdc.balanceOf(address(pre)), 0);
        assertEq(mstr.balanceOf(address(pre)), 0);
    }

    /// Morpho tiene siempre los tokens que dice tener.
    function invariant_morphoSolvente() public view {
        Market memory m = morpho.market(id);
        assertGe(usdc.balanceOf(address(morpho)), m.totalSupplyAssets - m.totalBorrowAssets);
        assertGe(mstr.balanceOf(address(morpho)), morpho.position(id, PRESTATARIO).collateral);
    }

    /// Reparto de la subasta y bonificación de la pre-liquidación siempre dentro de lo permitido; la subasta nunca
    /// deja una deuda incobrable que la garantía cubría con su bonificación (H-1).
    function invariant_repartosCorrectos() public view {
        assertEq(manejador.fantasmaReparto(), 0, "reparto de la subasta");
        assertEq(manejador.fantasmaSaldos(), 0, "saldos del liquidador");
        assertEq(manejador.fantasmaBonusPre(), 0, "bonificacion de la pre-liquidacion");
        assertEq(manejador.fantasmaIncobrable(), 0, "deuda incobrable evitable");
    }

    /// Un precio a más del 5 % de la media solo sale tras el freno y la exclusiva (y nunca con la puerta abierta).
    function invariant_saltoSoloTrasFrenoYExclusiva() public view {
        try oraculo.price() returns (uint256) {
            // La desviación, con el mismo redondeo que el contrato (justo un 5 % todavía no frena).
            (,, uint256 d,) = oraculo.consultar();
            if (d > 0.05e18) {
                uint256 desde = oraculo.frenoDesde();
                assertGt(desde, 0, "salto sin freno");
                assertGe(block.timestamp, desde + VENTANA + EXCLUSIVA, "salto antes de acabar la exclusiva");
                // H-2: el freno tiene que estar vigente y haber visto este precio.
                assertLe(block.timestamp, desde + VENTANA + EXCLUSIVA + GRACIA, "freno caducado");
                (uint256 p,,,) = oraculo.consultar();
                uint256 visto = manejador.precioVisto();
                uint256 dif = p > visto ? p - visto : visto - p;
                assertLe(dif * 1e18 / visto, 0.05e18, "un precio que el freno no vio");
            }
        } catch {}
    }
}


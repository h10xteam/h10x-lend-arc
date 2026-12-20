// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Id, IMorpho, Market, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {IIrm} from "morpho-blue/interfaces/IIrm.sol";

interface IOraculoLente {
    function consultar() external view returns (uint256 precio, uint8 lectura, uint256 desviacion, uint256 frenoHasta);
    function ema() external view returns (uint256);
    function multiplicador() external view returns (uint256);
    function cerradoPorGuardian() external view returns (bool);
    function ventanaExclusiva() external view returns (uint256 inicio, uint256 fin);
    function UMBRAL_FRENO() external view returns (uint256);
    function MAX_CONFIRMABLE() external view returns (uint256);
    function MAX_EDAD() external view returns (uint256);
    function fuentes() external view returns (address[] memory);
}

interface IFuenteLente {
    function leer() external view returns (uint256 precio18, uint256 fecha);
}

interface ISaldoLente {
    function balanceOf(address cuenta) external view returns (uint256);
}

interface IGrifoLente {
    function siguientePeticion(address cuenta, address token) external view returns (uint256);
}

/// @title Lente
/// @author H10X team
/// @notice Solo lectura: junta en una llamada lo que la web necesita de muchos mercados (Morpho, interés y H10X
/// Oracle con sus fuentes), de las posiciones de una cuenta y del grifo. Sin estado, sin dueño y sin escrituras.
/// @dev Devuelve listas planas de números con un tamaño fijo por elemento (CAMPOS_*), fáciles de leer sin una
/// librería de ABI. Cada lectura va en try/catch: un oráculo que no responde deja sus campos a 0 en vez de hacer
/// fallar toda la llamada.
contract Lente {
    /// @notice Por mercado:
    /// 0-5 Morpho (depositado, participaciones depositadas, prestado, participaciones prestadas, última
    /// actualización, comisión); 6 interés por segundo (WAD); 7 1 si el oráculo responde como H10XOracle;
    /// 8-11 consultar() (precio, lectura, desviación, freno hasta); 12 EMA; 13 multiplicador; 14 cerrado por el
    /// guardián; 15-16 ventana exclusiva (inicio, fin); 17 umbral del freno; 18 máximo confirmable; 19 edad máxima;
    /// 20 número de fuentes; 21-26 precio y hora de hasta tres fuentes.
    uint256 public constant CAMPOS_MERCADO = 27;
    /// @notice Por mercado: participaciones depositadas, participaciones prestadas, garantía y 1 si la
    /// pre-liquidación está autorizada.
    uint256 public constant CAMPOS_POSICION = 4;
    /// @notice Por token: hora de la siguiente petición (0: ya puede) y saldo del grifo.
    uint256 public constant CAMPOS_GRIFO = 2;

    function mercados(IMorpho morpho, Id[] calldata ids) external view returns (uint256[] memory d) {
        uint256 n = ids.length;
        d = new uint256[](n * CAMPOS_MERCADO);
        for (uint256 k; k < n; ++k) {
            _mercado(morpho, ids[k], d, k * CAMPOS_MERCADO);
        }
    }

    function posiciones(IMorpho morpho, address cuenta, Id[] calldata ids, address[] calldata preliqs)
        external
        view
        returns (uint256[] memory d)
    {
        uint256 n = ids.length;
        require(preliqs.length == n);
        d = new uint256[](n * CAMPOS_POSICION);
        for (uint256 k; k < n; ++k) {
            Position memory p = morpho.position(ids[k], cuenta);
            uint256 o = k * CAMPOS_POSICION;
            d[o] = p.supplyShares;
            d[o + 1] = p.borrowShares;
            d[o + 2] = p.collateral;
            if (preliqs[k] != address(0) && morpho.isAuthorized(cuenta, preliqs[k])) d[o + 3] = 1;
        }
    }

    function grifo(address grifo_, address cuenta, address[] calldata tokens) external view returns (uint256[] memory d) {
        uint256 n = tokens.length;
        d = new uint256[](n * CAMPOS_GRIFO);
        for (uint256 k; k < n; ++k) {
            uint256 o = k * CAMPOS_GRIFO;
            try IGrifoLente(grifo_).siguientePeticion(cuenta, tokens[k]) returns (uint256 s) {
                d[o] = s;
            } catch {}
            try ISaldoLente(tokens[k]).balanceOf(grifo_) returns (uint256 b) {
                d[o + 1] = b;
            } catch {}
        }
    }

    /* INTERNAS */

    function _mercado(IMorpho morpho, Id id, uint256[] memory d, uint256 o) internal view {
        Market memory m = morpho.market(id);
        d[o] = m.totalSupplyAssets;
        d[o + 1] = m.totalSupplyShares;
        d[o + 2] = m.totalBorrowAssets;
        d[o + 3] = m.totalBorrowShares;
        d[o + 4] = m.lastUpdate;
        d[o + 5] = m.fee;
        if (m.lastUpdate == 0) return; // el mercado no existe
        MarketParams memory mp = morpho.idToMarketParams(id);
        if (mp.irm != address(0)) {
            try IIrm(mp.irm).borrowRateView(mp, m) returns (uint256 tasa) {
                d[o + 6] = tasa;
            } catch {}
        }
        _oraculo(IOraculoLente(mp.oracle), d, o);
    }

    function _oraculo(IOraculoLente oraculo, uint256[] memory d, uint256 o) internal view {
        if (address(oraculo).code.length == 0) return;
        try oraculo.consultar() returns (uint256 precio, uint8 lectura, uint256 desviacion, uint256 frenoHasta) {
            d[o + 7] = 1;
            d[o + 8] = precio;
            d[o + 9] = lectura;
            d[o + 10] = desviacion;
            d[o + 11] = frenoHasta;
        } catch {
            return;
        }
        try oraculo.ema() returns (uint256 x) {
            d[o + 12] = x;
        } catch {}
        try oraculo.multiplicador() returns (uint256 x) {
            d[o + 13] = x;
        } catch {}
        try oraculo.cerradoPorGuardian() returns (bool c) {
            if (c) d[o + 14] = 1;
        } catch {}
        try oraculo.ventanaExclusiva() returns (uint256 inicio, uint256 fin) {
            d[o + 15] = inicio;
            d[o + 16] = fin;
        } catch {}
        try oraculo.UMBRAL_FRENO() returns (uint256 x) {
            d[o + 17] = x;
        } catch {}
        try oraculo.MAX_CONFIRMABLE() returns (uint256 x) {
            d[o + 18] = x;
        } catch {}
        try oraculo.MAX_EDAD() returns (uint256 x) {
            d[o + 19] = x;
        } catch {}
        try oraculo.fuentes() returns (address[] memory fs) {
            uint256 nf = fs.length < 3 ? fs.length : 3;
            d[o + 20] = fs.length;
            for (uint256 i; i < nf; ++i) {
                if (fs[i].code.length == 0) continue;
                try IFuenteLente(fs[i]).leer() returns (uint256 precio, uint256 fecha) {
                    d[o + 21 + 2 * i] = precio;
                    d[o + 22 + 2 * i] = fecha;
                } catch {}
            }
        } catch {}
    }
}

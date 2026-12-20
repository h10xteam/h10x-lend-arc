// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Script} from "forge-std/Script.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuentePizarra} from "../src/oraculo/FuentePizarra.sol";
import {FuenteCruzada} from "../src/oraculo/FuenteCruzada.sol";
import {FuenteChainlink} from "../src/oraculo/FuenteChainlink.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {FabricaPreLiquidacion} from "../src/plataforma/FabricaPreLiquidacion.sol";
import {EscudoH10X} from "../src/proteccion/EscudoH10X.sol";

interface IErc20Arc {
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address cuenta) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title V04Arc
/// @notice v0.4 sobre la plataforma ya desplegada (deployments/arc-testnet.json), sin tocar nada de lo que hay:
/// - EscudoH10X (protección automática de préstamos, para el agente protector);
/// - la fuente del euro: un feed de Chainlink en Arc si se da ARC_CHAINLINK_EURUSD, o si no el índice 1000 de la
///   pizarra Chainlink, que publica el alimentador con EUR/USD de Chainlink (leído en Arbitrum, como las acciones);
/// - mercados de préstamo en EURC para NVDA, AAPL, MSFT y SPY: mismas acciones, mismas fuentes de la acción divididas
///   por el euro (FuenteCruzada), mismo H10X Oracle, mismos grupos de LLTV, su pre-liquidación con subasta y el mismo
///   liquidador; liquidez en EURC de la cuenta de despliegue.
/// Escribe las direcciones en ARC_SALIDA (deployments/arc-testnet-v04.json).
contract V04Arc is Script {
    using MarketParamsLib for MarketParams;

    address internal constant EURC = 0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a;
    uint8 internal constant DECIMALES_EURC = 6;
    uint8 internal constant DECIMALES_ACCION = 8;
    uint256 internal constant WAD = 1e18;
    uint256 internal constant INDICE_EURUSD = 1000;
    uint256 internal constant N_MERCADOS = 11;

    // El euro: hasta 25 h (los feeds de divisas de Chainlink tienen latido de 24 h) y entre 0,5 y 2 $.
    uint256 internal constant MAX_EDAD_EURO = 25 hours;
    uint256 internal constant MIN_EURO = 0.5e18;
    uint256 internal constant MAX_EURO = 2e18;

    // Los mismos parámetros de oráculo y pre-liquidación que los mercados en USDC (PlataformaArc.s.sol).
    uint256 internal constant MIN_FUENTES = 1;
    uint256 internal constant MAX_EDAD = 900;
    uint256 internal constant MAX_DESACUERDO = 0.015e18;
    uint256 internal constant UMBRAL_FRENO = 0.05e18;
    uint256 internal constant VIDA_EMA = 3600;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant MAX_CONFIRMABLE = 0.45e18;
    uint256 internal constant EXCLUSIVA = 300;
    uint256 internal constant GRACIA = 900;
    uint256 internal constant PRE_LCF_1 = 0.1e18;
    uint256 internal constant PRE_LCF_2 = 0.5e18;
    uint256 internal constant PRE_LIF_1 = 1e18;
    uint256 internal constant PRE_LIF_2 = 1.05e18;
    uint256 internal constant DURACION = 300;
    uint256 internal constant CADUCIDAD = 600;

    struct Base {
        string valor;
        uint256 indice;
        string grupo;
        address token;
        address fuenteChainlink;
        address fuenteSodax;
    }

    struct MercadoEurc {
        Base b;
        address cruzadaChainlink;
        address cruzadaSodax;
        H10XOracle oraculo;
        MarketParams mp;
        PreLiquidacionSubasta preliq;
    }

    address internal yo;
    IMorpho internal morpho;
    address internal irm;
    LiquidadorSubasta internal liquidador;
    address internal pizarraChainlink;
    FabricaPreLiquidacion internal fabP;
    EscudoH10X public escudo;
    address public fuenteEuro;
    bool internal euroDeChainlink;
    uint256 internal liquidez;
    MercadoEurc[] internal mercados;

    function run() external {
        uint256 clave = vm.envUint("ARC_CLAVE");
        yo = vm.addr(clave);
        string memory salida = vm.envString("ARC_SALIDA");
        address feedEuro = vm.envOr("ARC_CHAINLINK_EURUSD", address(0));
        string memory json = vm.readFile("deployments/arc-testnet.json");
        require(keccak256(bytes(vm.parseJsonString(json, ".red"))) == keccak256("arc-testnet"), "no es arc-testnet");
        require(vm.parseJsonAddress(json, ".despliegue") == yo, "ARC_CLAVE no es la cuenta de despliegue");
        morpho = IMorpho(vm.parseJsonAddress(json, ".morpho"));
        irm = vm.parseJsonAddress(json, ".irm");
        liquidador = LiquidadorSubasta(vm.parseJsonAddress(json, ".liquidador"));
        pizarraChainlink = vm.parseJsonAddress(json, ".pizarraChainlink");
        require(IErc20Arc(EURC).decimals() == DECIMALES_EURC, "EURC: decimales");

        string[4] memory elegidos = [string("NVDA"), "AAPL", "MSFT", "SPY"];
        for (uint256 k; k < elegidos.length; ++k) {
            mercados.push().b = _base(json, elegidos[k]);
        }

        uint256 saldoEurc = IErc20Arc(EURC).balanceOf(yo);
        // Por defecto, el 90 % del EURC de la cuenta repartido entre los mercados (en céntimos).
        liquidez = vm.envOr("ARC_LIQUIDEZ_EURC", saldoEurc * 9 / 10 / mercados.length / 1e4 * 1e4);
        require(liquidez * mercados.length <= saldoEurc, "falta EURC en la cuenta de despliegue (faucet.circle.com)");
        require(yo.balance >= 3e18, "hacen falta al menos 3 USDC de gas en la cuenta de despliegue");

        vm.startBroadcast(clave);
        escudo = new EscudoH10X(address(morpho));
        fabP = new FabricaPreLiquidacion();
        if (feedEuro != address(0)) {
            fuenteEuro = address(new FuenteChainlink(feedEuro, MAX_EDAD_EURO));
            euroDeChainlink = true;
        } else {
            fuenteEuro = address(new FuentePizarra(pizarraChainlink, INDICE_EURUSD));
        }
        liquidador.prepararToken(EURC);
        for (uint256 k; k < mercados.length; ++k) {
            _mercado(mercados[k]);
        }
        if (liquidez > 0) IErc20Arc(EURC).approve(address(morpho), liquidez * mercados.length);
        for (uint256 k; k < mercados.length; ++k) {
            if (liquidez > 0) morpho.supply(mercados[k].mp, liquidez, 0, yo, "");
        }
        vm.stopBroadcast();

        _comprobar();
        vm.writeFile(salida, _json());
    }

    function _base(string memory json, string memory valor) internal view returns (Base memory b) {
        for (uint256 i; i < N_MERCADOS; ++i) {
            string memory r = string.concat(".mercados[", vm.toString(i), "]");
            if (keccak256(bytes(vm.parseJsonString(json, string.concat(r, ".valor")))) != keccak256(bytes(valor))) {
                continue;
            }
            b.valor = valor;
            b.indice = vm.parseJsonUint(json, string.concat(r, ".indice"));
            b.grupo = vm.parseJsonString(json, string.concat(r, ".grupo"));
            b.token = vm.parseJsonAddress(json, string.concat(r, ".token"));
            b.fuenteChainlink = vm.parseJsonAddress(json, string.concat(r, ".fuenteChainlink"));
            b.fuenteSodax = vm.parseJsonAddress(json, string.concat(r, ".fuenteSodax"));
            return b;
        }
        revert(string.concat("no hay mercado de ", valor, " en deployments/arc-testnet.json"));
    }

    function _mercado(MercadoEurc storage m) internal {
        (uint256 lltv, uint256 preLltv) = _grupo(m.b.grupo);
        m.cruzadaChainlink = address(new FuenteCruzada(m.b.fuenteChainlink, fuenteEuro, MAX_EDAD_EURO, MIN_EURO, MAX_EURO));
        m.cruzadaSodax = address(new FuenteCruzada(m.b.fuenteSodax, fuenteEuro, MAX_EDAD_EURO, MIN_EURO, MAX_EURO));

        H10XOracle.Config memory c;
        c.fuentes = new IFuente[](2);
        c.fuentes[0] = IFuente(m.cruzadaChainlink);
        c.fuentes[1] = IFuente(m.cruzadaSodax);
        c.minFuentes = MIN_FUENTES;
        c.maxEdad = MAX_EDAD;
        c.maxDesacuerdo = MAX_DESACUERDO;
        c.umbralFreno = UMBRAL_FRENO;
        c.vidaEma = VIDA_EMA;
        c.ventana = VENTANA;
        c.maxConfirmable = MAX_CONFIRMABLE;
        c.multiplicador = WAD;
        c.decimalesPrestamo = DECIMALES_EURC;
        c.decimalesGarantia = DECIMALES_ACCION;
        c.guardian = yo;
        c.subasta = address(liquidador);
        c.exclusiva = EXCLUSIVA;
        c.tokenPrestamo = EURC;
        c.tokenGarantia = m.b.token;
        c.gracia = GRACIA;
        m.oraculo = new H10XOracle(c);

        m.mp = MarketParams(EURC, m.b.token, address(m.oraculo), irm, lltv);
        morpho.createMarket(m.mp);
        m.preliq = PreLiquidacionSubasta(
            fabP.crear(
                address(morpho),
                m.mp.id(),
                PreLiquidationParams(preLltv, PRE_LCF_1, PRE_LCF_2, PRE_LIF_1, PRE_LIF_2, address(m.oraculo)),
                DURACION,
                CADUCIDAD
            )
        );
    }

    function _comprobar() internal view {
        require(address(escudo.MORPHO()) == address(morpho), "escudo: morpho");
        require(liquidador.preparado(EURC), "liquidador: EURC sin preparar");
        for (uint256 k; k < mercados.length; ++k) {
            MercadoEurc storage m = mercados[k];
            require(morpho.market(m.mp.id()).lastUpdate != 0, "mercado sin crear");
            require(m.oraculo.PRESTAMO() == EURC && m.oraculo.GARANTIA() == m.b.token, "oraculo: par");
            require(m.oraculo.SUBASTA() == address(liquidador), "oraculo: subasta");
            require(morpho.market(m.mp.id()).totalSupplyAssets == liquidez, "liquidez");
        }
    }

    function _grupo(string memory g) internal pure returns (uint256 lltv, uint256 preLltv) {
        bytes32 h = keccak256(bytes(g));
        if (h == keccak256("A")) return (0.625e18, 0.575e18);
        if (h == keccak256("B")) return (0.55e18, 0.5e18);
        if (h == keccak256("C")) return (0.5e18, 0.45e18);
        if (h == keccak256("fondos")) return (0.77e18, 0.72e18);
        revert("grupo desconocido");
    }

    function _par(string memory k, address v) internal pure returns (string memory) {
        return string.concat('"', k, '": "', vm.toString(v), '"');
    }

    function _json() internal view returns (string memory s) {
        s = string.concat(
            '{\n  "red": "arc-testnet",\n  "version": "0.4",\n  "bloque": ', vm.toString(block.number), ",\n  ",
            _par("eurc", EURC), ",\n  ",
            _par("escudo", address(escudo)), ",\n  ",
            _par("fuenteEuro", fuenteEuro), ",\n  ",
            '"tipoFuenteEuro": "', euroDeChainlink ? "chainlink-arc" : "pizarra", '",\n  ',
            '"indiceEuro": ', vm.toString(INDICE_EURUSD), ",\n  ",
            '"liquidezPorMercadoEurc": "', vm.toString(liquidez), '",\n  "mercadosEurc": [\n'
        );
        for (uint256 k; k < mercados.length; ++k) {
            MercadoEurc storage m = mercados[k];
            (uint256 lltv, uint256 preLltv) = _grupo(m.b.grupo);
            s = string.concat(
                s,
                '    {"valor": "', m.b.valor, '", "indice": ', vm.toString(m.b.indice), ', "grupo": "', m.b.grupo,
                '", "lltv": "', vm.toString(lltv), '", "preLltv": "', vm.toString(preLltv), '", '
            );
            s = string.concat(
                s,
                _par("token", m.b.token), ", ",
                _par("fuenteChainlink", m.cruzadaChainlink), ", ",
                _par("fuenteSodax", m.cruzadaSodax), ", ",
                _par("oraculo", address(m.oraculo)), ", ",
                _par("preliq", address(m.preliq)), ", ",
                '"id": "', vm.toString(Id.unwrap(m.mp.id())), '"}',
                k + 1 < mercados.length ? ",\n" : "\n"
            );
        }
        s = string.concat(s, "  ]\n}\n");
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Script} from "forge-std/Script.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuenteManual} from "../src/oraculo/FuenteManual.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {AccionPrueba} from "../src/plataforma/AccionPrueba.sol";

interface IUsdcDemo {
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title DemoArc
/// @notice v0.6, SOLO TESTNET: un mercado de demostración para ver las subastas holandesas y el keeper en marcha
/// cuando se quiera, sin esperar a que se mueva una acción de verdad. Sobre la plataforma ya desplegada
/// (deployments/arc-testnet.json), sin tocar nada de lo que hay:
/// - tDEMO, una acción de prueba sin valor (AccionPrueba, 8 decimales);
/// - su precio lo fija la cuenta de despliegue con una FuenteManual (empieza en 10 $): es lo único que la distingue de
///   un mercado normal, y la web lo marca como «demo, precio manual»;
/// - el mismo H10X Oracle, con tiempos cortos para que una demostración quepa en unos minutos: freno de 2 min,
///   exclusiva del LiquidadorSubasta de 3 min y gracia de 10; un precio vale 7 días (lo renueva scripts/demo.mjs);
/// - mercado de Morpho en USDC con LLTV del 62,5 % (grupo A), su pre-liquidación con subasta (preLLTV 57,5 %, la
///   bonificación sube del 0 % al 5 % en 5 min) y el mismo LiquidadorSubasta;
/// - liquidez y una posición de demostración de la propia cuenta: 1 tDEMO de garantía y 5,6 USDC de deuda (LTV 56 %,
///   justo por debajo de la franja), con la pre-liquidación autorizada. Una bajada del 3 % la mete en la franja (el
///   keeper abre la subasta y pre-liquida); una del 15 % la deja liquidable tras el freno (subasta del liquidador).
/// Escribe las direcciones en ARC_SALIDA (deployments/arc-testnet-demo.json).
contract DemoArc is Script {
    using MarketParamsLib for MarketParams;

    address internal constant USDC = 0x3600000000000000000000000000000000000000;
    uint8 internal constant DECIMALES_USDC = 6;
    uint8 internal constant DECIMALES_ACCION = 8;
    uint256 internal constant WAD = 1e18;

    uint256 internal constant LLTV = 0.625e18;
    uint256 internal constant PRE_LLTV = 0.575e18;

    // Oráculo de la demo: las mismas reglas que los demás, con tiempos cortos.
    uint256 internal constant MAX_EDAD = 7 days;
    uint256 internal constant MAX_DESACUERDO = 0.015e18;
    uint256 internal constant UMBRAL_FRENO = 0.05e18;
    uint256 internal constant VIDA_EMA = 600;
    uint256 internal constant VENTANA = 120;
    uint256 internal constant MAX_CONFIRMABLE = 0.45e18;
    uint256 internal constant EXCLUSIVA = 180;
    uint256 internal constant GRACIA = 600;

    // Pre-liquidación: la misma que los mercados de la plataforma.
    uint256 internal constant PRE_LCF_1 = 0.1e18;
    uint256 internal constant PRE_LCF_2 = 0.5e18;
    uint256 internal constant PRE_LIF_1 = 1e18;
    uint256 internal constant PRE_LIF_2 = 1.05e18;
    uint256 internal constant DURACION = 300;
    uint256 internal constant CADUCIDAD = 600;

    uint256 internal constant PRECIO_INICIAL = 10e18;
    uint256 internal constant SUMINISTRO = 1000e8;
    uint256 internal constant GARANTIA = 1e8;
    uint256 internal constant DEUDA = 5.6e6;

    address internal yo;
    IMorpho internal morpho;
    address internal irm;
    LiquidadorSubasta internal liquidador;
    uint256 internal liquidez;

    AccionPrueba public token;
    FuenteManual public fuente;
    H10XOracle public oraculo;
    MarketParams internal mp;
    PreLiquidacionSubasta public preliq;

    function run() external {
        uint256 clave = vm.envUint("ARC_CLAVE");
        yo = vm.addr(clave);
        string memory salida = vm.envString("ARC_SALIDA");
        string memory json = vm.readFile("deployments/arc-testnet.json");
        require(keccak256(bytes(vm.parseJsonString(json, ".red"))) == keccak256("arc-testnet"), "no es arc-testnet");
        require(vm.parseJsonAddress(json, ".despliegue") == yo, "ARC_CLAVE no es la cuenta de despliegue");
        morpho = IMorpho(vm.parseJsonAddress(json, ".morpho"));
        irm = vm.parseJsonAddress(json, ".irm");
        liquidador = LiquidadorSubasta(vm.parseJsonAddress(json, ".liquidador"));
        require(morpho.isLltvEnabled(LLTV), "Morpho no tiene el LLTV del 62,5 %");

        liquidez = vm.envOr("ARC_DEMO_LIQUIDEZ", uint256(7e6));
        require(liquidez >= DEUDA, "ARC_DEMO_LIQUIDEZ: menos que la deuda de la demo (5,6 USDC)");
        require(yo.balance >= liquidez * 1e12 + 2e18, "hace falta USDC en la cuenta de despliegue: la liquidez + 2 de gas");

        vm.startBroadcast(clave);
        token = new AccionPrueba("H10X Demo Stock (manual price, testnet)", "tDEMO", yo, SUMINISTRO);
        fuente = new FuenteManual(yo);
        fuente.fijar(PRECIO_INICIAL);

        H10XOracle.Config memory c;
        c.fuentes = new IFuente[](1);
        c.fuentes[0] = IFuente(address(fuente));
        c.minFuentes = 1;
        c.maxEdad = MAX_EDAD;
        c.maxDesacuerdo = MAX_DESACUERDO;
        c.umbralFreno = UMBRAL_FRENO;
        c.vidaEma = VIDA_EMA;
        c.ventana = VENTANA;
        c.maxConfirmable = MAX_CONFIRMABLE;
        c.multiplicador = WAD;
        c.decimalesPrestamo = DECIMALES_USDC;
        c.decimalesGarantia = DECIMALES_ACCION;
        c.guardian = yo;
        c.subasta = address(liquidador);
        c.exclusiva = EXCLUSIVA;
        c.tokenPrestamo = USDC;
        c.tokenGarantia = address(token);
        c.gracia = GRACIA;
        oraculo = new H10XOracle(c);
        oraculo.actualizar(); // primera EMA: sin ella price() revierte

        mp = MarketParams(USDC, address(token), address(oraculo), irm, LLTV);
        morpho.createMarket(mp);
        preliq = new PreLiquidacionSubasta(
            address(morpho),
            mp.id(),
            PreLiquidationParams(PRE_LLTV, PRE_LCF_1, PRE_LCF_2, PRE_LIF_1, PRE_LIF_2, address(oraculo)),
            DURACION,
            CADUCIDAD
        );
        liquidador.prepararToken(address(token));

        // Liquidez y la posición de demostración (garantía, deuda y la pre-liquidación autorizada).
        IUsdcDemo(USDC).approve(address(morpho), liquidez);
        morpho.supply(mp, liquidez, 0, yo, "");
        token.approve(address(morpho), GARANTIA);
        morpho.supplyCollateral(mp, GARANTIA, yo, "");
        morpho.borrow(mp, DEUDA, 0, yo, yo);
        morpho.setAuthorization(address(preliq), true);
        vm.stopBroadcast();

        _comprobar();
        vm.writeFile(salida, _json());
    }

    function _comprobar() internal view {
        Id id = mp.id();
        require(morpho.market(id).lastUpdate != 0, "mercado sin crear");
        require(oraculo.price() > 0, "el oraculo no da precio");
        require(oraculo.SUBASTA() == address(liquidador) && oraculo.GARANTIA() == address(token), "oraculo: par");
        require(liquidador.preparado(address(token)), "liquidador: tDEMO sin preparar");
        require(morpho.position(id, yo).borrowShares > 0 && morpho.position(id, yo).collateral == GARANTIA, "posicion");
        require(morpho.isAuthorized(yo, address(preliq)), "pre-liquidacion sin autorizar");
    }

    function _par(string memory k, address v) internal pure returns (string memory) {
        return string.concat('"', k, '": "', vm.toString(v), '"');
    }

    function _json() internal view returns (string memory) {
        string memory a = string.concat(
            '{\n  "red": "arc-testnet",\n  "version": "demo",\n  "bloque": ', vm.toString(block.number), ",\n  ",
            '"valor": "DEMO",\n  "nombre": "H10X Demo",\n  "grupo": "A",\n  ',
            '"lltv": "', vm.toString(LLTV), '",\n  "preLltv": "', vm.toString(PRE_LLTV), '",\n  ',
            _par("token", address(token)), ",\n  ",
            _par("fuente", address(fuente)), ",\n  ",
            _par("oraculo", address(oraculo)), ",\n  "
        );
        return string.concat(
            a,
            _par("preliq", address(preliq)), ",\n  ",
            _par("prestatario", yo), ",\n  ",
            '"id": "', vm.toString(Id.unwrap(mp.id())), '",\n  ',
            '"precioInicial": "', vm.toString(PRECIO_INICIAL), '",\n  "garantia": "', vm.toString(GARANTIA),
            '",\n  "deuda": "', vm.toString(DEUDA), '",\n  "liquidez": "', vm.toString(liquidez), '"\n}\n'
        );
    }
}

// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Script} from "forge-std/Script.sol";

import {IMorpho, Id, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {PizarraPrecios} from "../src/oraculo/PizarraPrecios.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {FabricaOraculos} from "../src/plataforma/FabricaOraculos.sol";
import {FabricaPreLiquidacion} from "../src/plataforma/FabricaPreLiquidacion.sol";
import {FabricaPizarra} from "../src/plataforma/FabricaPizarra.sol";
import {Actualizador} from "../src/plataforma/Actualizador.sol";
import {GrifoPorToken} from "../src/plataforma/GrifoPorToken.sol";
import {Lente} from "../src/plataforma/Lente.sol";
import {AccionPrueba} from "../src/plataforma/AccionPrueba.sol";

/// @notice Lo que se usa del USDC de Arc (interfaz ERC-20, 6 decimales).
interface IUsdcArc {
    function approve(address spender, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @title PlataformaArc
/// @author H10X team
/// @notice SOLO ARC TESTNET. Monta la plataforma de H10X Lend como la v0.7 de Hedera testnet:
/// - Morpho Blue y AdaptiveCurveIrm sin modificar (copia idéntica: Morpho no está en Arc testnet), con los LLTV de los
///   cuatro grupos de garantía;
/// - las 11 acciones de prueba (tNVDA…tGLD), con el USDC de Circle como token del préstamo;
/// - dos pizarras de precios (Chainlink y SODAX) cuyo único dueño es la cuenta del alimentador, y una fuente por valor
///   en cada una;
/// - por valor: H10X Oracle de dos fuentes con la exclusiva del LiquidadorSubasta, mercado de Morpho y
///   PreLiquidacionSubasta; el LiquidadorSubasta, compartido;
/// - Actualizador, Lente y GrifoPorToken (solo las acciones de prueba: el USDC lo da el grifo de Circle);
/// - opcional: liquidez de USDC en cada mercado y USDC para el gas del alimentador.
/// Los oráculos empiezan sin precio (Morpho no deja pedir prestado hasta que el alimentador publique y llame a
/// actualizar()); depositar en los mercados sí funciona.
/// @dev Entradas (variables de entorno; scripts/desplegar.sh las pone):
///   ARC_CLAVE              clave de la cuenta de despliegue (forge la lee del .env; nunca se imprime)
///   ARC_ALIMENTADOR        dirección de la cuenta del alimentador (dueña de las pizarras)
///   ARC_LIQUIDEZ_USDC      USDC por mercado, en unidades de 6 decimales (0: no deposita)
///   ARC_USDC_ALIMENTADOR   USDC nativo para el gas del alimentador, en unidades de 18 decimales (0: no envía)
///   ARC_SALIDA             fichero JSON con las direcciones (dentro de deployments/)
///   ARC_REANUDAR           true al reanudar un envío cortado: no comprueba el saldo inicial
contract PlataformaArc is Script {
    using MarketParamsLib for MarketParams;

    uint256 public constant CHAIN_ID_ARC_TESTNET = 5042002;
    address public constant USDC = 0x3600000000000000000000000000000000000000;
    uint8 internal constant DECIMALES_USDC = 6;
    uint8 internal constant DECIMALES_ACCION = 8;
    uint256 internal constant ACCION = 1e8;
    uint256 internal constant WAD = 1e18;

    // Grupos de garantía (los de Hedera v0.7): LLTV y preLLTV.
    uint256 internal constant GRUPO_A = 0;
    uint256 internal constant GRUPO_B = 1;
    uint256 internal constant GRUPO_C = 2;
    uint256 internal constant GRUPO_FONDOS = 3;

    // H10X Oracle de la plataforma (PLATAFORMA.oraculo en Hedera): freno de 15 min, exclusiva de 5 y gracia de 15.
    uint256 internal constant MIN_FUENTES = 1;
    uint256 internal constant MAX_EDAD = 900;
    uint256 internal constant MAX_DESACUERDO = 0.015e18;
    uint256 internal constant UMBRAL_FRENO = 0.05e18;
    uint256 internal constant VIDA_EMA = 3600;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant MAX_CONFIRMABLE = 0.45e18;
    uint256 internal constant EXCLUSIVA = 300;
    uint256 internal constant GRACIA = 900;

    // PreLiquidacionSubasta: del 10 % al 50 % de la deuda, bonificación del 0 % al 5 % en 5 minutos, caduca a los 10.
    uint256 internal constant PRE_LCF_1 = 0.1e18;
    uint256 internal constant PRE_LCF_2 = 0.5e18;
    uint256 internal constant PRE_LIF_1 = 1e18;
    uint256 internal constant PRE_LIF_2 = 1.05e18;
    uint256 internal constant DURACION = 300;
    uint256 internal constant CADUCIDAD = 600;

    // Grifo: una petición por token y día; fondos para 500 peticiones de cada token.
    uint256 internal constant ESPERA_GRIFO = 1 days;
    uint256 internal constant PETICIONES_GRIFO = 500;

    struct Valor {
        string ticker;
        string nombre;
        uint256 grupo;
        uint256 grifo; // tokens enteros por petición (unos 1.000 $)
    }

    struct Mercado {
        AccionPrueba token;
        address fuenteChainlink;
        address fuenteSodax;
        H10XOracle oraculo;
        MarketParams mp;
        PreLiquidacionSubasta preliq;
    }

    // Estado del despliegue (en el almacenamiento del script, para no agotar la pila).
    address internal yo;
    address internal alimentador;
    IMorpho public morpho;
    address public irm;
    LiquidadorSubasta public liquidador;
    FabricaOraculos internal fabO;
    FabricaPreLiquidacion internal fabP;
    FabricaPizarra internal fabZ;
    PizarraPrecios public pizarraChainlink;
    PizarraPrecios public pizarraSodax;
    Actualizador public actualizador;
    Lente public lente;
    GrifoPorToken public grifo;
    Valor[] internal valores;
    Mercado[] internal mercados;

    function numMercados() external view returns (uint256) {
        return mercados.length;
    }

    function mercado(uint256 i) external view returns (Mercado memory) {
        return mercados[i];
    }

    function run() external {
        require(block.chainid == CHAIN_ID_ARC_TESTNET, "solo Arc testnet (chain ID 5042002)");
        uint256 clave = vm.envUint("ARC_CLAVE");
        yo = vm.addr(clave);
        alimentador = vm.envAddress("ARC_ALIMENTADOR");
        uint256 liquidez = vm.envOr("ARC_LIQUIDEZ_USDC", uint256(0));
        uint256 gasAlimentador = vm.envOr("ARC_USDC_ALIMENTADOR", uint256(0));
        string memory salida = vm.envString("ARC_SALIDA");
        require(alimentador != address(0) && alimentador != yo, "el alimentador tiene que ser otra cuenta");
        require(mercados.length == 0, "este script ya se ha ejecutado");
        _catalogo();
        // Saldo nativo (18 decimales): la liquidez, el gas del alimentador y un margen de 2 USDC para el despliegue.
        uint256 necesario = liquidez * valores.length * 1e12 + gasAlimentador + 2e18;
        // Al reanudar un envío cortado (desplegar.sh --reanudar), forge puede volver a ejecutar el script: lo que ya se
        // envió no se vuelve a pagar, así que la comprobación del saldo no aplica.
        if (!vm.envOr("ARC_REANUDAR", false)) require(yo.balance >= necesario, "falta USDC en la cuenta de despliegue");

        vm.startBroadcast(clave);
        _nucleo();
        _precios();
        for (uint256 i; i < valores.length; ++i) {
            _mercado(i, liquidez);
        }
        _herramientas();
        if (gasAlimentador > 0) {
            (bool ok,) = alimentador.call{value: gasAlimentador}("");
            require(ok, "no se pudo enviar USDC al alimentador");
        }
        vm.stopBroadcast();

        _comprobar(liquidez);
        vm.writeFile(salida, _json(liquidez));
    }

    /* PASOS */

    /// @dev Las 11 acciones del Money Market de SODAX, con el índice de pizarra de Hedera (su posición aquí).
    function _catalogo() internal {
        valores.push(Valor("NVDA", "NVIDIA", GRUPO_A, 5));
        valores.push(Valor("AAPL", "Apple", GRUPO_A, 3));
        valores.push(Valor("MSFT", "Microsoft", GRUPO_A, 2));
        valores.push(Valor("GOOGL", "Alphabet", GRUPO_A, 3));
        valores.push(Valor("AMZN", "Amazon", GRUPO_A, 4));
        valores.push(Valor("META", "Meta Platforms", GRUPO_B, 2));
        valores.push(Valor("TSLA", "Tesla", GRUPO_A, 2));
        valores.push(Valor("SPCX", "SpaceX", GRUPO_C, 7));
        valores.push(Valor("SPY", "SPDR S&P 500 ETF", GRUPO_FONDOS, 2));
        valores.push(Valor("QQQ", "Invesco QQQ", GRUPO_FONDOS, 2));
        valores.push(Valor("GLD", "SPDR Gold Trust", GRUPO_A, 3));
    }

    function _nucleo() internal {
        morpho = IMorpho(_crear(abi.encodePacked(vm.getCode("Morpho.sol:Morpho"), abi.encode(yo))));
        irm = _crear(abi.encodePacked(vm.getCode("AdaptiveCurveIrm.sol:AdaptiveCurveIrm"), abi.encode(address(morpho))));
        morpho.enableIrm(irm);
        for (uint256 g; g < 4; ++g) {
            (uint256 lltv,) = _grupo(g);
            morpho.enableLltv(lltv);
        }
        liquidador = new LiquidadorSubasta(address(morpho), 0);
        liquidador.prepararToken(USDC);
        fabO = new FabricaOraculos();
        fabP = new FabricaPreLiquidacion();
        fabZ = new FabricaPizarra();
    }

    function _precios() internal {
        pizarraChainlink = PizarraPrecios(fabZ.crearPizarra(alimentador));
        pizarraSodax = PizarraPrecios(fabZ.crearPizarra(alimentador));
        uint256 n = valores.length;
        uint256[] memory indices = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            indices[i] = i;
        }
        address[] memory fCl = fabZ.crearFuentes(address(pizarraChainlink), indices);
        address[] memory fSo = fabZ.crearFuentes(address(pizarraSodax), indices);
        for (uint256 i; i < n; ++i) {
            Mercado storage m = mercados.push();
            m.fuenteChainlink = fCl[i];
            m.fuenteSodax = fSo[i];
        }
    }

    function _mercado(uint256 i, uint256 liquidez) internal {
        Valor memory v = valores[i];
        Mercado storage m = mercados[i];
        (uint256 lltv, uint256 preLltv) = _grupo(v.grupo);

        m.token = new AccionPrueba(
            string.concat("Test ", v.nombre, " (H10X Lend testnet)"),
            string.concat("t", v.ticker),
            yo,
            v.grifo * ACCION * PETICIONES_GRIFO * 2
        );

        H10XOracle.Config memory c;
        c.fuentes = new IFuente[](2);
        c.fuentes[0] = IFuente(m.fuenteChainlink);
        c.fuentes[1] = IFuente(m.fuenteSodax);
        c.minFuentes = MIN_FUENTES;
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
        c.tokenGarantia = address(m.token);
        c.gracia = GRACIA;
        m.oraculo = H10XOracle(fabO.crearOraculo(c));

        m.mp = MarketParams(USDC, address(m.token), address(m.oraculo), irm, lltv);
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
        liquidador.prepararToken(address(m.token));

        if (liquidez > 0) {
            IUsdcArc(USDC).approve(address(morpho), liquidez);
            morpho.supply(m.mp, liquidez, 0, yo, "");
        }
    }

    function _herramientas() internal {
        actualizador = new Actualizador();
        lente = new Lente();
        uint256 n = mercados.length;
        address[] memory tokens = new address[](n);
        uint256[] memory cantidades = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            tokens[i] = address(mercados[i].token);
            cantidades[i] = valores[i].grifo * ACCION;
        }
        grifo = new GrifoPorToken(tokens, cantidades, ESPERA_GRIFO);
        for (uint256 i; i < n; ++i) {
            mercados[i].token.transfer(address(grifo), cantidades[i] * PETICIONES_GRIFO);
        }
    }

    /* COMPROBACIONES (DESPUÉS DE ENVIAR, SOLO LECTURA) */

    function _comprobar(uint256 liquidez) internal view {
        require(address(morpho).code.length > 0 && irm.code.length > 0, "falta Morpho o el IRM");
        require(morpho.owner() == yo && morpho.isIrmEnabled(irm), "Morpho mal configurado");
        require(liquidador.preparado(USDC), "el LiquidadorSubasta no tiene preparado el USDC");
        require(pizarraChainlink.OWNER() == alimentador && pizarraSodax.OWNER() == alimentador, "pizarras de otro owner");
        for (uint256 i; i < mercados.length; ++i) {
            Mercado storage m = mercados[i];
            Id id = m.mp.id();
            (uint256 lltv, uint256 preLltv) = _grupo(valores[i].grupo);
            require(morpho.isLltvEnabled(lltv) && morpho.market(id).lastUpdate != 0, "mercado sin crear");
            H10XOracle o = m.oraculo;
            require(
                o.SUBASTA() == address(liquidador) && o.PRESTAMO() == USDC && o.GARANTIA() == address(m.token)
                    && o.VENTANA() == VENTANA && o.EXCLUSIVA() == EXCLUSIVA && o.GRACIA() == GRACIA && o.GUARDIAN() == yo
                    && o.fuentes().length == 2,
                "oraculo mal configurado"
            );
            require(Id.unwrap(m.preliq.ID()) == Id.unwrap(id), "pre-liquidacion de otro mercado");
            require(m.preliq.preLiquidationParams().preLltv == preLltv, "preLLTV equivocado");
            require(IUsdcArc(USDC).allowance(address(m.preliq), address(morpho)) > 0, "pre-liquidacion sin autorizar");
            require(liquidador.preparado(address(m.token)), "token sin preparar en el LiquidadorSubasta");
            require(morpho.market(id).totalSupplyAssets >= liquidez, "falta la liquidez");
            require(m.token.balanceOf(address(grifo)) == valores[i].grifo * ACCION * PETICIONES_GRIFO, "grifo sin fondos");
        }
    }

    /* AYUDAS */

    function _grupo(uint256 g) internal pure returns (uint256 lltv, uint256 preLltv) {
        if (g == GRUPO_A) return (0.625e18, 0.575e18);
        if (g == GRUPO_B) return (0.55e18, 0.5e18);
        if (g == GRUPO_C) return (0.5e18, 0.45e18);
        return (0.77e18, 0.72e18);
    }

    function _nombreGrupo(uint256 g) internal pure returns (string memory) {
        if (g == GRUPO_A) return "A";
        if (g == GRUPO_B) return "B";
        if (g == GRUPO_C) return "C";
        return "fondos";
    }

    /// @dev Crea un contrato desde su bytecode (Morpho y el IRM se compilan con solc 0.8.19 y no se pueden importar).
    function _crear(bytes memory codigo) internal returns (address a) {
        assembly ("memory-safe") {
            a := create(0, add(codigo, 0x20), mload(codigo))
        }
        require(a != address(0), "no se pudo crear el contrato");
    }

    function _par(string memory k, address v) internal pure returns (string memory) {
        return string.concat('"', k, '": "', vm.toString(v), '"');
    }

    function _json(uint256 liquidez) internal view returns (string memory s) {
        s = string.concat(
            '{\n  "red": "arc-testnet",\n  "chainId": 5042002,\n  ',
            _par("usdc", USDC), ",\n  ",
            _par("despliegue", yo), ",\n  ",
            _par("alimentador", alimentador), ",\n  ",
            _par("morpho", address(morpho)), ",\n  ",
            _par("irm", irm), ",\n  "
        );
        s = string.concat(
            s,
            _par("liquidador", address(liquidador)), ",\n  ",
            _par("pizarraChainlink", address(pizarraChainlink)), ",\n  ",
            _par("pizarraSodax", address(pizarraSodax)), ",\n  ",
            _par("actualizador", address(actualizador)), ",\n  ",
            _par("lente", address(lente)), ",\n  ",
            _par("grifo", address(grifo)), ",\n  "
        );
        s = string.concat(s, '"liquidezPorMercado": "', vm.toString(liquidez), '",\n  "mercados": [\n');
        for (uint256 i; i < mercados.length; ++i) {
            Mercado storage m = mercados[i];
            Valor memory v = valores[i];
            (uint256 lltv, uint256 preLltv) = _grupo(v.grupo);
            string memory separador = i + 1 < mercados.length ? string(",\n") : string("\n");
            s = string.concat(
                s,
                '    {"valor": "', v.ticker, '", "indice": ', vm.toString(i),
                ', "grupo": "', _nombreGrupo(v.grupo), '", "lltv": "', vm.toString(lltv),
                '", "preLltv": "', vm.toString(preLltv), '", "grifo": "', vm.toString(v.grifo * ACCION), '", '
            );
            s = string.concat(
                s,
                _par("token", address(m.token)), ", ",
                _par("fuenteChainlink", m.fuenteChainlink), ", ",
                _par("fuenteSodax", m.fuenteSodax), ", ",
                _par("oraculo", address(m.oraculo)), ", ",
                _par("preliq", address(m.preliq)), ", ",
                '"id": "', vm.toString(Id.unwrap(m.mp.id())), '"}',
                separador
            );
        }
        s = string.concat(s, "  ]\n}\n");
    }
}

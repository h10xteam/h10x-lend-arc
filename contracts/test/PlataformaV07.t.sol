// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, Id, MarketParams, Position} from "morpho-blue/interfaces/IMorpho.sol";
import {MarketParamsLib} from "morpho-blue/libraries/MarketParamsLib.sol";
import {PreLiquidationParams} from "morpho-blue/periphery/pre-liquidation/interfaces/IPreLiquidation.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuentePizarra} from "../src/oraculo/FuentePizarra.sol";
import {PizarraPrecios} from "../src/oraculo/PizarraPrecios.sol";
import {LiquidadorSubasta} from "../src/subasta/LiquidadorSubasta.sol";
import {PreLiquidacionSubasta} from "../src/subasta/PreLiquidacionSubasta.sol";
import {FabricaOraculos} from "../src/plataforma/FabricaOraculos.sol";
import {FabricaPreLiquidacion} from "../src/plataforma/FabricaPreLiquidacion.sol";
import {FabricaPizarra} from "../src/plataforma/FabricaPizarra.sol";
import {Actualizador} from "../src/plataforma/Actualizador.sol";
import {GrifoPorToken} from "../src/plataforma/GrifoPorToken.sol";
import {Lente} from "../src/plataforma/Lente.sol";
import {TokenArcPrueba} from "./mocks/TokenArcPrueba.sol";
import {OraculoPrueba} from "./mocks/OraculoPrueba.sol";

contract Revierte {
    function actualizar() external pure {
        revert("no");
    }
}

/// @notice Plataforma v0.7, como la monta scripts/testnet-plataforma.ts: muchos mercados cuyos oráculos leen sus
/// precios de dos pizarras (Chainlink y SODAX) a través de adaptadores, un actualizador por lotes, el grifo por
/// token y la lente que lee todo de una vez. Morpho sin modificar y tokens ERC-20 como los de Arc.
/// Morpho y el IRM se despliegan desde su artefacto: si filtras con --match-*, haz antes un forge build completo.
contract PlataformaV07Test is Test {
    using MarketParamsLib for MarketParams;

    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant EXCLUSIVA = 300;
    uint256 internal constant GRACIA = 900;
    uint256 internal constant MAX_EDAD = 900;
    uint256 internal constant N = 6;

    address internal OWNER = makeAddr("owner");
    address internal KEEPER = makeAddr("keeper");
    address internal USUARIO = makeAddr("usuario");
    address internal OTRO = makeAddr("otro");

    IMorpho internal morpho;
    address internal irm;
    TokenArcPrueba internal usdc;
    LiquidadorSubasta internal liq;
    FabricaOraculos internal fabO;
    FabricaPreLiquidacion internal fabP;
    FabricaPizarra internal fabZ;
    PizarraPrecios internal pzChainlink;
    PizarraPrecios internal pzSodax;
    Actualizador internal act;
    GrifoPorToken internal grifo;
    Lente internal lente;

    struct Mercado {
        TokenArcPrueba garantia;
        FuentePizarra chainlink;
        FuentePizarra sodax;
        H10XOracle oraculo;
        MarketParams mp;
        PreLiquidacionSubasta preliq;
    }

    Mercado[N] internal mercados;
    uint256[N] internal PRECIOS = [uint256(180), 650, 140, 650, 230, 95];

    function setUp() public {
        vm.warp(INICIO);

        morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(OWNER)));
        irm = deployCode("AdaptiveCurveIrm.sol:AdaptiveCurveIrm", abi.encode(address(morpho)));
        usdc = new TokenArcPrueba("Test USDC", "tUSDC", 6);

        liq = new LiquidadorSubasta(address(morpho), 0);
        liq.prepararToken(address(usdc));
        fabO = new FabricaOraculos();
        fabP = new FabricaPreLiquidacion();
        fabZ = new FabricaPizarra();
        pzChainlink = PizarraPrecios(fabZ.crearPizarra(KEEPER));
        pzSodax = PizarraPrecios(fabZ.crearPizarra(KEEPER));
        act = new Actualizador();
        lente = new Lente();

        uint256[] memory indices = new uint256[](N);
        for (uint256 i; i < N; ++i) {
            indices[i] = i;
        }
        address[] memory fcl = fabZ.crearFuentes(address(pzChainlink), indices);
        address[] memory fso = fabZ.crearFuentes(address(pzSodax), indices);

        vm.startPrank(OWNER);
        morpho.enableIrm(irm);
        morpho.enableLltv(0.625e18);
        vm.stopPrank();

        _publicar(pzSodax, PRECIOS);
        for (uint256 i; i < N; ++i) {
            Mercado storage m = mercados[i];
            m.garantia = new TokenArcPrueba("tX", "tX", 8);
            m.chainlink = FuentePizarra(fcl[i]);
            m.sodax = FuentePizarra(fso[i]);
            m.oraculo = H10XOracle(fabO.crearOraculo(_config(m)));
            m.mp = MarketParams(address(usdc), address(m.garantia), address(m.oraculo), irm, 0.625e18);
            morpho.createMarket(m.mp);
            m.preliq = PreLiquidacionSubasta(fabP.crear(address(morpho), m.mp.id(), _preParams(m), 300, 600));
            liq.prepararToken(address(m.garantia));
            usdc.mint(OWNER, 25_000e6);
            vm.startPrank(OWNER);
            usdc.approve(address(morpho), 25_000e6);
            morpho.supply(m.mp, 25_000e6, 0, OWNER, "");
            vm.stopPrank();
        }
        act.actualizar(_oraculos());

        address[] memory tokens = new address[](N + 1);
        uint256[] memory cantidades = new uint256[](N + 1);
        tokens[0] = address(usdc);
        cantidades[0] = 1_000e6;
        for (uint256 i; i < N; ++i) {
            tokens[i + 1] = address(mercados[i].garantia);
            cantidades[i + 1] = 5e8;
        }
        grifo = new GrifoPorToken(tokens, cantidades, 1 days);
        usdc.mint(address(grifo), 100_000e6);
        for (uint256 i; i < N; ++i) {
            mercados[i].garantia.mint(address(grifo), 1_000e8);
        }
    }

    /* AYUDAS */

    function _config(Mercado storage m) internal view returns (H10XOracle.Config memory c) {
        c.fuentes = new IFuente[](2);
        c.fuentes[0] = m.chainlink;
        c.fuentes[1] = m.sodax;
        c.minFuentes = 1;
        c.maxEdad = MAX_EDAD;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 3600;
        c.ventana = VENTANA;
        c.maxConfirmable = 0.45e18;
        c.multiplicador = 1e18;
        c.decimalesPrestamo = 6;
        c.decimalesGarantia = 8;
        c.guardian = OWNER;
        c.subasta = address(liq);
        c.exclusiva = EXCLUSIVA;
        c.tokenPrestamo = address(usdc);
        c.tokenGarantia = address(m.garantia);
        c.gracia = GRACIA;
    }

    function _preParams(Mercado storage m) internal view returns (PreLiquidationParams memory) {
        return PreLiquidationParams({
            preLltv: 0.575e18, preLCF1: 0.1e18, preLCF2: 0.5e18, preLIF1: 1e18, preLIF2: 1.05e18, preLiquidationOracle: address(m.oraculo)
        });
    }

    function _entrada(uint256 indice, uint256 precio18) internal pure returns (uint256) {
        return indice << 192 | precio18;
    }

    function _publicar(PizarraPrecios pz, uint256[N] memory dolares) internal {
        uint256[] memory e = new uint256[](N);
        for (uint256 i; i < N; ++i) {
            e[i] = _entrada(i, dolares[i] * 1e18);
        }
        vm.prank(KEEPER);
        pz.publicar(e);
    }

    function _oraculos() internal view returns (address[] memory os) {
        os = new address[](N);
        for (uint256 i; i < N; ++i) {
            os[i] = address(mercados[i].oraculo);
        }
    }

    function _ids() internal view returns (Id[] memory ids) {
        ids = new Id[](N);
        for (uint256 i; i < N; ++i) {
            ids[i] = mercados[i].mp.id();
        }
    }

    /* PIZARRA Y FUENTES */

    function test_pizarra_publicaPorLotesYCadaFuenteLeeLoSuyo() public {
        for (uint256 i; i < N; ++i) {
            (uint256 p, uint256 f) = mercados[i].sodax.leer();
            assertEq(p, PRECIOS[i] * 1e18);
            assertEq(f, INICIO);
            (p, f) = mercados[i].chainlink.leer();
            assertEq(p, 0, "Chainlink sin publicar");
            assertEq(f, 0);
            assertEq(mercados[i].oraculo.price(), PRECIOS[i] * 1e34);
        }
        // Un lote con solo dos valores no toca los demás.
        vm.warp(INICIO + 60);
        uint256[] memory e = new uint256[](2);
        e[0] = _entrada(1, 651e18);
        e[1] = _entrada(4, 229e18);
        vm.prank(KEEPER);
        vm.expectEmit(address(pzSodax));
        emit PizarraPrecios.Publicado(e);
        pzSodax.publicar(e);
        (uint256 p1, uint256 f1) = pzSodax.leer(1);
        (uint256 p0, uint256 f0) = pzSodax.leer(0);
        assertEq(p1, 651e18);
        assertEq(f1, INICIO + 60);
        assertEq(p0, 180e18);
        assertEq(f0, INICIO);
        uint256[] memory ids = new uint256[](3);
        ids[0] = 4;
        ids[1] = 0;
        ids[2] = 77;
        (uint256[] memory ps, uint256[] memory fs) = pzSodax.leerVarios(ids);
        assertEq(ps[0], 229e18);
        assertEq(fs[1], INICIO);
        assertEq(ps[2], 0, "indice sin publicar");
    }

    function test_pizarra_soloOwner() public {
        uint256[] memory e = new uint256[](1);
        e[0] = _entrada(0, 1e18);
        vm.prank(OTRO);
        vm.expectRevert(PizarraPrecios.SoloOwner.selector);
        pzSodax.publicar(e);
        vm.expectRevert(PizarraPrecios.DireccionCero.selector);
        new PizarraPrecios(address(0));
        vm.expectRevert(FuentePizarra.DireccionCero.selector);
        new FuentePizarra(address(0), 1);
    }

    function test_pizarra_precioCeroQuitaElPrecio() public {
        uint256[] memory e = new uint256[](1);
        e[0] = _entrada(2, 0);
        vm.prank(KEEPER);
        pzSodax.publicar(e);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        mercados[2].oraculo.price();
        assertEq(mercados[3].oraculo.price(), 650e34, "los demas siguen");
    }

    function testFuzz_pizarra_empaquetado(uint64 indice, uint192 precio, uint32 salto) public {
        vm.warp(INICIO + salto);
        uint256[] memory e = new uint256[](1);
        e[0] = uint256(indice) << 192 | precio;
        vm.prank(KEEPER);
        pzChainlink.publicar(e);
        (uint256 p, uint256 f) = pzChainlink.leer(indice);
        assertEq(p, precio);
        assertEq(f, INICIO + uint256(salto));
    }

    function test_fabrica_fuentesPorLotes() public {
        uint256[] memory muchas = new uint256[](17);
        vm.expectRevert(FabricaPizarra.Demasiadas.selector);
        fabZ.crearFuentes(address(pzSodax), muchas);
        assertEq(address(mercados[5].sodax.PIZARRA()), address(pzSodax));
        assertEq(mercados[5].sodax.INDICE(), 5);
        assertEq(pzSodax.OWNER(), KEEPER);
    }

    /* ORÁCULO CON DOS PIZARRAS */

    function test_oraculo_dosPizarras_acuerdoFrescuraYDesacuerdo() public {
        // Las dos coinciden: media.
        uint256[N] memory cl = PRECIOS;
        cl[0] = 181;
        _publicar(pzChainlink, cl);
        assertEq(mercados[0].oraculo.price(), 180.5e34);
        // Se separan más del 1,5 %: desacuerdo.
        cl[0] = 190;
        _publicar(pzChainlink, cl);
        vm.expectRevert(H10XOracle.FuentesEnDesacuerdo.selector);
        mercados[0].oraculo.price();
        // SODAX envejece y Chainlink sigue fresca: vale la de Chainlink (190 frente a una media de 180: freno).
        vm.warp(INICIO + MAX_EDAD + 1);
        cl[0] = 182;
        _publicar(pzChainlink, cl);
        assertEq(mercados[0].oraculo.price(), 182e34);
        // Las dos viejas: cerrado.
        vm.warp(INICIO + 2 * MAX_EDAD + 2);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        mercados[0].oraculo.price();
    }

    /* ACTUALIZADOR */

    function test_actualizador_variosYSigueSiUnoFalla() public {
        // Caída del 10 % en tres valores: el lote pone el freno a los tres.
        uint256[N] memory p = PRECIOS;
        p[0] = 162;
        p[2] = 126;
        p[5] = 85;
        vm.warp(INICIO + 60);
        _publicar(pzSodax, p);
        address[] memory os = new address[](N + 2);
        address[] memory base = _oraculos();
        for (uint256 i; i < N; ++i) {
            os[i] = base[i];
        }
        os[N] = OTRO; // sin código
        os[N + 1] = address(new Revierte());
        uint256 fallidos = act.actualizar(os);
        assertEq(fallidos, 2);
        assertEq(mercados[0].oraculo.frenoDesde(), INICIO + 60);
        assertEq(mercados[2].oraculo.frenoDesde(), INICIO + 60);
        assertEq(mercados[5].oraculo.frenoDesde(), INICIO + 60);
        assertEq(mercados[1].oraculo.frenoDesde(), 0);
        assertEq(mercados[1].oraculo.ema(), 650e18);
    }

    /* GRIFO POR TOKEN */

    function test_grifo_cadaTokenUnaVezAlDia() public {
        address nvda = address(mercados[0].garantia);
        vm.prank(USUARIO);
        grifo.pedir(nvda);
        assertEq(mercados[0].garantia.balanceOf(USUARIO), 5e8);
        assertEq(grifo.siguientePeticion(USUARIO, nvda), INICIO + 1 days);

        vm.prank(USUARIO);
        vm.expectRevert(abi.encodeWithSelector(GrifoPorToken.EsperaHasta.selector, nvda, INICIO + 1 days));
        grifo.pedir(nvda);

        // Otro token: su propia espera.
        vm.prank(USUARIO);
        grifo.pedir(address(usdc));
        assertEq(usdc.balanceOf(USUARIO), 1_000e6);

        vm.warp(INICIO + 1 days);
        vm.prank(USUARIO);
        grifo.pedir(nvda);
        assertEq(mercados[0].garantia.balanceOf(USUARIO), 10e8);
    }

    function test_grifo_tokenDesconocidoYTransferenciaFallida() public {
        vm.prank(USUARIO);
        vm.expectRevert(abi.encodeWithSelector(GrifoPorToken.TokenDesconocido.selector, OTRO));
        grifo.pedir(OTRO);
        // Si la transferencia falla (aquí, la cuenta bloqueada en el token, como con la lista de bloqueo de USDC),
        // revierte y no gasta el turno.
        address meta = address(mercados[1].garantia);
        mercados[1].garantia.bloquear(USUARIO, true);
        vm.prank(USUARIO);
        vm.expectRevert();
        grifo.pedir(meta);
        assertEq(grifo.ultimaPeticion(USUARIO, meta), 0);
        mercados[1].garantia.bloquear(USUARIO, false);
        vm.prank(USUARIO);
        grifo.pedir(meta);
    }

    function test_grifo_pedirVariosEsTodoONada() public {
        address[] memory ts = new address[](2);
        ts[0] = address(mercados[2].garantia);
        ts[1] = address(mercados[3].garantia);
        vm.prank(USUARIO);
        grifo.pedir(ts[1]);
        vm.prank(USUARIO);
        vm.expectPartialRevert(GrifoPorToken.EsperaHasta.selector);
        grifo.pedirVarios(ts);
        assertEq(mercados[2].garantia.balanceOf(USUARIO), 0, "nada si uno no puede");
        vm.warp(INICIO + 1 days);
        vm.prank(USUARIO);
        grifo.pedirVarios(ts);
        assertEq(mercados[2].garantia.balanceOf(USUARIO), 5e8);
        assertEq(mercados[3].garantia.balanceOf(USUARIO), 10e8);
    }

    function test_grifo_configInvalida() public {
        address[] memory ts = new address[](2);
        uint256[] memory cs = new uint256[](2);
        ts[0] = address(usdc);
        ts[1] = address(usdc);
        cs[0] = 1;
        cs[1] = 1;
        vm.expectRevert(GrifoPorToken.ConfigInvalida.selector);
        new GrifoPorToken(ts, cs, 1 days); // repetido
        ts[1] = address(0);
        vm.expectRevert(GrifoPorToken.ConfigInvalida.selector);
        new GrifoPorToken(ts, cs, 1 days);
        ts[1] = OTRO;
        cs[1] = 0;
        vm.expectRevert(GrifoPorToken.ConfigInvalida.selector);
        new GrifoPorToken(ts, cs, 1 days);
        cs[1] = 1;
        vm.expectRevert(GrifoPorToken.ConfigInvalida.selector);
        new GrifoPorToken(ts, cs, 0);
        (address[] memory tokens, uint256[] memory cantidades) = grifo.reparto();
        assertEq(tokens.length, N + 1);
        assertEq(cantidades[0], 1_000e6);
        assertEq(cantidades[N], 5e8);
    }

    /* LENTE */

    function test_lente_mercadosComoLasLecturasDirectas() public {
        // Una deuda para que haya interés, y Chainlink publicada en un valor.
        mercados[0].garantia.mint(USUARIO, 10e8);
        vm.startPrank(USUARIO);
        mercados[0].garantia.approve(address(morpho), 10e8);
        morpho.supplyCollateral(mercados[0].mp, 10e8, USUARIO, "");
        morpho.borrow(mercados[0].mp, 500e6, 0, USUARIO, USUARIO);
        morpho.setAuthorization(address(mercados[0].preliq), true);
        vm.stopPrank();
        uint256[N] memory cl = PRECIOS;
        _publicar(pzChainlink, cl);

        uint256 C = lente.CAMPOS_MERCADO();
        uint256[] memory d = lente.mercados(morpho, _ids());
        assertEq(d.length, N * C);
        for (uint256 i; i < N; ++i) {
            uint256 o = i * C;
            assertEq(d[o], 25_000e6, "depositado");
            assertEq(d[o + 7], 1, "H10X");
            assertEq(d[o + 8], PRECIOS[i] * 1e18, "precio");
            assertEq(d[o + 9], 0, "lectura Ok");
            assertEq(d[o + 12], PRECIOS[i] * 1e18, "ema");
            assertEq(d[o + 13], 1e18, "multiplicador");
            assertEq(d[o + 17], 0.05e18, "umbral");
            assertEq(d[o + 19], MAX_EDAD, "edad maxima");
            assertEq(d[o + 20], 2, "fuentes");
            assertEq(d[o + 21], PRECIOS[i] * 1e18, "chainlink");
            assertEq(d[o + 23], PRECIOS[i] * 1e18, "sodax");
            assertEq(d[o + 24], INICIO, "fecha sodax");
        }
        assertEq(d[2], 500e6, "prestado");
        assertGt(d[6], 0, "interes");

        uint256[] memory pos = lente.posiciones(morpho, USUARIO, _ids(), _preliqs());
        assertEq(pos.length, N * lente.CAMPOS_POSICION());
        assertEq(pos[2], 10e8, "garantia");
        assertGt(pos[1], 0, "deuda");
        assertEq(pos[3], 1, "pre-liquidacion autorizada");
        assertEq(pos[4 + 2], 0);

        address[] memory ts = new address[](2);
        ts[0] = address(usdc);
        ts[1] = address(mercados[1].garantia);
        vm.prank(USUARIO);
        grifo.pedir(address(usdc));
        uint256[] memory g = lente.grifo(address(grifo), USUARIO, ts);
        assertEq(g[0], INICIO + 1 days);
        assertEq(g[1], 100_000e6 - 1_000e6);
        assertEq(g[2], 0);
        assertEq(g[3], 1_000e8);
    }

    function test_lente_noFallaConMercadosRarosOInexistentes() public {
        // Un mercado con un oráculo que no es H10X y otro que no existe: ceros, sin revertir.
        OraculoPrueba simple = new OraculoPrueba();
        simple.fijar(1e36);
        MarketParams memory mp = MarketParams(address(usdc), address(mercados[0].garantia), address(simple), irm, 0.625e18);
        morpho.createMarket(mp);
        Id[] memory ids = new Id[](2);
        ids[0] = mp.id();
        ids[1] = Id.wrap(keccak256("no existe"));
        uint256[] memory d = lente.mercados(morpho, ids);
        uint256 C = lente.CAMPOS_MERCADO();
        assertEq(d[7], 0, "no es H10X");
        assertGt(d[4], 0, "existe");
        assertEq(d[C + 4], 0, "no existe");
        assertEq(d[C + 7], 0);
    }

    function _preliqs() internal view returns (address[] memory ps) {
        ps = new address[](N);
        for (uint256 i; i < N; ++i) {
            ps[i] = address(mercados[i].preliq);
        }
    }

    /* RECORRIDO DE UN USUARIO EN UN MERCADO DE LA PIZARRA */

    function test_flujo_grifoDepositarPedirFrenoYSubasta() public {
        Mercado storage m = mercados[0];
        address[] memory ts = new address[](2);
        ts[0] = address(usdc);
        ts[1] = address(m.garantia);
        vm.prank(USUARIO);
        grifo.pedirVarios(ts);
        vm.startPrank(USUARIO);
        m.garantia.approve(address(morpho), 5e8);
        morpho.supplyCollateral(m.mp, 5e8, USUARIO, "");
        morpho.borrow(m.mp, 550e6, 0, USUARIO, USUARIO); // LTV 61,1 % a 180 $
        vm.stopPrank();

        // Caída del 12 % en la pizarra: freno, exclusiva y subasta, como con las fuentes manuales.
        uint256[N] memory p = PRECIOS;
        p[0] = 158;
        vm.warp(INICIO + 60);
        _publicar(pzSodax, p);
        act.actualizar(_oraculos());
        uint256 inicioEx = m.oraculo.frenoDesde() + VENTANA;
        vm.warp(inicioEx + 30);
        _publicar(pzSodax, p);
        address bot = makeAddr("bot");
        usdc.mint(bot, 10_000e6);
        vm.startPrank(bot);
        usdc.approve(address(liq), 10_000e6);
        (uint256 paraBot,, uint256 devuelto) = liq.liquidar(m.mp, USUARIO, 1e8, 0, bot);
        vm.stopPrank();
        assertGt(paraBot, 0);
        assertGt(devuelto, 0, "el resto vuelve al prestatario");
    }
}

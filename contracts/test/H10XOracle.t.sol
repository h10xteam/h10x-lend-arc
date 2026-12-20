// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {Test} from "forge-std/Test.sol";

import {IMorpho, MarketParams} from "morpho-blue/interfaces/IMorpho.sol";

import {H10XOracle} from "../src/oraculo/H10XOracle.sol";
import {IFuente} from "../src/oraculo/IFuente.sol";
import {FuenteManual} from "../src/oraculo/FuenteManual.sol";
import {FuentePyth} from "../src/oraculo/FuentePyth.sol";
import {PythPrueba} from "./mocks/PythPrueba.sol";
import {TokenPrueba} from "./mocks/TokenPrueba.sol";

/// @notice Fuente con la fecha que le digas: un proveedor con el reloj mal o un informe con la hora adelantada.
contract FuenteConFecha is IFuente {
    uint256 public precio18;
    uint256 public fecha;

    function fijar(uint256 nuevoPrecio18, uint256 nuevaFecha) external {
        precio18 = nuevoPrecio18;
        fecha = nuevaFecha;
    }

    function leer() external view returns (uint256, uint256) {
        return (precio18, fecha);
    }
}

/// @notice H10XOracle: mediana y acuerdo de fuentes, frescura, freno con ventana, eventos corporativos con un
/// guardián que no puede poner precios, la fuente de Pyth y el oráculo dentro de un mercado de Morpho.
/// Morpho sin modificar se despliega desde su artefacto: si filtras con --match-*, haz antes un forge build completo.
contract H10XOracleTest is Test {
    uint256 internal constant INICIO = 1_800_000_000;
    uint256 internal constant VENTANA = 900;
    uint256 internal constant GRACIA = 900;
    uint256 internal constant MAX_EDAD = 120;

    address internal GUARDIAN = makeAddr("guardian");
    address internal OTRO = makeAddr("otro");

    FuenteManual internal f1;
    FuenteManual internal f2;
    FuenteManual internal f3;

    function setUp() public {
        vm.warp(INICIO);
        f1 = new FuenteManual(address(this));
        f2 = new FuenteManual(address(this));
        f3 = new FuenteManual(address(this));
    }

    /* AYUDAS */

    function _config(uint256 n, uint256 minFuentes, address guardian) internal view returns (H10XOracle.Config memory c) {
        c.fuentes = new IFuente[](n);
        FuenteManual[3] memory todas = [f1, f2, f3];
        for (uint256 i; i < n; ++i) c.fuentes[i] = todas[i];
        c.minFuentes = minFuentes;
        c.maxEdad = MAX_EDAD;
        c.maxDesacuerdo = 0.015e18;
        c.umbralFreno = 0.05e18;
        c.vidaEma = 3600;
        c.ventana = VENTANA;
        c.maxConfirmable = guardian == address(0) ? type(uint256).max : 0.45e18;
        c.multiplicador = 1e18;
        c.decimalesPrestamo = 6;
        c.decimalesGarantia = 8;
        c.guardian = guardian;
        c.gracia = GRACIA;
    }

    function _oraculo(uint256 n, uint256 minFuentes) internal returns (H10XOracle) {
        return new H10XOracle(_config(n, minFuentes, GUARDIAN));
    }

    /// @dev Las dos primeras fuentes al mismo precio (en dólares enteros, 18 decimales).
    function _precio(uint256 dolares) internal {
        f1.fijar(dolares * 1e18);
        f2.fijar(dolares * 1e18);
    }

    function _iniciado(uint256 dolares) internal returns (H10XOracle o) {
        o = _oraculo(2, 2);
        _precio(dolares);
        o.actualizar();
    }

    /* ESCALA Y FUENTES */

    function test_escala_unaFuente() public {
        H10XOracle o = _oraculo(1, 1);
        f1.fijar(180e18);
        vm.expectRevert(H10XOracle.SinIniciar.selector);
        o.price();
        o.actualizar();
        assertEq(o.price(), 180e34, "180 $ con prestamo de 6 decimales y garantia de 8");
    }

    function testFuzz_escala(uint256 precio18, uint8 decPrestamo, uint8 decGarantia) public {
        precio18 = bound(precio18, 1e12, 1e30);
        decPrestamo = uint8(bound(decPrestamo, 0, 18));
        decGarantia = uint8(bound(decGarantia, 0, 18 + uint256(decPrestamo)));
        H10XOracle.Config memory c = _config(1, 1, GUARDIAN);
        c.decimalesPrestamo = decPrestamo;
        c.decimalesGarantia = decGarantia;
        H10XOracle o = new H10XOracle(c);
        f1.fijar(precio18);
        o.actualizar();
        assertEq(o.price(), precio18 * 10 ** (18 + uint256(decPrestamo) - decGarantia));
    }

    function test_dosFuentes_mediaYDesacuerdo() public {
        H10XOracle o = _oraculo(2, 2);
        f1.fijar(180e18);
        f2.fijar(181e18);
        o.actualizar();
        assertEq(o.ema(), 180.5e18, "media de las dos");
        assertEq(o.price(), 180.5e34);

        f2.fijar(185e18); // 2,8 % de diferencia: más del 1,5 %
        vm.expectRevert(H10XOracle.FuentesEnDesacuerdo.selector);
        o.price();
        o.actualizar(); // no cambia nada
        assertEq(o.ema(), 180.5e18);
    }

    function test_tresFuentes_medianaIgnoraUnaFuenteLoca() public {
        H10XOracle o = _oraculo(3, 2);
        f1.fijar(180e18);
        f2.fijar(181e18);
        f3.fijar(250e18);
        o.actualizar();
        assertEq(o.price(), 181e34, "mediana");

        f1.fijar(180e18);
        f2.fijar(220e18);
        f3.fijar(260e18);
        vm.expectRevert(H10XOracle.FuentesEnDesacuerdo.selector);
        o.price();
    }

    function test_frescura_mercadoCerrado() public {
        H10XOracle o = _iniciado(180);
        vm.warp(block.timestamp + MAX_EDAD + 1); // fin de semana: nadie publica
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();

        f1.fijar(180e18); // solo una fuente fresca y hacen falta dos
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();

        f2.fijar(0); // precio 0 = la fuente no tiene precio
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();

        f2.fijar(180e18);
        assertEq(o.price(), 180e34);
    }

    function test_frescura_unaDeTresVieja() public {
        H10XOracle o = _oraculo(3, 2);
        f1.fijar(180e18);
        f2.fijar(180e18);
        f3.fijar(180e18);
        o.actualizar();
        vm.warp(block.timestamp + MAX_EDAD + 1);
        f1.fijar(181e18);
        f2.fijar(181e18);
        assertEq(o.price(), 181e34, "f3 vieja no cuenta");
    }

    /// v0.7.1 (R-4): una fuente con la fecha adelantada más de MAX_ADELANTO no cuenta. Antes tenía edad 0 y su
    /// precio seguía fresco para siempre, aunque nadie volviera a publicar.
    function test_frescura_fechaFuturaNoCuenta() public {
        FuenteConFecha futura = new FuenteConFecha();
        H10XOracle.Config memory c = _config(1, 1, GUARDIAN);
        c.fuentes[0] = futura;
        H10XOracle o = new H10XOracle(c);
        assertEq(o.MAX_ADELANTO(), 60);

        futura.fijar(180e18, block.timestamp + 365 days);
        o.actualizar();
        assertEq(o.ema(), 0, "no se inicia con un precio del futuro");
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();

        // Un adelanto pequeño (relojes que no van a la par) sí cuenta, y caduca como cualquier otro.
        futura.fijar(180e18, block.timestamp + 60);
        o.actualizar();
        assertEq(o.price(), 180e34);
        vm.warp(block.timestamp + 60 + MAX_EDAD + 1);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();

        // Con dos fuentes, la adelantada se descarta y la otra sola no basta (hacen falta dos).
        c = _config(2, 2, GUARDIAN);
        c.fuentes[1] = futura;
        H10XOracle o2 = new H10XOracle(c);
        f1.fijar(180e18);
        futura.fijar(180e18, block.timestamp + 61);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o2.price();
    }

    /* FRENO */

    function test_freno_aplicaLaCaidaConRetraso() public {
        H10XOracle o = _iniciado(180);
        _precio(162); // -10 %

        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        o.price();

        o.actualizar();
        assertEq(o.frenoDesde(), block.timestamp);
        uint256 fin = block.timestamp + VENTANA;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, fin));
        o.price();

        vm.warp(fin - 1);
        _precio(162);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, fin));
        o.price();

        vm.warp(fin);
        _precio(162);
        assertEq(o.price(), 162e34, "pasada la ventana, el precio vale aunque nadie haya confirmado");
        o.actualizar();
        assertEq(o.frenoDesde(), 0);
        assertEq(o.ema(), 162e18);
    }

    function test_freno_errorDeUnMomentoSeFiltra() public {
        H10XOracle o = _iniciado(180);
        _precio(150);
        o.actualizar();
        assertGt(o.frenoDesde(), 0);

        vm.warp(block.timestamp + 60);
        _precio(179); // vuelve: era un error
        assertEq(o.price(), 179e34);
        o.actualizar();
        assertEq(o.frenoDesde(), 0, "freno quitado sin esperar la ventana");
    }

    function test_freno_caidaQueSigueSeAplicaAlFinalDeLaVentana() public {
        // Con el alimentador, el oráculo ve la caída en pasos pequeños: el freno la acompaña y la ventana no vuelve a
        // empezar.
        H10XOracle o = _iniciado(180);
        _precio(165);
        o.actualizar();
        // Horas desde el almacenamiento: con via-IR, block.timestamp puede volver a leerse tras vm.warp.
        uint256 t = o.frenoDesde();
        uint256 fin = t + VENTANA;
        uint256[3] memory pasos = [uint256(160), 155, 150];
        for (uint256 i; i < pasos.length; ++i) {
            t += 240;
            vm.warp(t);
            _precio(pasos[i]); // −3 % cada vez: el freno lo apunta
            o.actualizar();
            assertEq(o.frenoDesde(), fin - VENTANA, "la ventana no vuelve a empezar");
            assertEq(o.precioFreno(), pasos[i] * 1e18);
        }
        vm.warp(fin);
        _precio(146);
        assertEq(o.price(), 146e34);
    }

    function test_freno_saltoQueElFrenoNoVio_frenoNuevo() public {
        // Un salto de más del 5 % desde el último precio que vio el freno es otro movimiento: hace falta su propio
        // freno, aunque el primero ya haya acabado.
        H10XOracle o = _iniciado(180);
        _precio(165);
        o.actualizar();
        uint256 fin = o.frenoDesde() + VENTANA;
        vm.warp(fin);
        _precio(150); // −9 % desde 165, sin un actualizar() en medio
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        o.price();
        (,,, uint256 frenoHasta) = o.consultar();
        assertEq(frenoHasta, 0, "consultar: el freno no vale para este precio");

        o.actualizar();
        assertEq(o.frenoDesde(), fin, "freno nuevo");
        assertEq(o.precioFreno(), 150e18);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, fin + VENTANA));
        o.price();
        vm.warp(fin + VENTANA);
        _precio(150);
        assertEq(o.price(), 150e34);
    }

    function test_freno_caducaSinActualizar() public {
        // Acabado el freno, el precio vale durante GRACIA segundos sin un actualizar(); después, freno nuevo.
        H10XOracle o = _iniciado(180);
        _precio(165);
        o.actualizar();
        uint256 desde = o.frenoDesde();
        vm.warp(desde + VENTANA + GRACIA);
        _precio(165);
        assertEq(o.price(), 165e34, "dentro del plazo de gracia");
        vm.warp(desde + VENTANA + GRACIA + 1);
        _precio(165);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        o.price();
        o.actualizar();
        assertEq(o.frenoDesde(), desde + VENTANA + GRACIA + 1, "freno nuevo, no se acepta un precio de un freno caducado");
    }

    function test_freno_huecoDelLunesConElFrenoDelViernes() public {
        // Un freno puesto antes del cierre que nadie quitó (las fuentes caducan y el mercado cierra) no deja pasar el
        // hueco de la apertura siguiente: el primer actualizar() pone un freno nuevo.
        H10XOracle o = _iniciado(180);
        _precio(170);
        vm.warp(block.timestamp + 60);
        _precio(170);
        o.actualizar(); // −5,6 %: freno
        uint256 lunes = o.frenoDesde() + 3 days;
        assertGt(lunes, 3 days);
        vm.warp(lunes);
        vm.expectRevert(H10XOracle.MercadoCerrado.selector);
        o.price();
        _precio(150); // −16,7 % de hueco
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, 0));
        o.price();
        o.actualizar();
        assertEq(o.frenoDesde(), lunes, "freno nuevo en la apertura");
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, lunes + VENTANA));
        o.price();
    }

    function test_freno_eventoCorporativoNoCaduca() public {
        // Un evento corporativo espera al guardián: el freno no caduca ni se renueva solo.
        H10XOracle o = _iniciado(180);
        _precio(18); // split 10:1
        o.actualizar();
        uint256 desde = o.frenoDesde();
        vm.warp(desde + VENTANA + GRACIA + 3600);
        _precio(18);
        o.actualizar();
        assertEq(o.frenoDesde(), desde, "sigue el mismo freno");
        vm.expectPartialRevert(H10XOracle.EventoCorporativo.selector);
        o.price();
        vm.prank(GUARDIAN);
        o.ajustarMultiplicador(10e18);
        assertEq(o.price(), 180e34);
        assertEq(o.precioFreno(), 0);
    }

    function test_ema_siguePasosPequenos() public {
        H10XOracle o = _iniciado(100);
        uint256 dolares = 100;
        uint256 t = block.timestamp; // con via-IR, block.timestamp puede quedarse fijo tras vm.warp en un bucle
        for (uint256 i; i < 6; ++i) {
            t += 600;
            vm.warp(t);
            dolares += 1; // +1 % cada 10 minutos: +6 % en una hora sin freno
            _precio(dolares);
            o.actualizar();
            assertEq(o.frenoDesde(), 0, "sin freno");
            o.price();
        }
        assertGt(o.ema(), 100e18);
        assertLt(o.ema(), 106e18);
    }

    function test_ema_tendenciaFuerteActivaElFreno() public {
        H10XOracle o = _iniciado(100);
        uint256 dolares = 100;
        uint256 frenos;
        uint256 t = block.timestamp;
        for (uint256 i; i < 6; ++i) {
            t += 600;
            vm.warp(t);
            dolares += 2; // +2 % cada 10 minutos: la EMA de una hora se queda atrás
            _precio(dolares);
            o.actualizar();
            if (o.frenoDesde() != 0) frenos++;
        }
        assertGt(frenos, 0, "una subida del 12 % en una hora pasa por la ventana");
    }

    function test_ema_trasUnFinDeSemanaSinHueco() public {
        H10XOracle o = _iniciado(180);
        vm.warp(block.timestamp + 2 days);
        _precio(184); // +2,2 %: dentro del umbral
        assertEq(o.price(), 184e34);
        o.actualizar();
        assertEq(o.ema(), 184e18, "con mas de una vida de EMA, la EMA salta al precio");
    }

    /* EVENTOS CORPORATIVOS */

    function test_split_noSeAceptaSolo_yElGuardianAjusta() public {
        H10XOracle o = _iniciado(180);
        _precio(18); // split 10:1
        o.actualizar();
        vm.warp(block.timestamp + VENTANA + 1);
        _precio(18);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.EventoCorporativo.selector, 0.9e18));
        o.price();
        o.actualizar();
        assertGt(o.frenoDesde(), 0, "sigue frenado");

        vm.prank(OTRO);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        o.ajustarMultiplicador(10e18);

        vm.prank(GUARDIAN);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.FueraDeBanda.selector, 0.1e18));
        o.ajustarMultiplicador(9e18); // 162 $: un 10 % por debajo, para forzar liquidaciones

        vm.prank(GUARDIAN);
        o.ajustarMultiplicador(10e18);
        assertEq(o.multiplicador(), 10e18);
        assertEq(o.price(), 180e34);
        assertEq(o.frenoDesde(), 0);
    }

    function test_guardian_noPuedeAjustarSinEvento() public {
        H10XOracle o = _iniciado(180);
        vm.prank(GUARDIAN);
        vm.expectRevert(H10XOracle.SinEventoCorporativo.selector);
        o.ajustarMultiplicador(0.96e18); // sin evento: no puede bajar el precio un 4 %

        _precio(160); // -11 %: freno normal, no un evento corporativo
        o.actualizar();
        vm.warp(block.timestamp + VENTANA);
        _precio(160);
        vm.prank(GUARDIAN);
        vm.expectRevert(H10XOracle.SinEventoCorporativo.selector);
        o.aceptarMovimiento();
    }

    function test_guardian_aceptaUnMovimientoReal() public {
        H10XOracle o = _iniciado(180);
        _precio(90); // -50 %, de verdad
        o.actualizar();
        vm.warp(block.timestamp + VENTANA);
        _precio(90);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.EventoCorporativo.selector, 0.5e18));
        o.price();
        vm.prank(GUARDIAN);
        o.aceptarMovimiento();
        assertEq(o.price(), 90e34);
    }

    function test_sinGuardian_todoSeAceptaTrasLaVentana() public {
        H10XOracle o = new H10XOracle(_config(2, 2, address(0)));
        _precio(180);
        o.actualizar();
        _precio(18);
        o.actualizar();
        vm.warp(block.timestamp + VENTANA);
        _precio(18);
        assertEq(o.price(), 18e34);
        vm.prank(OTRO);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        o.cerrarPorEmergencia(true);
    }

    function test_cierreDeEmergencia() public {
        H10XOracle o = _iniciado(180);
        vm.prank(OTRO);
        vm.expectRevert(H10XOracle.SoloGuardian.selector);
        o.cerrarPorEmergencia(true);
        vm.prank(GUARDIAN);
        o.cerrarPorEmergencia(true);
        vm.expectRevert(H10XOracle.CerradoPorGuardian.selector);
        o.price();
        vm.prank(GUARDIAN);
        o.cerrarPorEmergencia(false);
        assertEq(o.price(), 180e34);
    }

    function test_configInvalida() public {
        H10XOracle.Config memory c = _config(2, 2, GUARDIAN);
        c.minFuentes = 3;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "minFuentes"));
        new H10XOracle(c);

        c = _config(2, 2, GUARDIAN);
        c.fuentes[1] = c.fuentes[0];
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "fuente repetida"));
        new H10XOracle(c);

        c = _config(2, 2, GUARDIAN);
        c.umbralFreno = c.maxConfirmable;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "umbralFreno"));
        new H10XOracle(c);

        c = _config(2, 2, address(0));
        c.maxConfirmable = 0.45e18;
        vm.expectRevert(
            abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "sin guardian, maxConfirmable debe ser infinito")
        );
        new H10XOracle(c);

        c = _config(2, 2, GUARDIAN);
        c.gracia = 0;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "gracia"));
        new H10XOracle(c);

        c = _config(2, 2, GUARDIAN);
        c.gracia = 1 days + 1;
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "gracia"));
        new H10XOracle(c);

        c = _config(2, 2, GUARDIAN);
        c.fuentes = new IFuente[](4);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.ConfigInvalida.selector, "fuentes: de 1 a 3"));
        new H10XOracle(c);
    }

    /* FUENTE DE PYTH */

    function test_fuentePyth() public {
        PythPrueba pyth = new PythPrueba();
        bytes32 id = keccak256("Equity.US.NVDA/USD");
        FuentePyth fuente = new FuentePyth(address(pyth), id, 100); // confianza de hasta el 1 %

        (uint256 precio, uint256 fecha) = fuente.leer();
        assertEq(precio, 0, "feed inexistente: sin precio");

        pyth.fijar(id, 180_12345678, 1_000_000, -8, block.timestamp - 5);
        (precio, fecha) = fuente.leer();
        assertEq(precio, 180.12345678e18);
        assertEq(fecha, block.timestamp - 5);

        pyth.fijar(id, 18_012_345, 1_000, -5, block.timestamp);
        (precio,) = fuente.leer();
        assertEq(precio, 180.12345e18, "expo -5");

        pyth.fijar(id, 180_00000000, 2_00000000, -8, block.timestamp); // confianza de 2 $ sobre 180: 1,1 %
        (precio,) = fuente.leer();
        assertEq(precio, 0, "confianza demasiado ancha");

        pyth.fijar(id, -1, 0, -8, block.timestamp);
        (precio,) = fuente.leer();
        assertEq(precio, 0, "precio negativo");

        // Dentro del oráculo, junto a una fuente manual.
        pyth.fijar(id, 180_00000000, 10_000_000, -8, block.timestamp);
        H10XOracle.Config memory c = _config(2, 2, GUARDIAN);
        c.fuentes[1] = fuente;
        H10XOracle o = new H10XOracle(c);
        f1.fijar(180.5e18);
        o.actualizar();
        assertEq(o.price(), 180.25e34);
    }

    /* DENTRO DE MORPHO */

    function test_morpho_frenoRetrasaLaLiquidacion_yUnSplitNoLiquidaANadie() public {
        address owner = makeAddr("owner");
        address prestamista = makeAddr("prestamista");
        address prestatario = makeAddr("prestatario");
        address liquidador = makeAddr("liquidador");
        uint256 lltv = 0.5e18; // grupo C

        IMorpho morpho = IMorpho(deployCode("Morpho.sol:Morpho", abi.encode(owner)));
        vm.startPrank(owner);
        morpho.enableIrm(address(0));
        morpho.enableLltv(lltv);
        vm.stopPrank();

        TokenPrueba usdc = new TokenPrueba("Test USDC", "tUSDC", 6);
        TokenPrueba accion = new TokenPrueba("Test MSTR", "tMSTR", 8);
        H10XOracle o = _iniciado(180);
        MarketParams memory mp = MarketParams(address(usdc), address(accion), address(o), address(0), lltv);
        morpho.createMarket(mp);

        usdc.mint(prestamista, 10_000e6);
        vm.startPrank(prestamista);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.supply(mp, 10_000e6, 0, prestamista, "");
        vm.stopPrank();

        accion.mint(prestatario, 10e8);
        vm.startPrank(prestatario);
        accion.approve(address(morpho), type(uint256).max);
        usdc.approve(address(morpho), type(uint256).max);
        morpho.supplyCollateral(mp, 10e8, prestatario, "");
        morpho.borrow(mp, 850e6, 0, prestatario, prestatario); // LTV 47,2 % a 180 $
        vm.stopPrank();

        usdc.mint(liquidador, 1_000e6);
        vm.prank(liquidador);
        usdc.approve(address(morpho), type(uint256).max);

        // Cae un 10 %: LTV 52,5 %, liquidable, pero el freno retrasa la liquidación.
        _precio(162);
        o.actualizar();
        vm.prank(liquidador);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, block.timestamp + VENTANA));
        morpho.liquidate(mp, prestatario, 1e8, 0, "");
        vm.prank(prestatario);
        vm.expectRevert(abi.encodeWithSelector(H10XOracle.Frenado.selector, block.timestamp + VENTANA));
        morpho.borrow(mp, 1e6, 0, prestatario, prestatario);
        vm.prank(prestatario);
        morpho.repay(mp, 10e6, 0, prestatario, ""); // devolver sí se puede

        uint256 t = block.timestamp + VENTANA;
        vm.warp(t);
        _precio(162);
        vm.prank(liquidador);
        (uint256 incautado,) = morpho.liquidate(mp, prestatario, 1e8, 0, "");
        assertEq(incautado, 1e8, "pasada la ventana, se liquida");

        // Split 10:1: el precio de las fuentes cae un 90 %, pero nadie es liquidado.
        o.actualizar(); // la EMA pasa a 162
        _precio(16);
        o.actualizar();
        t += VENTANA + 1;
        vm.warp(t);
        _precio(16);
        vm.prank(liquidador);
        vm.expectPartialRevert(H10XOracle.EventoCorporativo.selector);
        morpho.liquidate(mp, prestatario, 1e8, 0, "");

        vm.prank(GUARDIAN);
        o.ajustarMultiplicador(10e18); // el token sigue valiendo una acción antigua: 160 $
        vm.prank(liquidador);
        vm.expectRevert(bytes("position is healthy"));
        morpho.liquidate(mp, prestatario, 1e8, 0, "");
    }
}

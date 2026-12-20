// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity 0.8.27;

import {IOracle} from "morpho-blue/interfaces/IOracle.sol";

import {IFuente} from "./IFuente.sol";
import {IOraculoSubasta} from "./IOraculoSubasta.sol";

/// @title H10XOracle
/// @author H10X team
/// @notice Oráculo para un mercado de Morpho Blue con una acción tokenizada como garantía y un dólar estable como
/// préstamo. No pone precios: los lee de 1 a 3 fuentes independientes (Pyth, Chainlink...) y aplica estas reglas:
/// - Frescura: solo cuentan las fuentes con un precio de menos de MAX_EDAD segundos y con una fecha que no vaya más
///   de MAX_ADELANTO segundos por delante del bloque. Si quedan menos de MIN_FUENTES (fin de semana, festivo, la
///   pausa diaria de la bolsa o un proveedor caído), el mercado está cerrado.
/// - Acuerdo: con dos fuentes, tienen que coincidir dentro de MAX_DESACUERDO y se usa la media; con tres, la mediana,
///   y al menos otra tiene que coincidir con ella.
/// - Freno: si el precio se separa de la media móvil (EMA) más que UMBRAL_FRENO, no se acepta hasta que pasen
///   VENTANA segundos desde que alguien llama a actualizar(). Pasada la ventana se acepta tal cual: un error de un
///   momento se filtra, y una caída real se aplica con retraso, sin dejar el mercado parado.
/// - Freno vigente (v0.6): un freno solo vale para el movimiento que vio. Si el precio se mueve más que UMBRAL_FRENO
///   desde el último precio que vio actualizar() durante el freno, o si el freno lleva más de GRACIA segundos acabado
///   sin que nadie llame a actualizar(), price() revierte hasta que actualizar() ponga un freno nuevo. Así un freno
///   viejo (el precio volvió y nadie llamó a actualizar(), o el del viernes) no deja pasar una caída nueva.
/// - Eventos corporativos: un salto mayor que MAX_CONFIRMABLE (un split, por ejemplo) nunca se acepta solo. Solo el
///   guardián lo resuelve, y sin poder poner un precio: o ajusta el multiplicador, si con él el precio vuelve a
///   menos de UMBRAL_FRENO de la EMA anterior, o acepta el movimiento, y entonces el precio es el de las fuentes.
/// - Ventana exclusiva (v0.4, opcional): pasada la ventana del freno, durante EXCLUSIVA segundos más solo el contrato
///   SUBASTA (LiquidadorSubasta) puede usar el precio nuevo, abriendo una puerta que dura lo que su llamada. Así las
///   posiciones que la caída deja liquidables se subastan (la bonificación la fija el liquidador que se conforma con
///   menos y el resto vuelve al prestatario) en vez de ir al bot más rápido. Acabada la exclusiva, el precio vale para todos.
/// Mientras price() revierte, Morpho no deja pedir prestado, retirar garantía con deuda ni liquidar, y sí deja
/// devolver y añadir garantía.
/// @dev El estado (EMA y freno) lo mueve actualizar(), que puede llamar cualquiera: un keeper cada pocos minutos en
/// horario de bolsa, un liquidador o un usuario antes de operar. price() es una vista y no lo cambia.
contract H10XOracle is IOracle, IOraculoSubasta {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant MAX_FUENTES = 3;
    /// @notice v0.7.1 (R-4). Segundos que una fuente puede ir adelantada a la hora del bloque; más, y no cuenta.
    uint256 public constant MAX_ADELANTO = 60;

    enum Lectura {
        Ok,
        Cerrado,
        Desacuerdo
    }

    struct Config {
        IFuente[] fuentes;
        uint256 minFuentes;
        uint256 maxEdad;
        uint256 maxDesacuerdo;
        uint256 umbralFreno;
        uint256 vidaEma;
        uint256 ventana;
        uint256 maxConfirmable;
        uint256 multiplicador;
        uint8 decimalesPrestamo;
        uint8 decimalesGarantia;
        address guardian;
        /// @dev v0.4. Contrato de subasta con ventana exclusiva tras el freno (0: sin subasta ni exclusiva).
        address subasta;
        /// @dev Segundos de exclusiva tras la ventana del freno (0 si no hay subasta).
        uint256 exclusiva;
        /// @dev Par que valora el oráculo. El LiquidadorSubasta solo actúa en mercados con estos dos tokens.
        address tokenPrestamo;
        address tokenGarantia;
        /// @dev v0.6. Segundos que vale un freno acabado (tras la ventana y la exclusiva) sin un actualizar() que
        /// acepte el precio. Pasados, hace falta un freno nuevo.
        uint256 gracia;
    }

    error ConfigInvalida(string motivo);
    error MercadoCerrado();
    error FuentesEnDesacuerdo();
    error SinIniciar();
    error Frenado(uint256 hasta);
    error EventoCorporativo(uint256 desviacion);
    error CerradoPorGuardian();
    error SoloGuardian();
    error SinEventoCorporativo();
    error FueraDeBanda(uint256 desviacion);
    error SinPrecio();
    error SoloSubasta(uint256 hasta);
    error SoloSubastador();

    event Iniciado(uint256 precio);
    event Actualizado(uint256 precio, uint256 ema);
    event FrenoPuesto(uint256 precio, uint256 ema, uint256 desviacion);
    event FrenoQuitado(uint256 precio, bool confirmadoTrasVentana);
    event MultiplicadorAjustado(uint256 multiplicador, uint256 precio);
    event MovimientoAceptado(uint256 precio);
    event CierreDeEmergencia(bool cerrado);

    IFuente[] internal _fuentes;
    uint256 public immutable MIN_FUENTES;
    uint256 public immutable MAX_EDAD;
    uint256 public immutable MAX_DESACUERDO;
    uint256 public immutable UMBRAL_FRENO;
    uint256 public immutable VIDA_EMA;
    uint256 public immutable VENTANA;
    uint256 public immutable MAX_CONFIRMABLE;
    /// @notice price() = precio en USD por token (18 decimales) * ESCALA, con ESCALA = 10^(18 + dec. préstamo -
    /// dec. garantía). Supone que el token del préstamo vale 1 USD.
    uint256 public immutable ESCALA;
    address public immutable GUARDIAN;
    /// @notice Contrato que puede usar el precio durante la ventana exclusiva (0: sin exclusiva).
    address public immutable SUBASTA;
    /// @notice Segundos de exclusiva tras la ventana del freno.
    uint256 public immutable EXCLUSIVA;
    address public immutable PRESTAMO;
    address public immutable GARANTIA;
    /// @notice Segundos que vale un freno acabado sin un actualizar() que acepte el precio.
    uint256 public immutable GRACIA;

    /// @dev Hueco del almacenamiento transitorio (EIP-1153; Arc parte de Osaka, que lo incluye) con la puerta de la subasta. Es un
    /// espacio aparte del almacenamiento normal: el 0 no pisa ninguna variable.
    uint256 internal constant PUERTA = 0;

    /// @notice Acciones por token, con 18 decimales (1e18: un token, una acción).
    uint256 public multiplicador;
    /// @notice Media móvil del precio aceptado, en USD por token con 18 decimales.
    uint256 public ema;
    uint256 public emaFecha;
    /// @notice Hora a la que se puso el freno; 0 sin freno.
    uint256 public frenoDesde;
    /// @notice Último precio que vio actualizar() durante el freno (USD por token, 18 decimales); 0 sin freno.
    uint256 public precioFreno;
    bool public cerradoPorGuardian;

    modifier soloGuardian() {
        if (msg.sender != GUARDIAN || GUARDIAN == address(0)) revert SoloGuardian();
        _;
    }

    constructor(Config memory c) {
        uint256 n = c.fuentes.length;
        if (n == 0 || n > MAX_FUENTES) revert ConfigInvalida("fuentes: de 1 a 3");
        for (uint256 i; i < n; ++i) {
            if (address(c.fuentes[i]) == address(0)) revert ConfigInvalida("fuente en la direccion 0");
            for (uint256 j; j < i; ++j) {
                if (c.fuentes[j] == c.fuentes[i]) revert ConfigInvalida("fuente repetida");
            }
            _fuentes.push(c.fuentes[i]);
        }
        if (c.minFuentes == 0 || c.minFuentes > n) revert ConfigInvalida("minFuentes");
        if (c.maxEdad == 0) revert ConfigInvalida("maxEdad");
        if (c.maxDesacuerdo == 0 || c.maxDesacuerdo > WAD) revert ConfigInvalida("maxDesacuerdo");
        if (c.umbralFreno == 0 || c.umbralFreno >= c.maxConfirmable) revert ConfigInvalida("umbralFreno");
        if (c.vidaEma == 0) revert ConfigInvalida("vidaEma");
        if (c.ventana == 0 || c.ventana > 1 days) revert ConfigInvalida("ventana");
        if (c.gracia == 0 || c.gracia > 1 days) revert ConfigInvalida("gracia");
        if (c.multiplicador == 0) revert ConfigInvalida("multiplicador");
        if (uint256(c.decimalesGarantia) > 18 + uint256(c.decimalesPrestamo)) revert ConfigInvalida("decimales");
        // Sin guardián nadie podría resolver un evento corporativo: todo movimiento se acepta pasada la ventana.
        if (c.guardian == address(0) && c.maxConfirmable != type(uint256).max) {
            revert ConfigInvalida("sin guardian, maxConfirmable debe ser infinito");
        }
        if (c.subasta == address(0)) {
            if (c.exclusiva != 0) revert ConfigInvalida("exclusiva sin subasta");
        } else {
            if (c.exclusiva == 0 || c.exclusiva > 1 days) revert ConfigInvalida("exclusiva");
            if (c.tokenPrestamo == address(0) || c.tokenGarantia == address(0) || c.tokenPrestamo == c.tokenGarantia) {
                revert ConfigInvalida("tokens del par");
            }
        }
        MIN_FUENTES = c.minFuentes;
        MAX_EDAD = c.maxEdad;
        MAX_DESACUERDO = c.maxDesacuerdo;
        UMBRAL_FRENO = c.umbralFreno;
        VIDA_EMA = c.vidaEma;
        VENTANA = c.ventana;
        MAX_CONFIRMABLE = c.maxConfirmable;
        ESCALA = 10 ** (18 + uint256(c.decimalesPrestamo) - uint256(c.decimalesGarantia));
        GUARDIAN = c.guardian;
        SUBASTA = c.subasta;
        EXCLUSIVA = c.exclusiva;
        PRESTAMO = c.tokenPrestamo;
        GARANTIA = c.tokenGarantia;
        GRACIA = c.gracia;
        multiplicador = c.multiplicador;
    }

    /* VISTAS */

    /// @notice Precio de 1 unidad mínima de garantía en unidades mínimas del préstamo, escalado por 1e36 (Morpho).
    function price() external view returns (uint256) {
        if (cerradoPorGuardian) revert CerradoPorGuardian();
        (uint256 p, Lectura l) = _leer(multiplicador);
        if (l == Lectura.Cerrado) revert MercadoCerrado();
        if (l == Lectura.Desacuerdo) revert FuentesEnDesacuerdo();
        if (ema == 0) revert SinIniciar();
        uint256 d = _desviacion(p, ema);
        if (d > UMBRAL_FRENO) {
            // Sin freno, o con uno que no vale para este precio: hace falta actualizar(), que pone uno nuevo.
            if (!_frenoVale(p, d)) revert Frenado(0);
            uint256 fin = frenoDesde + VENTANA;
            if (block.timestamp < fin) revert Frenado(fin);
            if (d > MAX_CONFIRMABLE) revert EventoCorporativo(d);
            fin += EXCLUSIVA;
            if (block.timestamp < fin && !_puertaAbierta()) revert SoloSubasta(fin);
        }
        return p * ESCALA;
    }

    /// @notice Estado para una app o un script: precio de las fuentes (USD por token, 18 decimales), lectura,
    /// desviación respecto a la EMA (18 decimales) y hora a partir de la cual se acepta el precio frenado (0 sin freno,
    /// o con un freno que no vale para este precio y espera a actualizar()).
    function consultar() external view returns (uint256 precio, Lectura lectura, uint256 desviacion, uint256 frenoHasta) {
        (precio, lectura) = _leer(multiplicador);
        if (lectura == Lectura.Ok && ema != 0) desviacion = _desviacion(precio, ema);
        if (frenoDesde != 0 && (lectura != Lectura.Ok || _frenoVale(precio, desviacion))) frenoHasta = frenoDesde + VENTANA;
    }

    function fuentes() external view returns (IFuente[] memory) {
        return _fuentes;
    }

    /// @inheritdoc IOraculoSubasta
    function ventanaExclusiva() external view returns (uint256 inicio, uint256 fin) {
        if (frenoDesde == 0 || EXCLUSIVA == 0) return (0, 0);
        inicio = frenoDesde + VENTANA;
        fin = inicio + EXCLUSIVA;
    }

    /* PUERTA DE LA SUBASTA (SOLO SUBASTA) */

    /// @inheritdoc IOraculoSubasta
    function abrirPuerta() external {
        if (msg.sender != SUBASTA || SUBASTA == address(0)) revert SoloSubastador();
        assembly ("memory-safe") {
            tstore(PUERTA, 1)
        }
    }

    /// @inheritdoc IOraculoSubasta
    function cerrarPuerta() external {
        if (msg.sender != SUBASTA || SUBASTA == address(0)) revert SoloSubastador();
        assembly ("memory-safe") {
            tstore(PUERTA, 0)
        }
    }

    /* ACTUALIZAR (CUALQUIERA) */

    /// @notice Lee las fuentes y mueve la EMA y el freno. Sin un precio válido (mercado cerrado o fuentes en
    /// desacuerdo) no cambia nada.
    /// - Precio cerca de la EMA: quita el freno, si lo hay, y mueve la EMA.
    /// - Lejos, sin freno o con uno que no vale para este precio (un salto que no vio o caducado): freno nuevo.
    /// - Lejos, con el freno acabado (ventana y exclusiva): acepta el precio, salvo un evento corporativo.
    /// - Si no, sigue frenado y el freno apunta este precio.
    function actualizar() external {
        (uint256 p, Lectura l) = _leer(multiplicador);
        if (l != Lectura.Ok) return;
        if (ema == 0) {
            ema = p;
            emaFecha = block.timestamp;
            emit Iniciado(p);
            return;
        }
        uint256 d = _desviacion(p, ema);
        if (d <= UMBRAL_FRENO) {
            if (frenoDesde != 0) {
                frenoDesde = 0;
                precioFreno = 0;
                emit FrenoQuitado(p, false);
            }
            uint256 dt = block.timestamp - emaFecha;
            ema = dt >= VIDA_EMA ? p : (ema * (VIDA_EMA - dt) + p * dt) / VIDA_EMA;
            emaFecha = block.timestamp;
            emit Actualizado(p, ema);
        } else if (!_frenoVale(p, d)) {
            frenoDesde = block.timestamp;
            precioFreno = p;
            emit FrenoPuesto(p, ema, d);
        } else if (block.timestamp >= frenoDesde + VENTANA + EXCLUSIVA && d <= MAX_CONFIRMABLE) {
            _aceptar(p);
            emit FrenoQuitado(p, true);
        } else {
            // Sigue frenado (dentro de la ventana o de la exclusiva, o un evento corporativo a la espera del
            // guardián). El freno acompaña al precio mientras se mueva menos que UMBRAL_FRENO cada vez.
            precioFreno = p;
        }
    }

    /* GUARDIÁN: NO PUEDE PONER PRECIOS */

    /// @notice Cierre de emergencia (por ejemplo, un proveedor comprometido). Cerrado, Morpho sigue dejando devolver
    /// y añadir garantía.
    function cerrarPorEmergencia(bool cerrar) external soloGuardian {
        cerradoPorGuardian = cerrar;
        emit CierreDeEmergencia(cerrar);
    }

    /// @notice Split, contrasplit o cambio de ratio del token: fija el multiplicador nuevo. Solo con un evento en
    /// curso y solo si el precio de las fuentes con el multiplicador nuevo queda dentro de UMBRAL_FRENO de la EMA.
    function ajustarMultiplicador(uint256 nuevo) external soloGuardian {
        if (nuevo == 0) revert ConfigInvalida("multiplicador");
        _exigirEventoCorporativo();
        (uint256 p, Lectura l) = _leer(nuevo);
        if (l != Lectura.Ok) revert SinPrecio();
        uint256 d = _desviacion(p, ema);
        if (d > UMBRAL_FRENO) revert FueraDeBanda(d);
        multiplicador = nuevo;
        _aceptar(p);
        emit MultiplicadorAjustado(nuevo, p);
    }

    /// @notice Acepta un movimiento mayor que MAX_CONFIRMABLE que es real y no un evento corporativo. El precio es el
    /// de las fuentes.
    function aceptarMovimiento() external soloGuardian {
        _exigirEventoCorporativo();
        (uint256 p, Lectura l) = _leer(multiplicador);
        if (l != Lectura.Ok) revert SinPrecio();
        _aceptar(p);
        emit MovimientoAceptado(p);
    }

    /* INTERNAS */

    function _exigirEventoCorporativo() internal view {
        if (frenoDesde == 0 || block.timestamp < frenoDesde + VENTANA) revert SinEventoCorporativo();
        (uint256 p, Lectura l) = _leer(multiplicador);
        if (l != Lectura.Ok) revert SinPrecio();
        uint256 d = _desviacion(p, ema);
        // Un salto que el freno no vio necesita antes su propio freno (actualizar()).
        if (d <= MAX_CONFIRMABLE || !_frenoVale(p, d)) revert SinEventoCorporativo();
    }

    /// @dev ¿Vale el freno puesto para el precio p (a una desviación d de la EMA)? No, si no hay freno, si p se ha
    /// movido más que UMBRAL_FRENO desde el último precio que vio el freno, o si el freno acabó hace más de GRACIA
    /// segundos. Un evento corporativo no caduca: espera al guardián.
    function _frenoVale(uint256 p, uint256 d) internal view returns (bool) {
        uint256 desde = frenoDesde;
        if (desde == 0 || _desviacion(p, precioFreno) > UMBRAL_FRENO) return false;
        return d > MAX_CONFIRMABLE || block.timestamp <= desde + VENTANA + EXCLUSIVA + GRACIA;
    }

    function _puertaAbierta() internal view returns (bool abierta) {
        assembly ("memory-safe") {
            abierta := tload(PUERTA)
        }
    }

    function _aceptar(uint256 p) internal {
        ema = p;
        emaFecha = block.timestamp;
        frenoDesde = 0;
        precioFreno = 0;
    }

    /// @dev Precio en USD por token (18 decimales) con el multiplicador dado.
    function _leer(uint256 mult) internal view returns (uint256 p, Lectura l) {
        uint256[MAX_FUENTES] memory v;
        uint256 n;
        for (uint256 i; i < _fuentes.length; ++i) {
            (bool ok, bytes memory r) = address(_fuentes[i]).staticcall(abi.encodeCall(IFuente.leer, ()));
            if (!ok || r.length < 64) continue;
            (uint256 precio, uint256 fecha) = abi.decode(r, (uint256, uint256));
            if (precio == 0) continue;
            // v0.7.1 (R-4): una fecha en el futuro (un proveedor con el reloj mal o un informe manipulado) no
            // cuenta. Sin esto tendría edad 0 y ese precio seguiría fresco para siempre.
            if (fecha > block.timestamp + MAX_ADELANTO) continue;
            uint256 edad = block.timestamp > fecha ? block.timestamp - fecha : 0;
            if (edad > MAX_EDAD) continue;
            v[n++] = precio;
        }
        if (n < MIN_FUENTES) return (0, Lectura.Cerrado);
        if (n == 1) {
            p = v[0];
        } else if (n == 2) {
            if (!_cerca(v[0], v[1])) return (0, Lectura.Desacuerdo);
            p = (v[0] + v[1]) / 2;
        } else {
            if (v[0] > v[1]) (v[0], v[1]) = (v[1], v[0]);
            if (v[1] > v[2]) (v[1], v[2]) = (v[2], v[1]);
            if (v[0] > v[1]) (v[0], v[1]) = (v[1], v[0]);
            if (!_cerca(v[0], v[1]) && !_cerca(v[1], v[2])) return (0, Lectura.Desacuerdo);
            p = v[1];
        }
        p = p * mult / WAD;
        if (p == 0) return (0, Lectura.Cerrado);
        return (p, Lectura.Ok);
    }

    function _cerca(uint256 a, uint256 b) internal view returns (bool) {
        (uint256 menor, uint256 mayor) = a < b ? (a, b) : (b, a);
        return (mayor - menor) * WAD <= MAX_DESACUERDO * menor;
    }

    function _desviacion(uint256 p, uint256 ref) internal pure returns (uint256) {
        return (p > ref ? p - ref : ref - p) * WAD / ref;
    }
}

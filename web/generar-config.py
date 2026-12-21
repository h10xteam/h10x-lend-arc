#!/usr/bin/env python3
"""Genera sitio/config.js de la web de H10X Lend en Arc a partir de deployments/arc-testnet.json (el despliegue de
h10x-lend-arc, scripts/desplegar.sh).

    python3 generar-config.py /home/harc/h10x-lend-arc/deployments/arc-testnet.json

Solo lee ese JSON: no ejecuta nada de la caja de harc. Comprueba el formato de cada campo (direcciones, ids de mercado,
números, valores del catálogo) y escribe los valores con json.dumps, así que un JSON manipulado no puede meter código en
la web. Si algo no cuadra, para sin tocar nada.
"""
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

AQUI = Path(__file__).resolve().parent
SALIDA = AQUI / "sitio" / "config.js"
ICONOS = AQUI / "sitio" / "iconos"
MAX_ICONO = 300_000
FIRMAS_ICONO = {".png": (b"\x89PNG\r\n\x1a\n",), ".webp": (b"RIFF",)}

CHAIN_ID = 5042002
# Lo que no sale del despliegue.
FIJO = {
    "red": "Arc Testnet",
    "chainId": CHAIN_ID,
    "rpc": "https://rpc.testnet.arc.io",
    "explorador": "https://explorer.testnet.arc.io",
    "sourcify": "https://repo.sourcify.dev/5042002",
    "grifoUsdc": "https://faucet.circle.com",
    # El mismo proyecto de Reown (WalletConnect) que lend.h10xindex.xyz: hay que añadir lendingarc.h10xindex.xyz a sus
    # dominios permitidos en cloud.reown.com.
    "reownProjectId": "c31732be42810926315f6e799fd0e009",
}
USDC = "0x3600000000000000000000000000000000000000"
EURC = "0x89b50855aa3be2f677cd6303cec089b5f319d72a"
# v0.4: Circle Modular Wallets (passkey). La client key es pública (va en la web) y solo vale para este dominio.
CIRCLE_CLIENT_KEY = "TEST_CLIENT_KEY:c91d1d22ae6dec13041249602f8d2f01:977b36cf018e56b76b922789999a3b67"
CIRCLE_CLIENT_URL = "https://modular-sdk.circle.com/v1/rpc/w3s/buidl"
# v0.4: CCTP V2 (testnet). Mismo TokenMessengerV2 en todas las cadenas EVM de testnet; Arc es el dominio 26.
CCTP = {
    "tokenMessenger": "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa",
    "iris": "https://iris-api-sandbox.circle.com",
    "dominioArc": 26,
    "cadenas": [
        {"nombre": "Ethereum Sepolia", "chainId": 11155111, "dominio": 0, "usdc": "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238", "rpc": "https://ethereum-sepolia-rpc.publicnode.com", "explorador": "https://sepolia.etherscan.io"},
        {"nombre": "Avalanche Fuji", "chainId": 43113, "dominio": 1, "usdc": "0x5425890298aed601595a70ab815c96711a31bc65", "rpc": "https://api.avax-test.network/ext/bc/C/rpc", "explorador": "https://testnet.snowtrace.io"},
        {"nombre": "OP Sepolia", "chainId": 11155420, "dominio": 2, "usdc": "0x5fd84259d66cd46123540766be93dfe6d43130d7", "rpc": "https://sepolia.optimism.io", "explorador": "https://sepolia-optimism.etherscan.io"},
        {"nombre": "Arbitrum Sepolia", "chainId": 421614, "dominio": 3, "usdc": "0x75faf114eafb1bdbe2f0316df893fd58ce46aa4d", "rpc": "https://sepolia-rollup.arbitrum.io/rpc", "explorador": "https://sepolia.arbiscan.io"},
        {"nombre": "Base Sepolia", "chainId": 84532, "dominio": 6, "usdc": "0x036cbd53842c5426634e7929541ec2318f3dcf7e", "rpc": "https://sepolia.base.org", "explorador": "https://sepolia.basescan.org"},
    ],
}
DECIMALES_ACCION = 8

# Los 11 valores de la plataforma (los del Money Market de SODAX), con lo que la web enseña y el despliegue no guarda:
# nombre, sector, tipo y peor apertura en 10 años (análisis del 12/12/2026 de h10x-lend, datos/huecos-analisis.ts).
CATALOGO = {
    "NVDA": ("NVIDIA", "semis", "accion", 19.3),
    "AAPL": ("Apple", "tecnologia", "accion", 13),
    "MSFT": ("Microsoft", "tecnologia", "accion", 11.9),
    "GOOGL": ("Alphabet", "tecnologia", "accion", 11.7),
    "AMZN": ("Amazon", "tecnologia", "accion", 11.8),
    "META": ("Meta Platforms", "tecnologia", "accion", 24.5),
    "TSLA": ("Tesla", "consumo", "accion", 14.9),
    "SPCX": ("SpaceX", "industria", "accion", 10.3),
    "SPY": ("SPDR S&P 500 ETF", "indices", "etf", 10.4),
    "QQQ": ("Invesco QQQ", "indices", "etf", 9.5),
    "GLD": ("SPDR Gold Trust", "materias", "etf", 6),
}
SECTORES = [
    {"id": "tecnologia", "es": "Tecnología", "en": "Technology"},
    {"id": "semis", "es": "Semiconductores", "en": "Semiconductors"},
    {"id": "comunicacion", "es": "Medios y entretenimiento", "en": "Media & entertainment"},
    {"id": "consumo", "es": "Consumo y automoción", "en": "Consumer & auto"},
    {"id": "salud", "es": "Salud", "en": "Healthcare"},
    {"id": "finanzas", "es": "Finanzas y cripto", "en": "Financials & crypto"},
    {"id": "industria", "es": "Industria y espacio", "en": "Industrials & space"},
    {"id": "indices", "es": "ETF de índices", "en": "Index ETFs"},
    {"id": "bonos", "es": "Bonos", "en": "Bonds"},
    {"id": "materias", "es": "Materias primas", "en": "Commodities"},
]
# LLTV y preLLTV de cada grupo (los de la plataforma: PlataformaArc.s.sol).
GRUPOS = {
    "A": (625_000_000_000_000_000, 575_000_000_000_000_000),
    "B": (550_000_000_000_000_000, 500_000_000_000_000_000),
    "C": (500_000_000_000_000_000, 450_000_000_000_000_000),
    "fondos": (770_000_000_000_000_000, 720_000_000_000_000_000),
}

RE_EVM = re.compile(r"^0x[0-9a-fA-F]{40}$")
RE_MERCADO = re.compile(r"^0x[0-9a-fA-F]{64}$")
RE_ENTERO = re.compile(r"^\d{1,30}$")


class Mal(Exception):
    pass


class Grande(int):
    pass


def direccion(obj, clave, donde):
    v = obj.get(clave) if isinstance(obj, dict) else None
    if not isinstance(v, str) or not RE_EVM.match(v):
        raise Mal(f"{donde}.{clave}: dirección inesperada {v!r}")
    return v.lower()


def entero(v, donde, maximo=None):
    if isinstance(v, int) and not isinstance(v, bool):
        v = str(v)
    if not isinstance(v, str) or not RE_ENTERO.match(v):
        raise Mal(f"{donde}: número inesperado {v!r}")
    n = int(v)
    if maximo is not None and n > maximo:
        raise Mal(f"{donde}: {n} es demasiado grande")
    return n


def entidad(evm):
    # La web de Hedera usaba id (0.0.x) y evm; en Arc los dos son la dirección.
    return {"id": evm, "evm": evm}


def js(v, sangria=1):
    """Valor JavaScript: cadenas y números con json.dumps; los enteros grandes (LLTV), como BigInt."""
    pad = "  " * sangria
    if isinstance(v, Grande):
        return f"{int(v)}n"
    if isinstance(v, dict):
        if not v:
            return "{}"
        partes = []
        for k, x in v.items():
            clave = k if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", k) else json.dumps(k)
            partes.append(f"{pad}  {clave}: {js(x, sangria + 1)},")
        return "{\n" + "\n".join(partes) + f"\n{pad}}}"
    if isinstance(v, list):
        if not v:
            return "[]"
        return "[\n" + "\n".join(f"{pad}  {js(x, sangria + 1)}," for x in v) + f"\n{pad}]"
    return json.dumps(v, ensure_ascii=False)


def iconos(valores):
    """Iconos de sitio/iconos que sirven: nombre exacto del valor, PNG o WebP de verdad (por su firma) y pequeños.
    SVG no: un SVG puede llevar código."""
    out = {}
    if not ICONOS.is_dir():
        return out
    for valor in valores:
        for ext, firmas in FIRMAS_ICONO.items():
            f = ICONOS / f"{valor}{ext}"
            if not f.is_file() or f.is_symlink():
                continue
            datos = f.read_bytes()
            if len(datos) > MAX_ICONO:
                raise Mal(f"iconos/{f.name}: pasa de {MAX_ICONO} bytes")
            if not any(datos.startswith(x) for x in firmas) or (ext == ".webp" and datos[8:12] != b"WEBP"):
                raise Mal(f"iconos/{f.name}: no es un {ext[1:].upper()} de verdad")
            out[valor] = f"iconos/{f.name}"
            break
    return out


def generar(p, ruta=None):
    if p.get("red") != "arc-testnet" or p.get("chainId") != CHAIN_ID:
        raise Mal("red: solo Arc testnet (chain ID 5042002)")
    if direccion(p, "usdc", "") != USDC:
        raise Mal("usdc: no es el USDC de Arc")
    liquidez = entero(p.get("liquidezPorMercado"), "liquidezPorMercado", 10**15)

    mercados = []
    catalogo = []
    vistos = set()
    lista = p.get("mercados") or []
    if len(lista) != len(CATALOGO):
        raise Mal(f"mercados: {len(lista)} en el despliegue y {len(CATALOGO)} en el catálogo")
    for i, m in enumerate(lista):
        d = f"mercados[{i}]"
        if not isinstance(m, dict):
            raise Mal(f"{d}: falta")
        valor = m.get("valor")
        if valor not in CATALOGO or valor in vistos:
            raise Mal(f"{d}.valor: {valor!r} no es un valor del catálogo o está repetido")
        vistos.add(valor)
        if m.get("indice") != i:
            raise Mal(f"{d}.indice: inesperado")
        grupo = m.get("grupo")
        if grupo not in GRUPOS:
            raise Mal(f"{d}.grupo: inesperado")
        lltv = entero(m.get("lltv"), f"{d}.lltv", 10**18)
        pre = entero(m.get("preLltv"), f"{d}.preLltv", 10**18)
        if (lltv, pre) != GRUPOS[grupo]:
            raise Mal(f"{d}: LLTV y preLLTV no son los del grupo {grupo}")
        grifo = entero(m.get("grifo"), f"{d}.grifo")
        if grifo % 10**DECIMALES_ACCION or not 0 < grifo // 10**DECIMALES_ACCION <= 1000:
            raise Mal(f"{d}.grifo: no es un número razonable de tokens enteros")
        idm = m.get("id")
        if not isinstance(idm, str) or not RE_MERCADO.match(idm):
            raise Mal(f"{d}.id: inesperado")
        nombre, sector, tipo, peor = CATALOGO[valor]
        token = direccion(m, "token", d)
        mercados.append({
            "valor": valor,
            "nombre": nombre,
            "grupo": grupo,
            "lltv": Grande(lltv),
            "preLltv": Grande(pre),
            "garantia": {"simbolo": f"t{valor}", "id": token, "evm": token, "decimales": DECIMALES_ACCION, "grifo": grifo // 10**DECIMALES_ACCION},
            "id": idm.lower(),
            "oraculo": entidad(direccion(m, "oraculo", d)),
            "fuentes": [
                {"tipo": "chainlink", **entidad(direccion(m, "fuenteChainlink", d))},
                {"tipo": "sodax", **entidad(direccion(m, "fuenteSodax", d))},
            ],
            "preliq": entidad(direccion(m, "preliq", d)),
        })
        catalogo.append({"valor": valor, "nombre": nombre, "sector": sector, "tipo": tipo, "grupo": grupo, "estado": "activo",
                         "peorApertura": peor, "lltv": Grande(lltv)})

    cfg = {
        **FIJO,
        "morpho": entidad(direccion(p, "morpho", "")),
        "irm": direccion(p, "irm", ""),
        "liquidador": entidad(direccion(p, "liquidador", "")),
        "lente": entidad(direccion(p, "lente", "")),
        "grifo": entidad(direccion(p, "grifo", "")),
        "pizarras": {"chainlink": direccion(p, "pizarraChainlink", ""), "sodax": direccion(p, "pizarraSodax", "")},
        "prestamo": {"simbolo": "USDC", "id": USDC, "evm": USDC, "decimales": 6, "grifo": 0},
        "liquidezInicial": liquidez,
        "sectores": SECTORES,
        "catalogo": catalogo,
        "mercados": mercados,
        "iconos": iconos([m["valor"] for m in mercados]),
        "circle": {"clientKey": CIRCLE_CLIENT_KEY, "clientUrl": CIRCLE_CLIENT_URL},
        "cctp": CCTP,
        "retirados": [],
        "historico": {"preliq": [], "mercados": {}, "liquidadores": []},
    }
    for m in mercados:
        m["accion"] = m["valor"]
        m["prestamo"] = cfg["prestamo"]
    eurc = v04(ruta, cfg) if ruta else 0
    print(f"v0.4: {eurc} mercados en EURC" if eurc else "v0.4: sin arc-testnet-v04.json (solo USDC)")
    print("v0.6: mercado de demostración" if ruta and demo(ruta, cfg) else "v0.6: sin arc-testnet-demo.json (sin mercado de demostración)")
    print(f"v0.6: keeper {cfg['keeper']['evm']}" if ruta and keeper(ruta, cfg) else "v0.6: sin keeper-estado.json (sin keeper)")
    fecha = datetime.now(timezone.utc).strftime("%d/%m/%Y %H:%M UTC")
    return (
        f"// Generado por generar-config.py el {fecha}. H10X Lend en Arc: direcciones públicas de la plataforma de\n"
        "// Arc testnet, desde deployments/arc-testnet.json (h10x-lend-arc). No editar a mano.\n"
        f"export const CFG = {js(cfg, 0)};\n"
    )


def v04(ruta, cfg):
    """v0.4 (si existe deployments/arc-testnet-v04.json): mercados en EURC, EscudoH10X y la fuente del euro."""
    r = ruta.parent / "arc-testnet-v04.json"
    if not r.exists():
        return 0
    p = json.loads(r.read_text(encoding="utf-8"))
    if p.get("red") != "arc-testnet" or direccion(p, "eurc", "v04") != EURC:
        raise Mal("arc-testnet-v04.json: red o EURC inesperados")
    eurc = {"simbolo": "EURC", "id": EURC, "evm": EURC, "decimales": 6, "grifo": 0, "euro": True}
    base = {m["valor"]: m for m in cfg["mercados"]}
    n = 0
    for i, m in enumerate(p.get("mercadosEurc") or []):
        d = f"v04.mercadosEurc[{i}]"
        b = base.get(m.get("valor"))
        if not b or direccion(m, "token", d) != b["garantia"]["evm"]:
            raise Mal(f"{d}: acción desconocida o token distinto del mercado en USDC")
        lltv = entero(m.get("lltv"), f"{d}.lltv", 10**18)
        pre = entero(m.get("preLltv"), f"{d}.preLltv", 10**18)
        if (lltv, pre) != GRUPOS[b["grupo"]] or not RE_MERCADO.match(m.get("id") or ""):
            raise Mal(f"{d}: LLTV o id inesperados")
        cfg["mercados"].append({
            **b,
            "valor": f"{b['valor']}-EURC",
            "accion": b["valor"],
            "prestamo": eurc,
            "id": m["id"].lower(),
            "oraculo": entidad(direccion(m, "oraculo", d)),
            "fuentes": [
                {"tipo": "chainlink", **entidad(direccion(m, "fuenteChainlink", d))},
                {"tipo": "sodax", **entidad(direccion(m, "fuenteSodax", d))},
            ],
            "preliq": entidad(direccion(m, "preliq", d)),
        })
        n += 1
    cfg["eurc"] = eurc
    cfg["escudo"] = entidad(direccion(p, "escudo", "v04"))
    cfg["euro"] = {"evm": direccion(p, "fuenteEuro", "v04"), "tipo": p.get("tipoFuenteEuro")}
    return n


def demo(ruta, cfg):
    """v0.6 (si existe deployments/arc-testnet-demo.json): el mercado tDEMO con precio manual, para enseñar el keeper.
    Va marcado como demo, con su fuente manual, sin grifo (el token lo tiene la cuenta de despliegue)."""
    r = ruta.parent / "arc-testnet-demo.json"
    if not r.exists():
        return False
    p = json.loads(r.read_text(encoding="utf-8"))
    if p.get("red") != "arc-testnet" or p.get("valor") != "DEMO" or p.get("grupo") != "A":
        raise Mal("arc-testnet-demo.json: red, valor o grupo inesperados")
    lltv = entero(p.get("lltv"), "demo.lltv", 10**18)
    pre = entero(p.get("preLltv"), "demo.preLltv", 10**18)
    if (lltv, pre) != GRUPOS["A"] or not RE_MERCADO.match(p.get("id") or ""):
        raise Mal("arc-testnet-demo.json: LLTV o id inesperados")
    token = direccion(p, "token", "demo")
    nombre = "H10X Demo"
    cfg["sectores"] = [*cfg["sectores"], {"id": "demo", "es": "Demostración", "en": "Demo"}]
    cfg["catalogo"].append({"valor": "DEMO", "nombre": nombre, "sector": "demo", "tipo": "demo", "grupo": "A", "estado": "activo",
                            "peorApertura": None, "lltv": Grande(lltv)})
    cfg["mercados"].append({
        "valor": "DEMO",
        "nombre": nombre,
        "grupo": "A",
        "lltv": Grande(lltv),
        "preLltv": Grande(pre),
        "garantia": {"simbolo": "tDEMO", "id": token, "evm": token, "decimales": DECIMALES_ACCION, "grifo": 0},
        "id": p["id"].lower(),
        "oraculo": entidad(direccion(p, "oraculo", "demo")),
        "fuentes": [{"tipo": "manual", **entidad(direccion(p, "fuente", "demo"))}],
        "preliq": entidad(direccion(p, "preliq", "demo")),
        "accion": "DEMO",
        "prestamo": cfg["prestamo"],
        "demo": True,
    })
    return True


def keeper(ruta, cfg):
    """v0.6 (si existe deployments/keeper-estado.json): la dirección del keeper, para enseñarla en la web."""
    r = ruta.parent / "keeper-estado.json"
    if not r.exists():
        return False
    p = json.loads(r.read_text(encoding="utf-8"))
    cfg["keeper"] = entidad(direccion(p, "direccion", "keeper"))
    return True


def main():
    if len(sys.argv) != 2:
        print("Uso: python3 generar-config.py /home/harc/h10x-lend-arc/deployments/arc-testnet.json", file=sys.stderr)
        return 2
    ruta = Path(sys.argv[1])
    try:
        if ruta.stat().st_size > 200_000:
            raise Mal("el fichero es demasiado grande")
        p = json.loads(ruta.read_text(encoding="utf-8"))
        if not isinstance(p, dict):
            raise Mal("no es un objeto JSON")
        texto = generar(p, ruta)
    except (OSError, ValueError, Mal) as e:
        print(f"ERROR: {e}. No se ha tocado sitio/config.js.", file=sys.stderr)
        return 1
    tmp = SALIDA.with_suffix(".js.nuevo")
    tmp.write_text(texto, encoding="utf-8")
    os.replace(tmp, SALIDA)
    print(f"OK: {SALIDA.relative_to(AQUI)} con {len(p['mercados'])} mercados en USDC y {texto.count('-EURC\",')} en EURC, lente {p['lente']}, grifo {p['grifo']}, "
          f"{texto.count('iconos/')} iconos")
    return 0


if __name__ == "__main__":
    sys.exit(main())

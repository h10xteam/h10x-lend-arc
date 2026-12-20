/**
 * Cliente mínimo de las wallets controladas por el desarrollador de Circle (Circle Wallets, API W3S), sin
 * dependencias: solo fetch y node:crypto. Lo usa el agente protector para firmar con una wallet de Circle en vez de con
 * una clave en el disco.
 *
 * - Cada petición que firma lleva entitySecretCiphertext: el entity secret (32 bytes) cifrado con la clave pública
 *   RSA de la entidad (GET /config/entity/publicKey) con RSA-OAEP y SHA-256, en base64. Es aleatorio: uno nuevo en
 *   cada petición.
 * - La API key y el entity secret viven solo en .env.agente (permisos 600), nunca en la línea de órdenes ni en el
 *   registro.
 */
import { constants, publicEncrypt, randomUUID } from 'node:crypto';

export const API_CIRCLE = 'https://api.circle.com/v1/w3s';
export const CADENA_CIRCLE = 'ARC-TESTNET';

export function cifrarSecreto(secretoHex, clavePublicaPem) {
  const secreto = Buffer.from(secretoHex, 'hex');
  if (secreto.length !== 32) throw new Error('el entity secret tiene que tener 32 bytes (64 caracteres hex)');
  return publicEncrypt({ key: clavePublicaPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, secreto).toString('base64');
}

/** Cliente con la API key. `secreto` (hex) solo hace falta para lo que firma. */
export function clienteCircle({ apiKey, secreto = null, base = API_CIRCLE, pedir = fetch }) {
  if (!apiKey) throw new Error('falta CIRCLE_API_KEY en .env.agente');
  let clavePublica = null;

  async function llamar(metodo, ruta, cuerpo) {
    const r = await pedir(`${base}${ruta}`, {
      method: metodo,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const texto = await r.text();
    let j = null;
    try {
      j = texto ? JSON.parse(texto) : null;
    } catch {
      /* no es JSON */
    }
    if (!r.ok) throw new Error(`Circle ${metodo} ${ruta}: HTTP ${r.status}${j?.message ? ` · ${j.message}` : ''}${j?.code ? ` (código ${j.code})` : ''}`);
    return j?.data ?? j;
  }

  async function cifrado() {
    if (!secreto) throw new Error('falta CIRCLE_ENTITY_SECRET en .env.agente (node scripts/agente-circle.mjs secreto)');
    clavePublica ??= (await llamar('GET', '/config/entity/publicKey')).publicKey;
    return cifrarSecreto(secreto, clavePublica);
  }

  return {
    llamar,
    async clavePublica() {
      clavePublica ??= (await llamar('GET', '/config/entity/publicKey')).publicKey;
      return clavePublica;
    },
    /** Registra el entity secret (una vez). Devuelve el fichero de recuperación (base64) si la API lo da. */
    async registrarSecreto() {
      return llamar('POST', '/config/entity/entitySecret', { entitySecretCiphertext: await cifrado() });
    },
    async crearConjunto(nombre) {
      const d = await llamar('POST', '/developer/walletSets', { idempotencyKey: randomUUID(), entitySecretCiphertext: await cifrado(), name: nombre });
      return d.walletSet;
    },
    async crearWallet(conjunto) {
      const d = await llamar('POST', '/developer/wallets', {
        idempotencyKey: randomUUID(),
        entitySecretCiphertext: await cifrado(),
        blockchains: [CADENA_CIRCLE],
        count: 1,
        walletSetId: conjunto,
        accountType: 'EOA',
      });
      return d.wallets[0];
    },
    async wallet(id) {
      return (await llamar('GET', `/wallets/${id}`)).wallet;
    },
    /** Llama a un contrato con calldata ya codificada. Devuelve el id de la transacción de Circle. */
    async ejecutar({ walletId, contrato, datos, refId }) {
      const d = await llamar('POST', '/developer/transactions/contractExecution', {
        idempotencyKey: randomUUID(),
        entitySecretCiphertext: await cifrado(),
        walletId,
        contractAddress: contrato,
        callData: datos,
        feeLevel: 'MEDIUM',
        ...(refId ? { refId } : {}),
      });
      return d.id;
    },
    async transaccion(id) {
      return (await llamar('GET', `/transactions/${id}`)).transaction;
    },
    /** Espera a que la transacción acabe (COMPLETE o CONFIRMED con hash) o falle. */
    async esperar(id, { esperaS = 120, pausaMs = 2000 } = {}) {
      for (let t = 0; t * pausaMs < esperaS * 1000; t++) {
        const tx = await this.transaccion(id);
        if (tx?.state === 'COMPLETE' || (tx?.state === 'CONFIRMED' && tx.txHash)) return { ok: true, hash: tx.txHash, estado: tx.state };
        if (['FAILED', 'CANCELLED', 'DENIED'].includes(tx?.state)) return { ok: false, hash: tx.txHash ?? null, estado: tx.state, motivo: tx.errorReason ?? tx.errorDetails ?? '' };
        await new Promise((r) => setTimeout(r, pausaMs));
      }
      return { ok: false, hash: null, estado: 'SIN RESPUESTA', motivo: `más de ${esperaS} s` };
    },
  };
}

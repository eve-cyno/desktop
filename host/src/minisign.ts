// Minisign signature verification (https://jedisct1.github.io/minisign/) in TypeScript. Only prehashed `ED` signatures (Ed25519 over
// BLAKE2b-512 of the data) are accepted; legacy `Ed` (Ed25519 over the raw data) is refused. The trusted comment is verified with the
// global signature (Ed25519 over signature || trusted comment). Nothing here throws on untrusted input: a refusal is a typed result.
import * as crypto from 'node:crypto';
import { blake2b512 } from './blake2b';
import { coded } from './errors';

export type MinisignKey = { keyId: string; publicKey: Buffer };
export type MinisignResult =
  | { ok: true; keyId: string; trusted: string }
  | { ok: false; reason: 'malformed' | 'unknown_key' | 'bad_signature' | 'bad_trusted_comment' | 'legacy_algorithm' };

/** minisign's own bound for a trusted comment (TRUSTED_COMMENTMAXBYTES). */
const MAX_TRUSTED = 8192;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const strictB64 = (s: string, len: number): Buffer | null => {
  if (!B64.test(s)) return null;
  const b = Buffer.from(s, 'base64');
  return b.length === len && b.toString('base64') === s ? b : null;
};
const keyIdOf = (id: Buffer): string => Buffer.from(id).reverse().toString('hex').toUpperCase(); // minisign shows the little-endian 64-bit id

/** A `.pub` file (comment line + base64 line) or just its base64 line. Throws coded `bad_params`. */
export function parsePublicKey(text: string): MinisignKey {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('untrusted comment:'));
  const raw = lines.length === 1 ? strictB64(lines[0], 42) : null;
  if (!raw || raw.toString('latin1', 0, 2) !== 'Ed') throw coded('bad_params', 'not a minisign public key');
  return { keyId: keyIdOf(raw.subarray(2, 10)), publicKey: Buffer.from(raw.subarray(10, 42)) };
}

const edVerify = (msg: Uint8Array, sig: Buffer, pub: Buffer): boolean => {
  try {
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, msg, key, sig);
  } catch { return false; }
};

export function verifyMinisign(data: Buffer, sigText: string, keys: readonly MinisignKey[]): MinisignResult {
  try {
    if (typeof sigText !== 'string' || !Buffer.isBuffer(data)) return { ok: false, reason: 'malformed' };
    const lines = sigText.split(/\r?\n/);
    if (lines.length < 4 || lines.slice(4).some(l => l.trim() !== '')) return { ok: false, reason: 'malformed' };
    if (!lines[0].startsWith('untrusted comment:') || !lines[2].startsWith('trusted comment: ')) return { ok: false, reason: 'malformed' };
    const sigBlob = strictB64(lines[1].trim(), 74), global = strictB64(lines[3].trim(), 64);
    if (!sigBlob || !global) return { ok: false, reason: 'malformed' };
    const alg = sigBlob.toString('latin1', 0, 2);
    if (alg === 'Ed') return { ok: false, reason: 'legacy_algorithm' };
    if (alg !== 'ED') return { ok: false, reason: 'malformed' };
    const keyId = keyIdOf(sigBlob.subarray(2, 10)), sig = sigBlob.subarray(10, 74);
    const candidates = keys.filter(k => k.keyId === keyId && Buffer.isBuffer(k.publicKey) && k.publicKey.length === 32);
    if (candidates.length === 0) return { ok: false, reason: 'unknown_key' };
    const trusted = lines[2].slice('trusted comment: '.length);
    if (Buffer.byteLength(trusted, 'utf8') > MAX_TRUSTED) return { ok: false, reason: 'malformed' };
    const digest = blake2b512(data), globalMsg = Buffer.concat([sig, Buffer.from(trusted, 'utf8')]);
    let sigOk = false;
    for (const k of candidates) {
      if (!edVerify(digest, sig, k.publicKey)) continue;
      sigOk = true;
      if (edVerify(globalMsg, global, k.publicKey)) return { ok: true, keyId, trusted };
    }
    return { ok: false, reason: sigOk ? 'bad_trusted_comment' : 'bad_signature' };
  } catch { return { ok: false, reason: 'malformed' }; }
}

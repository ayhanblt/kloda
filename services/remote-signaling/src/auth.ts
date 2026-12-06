import type { Env, PeerRole, SignalAction } from './types.js';

const SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
  0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
]);
const P256_FIELD = new Uint8Array([
  0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
]);
const CHALLENGE_TTL_SEC = 30;
const MIN_HMAC_SECRET_LEN = 16;

export class MissingChallengeSecretError extends Error {
  constructor() {
    super('CHALLENGE_HMAC_SECRET is missing or shorter than 16 characters');
    this.name = 'MissingChallengeSecretError';
  }
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function isValidPairTag(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

export function isValidRole(value: unknown): value is PeerRole {
  return value === 'pc' || value === 'phone';
}

export async function sha256B64Url(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return toBase64Url(new Uint8Array(digest));
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

export async function validateSpkiDer(spkiDerB64: unknown): Promise<{ bytes: Uint8Array; fp: string; key: CryptoKey } | null> {
  if (typeof spkiDerB64 !== 'string' || spkiDerB64.length > 160) return null;
  const bytes = fromBase64Url(spkiDerB64);
  if (!bytes || bytes.length !== 91) return null;
  for (let i = 0; i < SPKI_PREFIX.length; i += 1) {
    if (bytes[i] !== SPKI_PREFIX[i]) return null;
  }
  if (compareBytes(bytes.subarray(27, 59), P256_FIELD) >= 0) return null;
  if (compareBytes(bytes.subarray(59, 91), P256_FIELD) >= 0) return null;
  try {
    const key = await crypto.subtle.importKey('spki', bytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const fp = await sha256B64Url(bytes);
    return { bytes, fp, key };
  } catch {
    return null;
  }
}

function derIntTo32(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (bytes.length === 0 || bytes.length > 33) return null;
  if (bytes.length > 1 && bytes[0] === 0x00 && (bytes[1]! & 0x80) === 0) return null;
  if ((bytes[0]! & 0x80) !== 0) return null;
  const trimmed = bytes[0] === 0x00 ? bytes.subarray(1) : bytes;
  if (trimmed.length > 32) return null;
  const out = new Uint8Array(new ArrayBuffer(32));
  out.set(trimmed, 32 - trimmed.length);
  return out;
}

export function normalizeEcdsaSignature(sigB64: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof sigB64 !== 'string' || sigB64.length > 160) return null;
  const bytes = fromBase64Url(sigB64);
  if (!bytes) return null;
  if (bytes.length === 64) return bytes;
  if (bytes.length < 8 || bytes[0] !== 0x30) return null;
  const seqLen = bytes[1]!;
  if ((seqLen & 0x80) !== 0 || seqLen + 2 !== bytes.length) return null;
  let pos = 2;
  if (bytes[pos++] !== 0x02) return null;
  const rLen = bytes[pos++] ?? 0;
  if (pos + rLen + 2 > bytes.length) return null;
  const r = derIntTo32(bytes.subarray(pos, pos + rLen));
  pos += rLen;
  if (!r || bytes[pos++] !== 0x02) return null;
  const sLen = bytes[pos++] ?? 0;
  if (pos + sLen !== bytes.length) return null;
  const s = derIntTo32(bytes.subarray(pos, pos + sLen));
  if (!s) return null;
  const out = new Uint8Array(new ArrayBuffer(64));
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

async function hmacKey(env: Env): Promise<CryptoKey> {
  const secret = typeof env.CHALLENGE_HMAC_SECRET === 'string' ? env.CHALLENGE_HMAC_SECRET.trim() : '';
  if (secret.length < MIN_HMAC_SECRET_LEN) {
    throw new MissingChallengeSecretError();
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

interface ChallengeClaims {
  n: string;
  p: string;
  r: PeerRole;
  f: string;
  exp: number;
}

export async function mintChallengeToken(
  env: Env,
  pairTag: string,
  role: PeerRole,
  spkiFp: string,
  nowSec: number,
): Promise<{ nonce: string; challengeToken: string; expiresAt: number }> {
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = toBase64Url(nonceBytes);
  const expiresAt = nowSec + CHALLENGE_TTL_SEC;
  const claims: ChallengeClaims = { n: nonce, p: pairTag, r: role, f: spkiFp, exp: expiresAt };
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(payload)));
  return { nonce, challengeToken: `${payload}.${toBase64Url(mac)}`, expiresAt };
}

export async function verifySignedRequest(params: {
  env: Env;
  action: SignalAction;
  pairTag: unknown;
  role: unknown;
  spkiDerB64: unknown;
  challengeToken: unknown;
  signatureB64: unknown;
  actionBody: string;
  nowSec: number;
}): Promise<{ pairTag: string; role: PeerRole; spkiFp: string; spkiDerB64: string } | null> {
  const { env, action, pairTag, role, spkiDerB64, challengeToken, signatureB64, actionBody, nowSec } = params;
  if (!isValidPairTag(pairTag) || !isValidRole(role) || typeof challengeToken !== 'string') return null;
  const spki = await validateSpkiDer(spkiDerB64);
  if (!spki) return null;
  const dot = challengeToken.indexOf('.');
  if (dot <= 0 || dot >= challengeToken.length - 1) return null;
  const payload = challengeToken.slice(0, dot);
  const macBytes = fromBase64Url(challengeToken.slice(dot + 1));
  if (!macBytes) return null;
  const validMac = await crypto.subtle.verify('HMAC', await hmacKey(env), macBytes, new TextEncoder().encode(payload));
  if (!validMac) return null;
  const claimsBytes = fromBase64Url(payload);
  if (!claimsBytes) return null;
  let claims: ChallengeClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(claimsBytes)) as ChallengeClaims;
  } catch {
    return null;
  }
  if (claims.p !== pairTag || claims.r !== role || claims.f !== spki.fp || claims.exp < nowSec || typeof claims.n !== 'string') {
    return null;
  }
  const sig = normalizeEcdsaSignature(signatureB64);
  if (!sig) return null;
  const bodyHash = await sha256B64Url(new TextEncoder().encode(actionBody));
  const canonical = `kloda-signal-auth-v1\n${action}\n${pairTag}\n${role}\n${claims.n}\n${bodyHash}`;
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    spki.key,
    sig,
    new TextEncoder().encode(canonical),
  );
  if (!verified) return null;
  return { pairTag, role, spkiFp: spki.fp, spkiDerB64: spkiDerB64 as string };
}

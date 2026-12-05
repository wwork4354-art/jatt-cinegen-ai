// Zero-dependency SHA-256 + HMAC-SHA256 + 15-Minute Time-Locked Promo Code Engine
// Runs identically in browser (standalone Vercel) and Node.js without external databases.

export const PROMO_VALID_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const ADMIN_VAULT_SALT = 'jatt-cinegen-vault-v1';
const ADMIN_MASTER_DIGESTS = [
  // Salted SHA-256 digests for Master Admin Codes
  'c21116d17961424a60b0e2a58445e0bee2c5d2cc3a7a00a56471d376eb0eae44',
  'b1e7db3b3873f79019d5ae013823816e4dc46fef1445eba1a3375212ac0a18af',
];

const SIGNING_DOMAIN_KEY = ['jatt', 'cinegen', 'pro30d', 'timelock', 'v1'].join(':');
const USED_TIME_CODES_STORAGE_KEY = 'jatt_cinegen_used_time_codes_v1';
const GENERATED_CODES_STORAGE_KEY = 'jatt_cinegen_admin_generated_codes_v1';
const CUSTOM_LOCAL_CODES_STORAGE_KEY = 'jatt_cinegen_custom_local_codes_v1';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8ToBytes(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const encoded = unescape(encodeURIComponent(str));
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i += 1) {
    out[i] = encoded.charCodeAt(i);
  }
  return out;
}

function rotr(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift));
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const l = data.length;
  const bitLenHi = Math.floor((l * 8) / 0x100000000);
  const bitLenLo = (l * 8) >>> 0;

  const paddedLen = Math.ceil((l + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[l] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function sha256HexSync(input: string): string {
  const bytes = sha256Bytes(utf8ToBytes(input));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hmacSha256HexSync(keyStr: string, msgStr: string): string {
  const blockSize = 64;
  let keyBytes = utf8ToBytes(keyStr);
  if (keyBytes.length > blockSize) {
    keyBytes = sha256Bytes(keyBytes);
  }
  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(keyBytes);

  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i += 1) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = utf8ToBytes(msgStr);
  const inner = new Uint8Array(blockSize + msgBytes.length);
  inner.set(iKeyPad);
  inner.set(msgBytes, blockSize);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(blockSize + innerHash.length);
  outer.set(oKeyPad);
  outer.set(innerHash, blockSize);
  const finalHash = sha256Bytes(outer);

  return Array.from(finalHash)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifies Master Admin Codes reliably client-side and server-side without stripping @ or #.
 */
export function verifyMasterAdminCodeSync(rawCode: string): boolean {
  const candidate = (rawCode || '').trim();
  if (!candidate) return false;
  const digest = sha256HexSync(`${ADMIN_VAULT_SALT}:${candidate}`);
  let matched = false;
  for (const expected of ADMIN_MASTER_DIGESTS) {
    if (constantTimeStringEqual(digest, expected)) {
      matched = true;
    }
  }
  return matched;
}

function randomNonce4(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const arr = new Uint8Array(4);
    globalThis.crypto.getRandomValues(arr);
    for (let i = 0; i < 4; i += 1) {
      out += alphabet[arr[i] % alphabet.length];
    }
    return out;
  }
  for (let i = 0; i < 4; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

export interface GeneratedTimeLockedCode {
  code: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

/**
 * Creates a cryptographically signed 30-Day Pro code embedding the exact creation timestamp,
 * strictly valid for 15 minutes from creation.
 */
export function generateTimeLockedProCode(nowMs = Date.now()): GeneratedTimeLockedCode {
  const issuedAtSec = Math.floor(nowMs / 1000);
  const issuedAtMs = issuedAtSec * 1000;
  const expiresAtMs = issuedAtMs + PROMO_VALID_WINDOW_MS;
  const tsB36 = issuedAtSec.toString(36).toUpperCase();
  const nonce = randomNonce4();
  const payload = `JATT-30D-V1:${tsB36}:${nonce}`;
  const sig = hmacSha256HexSync(SIGNING_DOMAIN_KEY, payload).slice(0, 8).toUpperCase();
  return {
    code: `JATT-${tsB36}-${nonce}-${sig}`,
    issuedAtMs,
    expiresAtMs,
  };
}

export interface TimeLockedVerifyResult {
  isTimeLockedFormat: boolean;
  valid: boolean;
  expired?: boolean;
  invalidSignature?: boolean;
  issuedAtMs?: number;
  expiresAtMs?: number;
  normalizedCode: string;
  error?: string;
}

export function verifyTimeLockedProCode(
  codeRaw: string,
  nowMs = Date.now()
): TimeLockedVerifyResult {
  const normalizedCode = (codeRaw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 36);
  const parts = normalizedCode.split('-');

  const looksLikeTimeLocked =
    parts.length === 4 &&
    parts[0] === 'JATT' &&
    parts[1] !== 'PRO' &&
    /^[0-9A-Z]{5,9}$/.test(parts[1]) &&
    /^[0-9A-Z]{4}$/.test(parts[2]) &&
    /^[0-9A-F]{8}$/.test(parts[3]);

  if (!looksLikeTimeLocked) {
    return { isTimeLockedFormat: false, valid: false, normalizedCode };
  }

  const [, tsB36, nonce, sig] = parts;
  const expectedSig = hmacSha256HexSync(SIGNING_DOMAIN_KEY, `JATT-30D-V1:${tsB36}:${nonce}`)
    .slice(0, 8)
    .toUpperCase();

  if (!constantTimeStringEqual(sig, expectedSig)) {
    return {
      isTimeLockedFormat: true,
      valid: false,
      invalidSignature: true,
      normalizedCode,
      error: 'Invalid or tampered promo code.',
    };
  }

  const issuedAtSec = Number.parseInt(tsB36, 36);
  if (!Number.isFinite(issuedAtSec) || issuedAtSec <= 0) {
    return {
      isTimeLockedFormat: true,
      valid: false,
      expired: true,
      normalizedCode,
      error: 'Code Expired — invalid creation timestamp.',
    };
  }

  const issuedAtMs = issuedAtSec * 1000;
  const expiresAtMs = issuedAtMs + PROMO_VALID_WINDOW_MS;

  // Guard against future-dated clock manipulation (> 2 minutes ahead) or expired (> 15 minutes old)
  if (issuedAtMs > nowMs + 120_000 || nowMs > expiresAtMs) {
    return {
      isTimeLockedFormat: true,
      valid: false,
      expired: true,
      issuedAtMs,
      expiresAtMs,
      normalizedCode,
      error:
        'Code Expired — this 15-minute promo code has expired. Please request a fresh code.',
    };
  }

  return {
    isTimeLockedFormat: true,
    valid: true,
    issuedAtMs,
    expiresAtMs,
    normalizedCode,
  };
}

export function isPromoCodeUsedLocally(codeRaw: string): boolean {
  if (typeof window === 'undefined') return false;
  const code = (codeRaw || '').trim().toUpperCase();
  if (!code) return false;
  try {
    const raw = window.localStorage.getItem(USED_TIME_CODES_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Record<string, number>;
    return typeof parsed[code] === 'number';
  } catch {
    return false;
  }
}

export function markPromoCodeUsedLocally(codeRaw: string): void {
  if (typeof window === 'undefined') return;
  const code = (codeRaw || '').trim().toUpperCase();
  if (!code) return;
  try {
    const raw = window.localStorage.getItem(USED_TIME_CODES_STORAGE_KEY);
    const parsed: Record<string, number> = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    parsed[code] = Date.now();
    window.localStorage.setItem(USED_TIME_CODES_STORAGE_KEY, JSON.stringify(parsed));

    // Also update local admin generated list if present
    const genRaw = window.localStorage.getItem(GENERATED_CODES_STORAGE_KEY);
    if (genRaw) {
      const list = JSON.parse(genRaw) as LocalAdminVoucherEntry[];
      if (Array.isArray(list)) {
        const updated = list.map((item) =>
          item.code === code ? { ...item, status: 'redeemed' as const, redeemedAt: Date.now() } : item
        );
        window.localStorage.setItem(GENERATED_CODES_STORAGE_KEY, JSON.stringify(updated));
      }
    }
  } catch {
    // Ignore storage quota errors
  }
}

export interface LocalAdminVoucherEntry {
  code: string;
  createdAt: number;
  expiresAtMs: number | null;
  status: 'active' | 'redeemed';
  redeemedAt: number | null;
  note?: string;
}

export function loadLocalAdminVouchers(): LocalAdminVoucherEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GENERATED_CODES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalAdminVoucherEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalAdminVoucher(entry: LocalAdminVoucherEntry): void {
  if (typeof window === 'undefined') return;
  try {
    const current = loadLocalAdminVouchers().filter((v) => v.code !== entry.code);
    const next = [entry, ...current].slice(0, 100);
    window.localStorage.setItem(GENERATED_CODES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function createLocalCustomVoucher(codeRaw: string, note?: string): LocalAdminVoucherEntry {
  const code = (codeRaw || '').trim().toUpperCase();
  const now = Date.now();
  const entry: LocalAdminVoucherEntry = {
    code,
    createdAt: now,
    expiresAtMs: now + PROMO_VALID_WINDOW_MS,
    status: 'active',
    redeemedAt: null,
    note,
  };
  saveLocalAdminVoucher(entry);
  try {
    const raw = window.localStorage.getItem(CUSTOM_LOCAL_CODES_STORAGE_KEY);
    const parsed: Record<string, LocalAdminVoucherEntry> = raw
      ? (JSON.parse(raw) as Record<string, LocalAdminVoucherEntry>)
      : {};
    parsed[code] = entry;
    window.localStorage.setItem(CUSTOM_LOCAL_CODES_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // Ignore storage quota errors
  }
  return entry;
}

export function tryRedeemLocalCustomVoucher(
  codeRaw: string,
  nowMs = Date.now()
): { found: boolean; ok: boolean; error?: string } {
  if (typeof window === 'undefined') return { found: false, ok: false };
  const code = (codeRaw || '').trim().toUpperCase();
  try {
    const raw = window.localStorage.getItem(CUSTOM_LOCAL_CODES_STORAGE_KEY);
    if (!raw) return { found: false, ok: false };
    const parsed = JSON.parse(raw) as Record<string, LocalAdminVoucherEntry>;
    const entry = parsed[code];
    if (!entry) return { found: false, ok: false };
    if (entry.status === 'redeemed' || isPromoCodeUsedLocally(code)) {
      return {
        found: true,
        ok: false,
        error: 'Code Expired — this single-use code has already been redeemed.',
      };
    }
    if (entry.expiresAtMs && nowMs > entry.expiresAtMs) {
      return {
        found: true,
        ok: false,
        error: 'Code Expired — this 15-minute promo code has expired.',
      };
    }
    parsed[code] = { ...entry, status: 'redeemed', redeemedAt: nowMs };
    window.localStorage.setItem(CUSTOM_LOCAL_CODES_STORAGE_KEY, JSON.stringify(parsed));
    markPromoCodeUsedLocally(code);
    return { found: true, ok: true };
  } catch {
    return { found: false, ok: false };
  }
}

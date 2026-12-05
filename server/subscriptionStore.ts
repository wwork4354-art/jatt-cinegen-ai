import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSafeMediaDataUrl,
  sanitizeUserText,
} from '../shared/securityShield.ts';
import {
  CODE_ALREADY_USED_MESSAGE,
  CODE_EXPIRED_MESSAGE,
  CODE_LOCKED_OTHER_DEVICE_MESSAGE,
  DAILY_FREE_CREDITS,
  DAILY_LIMIT_REACHED_MESSAGE,
  ONE_DAY_MS,
  PRO_DURATION_DAYS,
  PRO_DURATION_LOCKED_MESSAGE,
  PRO_PRICE_PKR,
  PRO_UNLIMITED_CREDITS,
  THIRTY_DAYS_MS,
  isValidSenderPhone,
  isValidTid,
  normalizePakMobile,
  normalizeTidInput,
  normalizeVoucherCode,
  sanitizeDeviceFingerprint,
  type ActivationVoucherRecord,
  type PaymentMethod,
  type PaymentRequestRecord,
  type SubscriptionPlanStatus,
} from '../shared/subscriptionTypes.ts';
import { verifyTimeLockedProCode } from '../shared/timeLockedPromo.ts';

export interface ServerClientSubscription {
  clientId: string;
  deviceFingerprint: string;
  planStatus: SubscriptionPlanStatus;
  credits: number;
  dailyFreeTotal: number;
  firstSeenAt: number;
  quotaWindowStart: number;
  nextResetAt: number;
  subscriptionStartDate: number | null;
  subscriptionExpiryDate: number | null;
  updatedAt: number;
  isAdminVip?: boolean;
  proActivationToken?: string | null;
}

export interface StoredEngineKeys {
  geminiKey: string;
  hfToken: string;
  siliconFlowKey: string;
  pollinationsKey: string;
  digenKey: string;
  agnesKey: string;
  falKey: string;
  replicateToken: string;
  togetherKey: string;
  groqKey: string;
  openRouterKey: string;
}

const EMPTY_ENGINE_KEYS: StoredEngineKeys = {
  geminiKey: '',
  hfToken: '',
  siliconFlowKey: '',
  pollinationsKey: '',
  digenKey: '',
  agnesKey: '',
  falKey: '',
  replicateToken: '',
  togetherKey: '',
  groqKey: '',
  openRouterKey: '',
};

interface PersistedStoreData {
  payments: PaymentRequestRecord[];
  vouchers: ActivationVoucherRecord[];
  subscriptions: Record<string, ServerClientSubscription>;
  clientToDeviceMap?: Record<string, string>;
  adminEngineKeys?: StoredEngineKeys;
  customBackendUrl?: string;
  adminTokenSecret?: string;
  proTokenSecret?: string;
  revokedAdminTokenIds?: string[];
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DATA_FILE = path.join(DATA_DIR, 'subscriptions.json');

let storeCache: PersistedStoreData | null = null;

function ensureStoreLoaded(): PersistedStoreData {
  if (storeCache) return storeCache;
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedStoreData>;
      storeCache = {
        payments: Array.isArray(parsed.payments) ? parsed.payments : [],
        vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
        subscriptions:
          parsed.subscriptions && typeof parsed.subscriptions === 'object'
            ? parsed.subscriptions
            : {},
        clientToDeviceMap:
          parsed.clientToDeviceMap && typeof parsed.clientToDeviceMap === 'object'
            ? parsed.clientToDeviceMap
            : {},
        adminEngineKeys: {
          ...EMPTY_ENGINE_KEYS,
          ...(parsed.adminEngineKeys && typeof parsed.adminEngineKeys === 'object'
            ? parsed.adminEngineKeys
            : {}),
        },
        customBackendUrl:
          typeof parsed.customBackendUrl === 'string' ? parsed.customBackendUrl : '',
        adminTokenSecret:
          typeof parsed.adminTokenSecret === 'string' ? parsed.adminTokenSecret : undefined,
        proTokenSecret:
          typeof parsed.proTokenSecret === 'string' ? parsed.proTokenSecret : undefined,
        revokedAdminTokenIds: Array.isArray(parsed.revokedAdminTokenIds)
          ? parsed.revokedAdminTokenIds.filter((x): x is string => typeof x === 'string')
          : [],
      };
      return storeCache;
    }
  } catch {
    // Fall back to empty store on parse error
  }
  storeCache = {
    payments: [],
    vouchers: [],
    subscriptions: {},
    clientToDeviceMap: {},
    adminEngineKeys: { ...EMPTY_ENGINE_KEYS },
    customBackendUrl: '',
    revokedAdminTokenIds: [],
  };
  return storeCache;
}

function persistStore(): void {
  const data = ensureStoreLoaded();
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch {
    // Keep in-memory store active if filesystem is read-only
  }
}

/**
 * Optional Supabase REST synchronization (active automatically when SUPABASE_URL
 * and SUPABASE_SERVICE_ROLE_KEY are configured on the server).
 */
async function syncRecordToSupabase(
  table: 'jatt_subscriptions' | 'jatt_payments' | 'jatt_vouchers',
  payload: Record<string, unknown>,
  conflictColumn: string
): Promise<void> {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) return;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    await fetch(`${supabaseUrl}/rest/v1/${table}?on_conflict=${encodeURIComponent(conflictColumn)}`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(payload),
    });
    clearTimeout(timer);
  } catch {
    // Non-blocking optional sync; local server persistence remains authoritative
  }
}

async function fetchVoucherFromSupabase(code: string): Promise<ActivationVoucherRecord | null> {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `${supabaseUrl}/rest/v1/jatt_vouchers?code=eq.${encodeURIComponent(code)}&select=*&limit=1`,
      {
        method: 'GET',
        signal: controller.signal,
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
      }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{
      code?: string;
      duration_days?: number;
      amount_pkr?: number;
      status?: string;
      created_at?: number;
      redeemed_at?: number | null;
      redeemed_by_client_id?: string | null;
      redeemed_by_device_fingerprint?: string | null;
      locked_device_id?: string | null;
      note?: string | null;
    }>;
    const row = rows?.[0];
    if (!row || !row.code) return null;
    return {
      code: normalizeVoucherCode(row.code),
      durationDays: Number(row.duration_days) || PRO_DURATION_DAYS,
      amountPkr: Number(row.amount_pkr) || PRO_PRICE_PKR,
      createdAt: Number(row.created_at) || Date.now(),
      redeemedAt: typeof row.redeemed_at === 'number' ? row.redeemed_at : null,
      redeemedByClientId: row.redeemed_by_client_id ?? null,
      redeemedByDeviceFingerprint: row.redeemed_by_device_fingerprint ?? null,
      lockedDeviceId: row.locked_device_id ?? null,
      status: row.status === 'redeemed' ? 'redeemed' : 'active',
      note: row.note ?? undefined,
    };
  } catch {
    return null;
  }
}

// ---- Persistent HMAC-Signed Admin Session Tokens (30-day TTL, revocable) ----
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function getOrCreateAdminTokenSecret(): string {
  const envSecret = (process.env.ADMIN_SESSION_SECRET || '').trim();
  if (envSecret.length >= 32) return envSecret;

  const store = ensureStoreLoaded();
  if (!store.adminTokenSecret || store.adminTokenSecret.length < 32) {
    store.adminTokenSecret = crypto.randomBytes(32).toString('hex');
    persistStore();
  }
  return store.adminTokenSecret;
}

function parseSignedAdminToken(token: string): { jti: string; exp: number } | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);

  const secret = getOrCreateAdminTokenSecret();
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as { jti?: unknown; exp?: unknown };
    if (typeof parsed.jti !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    return { jti: parsed.jti, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function issueAdminSessionToken(): string {
  const now = Date.now();
  const jti = crypto.randomBytes(16).toString('hex');
  const exp = now + ADMIN_SESSION_TTL_MS;
  const payloadB64 = Buffer.from(JSON.stringify({ jti, exp }), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getOrCreateAdminTokenSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function extractTokenFromHeaders(
  authHeader?: string,
  cookieHeader?: string,
  cookieName = 'jatt_admin_session'
): { token: string | undefined; viaCookie: boolean } {
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length >= 32) {
      return { token: bearer, viaCookie: false };
    }
  }
  if (cookieHeader) {
    const parts = cookieHeader.split(';');
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      if (name === cookieName) {
        const val = decodeURIComponent(part.slice(eq + 1).trim());
        if (val.length >= 32) {
          return { token: val, viaCookie: true };
        }
      }
    }
  }
  return { token: undefined, viaCookie: false };
}

export function verifyAdminSessionToken(
  authHeaderOrToken: string | undefined,
  cookieHeader?: string
): boolean {
  let candidate = '';
  if (authHeaderOrToken && authHeaderOrToken.startsWith('Bearer ')) {
    candidate = authHeaderOrToken.slice(7).trim();
  } else if (authHeaderOrToken && authHeaderOrToken.length >= 32) {
    candidate = authHeaderOrToken.trim();
  } else if (cookieHeader) {
    candidate = extractTokenFromHeaders(undefined, cookieHeader).token || '';
  }
  if (!candidate || candidate.length < 32) return false;

  const claims = parseSignedAdminToken(candidate);
  if (!claims) return false;
  if (Date.now() > claims.exp) return false;

  const store = ensureStoreLoaded();
  if (store.revokedAdminTokenIds?.includes(claims.jti)) {
    return false;
  }
  return true;
}

export function revokeAdminSessionToken(
  authHeaderOrToken: string | undefined,
  cookieHeader?: string
): void {
  let candidate = '';
  if (authHeaderOrToken && authHeaderOrToken.startsWith('Bearer ')) {
    candidate = authHeaderOrToken.slice(7).trim();
  } else if (authHeaderOrToken && authHeaderOrToken.length >= 32) {
    candidate = authHeaderOrToken.trim();
  }
  if (!candidate && cookieHeader) {
    candidate = extractTokenFromHeaders(undefined, cookieHeader).token || '';
  }
  if (!candidate) return;
  const claims = parseSignedAdminToken(candidate);
  if (!claims) return;

  const store = ensureStoreLoaded();
  if (!store.revokedAdminTokenIds) {
    store.revokedAdminTokenIds = [];
  }
  if (!store.revokedAdminTokenIds.includes(claims.jti)) {
    store.revokedAdminTokenIds.unshift(claims.jti);
    if (store.revokedAdminTokenIds.length > 200) {
      store.revokedAdminTokenIds = store.revokedAdminTokenIds.slice(0, 200);
    }
    persistStore();
  }
}

function getOrCreateProTokenSecret(): string {
  const envSecret = (process.env.PRO_TOKEN_SECRET || '').trim();
  if (envSecret.length >= 32) return envSecret;

  const store = ensureStoreLoaded();
  if (!store.proTokenSecret || store.proTokenSecret.length < 32) {
    store.proTokenSecret = crypto.randomBytes(32).toString('hex');
    persistStore();
  }
  return store.proTokenSecret;
}

export function issueProActivationToken(input: {
  clientId: string;
  deviceFingerprint: string;
  lockedDeviceId: string;
  code: string;
  startDate: number;
  expiryDate: number;
}): string {
  const payload = {
    c: input.clientId,
    d: input.deviceFingerprint,
    l: input.lockedDeviceId,
    k: normalizeVoucherCode(input.code),
    s: input.startDate,
    e: input.expiryDate,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getOrCreateProTokenSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function verifyProActivationToken(
  tokenRaw: string | undefined | null,
  clientIdRaw?: string,
  deviceFingerprintRaw?: string
): {
  valid: boolean;
  startDate: number;
  expiryDate: number;
  lockedDeviceId: string;
  code: string;
} | null {
  const token = (tokenRaw || '').trim();
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac('sha256', getOrCreateProTokenSecret())
    .update(payloadB64)
    .digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      c?: string;
      d?: string;
      l?: string;
      k?: string;
      s?: number;
      e?: number;
    };
    if (
      typeof claims.s !== 'number' ||
      typeof claims.e !== 'number' ||
      typeof claims.l !== 'string' ||
      Date.now() > claims.e
    ) {
      return null;
    }

    const reqFp = sanitizeDeviceFingerprint(deviceFingerprintRaw || '');
    const reqClient = sanitizeClientId(clientIdRaw || '');
    if (reqFp && claims.d && reqFp !== claims.d) {
      const combined = buildCombinedDeviceLockId(reqFp, reqClient);
      if (combined !== claims.l) {
        return null;
      }
    }

    return {
      valid: true,
      startDate: claims.s,
      expiryDate: claims.e,
      lockedDeviceId: claims.l,
      code: claims.k || '',
    };
  } catch {
    return null;
  }
}

function sanitizeClientId(raw: string): string {
  const clean = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return clean;
}

function buildCombinedDeviceLockId(
  deviceFingerprint: string,
  clientId: string
): string {
  const fpPart = (deviceFingerprint || '').trim() || 'no_fp';
  const clientPart = (clientId || '').trim() || 'anon';
  const digest = crypto
    .createHash('sha256')
    .update(`${fpPart}::${clientPart}`)
    .digest('hex')
    .slice(0, 40);
  return `lock_${digest}`;
}

function resolveCanonicalKey(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): { canonicalKey: string; clientId: string; deviceFingerprint: string } {
  const store = ensureStoreLoaded();
  if (!store.clientToDeviceMap) {
    store.clientToDeviceMap = {};
  }

  const clientId = sanitizeClientId(clientIdRaw) || 'anonymous';
  const cleanDevice = sanitizeDeviceFingerprint(deviceFingerprintRaw || '');

  if (cleanDevice) {
    if (clientId && clientId !== 'anonymous') {
      store.clientToDeviceMap[clientId] = cleanDevice;
    }
    // Migrate an existing legacy client-only record to the canonical device key if not yet migrated
    if (!store.subscriptions[cleanDevice] && clientId !== 'anonymous' && store.subscriptions[clientId]) {
      const legacy = store.subscriptions[clientId];
      store.subscriptions[cleanDevice] = {
        ...legacy,
        deviceFingerprint: cleanDevice,
      };
      delete store.subscriptions[clientId];
      persistStore();
    }
    return {
      canonicalKey: cleanDevice,
      clientId,
      deviceFingerprint: cleanDevice,
    };
  }

  const mappedDevice =
    clientId !== 'anonymous' ? store.clientToDeviceMap[clientId] || '' : '';
  const canonicalKey = mappedDevice || clientId;
  return {
    canonicalKey,
    clientId,
    deviceFingerprint: mappedDevice || clientId,
  };
}

function createInitialDeviceSubscription(
  clientId: string,
  deviceFingerprint: string,
  now = Date.now()
): ServerClientSubscription {
  return {
    clientId,
    deviceFingerprint,
    planStatus: 'trial',
    credits: DAILY_FREE_CREDITS,
    dailyFreeTotal: DAILY_FREE_CREDITS,
    firstSeenAt: now,
    quotaWindowStart: now,
    nextResetAt: now + ONE_DAY_MS,
    subscriptionStartDate: null,
    subscriptionExpiryDate: null,
    updatedAt: now,
  };
}

function evaluateSubscriptionWindow(
  sub: ServerClientSubscription,
  now = Date.now()
): { updated: ServerClientSubscription; changed: boolean } {
  let changed = false;
  let next: ServerClientSubscription = { ...sub };

  // Normalize missing fields from legacy records
  if (typeof next.firstSeenAt !== 'number' || !Number.isFinite(next.firstSeenAt)) {
    next.firstSeenAt = next.updatedAt || now;
    changed = true;
  }
  if (typeof next.quotaWindowStart !== 'number' || !Number.isFinite(next.quotaWindowStart)) {
    next.quotaWindowStart = next.firstSeenAt;
    changed = true;
  }
  if (typeof next.nextResetAt !== 'number' || !Number.isFinite(next.nextResetAt)) {
    next.nextResetAt = next.quotaWindowStart + ONE_DAY_MS;
    changed = true;
  }
  if (next.dailyFreeTotal !== DAILY_FREE_CREDITS) {
    next.dailyFreeTotal = DAILY_FREE_CREDITS;
    changed = true;
  }

  // 0. Permanent Admin VIP override (unlocked via Master Password)
  if (next.isAdminVip === true) {
    if (next.planStatus !== 'pro' || next.credits !== PRO_UNLIMITED_CREDITS) {
      next = {
        ...next,
        planStatus: 'pro',
        credits: PRO_UNLIMITED_CREDITS,
        updatedAt: now,
      };
      changed = true;
    }
    return { updated: next, changed };
  }

  // 1. Exact 30-day automatic Pro expiry -> falls back cleanly to Free Daily Limit (2/day, 5s only)
  if (
    next.planStatus === 'pro' &&
    typeof next.subscriptionExpiryDate === 'number' &&
    now > next.subscriptionExpiryDate
  ) {
    next = {
      ...next,
      planStatus: 'expired',
      dailyFreeTotal: DAILY_FREE_CREDITS,
      credits: DAILY_FREE_CREDITS,
      quotaWindowStart: now,
      nextResetAt: now + ONE_DAY_MS,
      updatedAt: now,
    };
    return { updated: next, changed: true };
  }

  // Active Pro stays unlimited
  if (
    next.planStatus === 'pro' &&
    typeof next.subscriptionExpiryDate === 'number' &&
    now <= next.subscriptionExpiryDate
  ) {
    return { updated: next, changed };
  }

  // 2. Free / Expired daily 24-hour reset (strictly max 2/day, NO rollover of unused credits)
  if (now >= next.quotaWindowStart + ONE_DAY_MS) {
    const elapsedWindows = Math.floor((now - next.quotaWindowStart) / ONE_DAY_MS);
    const alignedWindowStart = next.quotaWindowStart + elapsedWindows * ONE_DAY_MS;
    next = {
      ...next,
      dailyFreeTotal: DAILY_FREE_CREDITS,
      credits: DAILY_FREE_CREDITS,
      quotaWindowStart: alignedWindowStart,
      nextResetAt: alignedWindowStart + ONE_DAY_MS,
      updatedAt: now,
    };
    changed = true;
  } else if (next.credits > DAILY_FREE_CREDITS) {
    next = {
      ...next,
      dailyFreeTotal: DAILY_FREE_CREDITS,
      credits: DAILY_FREE_CREDITS,
      updatedAt: now,
    };
    changed = true;
  }

  return { updated: next, changed };
}

function syncSubscriptionToSupabaseAsync(sub: ServerClientSubscription): void {
  void syncRecordToSupabase(
    'jatt_subscriptions',
    {
      client_id: sub.deviceFingerprint || sub.clientId,
      plan_status: sub.planStatus,
      credits: sub.credits,
      subscription_start_date: sub.subscriptionStartDate,
      subscription_expiry_date: sub.subscriptionExpiryDate,
      updated_at: sub.updatedAt,
    },
    'client_id'
  );
}

export function getOrEvaluateClientSubscription(
  clientIdRaw: string,
  deviceFingerprintRaw?: string,
  proTokenRaw?: string | null
): ServerClientSubscription {
  const { canonicalKey, clientId, deviceFingerprint } = resolveCanonicalKey(
    clientIdRaw,
    deviceFingerprintRaw
  );
  const store = ensureStoreLoaded();
  const now = Date.now();
  const existing = store.subscriptions[canonicalKey];
  const verifiedToken = verifyProActivationToken(
    proTokenRaw,
    clientIdRaw,
    deviceFingerprintRaw
  );

  if (!existing) {
    let created = createInitialDeviceSubscription(clientId, deviceFingerprint, now);
    if (verifiedToken) {
      created = {
        ...created,
        planStatus: 'pro',
        credits: PRO_UNLIMITED_CREDITS,
        subscriptionStartDate: verifiedToken.startDate,
        subscriptionExpiryDate: verifiedToken.expiryDate,
        proActivationToken: proTokenRaw || null,
      };
    }
    store.subscriptions[canonicalKey] = created;
    persistStore();
    syncSubscriptionToSupabaseAsync(created);
    return created;
  }

  let baseExisting = {
    ...existing,
    clientId: clientId !== 'anonymous' ? clientId : existing.clientId,
    deviceFingerprint: existing.deviceFingerprint || deviceFingerprint,
  };
  let hydratedFromToken = false;
  if (
    verifiedToken &&
    baseExisting.isAdminVip !== true &&
    (baseExisting.planStatus !== 'pro' ||
      !baseExisting.subscriptionExpiryDate ||
      baseExisting.subscriptionExpiryDate < verifiedToken.expiryDate)
  ) {
    baseExisting = {
      ...baseExisting,
      planStatus: 'pro',
      credits: PRO_UNLIMITED_CREDITS,
      subscriptionStartDate: verifiedToken.startDate,
      subscriptionExpiryDate: verifiedToken.expiryDate,
      proActivationToken: proTokenRaw || baseExisting.proActivationToken || null,
      updatedAt: now,
    };
    hydratedFromToken = true;
  }

  const { updated, changed } = evaluateSubscriptionWindow(baseExisting, now);

  if (changed || hydratedFromToken) {
    store.subscriptions[canonicalKey] = updated;
    persistStore();
    syncSubscriptionToSupabaseAsync(updated);
  }

  return updated;
}

export function isDeviceOrClientProActive(
  clientIdRaw?: string,
  deviceFingerprintRaw?: string,
  proTokenRaw?: string | null
): boolean {
  const verifiedToken = verifyProActivationToken(
    proTokenRaw,
    clientIdRaw,
    deviceFingerprintRaw
  );
  if (verifiedToken) return true;
  if (!clientIdRaw && !deviceFingerprintRaw) return false;
  const sub = getOrEvaluateClientSubscription(clientIdRaw || '', deviceFingerprintRaw, proTokenRaw);
  if (sub.isAdminVip === true) return true;
  return (
    sub.planStatus === 'pro' &&
    typeof sub.subscriptionExpiryDate === 'number' &&
    Date.now() <= sub.subscriptionExpiryDate
  );
}

export function consumeGenerationQuota(input: {
  clientId: string;
  deviceFingerprint?: string;
  duration?: '5s' | '10m' | '10s' | '15s';
  kind?: 'video' | 'image';
  proToken?: string | null;
}): {
  allowed: boolean;
  reason?: 'pro-duration' | 'daily-limit-reached';
  message?: string;
  subscription: ServerClientSubscription;
} {
  const { canonicalKey, clientId, deviceFingerprint } = resolveCanonicalKey(
    input.clientId,
    input.deviceFingerprint
  );
  const store = ensureStoreLoaded();
  const now = Date.now();
  const current = getOrEvaluateClientSubscription(
    clientId,
    deviceFingerprint,
    input.proToken
  );

  // Permanent Admin VIP: unlimited 5s & 10-Minute (10m) videos, 4K, zero daily limits
  if (current.isAdminVip === true) {
    return { allowed: true, subscription: current };
  }

  // Active Pro: unlimited 5s and 10-Minute (10m) videos for 30 days
  if (
    current.planStatus === 'pro' &&
    typeof current.subscriptionExpiryDate === 'number' &&
    now <= current.subscriptionExpiryDate
  ) {
    return { allowed: true, subscription: current };
  }

  // Free user duration restriction: ONLY 5s allowed for videos
  const reqKind = input.kind === 'image' ? 'image' : 'video';
  if (reqKind === 'video' && input.duration && input.duration !== '5s') {
    return {
      allowed: false,
      reason: 'pro-duration',
      message: PRO_DURATION_LOCKED_MESSAGE,
      subscription: current,
    };
  }

  // Strict daily quota check: max 2 free videos per 24h
  if (current.credits <= 0) {
    return {
      allowed: false,
      reason: 'daily-limit-reached',
      message: DAILY_LIMIT_REACHED_MESSAGE,
      subscription: current,
    };
  }

  const nextSub: ServerClientSubscription = {
    ...current,
    credits: Math.max(0, current.credits - 1),
    updatedAt: now,
  };
  store.subscriptions[canonicalKey] = nextSub;
  persistStore();
  syncSubscriptionToSupabaseAsync(nextSub);

  return { allowed: true, subscription: nextSub };
}

export function activateProForClient(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): ServerClientSubscription {
  const { canonicalKey, clientId, deviceFingerprint } = resolveCanonicalKey(
    clientIdRaw,
    deviceFingerprintRaw
  );
  const store = ensureStoreLoaded();
  const existing = store.subscriptions[canonicalKey];
  const now = Date.now();
  const expiry = now + THIRTY_DAYS_MS;

  const updated: ServerClientSubscription = {
    clientId: clientId !== 'anonymous' ? clientId : existing?.clientId || 'pro_user',
    deviceFingerprint: existing?.deviceFingerprint || deviceFingerprint,
    planStatus: 'pro',
    credits: PRO_UNLIMITED_CREDITS,
    dailyFreeTotal: DAILY_FREE_CREDITS,
    firstSeenAt: existing?.firstSeenAt ?? now,
    quotaWindowStart: existing?.quotaWindowStart ?? now,
    nextResetAt: existing?.nextResetAt ?? now + ONE_DAY_MS,
    subscriptionStartDate: now,
    subscriptionExpiryDate: expiry,
    updatedAt: now,
  };
  store.subscriptions[canonicalKey] = updated;
  persistStore();
  syncSubscriptionToSupabaseAsync(updated);

  return updated;
}

export function grantAdminVipForDevice(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): ServerClientSubscription {
  const { canonicalKey, clientId, deviceFingerprint } = resolveCanonicalKey(
    clientIdRaw,
    deviceFingerprintRaw
  );
  const store = ensureStoreLoaded();
  const existing = store.subscriptions[canonicalKey];
  const now = Date.now();

  const updated: ServerClientSubscription = {
    clientId: clientId !== 'anonymous' ? clientId : existing?.clientId || 'admin_vip',
    deviceFingerprint: existing?.deviceFingerprint || deviceFingerprint,
    planStatus: 'pro',
    credits: PRO_UNLIMITED_CREDITS,
    dailyFreeTotal: DAILY_FREE_CREDITS,
    firstSeenAt: existing?.firstSeenAt ?? now,
    quotaWindowStart: existing?.quotaWindowStart ?? now,
    nextResetAt: existing?.nextResetAt ?? now + ONE_DAY_MS,
    subscriptionStartDate: existing?.subscriptionStartDate ?? now,
    subscriptionExpiryDate: existing?.subscriptionExpiryDate ?? null,
    updatedAt: now,
    isAdminVip: true,
  };
  store.subscriptions[canonicalKey] = updated;
  persistStore();
  syncSubscriptionToSupabaseAsync(updated);
  return updated;
}

export function revokeAdminVipForDevice(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): ServerClientSubscription {
  const { canonicalKey, clientId, deviceFingerprint } = resolveCanonicalKey(
    clientIdRaw,
    deviceFingerprintRaw
  );
  const store = ensureStoreLoaded();
  const existing = store.subscriptions[canonicalKey];
  const now = Date.now();
  if (!existing) {
    return getOrEvaluateClientSubscription(clientId, deviceFingerprint);
  }
  const hasActivePaidPro =
    typeof existing.subscriptionExpiryDate === 'number' && now <= existing.subscriptionExpiryDate;
  const resetSub: ServerClientSubscription = {
    ...existing,
    isAdminVip: false,
    planStatus: hasActivePaidPro ? 'pro' : 'trial',
    dailyFreeTotal: DAILY_FREE_CREDITS,
    credits: hasActivePaidPro ? PRO_UNLIMITED_CREDITS : DAILY_FREE_CREDITS,
    updatedAt: now,
  };
  store.subscriptions[canonicalKey] = resetSub;
  persistStore();
  syncSubscriptionToSupabaseAsync(resetSub);
  return resetSub;
}

export function expireClientSubscriptionOnServer(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): ServerClientSubscription {
  return getOrEvaluateClientSubscription(clientIdRaw, deviceFingerprintRaw);
}

export function submitPaymentRequest(input: {
  clientId: string;
  deviceFingerprint?: string;
  payerName: string;
  paymentMethod: PaymentMethod;
  senderPhone: string;
  tid: string;
  screenshotDataUrl?: string | null;
}): { ok: boolean; record?: PaymentRequestRecord; error?: string } {
  const { clientId, deviceFingerprint } = resolveCanonicalKey(
    input.clientId,
    input.deviceFingerprint
  );
  if (!clientId) {
    return { ok: false, error: 'Missing device session identifier.' };
  }

  const payerName = sanitizeUserText(input.payerName || '').trim().slice(0, 120);
  if (payerName.length < 2) {
    return { ok: false, error: 'Please enter your Name or Email.' };
  }

  const paymentMethod: PaymentMethod =
    input.paymentMethod === 'easypaisa'
      ? 'easypaisa'
      : input.paymentMethod === 'nayapay'
      ? 'nayapay'
      : 'jazzcash';

  const senderPhone = normalizePakMobile(input.senderPhone || '');
  if (!isValidSenderPhone(senderPhone)) {
    return {
      ok: false,
      error: 'Please enter a valid Sender Mobile Number (e.g., 03001234567).',
    };
  }

  const tid = normalizeTidInput(input.tid || '');
  if (!isValidTid(tid)) {
    return {
      ok: false,
      error: 'Transaction ID (TID) must be exactly 11 digits.',
    };
  }

  let safeScreenshot: string | null = null;
  if (input.screenshotDataUrl) {
    if (!isSafeMediaDataUrl(input.screenshotDataUrl, 'image')) {
      return {
        ok: false,
        error: 'Unsupported screenshot format. Please upload PNG, JPG, or WebP.',
      };
    }
    if (input.screenshotDataUrl.length > 2_200_000) {
      return {
        ok: false,
        error: 'Screenshot image is too large. Please upload a compressed image under 1.5 MB.',
      };
    }
    safeScreenshot = input.screenshotDataUrl;
  }

  const store = ensureStoreLoaded();

  // Block duplicate TID reuse (if already approved or currently pending)
  const duplicateTid = store.payments.find(
    (p) => p.tid === tid && (p.status === 'pending' || p.status === 'approved')
  );
  if (duplicateTid) {
    return {
      ok: false,
      error:
        duplicateTid.status === 'approved'
          ? 'This 11-digit Transaction ID (TID) has already been used and approved.'
          : 'A verification request with this Transaction ID (TID) is already pending review.',
    };
  }

  const record: PaymentRequestRecord = {
    id: `pay_${crypto.randomUUID().slice(0, 12)}`,
    clientId,
    deviceFingerprint,
    payerName,
    paymentMethod,
    senderPhone,
    tid,
    amountPkr: PRO_PRICE_PKR,
    screenshotDataUrl: safeScreenshot,
    status: 'pending',
    createdAt: Date.now(),
    reviewedAt: null,
    issuedVoucherCode: null,
  };

  store.payments.unshift(record);
  if (store.payments.length > 500) {
    store.payments = store.payments.slice(0, 500);
  }
  persistStore();

  void syncRecordToSupabase(
    'jatt_payments',
    {
      id: record.id,
      client_id: record.deviceFingerprint || record.clientId,
      payer_name: record.payerName,
      payment_method: record.paymentMethod,
      sender_phone: record.senderPhone,
      tid: record.tid,
      amount_pkr: record.amountPkr,
      status: record.status,
      created_at: record.createdAt,
    },
    'id'
  );

  return { ok: true, record };
}

export function getLatestPaymentForClient(
  clientIdRaw: string,
  deviceFingerprintRaw?: string
): PaymentRequestRecord | null {
  const clientId = sanitizeClientId(clientIdRaw);
  const cleanDevice = sanitizeDeviceFingerprint(deviceFingerprintRaw || '');
  if (!clientId && !cleanDevice) return null;
  const store = ensureStoreLoaded();
  return (
    store.payments.find(
      (p) =>
        (cleanDevice && p.deviceFingerprint === cleanDevice) ||
        (clientId && p.clientId === clientId)
    ) ?? null
  );
}

export function listAllPaymentsAndVouchers(): {
  payments: PaymentRequestRecord[];
  vouchers: ActivationVoucherRecord[];
} {
  const store = ensureStoreLoaded();
  return {
    payments: store.payments,
    vouchers: store.vouchers,
  };
}

function generateRandomVoucherString(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len: number) => {
    const bytes = crypto.randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i++) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  };
  return `JATT-PRO-${part(4)}-${part(4)}`;
}

export function createAdminVoucher(
  note?: string,
  customCodeRaw?: string
): {
  ok: boolean;
  voucher?: ActivationVoucherRecord;
  error?: string;
} {
  const store = ensureStoreLoaded();
  let code: string;

  const trimmedCustom = (customCodeRaw || '').trim();
  if (trimmedCustom) {
    const cleanCustom = normalizeVoucherCode(trimmedCustom);
    if (cleanCustom.length < 4 || cleanCustom.length > 36 || !/[A-Z0-9]/.test(cleanCustom)) {
      return {
        ok: false,
        error: 'Custom code must be 4–36 characters using letters, numbers, or hyphens (e.g., ALI-30D).',
      };
    }
    if (store.vouchers.some((v) => v.code === cleanCustom)) {
      return {
        ok: false,
        error: `Code "${cleanCustom}" already exists. Choose a different custom 30-day code.`,
      };
    }
    code = cleanCustom;
  } else {
    code = generateRandomVoucherString();
    while (store.vouchers.some((v) => v.code === code)) {
      code = generateRandomVoucherString();
    }
  }

  const voucher: ActivationVoucherRecord = {
    code,
    durationDays: PRO_DURATION_DAYS,
    amountPkr: PRO_PRICE_PKR,
    createdAt: Date.now(),
    redeemedAt: null,
    redeemedByClientId: null,
    redeemedByDeviceFingerprint: null,
    lockedDeviceId: null,
    status: 'active',
    note: note ? sanitizeUserText(note).trim().slice(0, 100) : undefined,
  };

  store.vouchers.unshift(voucher);
  if (store.vouchers.length > 500) {
    store.vouchers = store.vouchers.slice(0, 500);
  }
  persistStore();

  void syncRecordToSupabase(
    'jatt_vouchers',
    {
      code: voucher.code,
      duration_days: voucher.durationDays,
      amount_pkr: voucher.amountPkr,
      status: voucher.status,
      created_at: voucher.createdAt,
      locked_device_id: null,
      note: voucher.note ?? null,
    },
    'code'
  );

  return { ok: true, voucher };
}

export async function createAdminVoucherWithSupabaseSync(
  note?: string,
  customCodeRaw?: string
): Promise<{
  ok: boolean;
  voucher?: ActivationVoucherRecord;
  error?: string;
}> {
  const result = createAdminVoucher(note, customCodeRaw);
  if (result.ok && result.voucher) {
    await syncRecordToSupabase(
      'jatt_vouchers',
      {
        code: result.voucher.code,
        duration_days: result.voucher.durationDays,
        amount_pkr: result.voucher.amountPkr,
        status: result.voucher.status,
        created_at: result.voucher.createdAt,
        locked_device_id: null,
        note: result.voucher.note ?? null,
      },
      'code'
    );
  }
  return result;
}

export function approvePaymentRequest(
  paymentId: string
): {
  ok: boolean;
  payment?: PaymentRequestRecord;
  subscription?: ServerClientSubscription;
  voucherCode?: string;
  error?: string;
} {
  const store = ensureStoreLoaded();
  const idx = store.payments.findIndex((p) => p.id === paymentId);
  if (idx === -1) {
    return { ok: false, error: 'Payment request not found.' };
  }

  const existing = store.payments[idx];
  if (existing.status === 'approved') {
    const sub = getOrEvaluateClientSubscription(existing.clientId, existing.deviceFingerprint);
    return {
      ok: true,
      payment: existing,
      subscription: sub,
      voucherCode: existing.issuedVoucherCode ?? undefined,
    };
  }

  const subscription = activateProForClient(existing.clientId, existing.deviceFingerprint);
  const createdVoucherRes = createAdminVoucher(`Approved TID ${existing.tid}`);
  const voucher = createdVoucherRes.voucher!;
  voucher.status = 'redeemed';
  voucher.redeemedAt = Date.now();
  voucher.redeemedByClientId = existing.clientId;
  voucher.redeemedByDeviceFingerprint = existing.deviceFingerprint || null;
  voucher.lockedDeviceId = buildCombinedDeviceLockId(
    existing.deviceFingerprint || existing.clientId,
    existing.clientId
  );

  const updated: PaymentRequestRecord = {
    ...existing,
    status: 'approved',
    reviewedAt: Date.now(),
    issuedVoucherCode: voucher.code,
  };
  store.payments[idx] = updated;
  persistStore();

  void syncRecordToSupabase(
    'jatt_payments',
    {
      id: updated.id,
      status: updated.status,
      reviewed_at: updated.reviewedAt,
      issued_voucher_code: updated.issuedVoucherCode,
    },
    'id'
  );

  return {
    ok: true,
    payment: updated,
    subscription,
    voucherCode: voucher.code,
  };
}

export function rejectPaymentRequest(
  paymentId: string,
  adminNote?: string
): { ok: boolean; payment?: PaymentRequestRecord; error?: string } {
  const store = ensureStoreLoaded();
  const idx = store.payments.findIndex((p) => p.id === paymentId);
  if (idx === -1) {
    return { ok: false, error: 'Payment request not found.' };
  }

  const updated: PaymentRequestRecord = {
    ...store.payments[idx],
    status: 'rejected',
    adminNote: adminNote ? sanitizeUserText(adminNote).trim().slice(0, 160) : 'TID could not be verified.',
    reviewedAt: Date.now(),
  };
  store.payments[idx] = updated;
  persistStore();

  void syncRecordToSupabase(
    'jatt_payments',
    {
      id: updated.id,
      status: updated.status,
      admin_note: updated.adminNote,
      reviewed_at: updated.reviewedAt,
    },
    'id'
  );

  return { ok: true, payment: updated };
}

export interface RedeemVoucherResult {
  ok: boolean;
  subscription?: ServerClientSubscription;
  proActivationToken?: string;
  alreadyUsed?: boolean;
  expired?: boolean;
  alreadyLockedSameDevice?: boolean;
  lockedToOtherDevice?: boolean;
  error?: string;
}

export function redeemVoucherCode(
  codeRaw: string,
  clientIdRaw: string,
  deviceFingerprintRaw?: string,
  clientBoundDeviceIdRaw?: string
): RedeemVoucherResult {
  const code = normalizeVoucherCode(codeRaw);
  const { clientId, deviceFingerprint } = resolveCanonicalKey(
    clientIdRaw,
    deviceFingerprintRaw
  );
  if (!code || code.length < 4) {
    return { ok: false, error: 'Please enter a valid activation voucher code.' };
  }
  if (!clientId || clientId === 'anonymous') {
    return { ok: false, error: 'Missing persistent device session identifier.' };
  }

  const timeLockedCheck = verifyTimeLockedProCode(code, Date.now());
  if (timeLockedCheck.isTimeLockedFormat && !timeLockedCheck.valid) {
    return {
      ok: false,
      expired: Boolean(timeLockedCheck.expired),
      error: timeLockedCheck.error || CODE_EXPIRED_MESSAGE,
    };
  }

  const cleanDeviceFp = sanitizeDeviceFingerprint(deviceFingerprintRaw || '') || deviceFingerprint;
  const serverCombinedLockId = buildCombinedDeviceLockId(cleanDeviceFp, clientId);
  const clientProvidedLock =
    typeof clientBoundDeviceIdRaw === 'string' && /^lock_[a-fA-F0-9]{16,64}$/.test(clientBoundDeviceIdRaw.trim())
      ? clientBoundDeviceIdRaw.trim()
      : serverCombinedLockId;

  const store = ensureStoreLoaded();
  let voucher = store.vouchers.find((v) => v.code === code);
  if (!voucher) {
    if (timeLockedCheck.isTimeLockedFormat && timeLockedCheck.valid) {
      voucher = {
        code,
        durationDays: PRO_DURATION_DAYS,
        amountPkr: PRO_PRICE_PKR,
        createdAt: timeLockedCheck.issuedAtMs || Date.now(),
        redeemedAt: null,
        redeemedByClientId: null,
        redeemedByDeviceFingerprint: null,
        lockedDeviceId: null,
        status: 'active',
        note: 'Signed 15-minute time-locked 30-Day Pro code',
      };
      store.vouchers.unshift(voucher);
    } else {
      return { ok: false, error: 'Invalid activation voucher code.' };
    }
  }

  if (voucher.status === 'redeemed') {
    const boundLockId =
      voucher.lockedDeviceId ||
      buildCombinedDeviceLockId(
        voucher.redeemedByDeviceFingerprint || voucher.redeemedByClientId || '',
        voucher.redeemedByClientId || ''
      );

    const sameCombinedLock =
      boundLockId === serverCombinedLockId || boundLockId === clientProvidedLock;
    const sameExactClientAndDevice =
      Boolean(voucher.redeemedByClientId && voucher.redeemedByClientId === clientId) &&
      Boolean(voucher.redeemedByDeviceFingerprint && voucher.redeemedByDeviceFingerprint === cleanDeviceFp);

    if (!sameCombinedLock && !sameExactClientAndDevice) {
      return {
        ok: false,
        alreadyUsed: true,
        lockedToOtherDevice: true,
        error: CODE_LOCKED_OTHER_DEVICE_MESSAGE,
      };
    }

    // Strict single-use validation: once a voucher code is redeemed, mark permanently USED
    // so even re-entering the same USED code is rejected cleanly (original device already keeps Pro active).
    return {
      ok: false,
      alreadyUsed: true,
      alreadyLockedSameDevice: true,
      error: CODE_ALREADY_USED_MESSAGE,
    };
  }

  voucher.status = 'redeemed';
  voucher.redeemedAt = Date.now();
  voucher.redeemedByClientId = clientId;
  voucher.redeemedByDeviceFingerprint = cleanDeviceFp;
  voucher.lockedDeviceId = serverCombinedLockId;
  const activatedSub = activateProForClient(clientId, cleanDeviceFp);
  const proActivationToken = issueProActivationToken({
    clientId,
    deviceFingerprint: cleanDeviceFp,
    lockedDeviceId: serverCombinedLockId,
    code: voucher.code,
    startDate: activatedSub.subscriptionStartDate ?? Date.now(),
    expiryDate: activatedSub.subscriptionExpiryDate ?? Date.now() + THIRTY_DAYS_MS,
  });
  const canonical = resolveCanonicalKey(clientId, cleanDeviceFp).canonicalKey;
  const subscriptionWithToken: ServerClientSubscription = {
    ...activatedSub,
    proActivationToken,
  };
  store.subscriptions[canonical] = subscriptionWithToken;
  persistStore();

  void syncRecordToSupabase(
    'jatt_vouchers',
    {
      code: voucher.code,
      status: voucher.status,
      redeemed_at: voucher.redeemedAt,
      redeemed_by_client_id: voucher.redeemedByClientId,
      redeemed_by_device_fingerprint: voucher.redeemedByDeviceFingerprint,
      locked_device_id: voucher.lockedDeviceId,
    },
    'code'
  );

  return { ok: true, subscription: subscriptionWithToken, proActivationToken };
}

export async function redeemVoucherCodeWithSupabaseCheck(
  codeRaw: string,
  clientIdRaw: string,
  deviceFingerprintRaw?: string,
  clientBoundDeviceIdRaw?: string
): Promise<RedeemVoucherResult> {
  const code = normalizeVoucherCode(codeRaw);
  const store = ensureStoreLoaded();

  // Check Supabase first if configured so cross-device reuse is blocked even across server restarts
  if (code.length >= 4) {
    const remoteVoucher = await fetchVoucherFromSupabase(code);
    if (remoteVoucher) {
      const idx = store.vouchers.findIndex((v) => v.code === code);
      if (idx === -1) {
        store.vouchers.unshift(remoteVoucher);
        persistStore();
      } else if (remoteVoucher.status === 'redeemed' && store.vouchers[idx].status !== 'redeemed') {
        store.vouchers[idx] = remoteVoucher;
        persistStore();
      }
    }
  }

  const res = redeemVoucherCode(
    codeRaw,
    clientIdRaw,
    deviceFingerprintRaw,
    clientBoundDeviceIdRaw
  );
  if (res.ok) {
    const updatedVoucher = store.vouchers.find((v) => v.code === code);
    if (updatedVoucher) {
      await syncRecordToSupabase(
        'jatt_vouchers',
        {
          code: updatedVoucher.code,
          duration_days: updatedVoucher.durationDays,
          amount_pkr: updatedVoucher.amountPkr,
          status: updatedVoucher.status,
          created_at: updatedVoucher.createdAt,
          redeemed_at: updatedVoucher.redeemedAt,
          redeemed_by_client_id: updatedVoucher.redeemedByClientId,
          redeemed_by_device_fingerprint: updatedVoucher.redeemedByDeviceFingerprint,
          locked_device_id: updatedVoucher.lockedDeviceId,
        },
        'code'
      );
    }
  }
  return res;
}

function cleanApiKeyValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 512);
}

export function getAdminEngineKeys(): {
  keys: StoredEngineKeys;
  customBackendUrl: string;
} {
  const store = ensureStoreLoaded();
  return {
    keys: {
      geminiKey:
        store.adminEngineKeys?.geminiKey ||
        process.env.GEMINI_API_KEY ||
        process.env.VITE_GEMINI_API_KEY ||
        '',
      hfToken:
        store.adminEngineKeys?.hfToken ||
        process.env.HF_TOKEN ||
        process.env.VITE_HF_TOKEN ||
        '',
      siliconFlowKey:
        store.adminEngineKeys?.siliconFlowKey ||
        process.env.SILICONFLOW_API_KEY ||
        process.env.VITE_SILICONFLOW_KEY ||
        '',
      pollinationsKey:
        store.adminEngineKeys?.pollinationsKey ||
        process.env.POLLINATIONS_API_KEY ||
        process.env.VITE_POLLINATIONS_KEY ||
        process.env.VITE_POLLINATIONS_API_KEY ||
        '',
      digenKey:
        store.adminEngineKeys?.digenKey ||
        process.env.DIGEN_API_KEY ||
        process.env.VITE_DIGEN_API_KEY ||
        '',
      agnesKey:
        store.adminEngineKeys?.agnesKey ||
        process.env.AGNES_API_KEY ||
        process.env.VITE_AGNES_API_KEY ||
        '',
      falKey:
        store.adminEngineKeys?.falKey ||
        process.env.FAL_KEY ||
        process.env.VITE_FAL_KEY ||
        '',
      replicateToken:
        store.adminEngineKeys?.replicateToken ||
        process.env.REPLICATE_API_TOKEN ||
        process.env.VITE_REPLICATE_API_TOKEN ||
        '',
      togetherKey:
        store.adminEngineKeys?.togetherKey ||
        process.env.TOGETHER_API_KEY ||
        process.env.VITE_TOGETHER_API_KEY ||
        '',
      groqKey:
        store.adminEngineKeys?.groqKey ||
        process.env.XAI_API_KEY ||
        process.env.VITE_XAI_API_KEY ||
        process.env.GROQ_API_KEY ||
        process.env.VITE_GROQ_API_KEY ||
        '',
      openRouterKey:
        store.adminEngineKeys?.openRouterKey ||
        process.env.OPENROUTER_API_KEY ||
        process.env.VITE_OPENROUTER_API_KEY ||
        '',
    },
    customBackendUrl: store.customBackendUrl || '',
  };
}

export function saveAdminEngineKeys(
  nextKeys: Partial<StoredEngineKeys>,
  customBackendUrl?: string
): { keys: StoredEngineKeys; customBackendUrl: string } {
  const store = ensureStoreLoaded();
  store.adminEngineKeys = {
    geminiKey: cleanApiKeyValue(nextKeys.geminiKey),
    hfToken: cleanApiKeyValue(nextKeys.hfToken),
    siliconFlowKey: cleanApiKeyValue(nextKeys.siliconFlowKey),
    pollinationsKey: cleanApiKeyValue(nextKeys.pollinationsKey),
    digenKey: cleanApiKeyValue(nextKeys.digenKey),
    agnesKey: cleanApiKeyValue(nextKeys.agnesKey),
    falKey: cleanApiKeyValue(nextKeys.falKey),
    replicateToken: cleanApiKeyValue(nextKeys.replicateToken),
    togetherKey: cleanApiKeyValue(nextKeys.togetherKey),
    groqKey: cleanApiKeyValue(nextKeys.groqKey),
    openRouterKey: cleanApiKeyValue(nextKeys.openRouterKey),
  };
  if (typeof customBackendUrl === 'string') {
    store.customBackendUrl = cleanApiKeyValue(customBackendUrl).slice(0, 512);
  }
  persistStore();
  return {
    keys: store.adminEngineKeys,
    customBackendUrl: store.customBackendUrl || '',
  };
}

export function resolveServerApiKey(
  requestKey: string | undefined,
  keyName: keyof StoredEngineKeys,
  ...envKeys: string[]
): string {
  const fromReq = (requestKey || '').trim();
  if (fromReq) return fromReq;

  const store = ensureStoreLoaded();
  const fromAdmin = (store.adminEngineKeys?.[keyName] || '').trim();
  if (fromAdmin) return fromAdmin;

  for (const envName of envKeys) {
    const val = (process.env[envName] || '').trim();
    if (val) return val;
  }
  return '';
}

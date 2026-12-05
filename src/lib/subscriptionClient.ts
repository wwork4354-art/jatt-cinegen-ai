import {
  DAILY_FREE_CREDITS,
  ONE_DAY_MS,
  PRO_UNLIMITED_CREDITS,
  THIRTY_DAYS_MS,
  type PaymentMethod,
  type PaymentRequestStatus,
  type SubscriptionPlanStatus,
  type UserSubscriptionState,
} from '../../shared/subscriptionTypes';
import { getSyncDeviceFingerprint } from './deviceFingerprint';

const SUBSCRIPTION_STORAGE_KEY = 'jatt_cinegen_subscription_v1';
const CLIENT_ID_STORAGE_KEY = 'jatt_cinegen_client_id_v1';
export const ADMIN_UNLOCKED_STORAGE_KEY = 'isAdminUnlocked';
const ADMIN_TOKEN_STORAGE_KEY = 'jatt_cinegen_admin_token_v1';

export function readAdminUnlockedFlag(): boolean {
  try {
    return localStorage.getItem(ADMIN_UNLOCKED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeAdminUnlockedFlag(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.setItem(ADMIN_UNLOCKED_STORAGE_KEY, 'true');
    } else {
      localStorage.removeItem(ADMIN_UNLOCKED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function readStoredAdminToken(): string | null {
  try {
    const tok = localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY);
    return tok && tok.length >= 32 ? tok : null;
  } catch {
    return null;
  }
}

export function writeStoredAdminToken(token: string | null): void {
  try {
    if (token && token.length >= 32) {
      localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export interface LatestPaymentSummary {
  id: string;
  status: PaymentRequestStatus;
  tid: string;
  paymentMethod: PaymentMethod;
  amountPkr: number;
  createdAt: number;
  reviewedAt: number | null;
  adminNote: string | null;
}

export interface ServerSubscriptionPayload {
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
  isAdminVip?: boolean;
  proActivationToken?: string | null;
}

export function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) {
      return existing;
    }
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `jatt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `jatt_session_${Date.now()}`;
  }
}

export function createDefaultSubscription(
  clientId: string,
  deviceFingerprint = getSyncDeviceFingerprint(),
  now = Date.now()
): UserSubscriptionState {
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
    pendingRequestId: null,
    lastExpiredPopupShownForExpiry: null,
  };
}

export function evaluateExpiryOnState(
  state: UserSubscriptionState,
  now = Date.now()
): { nextState: UserSubscriptionState; justExpired: boolean } {
  if (state.isAdminVip === true || readAdminUnlockedFlag()) {
    return {
      nextState: {
        ...state,
        isAdminVip: true,
        planStatus: 'pro',
        credits: PRO_UNLIMITED_CREDITS,
      },
      justExpired: false,
    };
  }

  const hasExpiry =
    typeof state.subscriptionExpiryDate === 'number' &&
    Number.isFinite(state.subscriptionExpiryDate) &&
    state.subscriptionExpiryDate > 0;

  // 1. Exact 30-day Pro expiry -> automatically reverts back to Free Daily Limit (2/day, 5s only)
  if (hasExpiry && now > (state.subscriptionExpiryDate as number)) {
    const wasActivePro = state.planStatus === 'pro';
    const needsPopup =
      state.lastExpiredPopupShownForExpiry !== state.subscriptionExpiryDate;

    if (wasActivePro) {
      return {
        nextState: {
          ...state,
          planStatus: 'expired',
          dailyFreeTotal: DAILY_FREE_CREDITS,
          credits: DAILY_FREE_CREDITS,
          quotaWindowStart: now,
          nextResetAt: now + ONE_DAY_MS,
        },
        justExpired: needsPopup,
      };
    }

    if (state.planStatus !== 'expired') {
      return {
        nextState: {
          ...state,
          planStatus: 'expired',
        },
        justExpired: needsPopup,
      };
    }
  }

  // Active Pro stays unlimited
  if (
    state.planStatus === 'pro' &&
    hasExpiry &&
    now <= (state.subscriptionExpiryDate as number)
  ) {
    return { nextState: state, justExpired: false };
  }

  // 2. Daily 24-hour quota refresh for Free / Expired users (strictly max 2/day, NO rollover)
  if (now >= state.quotaWindowStart + ONE_DAY_MS) {
    const elapsedWindows = Math.floor((now - state.quotaWindowStart) / ONE_DAY_MS);
    const alignedWindowStart = state.quotaWindowStart + elapsedWindows * ONE_DAY_MS;
    return {
      nextState: {
        ...state,
        dailyFreeTotal: DAILY_FREE_CREDITS,
        credits: DAILY_FREE_CREDITS,
        quotaWindowStart: alignedWindowStart,
        nextResetAt: alignedWindowStart + ONE_DAY_MS,
      },
      justExpired: false,
    };
  }

  if (state.dailyFreeTotal !== DAILY_FREE_CREDITS || state.credits > DAILY_FREE_CREDITS) {
    return {
      nextState: {
        ...state,
        dailyFreeTotal: DAILY_FREE_CREDITS,
        credits: Math.min(DAILY_FREE_CREDITS, Math.max(0, state.credits)),
      },
      justExpired: false,
    };
  }

  return { nextState: state, justExpired: false };
}

export function loadLocalSubscription(): UserSubscriptionState {
  const clientId = getOrCreateClientId();
  const deviceFp = getSyncDeviceFingerprint();
  const now = Date.now();
  try {
    const raw = localStorage.getItem(SUBSCRIPTION_STORAGE_KEY);
    if (!raw) {
      const def = createDefaultSubscription(clientId, deviceFp, now);
      saveLocalSubscription(def);
      return def;
    }
    const parsed = JSON.parse(raw) as Partial<UserSubscriptionState>;
    const validStatus: SubscriptionPlanStatus =
      parsed.planStatus === 'pro' || parsed.planStatus === 'expired'
        ? parsed.planStatus
        : 'trial';

    const firstSeenAt =
      typeof parsed.firstSeenAt === 'number' && Number.isFinite(parsed.firstSeenAt)
        ? parsed.firstSeenAt
        : now;
    const quotaWindowStart =
      typeof parsed.quotaWindowStart === 'number' && Number.isFinite(parsed.quotaWindowStart)
        ? parsed.quotaWindowStart
        : firstSeenAt;
    const dailyFreeTotal = DAILY_FREE_CREDITS;

    const credits =
      validStatus === 'pro'
        ? typeof parsed.credits === 'number' && Number.isFinite(parsed.credits)
          ? Math.max(0, Math.min(PRO_UNLIMITED_CREDITS, Math.floor(parsed.credits)))
          : PRO_UNLIMITED_CREDITS
        : typeof parsed.credits === 'number' && Number.isFinite(parsed.credits)
        ? Math.max(0, Math.min(DAILY_FREE_CREDITS, Math.floor(parsed.credits)))
        : DAILY_FREE_CREDITS;

    const start =
      typeof parsed.subscriptionStartDate === 'number' &&
      Number.isFinite(parsed.subscriptionStartDate)
        ? parsed.subscriptionStartDate
        : null;
    const expiry =
      typeof parsed.subscriptionExpiryDate === 'number' &&
      Number.isFinite(parsed.subscriptionExpiryDate)
        ? parsed.subscriptionExpiryDate
        : null;

    const hydrated: UserSubscriptionState = {
      clientId,
      deviceFingerprint:
        typeof parsed.deviceFingerprint === 'string' && parsed.deviceFingerprint.length >= 12
          ? parsed.deviceFingerprint
          : deviceFp,
      planStatus: validStatus,
      credits,
      dailyFreeTotal,
      firstSeenAt,
      quotaWindowStart,
      nextResetAt:
        typeof parsed.nextResetAt === 'number' && Number.isFinite(parsed.nextResetAt)
          ? parsed.nextResetAt
          : quotaWindowStart + ONE_DAY_MS,
      subscriptionStartDate: start,
      subscriptionExpiryDate: expiry,
      pendingRequestId:
        typeof parsed.pendingRequestId === 'string' ? parsed.pendingRequestId : null,
      lastExpiredPopupShownForExpiry:
        typeof parsed.lastExpiredPopupShownForExpiry === 'number'
          ? parsed.lastExpiredPopupShownForExpiry
          : null,
      isAdminVip: Boolean(parsed.isAdminVip) || readAdminUnlockedFlag(),
      proActivationToken:
        typeof parsed.proActivationToken === 'string' ? parsed.proActivationToken : null,
    };

    const { nextState } = evaluateExpiryOnState(hydrated, now);
    return nextState;
  } catch {
    const def = createDefaultSubscription(clientId, deviceFp, now);
    if (readAdminUnlockedFlag()) {
      return { ...def, isAdminVip: true, planStatus: 'pro', credits: PRO_UNLIMITED_CREDITS };
    }
    return def;
  }
}

export function saveLocalSubscription(state: UserSubscriptionState): void {
  try {
    localStorage.setItem(SUBSCRIPTION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function isProCurrentlyActive(
  state: UserSubscriptionState,
  now = Date.now()
): boolean {
  if (state.isAdminVip === true || readAdminUnlockedFlag()) {
    return true;
  }
  return (
    state.planStatus === 'pro' &&
    typeof state.subscriptionExpiryDate === 'number' &&
    state.subscriptionExpiryDate > now &&
    state.credits > 0
  );
}

export function getProRemainingStats(
  state: UserSubscriptionState,
  now = Date.now()
): { daysLeft: number; hoursLeft: number; label: string } {
  if (!isProCurrentlyActive(state, now) || !state.subscriptionExpiryDate) {
    return { daysLeft: 0, hoursLeft: 0, label: '' };
  }
  const diffMs = Math.max(0, state.subscriptionExpiryDate - now);
  const daysLeft = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  const hoursLeft = Math.ceil(diffMs / (60 * 60 * 1000));

  if (diffMs < 24 * 60 * 60 * 1000) {
    return {
      daysLeft: 0,
      hoursLeft,
      label: `Pro Active: ${Math.max(1, hoursLeft)}h left`,
    };
  }
  return {
    daysLeft,
    hoursLeft,
    label: `Pro Active: ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`,
  };
}

export function buildActivatedProState(
  current: UserSubscriptionState,
  startTimestamp = Date.now(),
  expiryTimestamp = startTimestamp + THIRTY_DAYS_MS,
  proActivationToken?: string | null
): UserSubscriptionState {
  return {
    ...current,
    planStatus: 'pro',
    credits: PRO_UNLIMITED_CREDITS,
    subscriptionStartDate: startTimestamp,
    subscriptionExpiryDate: expiryTimestamp,
    pendingRequestId: null,
    proActivationToken:
      proActivationToken !== undefined ? proActivationToken : current.proActivationToken ?? null,
  };
}

export function mergeServerSubscriptionState(
  current: UserSubscriptionState,
  rs: ServerSubscriptionPayload
): UserSubscriptionState {
  const now = Date.now();
  const resolvedAdminVip = Boolean(rs.isAdminVip) || readAdminUnlockedFlag();
  const hasStandaloneLocalPro =
    typeof current.proActivationToken === 'string' &&
    current.proActivationToken.startsWith('STANDALONE_LOCAL_') &&
    current.planStatus === 'pro' &&
    typeof current.subscriptionExpiryDate === 'number' &&
    current.subscriptionExpiryDate > now;

  const isPro =
    resolvedAdminVip ||
    (rs.planStatus === 'pro' &&
      typeof rs.subscriptionExpiryDate === 'number' &&
      rs.subscriptionExpiryDate > now);

  if (hasStandaloneLocalPro && !isPro && rs.planStatus === 'trial') {
    return {
      ...current,
      deviceFingerprint: rs.deviceFingerprint || current.deviceFingerprint,
      isAdminVip: resolvedAdminVip,
    };
  }

  return {
    ...current,
    deviceFingerprint: rs.deviceFingerprint || current.deviceFingerprint,
    planStatus: resolvedAdminVip ? 'pro' : rs.planStatus,
    credits: resolvedAdminVip
      ? PRO_UNLIMITED_CREDITS
      : isPro
      ? rs.credits
      : Math.min(DAILY_FREE_CREDITS, Math.max(0, rs.credits)),
    dailyFreeTotal: DAILY_FREE_CREDITS,
    firstSeenAt: rs.firstSeenAt,
    quotaWindowStart: rs.quotaWindowStart,
    nextResetAt: rs.nextResetAt,
    subscriptionStartDate: rs.subscriptionStartDate,
    subscriptionExpiryDate: rs.subscriptionExpiryDate,
    isAdminVip: resolvedAdminVip,
    proActivationToken:
      rs.proActivationToken ?? current.proActivationToken ?? null,
  };
}

export function readStoredProToken(): string | null {
  try {
    const raw = localStorage.getItem(SUBSCRIPTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserSubscriptionState>;
    return typeof parsed.proActivationToken === 'string' && parsed.proActivationToken.length > 20
      ? parsed.proActivationToken
      : null;
  } catch {
    return null;
  }
}

export async function fetchServerSubscriptionStatus(
  clientId: string,
  deviceFingerprint: string,
  proToken?: string | null
): Promise<{
  subscription: ServerSubscriptionPayload | null;
  latestPayment: LatestPaymentSummary | null;
}> {
  const resolvedTok = proToken ?? readStoredProToken();
  const headers: Record<string, string> = {};
  if (resolvedTok) {
    headers['x-pro-token'] = resolvedTok;
  }
  const res = await fetch(
    `/api/subscription/status?clientId=${encodeURIComponent(
      clientId
    )}&deviceFingerprint=${encodeURIComponent(deviceFingerprint)}`,
    { headers }
  );
  if (!res.ok) {
    throw new Error('Could not check subscription status.');
  }
  return (await res.json()) as {
    subscription: ServerSubscriptionPayload | null;
    latestPayment: LatestPaymentSummary | null;
  };
}

export async function consumeServerGenerationQuota(input: {
  clientId: string;
  deviceFingerprint: string;
  duration: '5s' | '10m';
  kind: 'video' | 'image';
  proToken?: string | null;
}): Promise<{
  allowed: boolean;
  reason?: 'pro-duration' | 'daily-limit-reached';
  error?: string;
  subscription?: ServerSubscriptionPayload;
}> {
  const resolvedTok = input.proToken ?? readStoredProToken();
  const res = await fetch('/api/subscription/consume', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(resolvedTok ? { 'x-pro-token': resolvedTok } : {}),
    },
    body: JSON.stringify({
      ...input,
      ...(resolvedTok ? { proToken: resolvedTok } : {}),
    }),
  });
  const contentType = res.headers.get('content-type') || '';
  if (res.status === 404 || res.status === 405 || !contentType.includes('application/json')) {
    throw new Error('Standalone client quota fallback.');
  }
  const data = (await res.json()) as {
    allowed?: boolean;
    reason?: 'pro-duration' | 'daily-limit-reached';
    error?: string;
    subscription?: ServerSubscriptionPayload;
  };
  return {
    allowed: Boolean(res.ok && data.allowed),
    reason: data.reason,
    error: data.error,
    subscription: data.subscription,
  };
}

export async function notifyServerSubscriptionExpired(
  clientId: string,
  deviceFingerprint: string
): Promise<void> {
  try {
    await fetch('/api/subscription/expire', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, deviceFingerprint }),
    });
  } catch {
    // Non-blocking
  }
}

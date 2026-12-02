export const PRO_PRICE_PKR = 300;
export const PRO_DURATION_DAYS = 30;
export const ONE_DAY_MS = 24 * 60 * 60 * 1000;
export const THIRTY_DAYS_MS = PRO_DURATION_DAYS * ONE_DAY_MS;
export const PRO_UNLIMITED_CREDITS = 9999;

// Day 1 vs Daily Free Quota (5-second videos only)
export const DAY_1_FREE_CREDITS = 10;
export const DAILY_FREE_CREDITS = 2;
export const FREE_TRIAL_CREDITS = DAY_1_FREE_CREDITS;

export const JAZZCASH_EASYPAISA_NUMBER = '03214383976';

export const DAILY_LIMIT_REACHED_MESSAGE =
  'Aaj ki free 5-second videos khatam ho gayi hain! Kal phir 2 free videos milengi, ya unlimited 10s-15s videos ke liye Rs. 300 (JazzCash/EasyPaisa: 03214383976) par Pro plan active karein.';

export const PRO_DURATION_LOCKED_MESSAGE =
  '10s aur 15s videos sirf Pro plan (Rs. 300 / 30 Days) ke liye hain! Free users rozana 5-second videos bana sakte hain.';

export const CODE_LOCKED_OTHER_DEVICE_MESSAGE =
  'This code is already locked to another device. Please purchase your own Rs. 300 plan to get a new code.';

export type PaymentMethod = 'jazzcash' | 'easypaisa' | 'nayapay';
export type SubscriptionPlanStatus = 'trial' | 'pro' | 'expired';
export type PaymentRequestStatus = 'pending' | 'approved' | 'rejected';

export interface UserSubscriptionState {
  clientId: string;
  deviceFingerprint: string;
  planStatus: SubscriptionPlanStatus;
  credits: number;
  dailyFreeTotal: number;
  isDayOne: boolean;
  firstSeenAt: number;
  quotaWindowStart: number;
  nextResetAt: number;
  subscriptionStartDate: number | null;
  subscriptionExpiryDate: number | null;
  pendingRequestId: string | null;
  lastExpiredPopupShownForExpiry: number | null;
  isAdminVip?: boolean;
}

export interface PaymentRequestRecord {
  id: string;
  clientId: string;
  deviceFingerprint?: string;
  payerName: string;
  paymentMethod: PaymentMethod;
  senderPhone: string;
  tid: string;
  amountPkr: number;
  screenshotDataUrl: string | null;
  status: PaymentRequestStatus;
  adminNote?: string;
  createdAt: number;
  reviewedAt: number | null;
  issuedVoucherCode?: string | null;
}

export interface ActivationVoucherRecord {
  code: string;
  durationDays: number;
  amountPkr: number;
  createdAt: number;
  redeemedAt: number | null;
  redeemedByClientId: string | null;
  redeemedByDeviceFingerprint?: string | null;
  lockedDeviceId?: string | null;
  status: 'active' | 'redeemed';
  note?: string;
}

export function sanitizeDeviceFingerprint(raw: string): string {
  const clean = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  return clean.length >= 12 ? clean : '';
}

export function normalizeTidInput(raw: string): string {
  return (raw || '').replace(/\s+/g, '').replace(/[^0-9]/g, '').slice(0, 11);
}

export function isValidTid(tid: string): boolean {
  return /^\d{11}$/.test((tid || '').trim());
}

export function normalizePakMobile(raw: string): string {
  return (raw || '').replace(/[^\d+]/g, '').slice(0, 15);
}

export function isValidSenderPhone(raw: string): boolean {
  const digits = (raw || '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 13;
}

export function normalizeVoucherCode(raw: string): string {
  return (raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
}

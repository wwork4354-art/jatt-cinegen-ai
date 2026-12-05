import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Crown,
  ImagePlus,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { sanitizeUserText, validateMediaUploadFile } from '../../shared/securityShield';
import {
  CODE_EXPIRED_MESSAGE,
  DAILY_LIMIT_REACHED_MESSAGE,
  JAZZCASH_EASYPAISA_NUMBER,
  PRO_DURATION_DAYS,
  PRO_DURATION_LOCKED_MESSAGE,
  PRO_PRICE_PKR,
  THIRTY_DAYS_MS,
  isValidSenderPhone,
  isValidTid,
  normalizePakMobile,
  normalizeTidInput,
  normalizeVoucherCode,
  type PaymentMethod,
  type UserSubscriptionState,
} from '../../shared/subscriptionTypes';
import {
  isPromoCodeUsedLocally,
  markPromoCodeUsedLocally,
  tryRedeemLocalCustomVoucher,
  verifyMasterAdminCodeSync,
  verifyTimeLockedProCode,
} from '../../shared/timeLockedPromo';
import { compressImageDataUrl } from '../lib/payloadCompressor';
import {
  getCombinedDeviceId,
  getPersistentDeviceFingerprint,
} from '../lib/deviceFingerprint';
import {
  getOrCreateClientId,
  getProRemainingStats,
  isProCurrentlyActive,
  type LatestPaymentSummary,
  type ServerSubscriptionPayload,
} from '../lib/subscriptionClient';

export type PaymentModalReason =
  | 'buy'
  | 'trial-ended'
  | 'daily-limit-reached'
  | 'pro-duration'
  | 'expired'
  | 'manage';

interface ProPaymentModalProps {
  isOpen: boolean;
  reason: PaymentModalReason;
  subscription: UserSubscriptionState;
  latestPayment: LatestPaymentSummary | null;
  onClose: () => void;
  onPaymentSubmitted: (payment: LatestPaymentSummary) => void;
  onProActivated: (
    startDate: number,
    expiryDate: number,
    proActivationToken?: string | null
  ) => void;
  onRefreshStatus: () => Promise<void>;
  onOpenAdminLogin?: () => void;
  onAdminUnlocked?: (
    adminToken?: string,
    subscription?: ServerSubscriptionPayload
  ) => void;
}

export function ProPaymentModal({
  isOpen,
  reason,
  subscription,
  latestPayment,
  onClose,
  onPaymentSubmitted,
  onProActivated,
  onRefreshStatus,
  onOpenAdminLogin,
  onAdminUnlocked,
}: ProPaymentModalProps) {
  const [copiedNumber, setCopiedNumber] = useState(false);

  const [payerName, setPayerName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('easypaisa');
  const [senderPhone, setSenderPhone] = useState('');
  const [tid, setTid] = useState('');
  const [screenshotPreview, setScreenshotPreview] = useState<string | null>(null);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);

  const [voucherCode, setVoucherCode] = useState('');
  const [isRedeemingCode, setIsRedeemingCode] = useState(false);
  const [isSubmittingTid, setIsSubmittingTid] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const screenshotInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setScreenshotError(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isPro = isProCurrentlyActive(subscription);
  const proStats = getProRemainingStats(subscription);

  const handleCopyAccount = async () => {
    try {
      await navigator.clipboard.writeText(JAZZCASH_EASYPAISA_NUMBER);
      setCopiedNumber(true);
      window.setTimeout(() => setCopiedNumber(false), 2000);
    } catch {
      setErrorMsg(`Please copy manually: ${JAZZCASH_EASYPAISA_NUMBER}`);
    }
  };

  const handleScreenshotSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScreenshotError(null);

    const validation = validateMediaUploadFile(file, 'image');
    if (!validation.valid) {
      setScreenshotError(validation.reason || 'Unsupported image file.');
      return;
    }

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read screenshot.'));
        reader.readAsDataURL(file);
      });
      const compressed = await compressImageDataUrl(dataUrl, 900, 0.8);
      setScreenshotPreview(compressed);
    } catch {
      setScreenshotError('Could not process screenshot image. Try PNG or JPG.');
    }
  };

  const handleSubmitPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingTid || isRedeemingCode) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanName = sanitizeUserText(payerName).trim();
    const cleanPhone = normalizePakMobile(senderPhone);
    const cleanTid = normalizeTidInput(tid);

    if (cleanName.length < 2) {
      setErrorMsg('Please enter your Name or Email.');
      return;
    }
    if (!isValidSenderPhone(cleanPhone)) {
      setErrorMsg('Please enter a valid Sender Mobile Number (e.g., 03001234567).');
      return;
    }
    if (!isValidTid(cleanTid)) {
      setErrorMsg('Please enter the exact 11-digit Transaction ID (TID) from NayaPay, EasyPaisa, or JazzCash.');
      return;
    }

    setIsSubmittingTid(true);
    try {
      const res = await fetch('/api/payments/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: subscription.clientId,
          deviceFingerprint: subscription.deviceFingerprint,
          payerName: cleanName,
          paymentMethod,
          senderPhone: cleanPhone,
          tid: cleanTid,
          screenshotDataUrl: screenshotPreview,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        payment?: {
          id: string;
          status: 'pending' | 'approved' | 'rejected';
          tid: string;
          paymentMethod: PaymentMethod;
          amountPkr: number;
          createdAt: number;
        };
      };

      if (!res.ok || !data.ok || !data.payment) {
        setErrorMsg(data.error || 'Could not submit payment verification.');
        return;
      }

      onPaymentSubmitted({
        ...data.payment,
        reviewedAt: null,
        adminNote: null,
      });
      setTid('');
      setScreenshotPreview(null);
      setSuccessMsg(
        'Payment TID submitted! Admin is verifying your Rs. 300 transfer. Click "Refresh Approval Status" or enter your 30-day activation code above once received.'
      );
    } catch {
      setErrorMsg('Network error submitting payment. Please try again.');
    } finally {
      setIsSubmittingTid(false);
    }
  };

  const handleRedeemVoucher = async (e: FormEvent) => {
    e.preventDefault();
    if (isRedeemingCode || isSubmittingTid) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const rawTrimmed = voucherCode.trim();
    if (rawTrimmed.length < 4) {
      setErrorMsg('Please enter your activation code or Master Admin Code.');
      return;
    }

    setIsRedeemingCode(true);
    try {
      const localClientId = subscription.clientId || getOrCreateClientId();
      const deviceFp = await getPersistentDeviceFingerprint();

      // 1. Check Master Admin Code directly (preserves @ and #; supports standalone Vercel & backend)
      if (verifyMasterAdminCodeSync(rawTrimmed)) {
        let receivedToken: string | undefined;
        let receivedSub: ServerSubscriptionPayload | undefined;
        try {
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), 3000);
          const adminRes = await fetch('/api/admin/verify-vault-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              password: rawTrimmed,
              pin: rawTrimmed,
              clientId: localClientId,
              deviceFingerprint: deviceFp,
            }),
          });
          window.clearTimeout(timer);
          if (adminRes.ok && (adminRes.headers.get('content-type') || '').includes('application/json')) {
            const payload = (await adminRes.json()) as {
              unlocked?: boolean;
              adminToken?: string;
              subscription?: ServerSubscriptionPayload;
            };
            if (payload.unlocked) {
              receivedToken = payload.adminToken;
              receivedSub = payload.subscription;
            }
          }
        } catch {
          // Standalone client-side mode proceeds cleanly
        }

        setVoucherCode('');
        onClose();
        onAdminUnlocked?.(receivedToken, receivedSub);
        return;
      }

      const cleanCode = normalizeVoucherCode(rawTrimmed);
      if (cleanCode.length < 4) {
        setErrorMsg('Please enter a valid 30-day activation code (e.g., JATT-... or ALI-30D).');
        return;
      }

      // 2. Cryptographically Signed 15-Minute Time-Locked Promo Code validation (standalone + server)
      const timeLocked = verifyTimeLockedProCode(cleanCode, Date.now());
      if (timeLocked.isTimeLockedFormat) {
        if (!timeLocked.valid) {
          setErrorMsg(timeLocked.error || CODE_EXPIRED_MESSAGE);
          return;
        }
        if (isPromoCodeUsedLocally(timeLocked.normalizedCode)) {
          setErrorMsg('Code Expired — this single-use code has already been redeemed on this device.');
          return;
        }
      }

      // 3. Best-effort backend single-use voucher check when server API is available
      const boundDeviceId = await getCombinedDeviceId(localClientId);
      let serverHandled = false;
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 3500);
        const res = await fetch('/api/vouchers/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            code: cleanCode,
            clientId: localClientId,
            deviceFingerprint: deviceFp,
            boundDeviceId,
          }),
        });
        window.clearTimeout(timer);

        const contentType = res.headers.get('content-type') || '';
        if (res.status !== 404 && contentType.includes('application/json')) {
          serverHandled = true;
          const data = (await res.json()) as {
            ok?: boolean;
            alreadyUsed?: boolean;
            expired?: boolean;
            proActivationToken?: string | null;
            error?: string;
            subscription?: {
              subscriptionStartDate: number;
              subscriptionExpiryDate: number;
              proActivationToken?: string | null;
            };
          };

          if (!res.ok || !data.ok || !data.subscription) {
            if (timeLocked.isTimeLockedFormat && (data.alreadyUsed || data.expired)) {
              markPromoCodeUsedLocally(timeLocked.normalizedCode);
            }
            setErrorMsg(data.error || 'Code Expired or already used.');
            return;
          }

          if (timeLocked.isTimeLockedFormat) {
            markPromoCodeUsedLocally(timeLocked.normalizedCode);
          } else {
            markPromoCodeUsedLocally(cleanCode);
          }

          const issuedToken =
            data.proActivationToken ?? data.subscription.proActivationToken ?? null;
          setVoucherCode('');
          setSuccessMsg(
            '1-Month Pro Access (30 Days) activated! Ads removed & unlimited 10-Minute 4K videos unlocked.'
          );
          onProActivated(
            data.subscription.subscriptionStartDate,
            data.subscription.subscriptionExpiryDate,
            issuedToken
          );
          return;
        }
      } catch {
        serverHandled = false;
      }

      // 4. Standalone client-side Vercel activation (no external database needed)
      if (!serverHandled && timeLocked.isTimeLockedFormat && timeLocked.valid) {
        markPromoCodeUsedLocally(timeLocked.normalizedCode);
        const start = Date.now();
        const expiry = start + THIRTY_DAYS_MS;
        setVoucherCode('');
        setSuccessMsg(
          '1-Month Pro Access (30 Days) activated! Ads removed & unlimited 10-Minute 4K videos unlocked.'
        );
        onProActivated(start, expiry, `STANDALONE_LOCAL_${timeLocked.normalizedCode}`);
        return;
      }

      if (!serverHandled) {
        const localCustom = tryRedeemLocalCustomVoucher(cleanCode);
        if (localCustom.found) {
          if (!localCustom.ok) {
            setErrorMsg(localCustom.error || CODE_EXPIRED_MESSAGE);
            return;
          }
          const start = Date.now();
          const expiry = start + THIRTY_DAYS_MS;
          setVoucherCode('');
          setSuccessMsg(
            '1-Month Pro Access (30 Days) activated! Ads removed & unlimited 10-Minute 4K videos unlocked.'
          );
          onProActivated(start, expiry, `STANDALONE_LOCAL_${cleanCode}`);
          return;
        }
      }

      setErrorMsg('Invalid code or Code Expired.');
    } catch {
      setErrorMsg('Could not verify code. Please check your code and try again.');
    } finally {
      setIsRedeemingCode(false);
    }
  };

  const handleManualRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setErrorMsg(null);
    try {
      await onRefreshStatus();
    } finally {
      setIsRefreshing(false);
    }
  };

  const formatMethodLabel = (method: PaymentMethod) =>
    method === 'easypaisa' ? 'EasyPaisa' : method === 'nayapay' ? 'NayaPay' : 'JazzCash';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Upgrade to Pro (Rs. 300/mo) via NayaPay, EasyPaisa, or JazzCash"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-2xl border border-amber-400/30 bg-[#0D1118] p-5 sm:p-6 shadow-2xl space-y-4"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-300">
              <Crown className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                {reason === 'expired'
                  ? 'Your 1-Month Plan Has Expired — Renew Pro (Rs. 300/mo)'
                  : reason === 'pro-duration'
                  ? 'Unlock 10-Minute (10m) Videos — Upgrade to Pro (Rs. 300/mo)'
                  : reason === 'daily-limit-reached'
                  ? 'Daily Free Quota Complete — Upgrade to Pro (Rs. 300/mo)'
                  : 'Upgrade to Pro (Rs. 300/mo)'}
              </h2>
              <p className="text-xs text-slate-400">
                Unlimited 5s &amp; 10-Minute (10m) Videos · AI Lip-Sync · HD / 4K · {PRO_DURATION_DAYS} Days · Free: 2 Videos (5s)/Day
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onOpenAdminLogin && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAdminLogin();
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-400/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-400/25 transition-colors whitespace-nowrap"
              >
                <KeyRound className="h-3 w-3 text-amber-300" />
                <span>Admin / Redeem Code</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close payment modal"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Context Banner */}
        {reason === 'expired' && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-3 text-xs text-rose-100"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold text-white">
                Your 30-Day Pro Access Has Expired — Renew Rs. 300 Plan
              </div>
              <div className="text-rose-200/90">
                Your 1-month Pro validity has ended and your device returned to the free daily limit (2 videos of 5s per day). Send Rs. 300 via NayaPay / EasyPaisa / JazzCash or enter a new 30-day activation code below to unlock unlimited 5s &amp; 10-Minute (10m) videos, Lip-Sync &amp; HD export again.
              </div>
            </div>
          </div>
        )}

        {reason === 'pro-duration' && !isPro && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-amber-400/45 bg-amber-400/15 px-3.5 py-3 text-xs text-amber-100"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold text-white">10-Minute (10m) Videos &amp; 4K Require Pro Plan</div>
              <div className="text-amber-100/90">{PRO_DURATION_LOCKED_MESSAGE}</div>
            </div>
          </div>
        )}

        {(reason === 'daily-limit-reached' || reason === 'trial-ended') && !isPro && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-amber-400/45 bg-amber-400/15 px-3.5 py-3 text-xs text-amber-100"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold text-white">Aaj Ka Free Quota Khatam Ho Gaya</div>
              <div className="text-amber-100/95 leading-relaxed">{DAILY_LIMIT_REACHED_MESSAGE}</div>
            </div>
          </div>
        )}

        {isPro && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-3 text-xs text-emerald-100">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <div className="font-bold text-white tabular-nums">{proStats.label}</div>
                {subscription.subscriptionExpiryDate && (
                  <div className="text-[11px] text-emerald-200/80 tabular-nums">
                    Expires on {new Date(subscription.subscriptionExpiryDate).toLocaleDateString()}
                  </div>
                )}
              </div>
            </div>
            <span className="font-mono text-[11px] font-semibold text-emerald-300 tabular-nums">
              All Pro Features Unlocked
            </span>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200"
          >
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            className="rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-3.5 py-2.5 text-xs font-medium text-emerald-200"
          >
            {successMsg}
          </div>
        )}

        {/* Section 1: NayaPay / EasyPaisa / JazzCash Payment Instructions */}
        <div className="rounded-xl border border-white/10 bg-[#07090E] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
            <div>
              <div className="text-xs font-medium text-slate-400">1-Month Unlimited Pro Package</div>
              <div className="text-sm font-bold text-white">
                Pro Access — <span className="text-amber-300 tabular-nums">Rs. {PRO_PRICE_PKR}</span> ({PRO_DURATION_DAYS} Days)
              </div>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-slate-400">Auto-Expiry</div>
              <div className="text-xs font-semibold text-cyan-300 tabular-nums">30 Days Timer</div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-400/30 bg-emerald-500/[0.08] px-3.5 py-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
                <Smartphone className="h-3.5 w-3.5" />
                <span>NayaPay / EasyPaisa / JazzCash Official Number</span>
              </div>
              <div className="font-mono text-lg font-bold tracking-wider text-white tabular-nums">
                {JAZZCASH_EASYPAISA_NUMBER}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyAccount}
              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-300 transition-colors shrink-0"
            >
              {copiedNumber ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Number Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Number</span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-1 text-xs leading-relaxed text-slate-300">
            <p className="font-medium text-amber-200">
              Is number ({JAZZCASH_EASYPAISA_NUMBER}) par NayaPay, EasyPaisa ya JazzCash se Rs. 300 send karein. Payment ke baad apna 30-day activation code darj karein ya neeche TID submit karein.
            </p>
            <p className="text-[11px] text-slate-400">
              Free users get 2 videos (5s) per day. Send Rs. 300/mo via NayaPay, EasyPaisa, or JazzCash to {JAZZCASH_EASYPAISA_NUMBER} to unlock unlimited 5s &amp; 10-Minute (10m) videos, AI Lip-Sync, and HD/4K exports for 30 days.
            </p>
          </div>
        </div>

        {/* Section 2: Always-Visible 30-Day Activation Code Input Box + Admin Master Access */}
        <form
          onSubmit={handleRedeemVoucher}
          className="rounded-xl border border-cyan-400/35 bg-cyan-500/[0.06] p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="voucher-code-input"
              className="flex items-center gap-2 text-xs font-bold text-cyan-200"
            >
              <KeyRound className="h-4 w-4 text-cyan-400 shrink-0" />
              <span>Admin / Redeem Code · Already Paid? Enter 1-Time Code</span>
            </label>
            {onOpenAdminLogin && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAdminLogin();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400/45 bg-amber-400/15 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-400/25 transition-colors"
              >
                <Crown className="h-3 w-3 text-amber-300" />
                <span>Admin Unlock</span>
              </button>
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="voucher-code-input"
              type="text"
              value={voucherCode}
              onChange={(e) => setVoucherCode(e.target.value.replace(/[\r\n]/g, '').slice(0, 48))}
              placeholder="Enter Pro code (JATT-...) or Master Admin Code"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="min-h-[42px] flex-1 rounded-xl border border-cyan-400/30 bg-[#07090E] px-3.5 py-2 text-sm font-mono tracking-wider text-white placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isRedeemingCode || isSubmittingTid || !voucherCode.trim()}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 transition-colors shrink-0 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isRedeemingCode ? 'Verifying...' : 'Unlock / Activate Code'}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            Supports Master Admin unlock &amp; 15-minute time-locked single-use 30-Day Pro codes (no ads once unlocked).
          </p>
        </form>

        {/* Pending / Latest Request Status */}
        {latestPayment && (
          <div
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-xs ${
              latestPayment.status === 'approved'
                ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                : latestPayment.status === 'rejected'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : 'border-cyan-400/35 bg-cyan-400/10 text-cyan-100'
            }`}
          >
            <div className="flex items-start gap-2">
              {latestPayment.status === 'approved' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
              ) : latestPayment.status === 'rejected' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              ) : (
                <Clock className="h-4 w-4 shrink-0 text-cyan-300 mt-0.5" />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {latestPayment.status === 'pending' &&
                    `Pending Verification · TID ${latestPayment.tid}`}
                  {latestPayment.status === 'approved' &&
                    `Approved · TID ${latestPayment.tid} (30 Days Pro)`}
                  {latestPayment.status === 'rejected' &&
                    `Rejected · TID ${latestPayment.tid}`}
                </div>
                <div className="text-[11px] opacity-85 tabular-nums">
                  {formatMethodLabel(latestPayment.paymentMethod)} · Rs. {latestPayment.amountPkr}
                  {latestPayment.adminNote ? ` · ${latestPayment.adminNote}` : ''}
                </div>
              </div>
            </div>
            {latestPayment.status === 'pending' && (
              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={isRefreshing}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-cyan-300/40 bg-cyan-400/15 px-3 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-400/25 shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Refresh Approval Status</span>
              </button>
            )}
          </div>
        )}

        {/* Section 3: Payment Receipt / TID Verification Submission */}
        <form
          onSubmit={handleSubmitPayment}
          className="rounded-xl border border-white/10 bg-[#07090E] p-4 space-y-3.5"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5">
            <span className="text-xs font-bold text-white">
              Submit NayaPay / EasyPaisa / JazzCash TID for Verification
            </span>
            <span className="text-[11px] text-slate-400">Rs. {PRO_PRICE_PKR}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="pay-name" className="block text-xs font-semibold text-slate-300">
                Your Name or Email
              </label>
              <input
                id="pay-name"
                type="text"
                required
                maxLength={120}
                value={payerName}
                onChange={(e) => setPayerName(e.target.value)}
                placeholder="Ali Raza or ali@email.com"
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#0D1118] px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-slate-300">
                Payment Method
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('nayapay')}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-[11px] font-bold transition-colors ${
                    paymentMethod === 'nayapay'
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-white/15 bg-[#0D1118] text-slate-400 hover:text-white'
                  }`}
                >
                  NayaPay
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('easypaisa')}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-[11px] font-bold transition-colors ${
                    paymentMethod === 'easypaisa'
                      ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/15 bg-[#0D1118] text-slate-400 hover:text-white'
                  }`}
                >
                  EasyPaisa
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('jazzcash')}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-[11px] font-bold transition-colors ${
                    paymentMethod === 'jazzcash'
                      ? 'border-rose-400/60 bg-rose-500/20 text-rose-200'
                      : 'border-white/15 bg-[#0D1118] text-slate-400 hover:text-white'
                  }`}
                >
                  JazzCash
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="pay-phone" className="block text-xs font-semibold text-slate-300">
                Sender Mobile Number
              </label>
              <input
                id="pay-phone"
                type="tel"
                required
                value={senderPhone}
                onChange={(e) => setSenderPhone(normalizePakMobile(e.target.value))}
                placeholder="03XX1234567"
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#0D1118] px-3 py-2 text-xs font-mono tabular-nums text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="pay-tid" className="block text-xs font-semibold text-slate-300">
                11-Digit Transaction ID (TID)
              </label>
              <input
                id="pay-tid"
                type="text"
                inputMode="numeric"
                required
                maxLength={11}
                value={tid}
                onChange={(e) => setTid(normalizeTidInput(e.target.value))}
                placeholder="e.g. 09876543211"
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#0D1118] px-3 py-2 text-xs font-mono tabular-nums text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Optional Screenshot Upload */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">
                Payment Screenshot (Optional)
              </span>
              {screenshotPreview && (
                <button
                  type="button"
                  onClick={() => setScreenshotPreview(null)}
                  className="inline-flex items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Remove</span>
                </button>
              )}
            </div>

            <input
              ref={screenshotInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={handleScreenshotSelect}
            />

            {screenshotPreview ? (
              <div className="flex items-center gap-3 rounded-xl border border-white/15 bg-[#0D1118] p-2.5">
                <img
                  src={screenshotPreview}
                  alt="Payment screenshot preview"
                  className="h-16 w-16 rounded-lg object-cover border border-white/10"
                />
                <div className="flex-1 text-xs text-slate-300">
                  <div className="font-semibold text-emerald-300">Screenshot attached</div>
                  <div className="text-[11px] text-slate-400">
                    Visible to Admin during TID verification
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => screenshotInputRef.current?.click()}
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/20 bg-[#0D1118] px-3 py-2 text-xs font-medium text-slate-300 hover:border-amber-400/50 hover:text-amber-200 transition-colors"
              >
                <ImagePlus className="h-4 w-4 text-amber-300" />
                <span>Upload NayaPay / EasyPaisa / JazzCash Receipt Screenshot</span>
              </button>
            )}
            {screenshotError && (
              <p className="text-[11px] text-rose-300">{screenshotError}</p>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span>Auto-locked after 30 days</span>
            </div>
            <button
              type="submit"
              disabled={isSubmittingTid || isRedeemingCode}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 transition-colors disabled:opacity-50"
            >
              <Crown className="h-4 w-4" />
              <span>{isSubmittingTid ? 'Submitting...' : 'Submit TID for Verification'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
  XCircle,
} from 'lucide-react';
import { isSafeMediaDataUrl, maskApiKey } from '../../shared/securityShield';
import {
  PROMO_WINDOW_MINUTES,
  normalizeVoucherCode,
  type ActivationVoucherRecord,
  type PaymentRequestRecord,
} from '../../shared/subscriptionTypes';
import {
  createLocalCustomVoucher,
  generateTimeLockedProCode,
  loadLocalAdminVouchers,
  saveLocalAdminVoucher,
} from '../../shared/timeLockedPromo';
import type { EngineVaultKeys } from '../types/studio';

export type AdminPanelTab = 'payments' | 'api-keys';

interface AdminKeyFieldMeta {
  key: keyof EngineVaultKeys;
  number: number;
  label: string;
  hint: string;
  placeholder: string;
  highlight?: boolean;
}

const ADMIN_KEY_FIELDS: AdminKeyFieldMeta[] = [
  {
    key: 'geminiKey',
    number: 1,
    label: 'Google Gemini / Veo API Key (VITE_GEMINI_API_KEY)',
    hint: 'veo-2.0-generate-001 · Enhance & Translate',
    placeholder: 'AIza... (optional Google Gemini / Veo key)',
  },
  {
    key: 'hfToken',
    number: 2,
    label: 'Hugging Face Free Token (CogVideoX-2B · LTX · Wan2.1 · SadTalker)',
    hint: 'VITE_HF_TOKEN',
    placeholder: 'hf_... (Hugging Face Read token for CogVideoX / Wan2.1 / SVD)',
  },
  {
    key: 'siliconFlowKey',
    number: 3,
    label: 'SiliconFlow Free Credit Key (Wan-AI/Wan2.1-T2V-14B)',
    hint: 'VITE_SILICONFLOW_KEY',
    placeholder: 'sk-... (SiliconFlow Wan 2.1 video API key)',
  },
  {
    key: 'pollinationsKey',
    number: 4,
    label: 'Pollinations.ai Video API Key (seedance · wan · veo)',
    hint: 'VITE_POLLINATIONS_KEY',
    placeholder: 'pk_... or sk_... (enter.pollinations.ai key)',
  },
  {
    key: 'digenKey',
    number: 5,
    label: 'Digen AI API Key (Video & Lip-Sync Avatar)',
    hint: 'VITE_DIGEN_API_KEY',
    placeholder: 'digen_... (https://api.digen.ai Video & Lip-Sync)',
    highlight: true,
  },
  {
    key: 'agnesKey',
    number: 6,
    label: 'Agnes AI Free Video Key (Agnes-Video-2.5)',
    hint: 'VITE_AGNES_API_KEY',
    placeholder: 'agnes_... (Agnes AI video API key)',
  },
  {
    key: 'falKey',
    number: 7,
    label: 'Fal.ai Video Key (Kling / Minimax / Wan 2.1)',
    hint: 'VITE_FAL_KEY',
    placeholder: 'key_id:secret (Fal.ai video generation key)',
  },
  {
    key: 'replicateToken',
    number: 8,
    label: 'Replicate API Token (Wan 2.1 / CogVideoX / SadTalker)',
    hint: 'VITE_REPLICATE_API_TOKEN',
    placeholder: 'r8_... (Replicate API token)',
  },
  {
    key: 'togetherKey',
    number: 9,
    label: 'Together AI Key (FLUX Images & Prompt Enhancer)',
    hint: 'VITE_TOGETHER_API_KEY',
    placeholder: 'tgp_v1_... (Together AI FLUX & Llama key)',
  },
  {
    key: 'groqKey',
    number: 10,
    label: 'Grok (xAI) / Groq Free API Key (Grok · Llama 3.3 · Whisper)',
    hint: 'xai-... or gsk_...',
    placeholder: 'xai-... (Grok xAI) or gsk_... (Groq Whisper & Llama)',
  },
  {
    key: 'openRouterKey',
    number: 11,
    label: 'OpenRouter Free API Key (Llama 3.3 :free & Gemini :free)',
    hint: 'VITE_OPENROUTER_API_KEY',
    placeholder: 'sk-or-... (OpenRouter free fallback key)',
  },
];

interface AdminPaymentApprovalModalProps {
  isOpen: boolean;
  initialTab?: AdminPanelTab;
  adminToken: string | null;
  engineKeys: EngineVaultKeys;
  customBackendUrl: string;
  onSaveGlobalKeys: (nextKeys: EngineVaultKeys, nextBackendUrl: string) => void;
  onLockAndHide: () => void;
  onClose: () => void;
  onLocalClientActivated?: () => void;
}

export function AdminPaymentApprovalModal({
  isOpen,
  initialTab = 'payments',
  adminToken,
  engineKeys,
  customBackendUrl,
  onSaveGlobalKeys,
  onLockAndHide,
  onClose,
  onLocalClientActivated,
}: AdminPaymentApprovalModalProps) {
  const [activeTab, setActiveTab] = useState<AdminPanelTab>(initialTab);

  // Payment Approvals & Vouchers state
  const [payments, setPayments] = useState<PaymentRequestRecord[]>([]);
  const [vouchers, setVouchers] = useState<ActivationVoucherRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<'pending' | 'approved' | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [voucherNote, setVoucherNote] = useState('');
  const [customCodeInput, setCustomCodeInput] = useState('');
  const [isGeneratingVoucher, setIsGeneratingVoucher] = useState(false);
  const [latestGeneratedVoucher, setLatestGeneratedVoucher] =
    useState<ActivationVoucherRecord | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [busyPaymentId, setBusyPaymentId] = useState<string | null>(null);
  const [expandedScreenshot, setExpandedScreenshot] = useState<string | null>(null);

  // 11 Global API Keys Manager state
  const [draftKeys, setDraftKeys] = useState<EngineVaultKeys>(engineKeys);
  const [draftBackendUrl, setDraftBackendUrl] = useState(customBackendUrl);
  const [visibleKeyField, setVisibleKeyField] = useState<keyof EngineVaultKeys | null>(null);
  const [isSavingKeys, setIsSavingKeys] = useState(false);
  const [keysSavedNotice, setKeysSavedNotice] = useState<string | null>(null);

  const [latestGeneratedExpiresAt, setLatestGeneratedExpiresAt] = useState<number | null>(null);
  const [countdownNow, setCountdownNow] = useState<number>(() => Date.now());

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setKeysSavedNotice(null);
      setErrorMsg(null);
      setLatestGeneratedVoucher(null);
      setLatestGeneratedExpiresAt(null);
      setCustomCodeInput('');
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || !latestGeneratedExpiresAt) return;
    const timer = window.setInterval(() => {
      setCountdownNow(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, latestGeneratedExpiresAt]);

  const loadAdminData = useCallback(async () => {
    const mergeWithLocalVouchers = (serverVouchers: ActivationVoucherRecord[]) => {
      const localVouchers: ActivationVoucherRecord[] = loadLocalAdminVouchers().map((lv) => ({
        code: lv.code,
        durationDays: 30,
        amountPkr: 300,
        createdAt: lv.createdAt,
        redeemedAt: lv.redeemedAt,
        redeemedByClientId: null,
        status: lv.status,
        note: lv.note,
      }));
      const seen = new Set(serverVouchers.map((v) => v.code));
      return [...serverVouchers, ...localVouchers.filter((lv) => !seen.has(lv.code))];
    };

    if (!adminToken) {
      setVouchers(mergeWithLocalVouchers([]));
      setDraftKeys(engineKeys);
      setDraftBackendUrl(customBackendUrl);
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [payRes, keysRes] = await Promise.all([
        fetch('/api/admin/payments', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        fetch('/api/admin/engine-keys', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
      ]);

      const payContentType = payRes.headers.get('content-type') || '';
      if (payRes.status !== 404 && payContentType.includes('application/json')) {
        const payData = (await payRes.json()) as {
          payments?: PaymentRequestRecord[];
          vouchers?: ActivationVoucherRecord[];
          error?: string;
        };
        if (!payRes.ok) {
          setErrorMsg(payData.error || 'Could not load payment requests.');
          setVouchers(mergeWithLocalVouchers([]));
        } else {
          setPayments(Array.isArray(payData.payments) ? payData.payments : []);
          setVouchers(
            mergeWithLocalVouchers(Array.isArray(payData.vouchers) ? payData.vouchers : [])
          );
        }
      } else {
        setVouchers(mergeWithLocalVouchers([]));
      }

      const keysContentType = keysRes.headers.get('content-type') || '';
      if (keysRes.ok && keysContentType.includes('application/json')) {
        const keysData = (await keysRes.json()) as {
          keys?: Partial<EngineVaultKeys>;
          customBackendUrl?: string;
        };
        const mergedKeys: EngineVaultKeys = {
          geminiKey: keysData.keys?.geminiKey || engineKeys.geminiKey || '',
          hfToken: keysData.keys?.hfToken || engineKeys.hfToken || '',
          siliconFlowKey: keysData.keys?.siliconFlowKey || engineKeys.siliconFlowKey || '',
          pollinationsKey: keysData.keys?.pollinationsKey || engineKeys.pollinationsKey || '',
          digenKey: keysData.keys?.digenKey || engineKeys.digenKey || '',
          agnesKey: keysData.keys?.agnesKey || engineKeys.agnesKey || '',
          falKey: keysData.keys?.falKey || engineKeys.falKey || '',
          replicateToken: keysData.keys?.replicateToken || engineKeys.replicateToken || '',
          togetherKey: keysData.keys?.togetherKey || engineKeys.togetherKey || '',
          groqKey: keysData.keys?.groqKey || engineKeys.groqKey || '',
          openRouterKey: keysData.keys?.openRouterKey || engineKeys.openRouterKey || '',
        };
        setDraftKeys(mergedKeys);
        setDraftBackendUrl(keysData.customBackendUrl || customBackendUrl || '');
      } else {
        setDraftKeys(engineKeys);
        setDraftBackendUrl(customBackendUrl);
      }
    } catch {
      setVouchers(mergeWithLocalVouchers([]));
      setDraftKeys(engineKeys);
      setDraftBackendUrl(customBackendUrl);
    } finally {
      setIsLoading(false);
    }
  }, [adminToken, engineKeys, customBackendUrl]);

  useEffect(() => {
    if (isOpen) {
      void loadAdminData();
    }
  }, [isOpen, loadAdminData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (expandedScreenshot) {
          setExpandedScreenshot(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, expandedScreenshot, onClose]);

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments.filter((p) => {
      if (filterStatus !== 'all' && p.status !== filterStatus) return false;
      if (!q) return true;
      return (
        p.tid.toLowerCase().includes(q) ||
        p.senderPhone.toLowerCase().includes(q) ||
        p.payerName.toLowerCase().includes(q)
      );
    });
  }, [payments, filterStatus, searchQuery]);

  const pendingCount = useMemo(
    () => payments.filter((p) => p.status === 'pending').length,
    [payments]
  );

  const activeKeysCount = useMemo(
    () =>
      ADMIN_KEY_FIELDS.filter((f) => Boolean((draftKeys[f.key] || '').trim())).length,
    [draftKeys]
  );

  if (!isOpen) return null;

  const handleApprove = async (paymentId: string) => {
    if (busyPaymentId || !adminToken) return;
    setBusyPaymentId(paymentId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/payments/${encodeURIComponent(paymentId)}/approve`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
        },
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Could not approve payment.');
        return;
      }
      await loadAdminData();
      onLocalClientActivated?.();
    } catch {
      setErrorMsg('Network error approving payment.');
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleReject = async (paymentId: string) => {
    if (busyPaymentId) return;
    setBusyPaymentId(paymentId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/payments/${encodeURIComponent(paymentId)}/reject`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ note: 'TID could not be matched in JazzCash/EasyPaisa.' }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Could not reject payment.');
        return;
      }
      await loadAdminData();
    } catch {
      setErrorMsg('Network error rejecting payment.');
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleGenerateVoucher = async (useCustomCode = false) => {
    if (isGeneratingVoucher) return;
    const cleanCustom = useCustomCode ? normalizeVoucherCode(customCodeInput) : '';
    if (useCustomCode && cleanCustom.length < 4) {
      setErrorMsg('Custom code must be at least 4 characters (e.g., ALI-30D).');
      return;
    }

    setIsGeneratingVoucher(true);
    setErrorMsg(null);
    try {
      const noteText = voucherNote.trim() || undefined;

      if (!useCustomCode) {
        // Generate cryptographically signed timestamped code (15-minute validity, unlocks 30-Day Pro)
        const signed = generateTimeLockedProCode(Date.now());
        saveLocalAdminVoucher({
          code: signed.code,
          createdAt: signed.issuedAtMs,
          expiresAtMs: signed.expiresAtMs,
          status: 'active',
          redeemedAt: null,
          note: noteText || `${PROMO_WINDOW_MINUTES}-min time-locked 30-Day Pro`,
        });

        const localVoucherObj: ActivationVoucherRecord = {
          code: signed.code,
          durationDays: 30,
          amountPkr: 300,
          createdAt: signed.issuedAtMs,
          redeemedAt: null,
          redeemedByClientId: null,
          status: 'active',
          note: noteText,
        };
        setLatestGeneratedVoucher(localVoucherObj);
        setLatestGeneratedExpiresAt(signed.expiresAtMs);
        setCountdownNow(Date.now());

        if (adminToken) {
          try {
            await fetch('/api/admin/vouchers/generate', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${adminToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                note: noteText,
                customCode: signed.code,
              }),
            });
          } catch {
            // Standalone client-side mode still works with zero database
          }
        }

        setVoucherNote('');
        await loadAdminData();
        return;
      }

      // Custom code creation: backend if available, otherwise local client storage
      if (adminToken) {
        try {
          const res = await fetch('/api/admin/vouchers/generate', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${adminToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              note: noteText,
              customCode: cleanCustom,
            }),
          });
          if (res.status !== 404 && (res.headers.get('content-type') || '').includes('application/json')) {
            const data = (await res.json()) as {
              ok?: boolean;
              voucher?: ActivationVoucherRecord;
              error?: string;
            };
            if (!res.ok || !data.ok) {
              setErrorMsg(data.error || 'Could not generate 30-day user code.');
              return;
            }
            if (data.voucher) {
              setLatestGeneratedVoucher(data.voucher);
              setLatestGeneratedExpiresAt(null);
            }
            setCustomCodeInput('');
            setVoucherNote('');
            await loadAdminData();
            return;
          }
        } catch {
          // Fall through to standalone local custom voucher
        }
      }

      const localEntry = createLocalCustomVoucher(cleanCustom, noteText);
      setLatestGeneratedVoucher({
        code: localEntry.code,
        durationDays: 30,
        amountPkr: 300,
        createdAt: localEntry.createdAt,
        redeemedAt: null,
        redeemedByClientId: null,
        status: 'active',
        note: localEntry.note,
      });
      setLatestGeneratedExpiresAt(localEntry.expiresAtMs);
      setCountdownNow(Date.now());
      setCustomCodeInput('');
      setVoucherNote('');
      await loadAdminData();
    } catch {
      setErrorMsg('Could not generate 30-day user code.');
    } finally {
      setIsGeneratingVoucher(false);
    }
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSave11Keys = async () => {
    if (isSavingKeys) return;
    setIsSavingKeys(true);
    setErrorMsg(null);
    setKeysSavedNotice(null);

    const normalized: EngineVaultKeys = {
      geminiKey: (draftKeys.geminiKey || '').trim(),
      hfToken: (draftKeys.hfToken || '').trim(),
      siliconFlowKey: (draftKeys.siliconFlowKey || '').trim(),
      pollinationsKey: (draftKeys.pollinationsKey || '').trim(),
      digenKey: (draftKeys.digenKey || '').trim(),
      agnesKey: (draftKeys.agnesKey || '').trim(),
      falKey: (draftKeys.falKey || '').trim(),
      replicateToken: (draftKeys.replicateToken || '').trim(),
      togetherKey: (draftKeys.togetherKey || '').trim(),
      groqKey: (draftKeys.groqKey || '').trim(),
      openRouterKey: (draftKeys.openRouterKey || '').trim(),
    };
    const cleanUrl = draftBackendUrl.trim();
    const activeCount = ADMIN_KEY_FIELDS.filter((f) => Boolean((normalized[f.key] || '').trim())).length;

    try {
      if (adminToken) {
        try {
          const res = await fetch('/api/admin/engine-keys', {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${adminToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              keys: normalized,
              customBackendUrl: cleanUrl,
            }),
          });
          if (res.status !== 404 && (res.headers.get('content-type') || '').includes('application/json')) {
            const data = (await res.json()) as { ok?: boolean; error?: string };
            if (!res.ok || !data.ok) {
              setErrorMsg(data.error || 'Could not save global API keys on server.');
              return;
            }
          }
        } catch {
          // Standalone browser save continues below
        }
      }

      onSaveGlobalKeys(normalized, cleanUrl);
      setKeysSavedNotice(
        `Saved ${activeCount}/11 API keys. They are active silently for generation.`
      );
    } finally {
      setIsSavingKeys(false);
    }
  };

  const handleResetAllKeys = () => {
    setDraftKeys({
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
    });
    setDraftBackendUrl('');
    setKeysSavedNotice(null);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Secret Admin Panel"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-2xl border border-amber-400/35 bg-[#0D1118] p-5 sm:p-6 shadow-2xl space-y-5"
      >
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-300">
              {activeTab === 'api-keys' ? (
                <Cpu className="h-5 w-5 text-cyan-300" />
              ) : (
                <Crown className="h-5 w-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-bold text-white">
                  Admin Control Panel
                </h2>
                <span className="rounded-md border border-amber-400/50 bg-amber-400/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                  👑 Admin Unlimited Lifetime Free Active
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Single-Use 30-Day Pro Code Generator, Rs. 300 Payment Approvals &amp; Global 11 API Keys
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Secret Admin Panel"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Dedicated Admin Tab Switcher */}
        <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-[#07090E] p-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab('api-keys');
              setErrorMsg(null);
            }}
            className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors tabular-nums ${
              activeTab === 'api-keys'
                ? 'bg-cyan-400 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>11 API Keys Manager ({activeKeysCount}/11)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('payments');
              setErrorMsg(null);
            }}
            className={`inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition-colors tabular-nums ${
              activeTab === 'payments'
                ? 'bg-amber-400 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Crown className="h-3.5 w-3.5" />
            <span>Code Generator &amp; Approvals ({pendingCount})</span>
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs font-medium text-rose-200"
          >
            {errorMsg}
          </div>
        )}

        {activeTab === 'payments' ? (
          <div className="space-y-5">
            {/* Section 1: Admin Code Generator (Cryptographically Signed · 15-Minute Expiry · 30-Day Pro) */}
            <div className="rounded-xl border border-white/10 bg-[#07090E] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  <Ticket className="h-4 w-4 text-cyan-400" />
                  <span>Admin Code Generator (Signed · {PROMO_WINDOW_MINUTES}-Min Window · Unlocks 30-Day Pro)</span>
                </div>
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  {vouchers.filter((v) => v.status === 'active').length} unused
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={voucherNote}
                  onChange={(e) => setVoucherNote(e.target.value)}
                  placeholder="Optional customer note (e.g., WhatsApp Ali 0300...)"
                  maxLength={100}
                  className="min-h-[40px] flex-1 rounded-xl border border-white/15 bg-[#0D1118] px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-cyan-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleGenerateVoucher(false)}
                  disabled={isGeneratingVoucher}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 transition-colors shrink-0 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{isGeneratingVoucher ? 'Generating...' : 'Generate 30-Day User Code'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2 border-t border-white/[0.06] pt-2.5">
                <input
                  type="text"
                  value={customCodeInput}
                  onChange={(e) => setCustomCodeInput(normalizeVoucherCode(e.target.value))}
                  placeholder="Optional custom code (e.g., ALI-30D)"
                  maxLength={36}
                  className="min-h-[40px] flex-1 rounded-xl border border-amber-400/25 bg-[#0D1118] px-3 py-2 text-xs font-mono uppercase tracking-wider text-white placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleGenerateVoucher(true)}
                  disabled={isGeneratingVoucher || customCodeInput.trim().length < 4}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 transition-colors shrink-0 disabled:opacity-50"
                >
                  <Ticket className="h-3.5 w-3.5" />
                  <span>Create Custom Code</span>
                </button>
              </div>

              {latestGeneratedVoucher && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/45 bg-emerald-500/10 px-3.5 py-2.5">
                  <div className="space-y-0.5">
                    <div className="text-[11px] font-semibold text-emerald-300 tabular-nums">
                      {latestGeneratedExpiresAt
                        ? (() => {
                            const remSec = Math.max(
                              0,
                              Math.ceil((latestGeneratedExpiresAt - countdownNow) / 1000)
                            );
                            const mins = Math.floor(remSec / 60);
                            const secs = remSec % 60;
                            return remSec > 0
                              ? `Signed 30-Day Pro Code · Valid for ${mins}m ${String(secs).padStart(2, '0')}s`
                              : 'Code Expired (15-min window ended) — Generate a fresh code';
                          })()
                        : 'New 30-Day Pro Code Ready (Single-Use)'}
                    </div>
                    <div className="font-mono text-sm font-extrabold tracking-wider text-white tabular-nums">
                      {latestGeneratedVoucher.code}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyCode(latestGeneratedVoucher.code)}
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-300 transition-colors"
                  >
                    {copiedCode === latestGeneratedVoucher.code ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Code</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {vouchers.length > 0 && (
                <div className="max-h-36 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#0D1118]">
                  {vouchers.slice(0, 12).map((v) => (
                    <div
                      key={v.code}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-cyan-300 tabular-nums">
                            {v.code}
                          </span>
                          <span
                            className={`text-[11px] font-semibold ${
                              v.status === 'active' ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                          >
                            {v.status === 'active'
                              ? 'UNUSED · 1-Time Use'
                              : v.lockedDeviceId || v.redeemedByDeviceFingerprint
                              ? `USED · Locked (${(v.lockedDeviceId || v.redeemedByDeviceFingerprint || '').slice(0, 12)}…)`
                              : 'USED · Redeemed'}
                          </span>
                        </div>
                        {v.note && (
                          <div className="truncate text-[11px] text-slate-400">{v.note}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyCode(v.code)}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-cyan-400/50 shrink-0"
                      >
                        {copiedCode === v.code ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-400" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Section 2: Pending & Recent JazzCash / EasyPaisa TID Submissions */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#07090E] p-1">
                  <button
                    type="button"
                    onClick={() => setFilterStatus('pending')}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors tabular-nums ${
                      filterStatus === 'pending'
                        ? 'bg-amber-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Pending ({pendingCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterStatus('approved')}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      filterStatus === 'approved'
                        ? 'bg-emerald-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Approved
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterStatus('all')}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      filterStatus === 'all'
                        ? 'bg-white/15 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    All
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search TID or phone..."
                      className="min-h-[36px] w-48 rounded-lg border border-white/15 bg-[#07090E] pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadAdminData()}
                    disabled={isLoading}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:text-white"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              {filteredPayments.length === 0 ? (
                <div className="rounded-xl border border-white/10 bg-[#07090E] px-4 py-8 text-center text-xs text-slate-400">
                  {isLoading
                    ? 'Loading payment submissions...'
                    : 'No payment requests match this filter yet.'}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredPayments.map((req) => (
                    <div
                      key={req.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#07090E] p-3.5"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        {req.screenshotDataUrl &&
                          isSafeMediaDataUrl(req.screenshotDataUrl, 'image') && (
                            <button
                              type="button"
                              onClick={() => setExpandedScreenshot(req.screenshotDataUrl)}
                              className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-white/15 hover:border-amber-400/60"
                              title="Click to enlarge payment screenshot"
                            >
                              <img
                                src={req.screenshotDataUrl}
                                alt={`Receipt for TID ${req.tid}`}
                                className="h-full w-full object-cover"
                              />
                            </button>
                          )}

                        <div className="min-w-0 space-y-1 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                              TID: {req.tid}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-300">
                              {req.paymentMethod === 'easypaisa'
                                ? 'EasyPaisa'
                                : req.paymentMethod === 'nayapay'
                                ? 'NayaPay'
                                : 'JazzCash'}{' '}
                              · Rs. {req.amountPkr}
                            </span>
                            <span
                              className={`text-[11px] font-bold ${
                                req.status === 'approved'
                                  ? 'text-emerald-400'
                                  : req.status === 'rejected'
                                  ? 'text-rose-400'
                                  : 'text-cyan-300'
                              }`}
                            >
                              {req.status === 'approved'
                                ? 'Approved (30 Days)'
                                : req.status === 'rejected'
                                ? 'Rejected'
                                : 'Pending'}
                            </span>
                          </div>

                          <div className="text-slate-300">
                            <span className="font-semibold text-white">{req.payerName}</span> ·
                            Sender:{' '}
                            <span className="font-mono tabular-nums">{req.senderPhone}</span>
                          </div>

                          <div className="text-[11px] text-slate-500 tabular-nums">
                            Submitted {new Date(req.createdAt).toLocaleString()}
                            {req.issuedVoucherCode ? ` · Voucher: ${req.issuedVoucherCode}` : ''}
                          </div>
                        </div>
                      </div>

                      {req.status === 'pending' ? (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busyPaymentId === req.id}
                            onClick={() => void handleReject(req.id)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Reject</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyPaymentId === req.id}
                            onClick={() => void handleApprove(req.id)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-300 transition-colors disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Approve 30 Days</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Global Engine Overview */}
            <div className="rounded-xl border border-cyan-400/20 bg-cyan-400/[0.05] px-3.5 py-2.5 text-[11px] text-cyan-100/90 flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-cyan-400" />
              <div className="space-y-0.5 leading-relaxed">
                <div>
                  Global Video Waterfall: <strong className="text-white">SiliconFlow (Wan 2.1)</strong>{' '}
                  → <strong className="text-white">HF Inference (CogVideoX / LTX)</strong> →{' '}
                  <strong className="text-cyan-300">Digen AI</strong> →{' '}
                  <strong className="text-white">Agnes AI</strong> →{' '}
                  <strong className="text-white">Fal.ai</strong> →{' '}
                  <strong className="text-white">Replicate</strong> →{' '}
                  <strong className="text-cyan-300">Google Veo</strong> →{' '}
                  <strong className="text-emerald-300">Pollinations</strong>
                </div>
                <div className="text-emerald-300/95">
                  Keys saved here apply silently on the server for all video/image/dialogue generation — completely hidden from regular users.
                </div>
              </div>
            </div>

            {keysSavedNotice && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-3.5 py-2.5 text-xs font-medium text-emerald-200"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{keysSavedNotice}</span>
              </div>
            )}

            {/* All 11 API Key Input Boxes */}
            <div className="space-y-3">
              {ADMIN_KEY_FIELDS.map((field) => {
                const value = draftKeys[field.key] ?? '';
                const isVisible = visibleKeyField === field.key;
                const isActive = Boolean(value.trim());

                return (
                  <div
                    key={field.key}
                    className={`space-y-1.5 ${
                      field.highlight
                        ? 'rounded-xl border border-cyan-400/20 bg-cyan-400/[0.03] p-3'
                        : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor={`admin-panel-${field.key}`}
                        className="flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                      >
                        {field.number >= 9 || field.key === 'pollinationsKey' ? (
                          <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                        ) : (
                          <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                        )}
                        <span>
                          {field.number}. {field.label}
                        </span>
                      </label>
                      {isActive ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-300 font-mono">
                          Active · {maskApiKey(value)}
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-slate-400">
                          {field.hint}
                        </span>
                      )}
                    </div>

                    <div className="relative flex items-center">
                      <input
                        id={`admin-panel-${field.key}`}
                        type={isVisible ? 'text' : 'password'}
                        value={value}
                        onChange={(e) =>
                          setDraftKeys((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }))
                        }
                        placeholder={field.placeholder}
                        autoComplete="off"
                        className="min-h-[40px] w-full rounded-lg border border-white/10 bg-[#07090E] pl-3 pr-10 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleKeyField((cur) => (cur === field.key ? null : field.key))
                        }
                        aria-label={`Toggle visibility for ${field.label}`}
                        className="absolute right-2 rounded p-1 text-slate-400 hover:text-white"
                      >
                        {isVisible ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Optional Custom Backend Endpoint */}
              <div className="space-y-1.5 border-t border-white/[0.08] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="admin-panel-backend-url"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Custom Colab / FastAPI Backend URL (Optional)
                  </label>
                  <span className="text-[10px] font-mono text-slate-400">
                    {draftBackendUrl.trim() ? 'Active' : 'FastAPI / Colab'}
                  </span>
                </div>
                <input
                  id="admin-panel-backend-url"
                  type="url"
                  value={draftBackendUrl}
                  onChange={(e) => setDraftBackendUrl(e.target.value)}
                  placeholder="https://your-colab-tunnel.trycloudflare.com/generate"
                  className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#07090E] px-3 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-4">
              <button
                type="button"
                onClick={handleResetAllKeys}
                className="text-xs font-medium text-slate-400 hover:text-rose-300 transition-colors"
              >
                Reset Keys to Default
              </button>

              <button
                type="button"
                disabled={isSavingKeys}
                onClick={() => void handleSave11Keys()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 transition-colors disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{isSavingKeys ? 'Saving Globally...' : 'Save Global 11 API Keys'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-4">
          <button
            type="button"
            onClick={onLockAndHide}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-400/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-400/25"
          >
            <Lock className="h-3.5 w-3.5" />
            <span>Lock &amp; Hide Admin</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-slate-200 hover:text-white"
          >
            Close
          </button>
        </div>
      </div>

      {/* Optional Lightbox for Screenshot */}
      {expandedScreenshot && isSafeMediaDataUrl(expandedScreenshot, 'image') && (
        <div
          onClick={() => setExpandedScreenshot(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
        >
          <img
            src={expandedScreenshot}
            alt="Enlarged JazzCash or EasyPaisa screenshot"
            className="max-h-[85vh] max-w-full rounded-xl border border-white/20 object-contain"
          />
        </div>
      )}
    </div>
  );
}

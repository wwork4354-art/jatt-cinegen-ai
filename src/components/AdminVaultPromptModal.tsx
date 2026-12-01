import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldAlert, Unlock, X } from 'lucide-react';
import { getPersistentDeviceFingerprint } from '../lib/deviceFingerprint';
import {
  getOrCreateClientId,
  type ServerSubscriptionPayload,
} from '../lib/subscriptionClient';

const ADMIN_LOCKOUT_STORAGE_KEY = 'jatt_cinegen_admin_lockout_until';
const VAULT_SALT = 'jatt-cinegen-vault-v1';
const EXPECTED_SHA256_HEX =
  '8d5242ba045c565c6f793df9f96ddd7b9e4544ece830bbb8465ea6dc07f786eb';

async function verifyPinClientFallback(pin: string): Promise<boolean> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return false;
  const encoder = new TextEncoder();
  const digest = await window.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${VAULT_SALT}:${pin}`)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex === EXPECTED_SHA256_HEX;
}

function readPersistedLockoutRemaining(): number {
  try {
    const raw = localStorage.getItem(ADMIN_LOCKOUT_STORAGE_KEY);
    if (!raw) return 0;
    const until = Number(raw);
    if (!Number.isFinite(until)) return 0;
    return Math.max(0, Math.ceil((until - Date.now()) / 1000));
  } catch {
    return 0;
  }
}

function persistLockoutSeconds(seconds: number): void {
  try {
    const until = Date.now() + seconds * 1000;
    localStorage.setItem(ADMIN_LOCKOUT_STORAGE_KEY, String(until));
  } catch {
    // Ignore storage quota errors
  }
}

function clearPersistedLockout(): void {
  try {
    localStorage.removeItem(ADMIN_LOCKOUT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

interface AdminVaultPromptModalProps {
  isOpen: boolean;
  onUnlockSuccess: (adminToken?: string, subscription?: ServerSubscriptionPayload) => void;
  onClose: () => void;
}

export function AdminVaultPromptModal({
  isOpen,
  onUnlockSuccess,
  onClose,
}: AdminVaultPromptModalProps) {
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(() =>
    readPersistedLockoutRemaining()
  );

  useEffect(() => {
    if (!isOpen) {
      setPinInput('');
      setShowPin(false);
      return;
    }
    const rem = readPersistedLockoutRemaining();
    setLockoutSeconds(rem);
    if (rem > 0) {
      setErrorMsg('Access Denied: Admin Only');
    } else {
      setErrorMsg(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = window.setInterval(() => {
      const rem = readPersistedLockoutRemaining();
      setLockoutSeconds(rem);
      if (rem <= 0) {
        clearPersistedLockout();
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds]);

  if (!isOpen) return null;

  const triggerLockout = (seconds = 60) => {
    persistLockoutSeconds(seconds);
    setLockoutSeconds(seconds);
    setErrorMsg('Access Denied: Admin Only');
    setPinInput('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isVerifying || lockoutSeconds > 0) return;
    const candidate = pinInput.trim();
    if (!candidate) return;

    setIsVerifying(true);
    setErrorMsg(null);

    try {
      let verified = false;
      let serverResponded = false;
      let retryAfter = 60;
      let receivedToken: string | undefined;
      let receivedSub: ServerSubscriptionPayload | undefined;

      try {
        const deviceFingerprint = await getPersistentDeviceFingerprint();
        const clientId = getOrCreateClientId();
        const res = await fetch('/api/admin/verify-vault-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pin: candidate,
            clientId,
            deviceFingerprint,
          }),
        });
        const contentType = res.headers.get('content-type') || '';
        if (res.status !== 404 && contentType.includes('application/json')) {
          serverResponded = true;
          const payload = (await res.json()) as {
            unlocked?: boolean;
            adminToken?: string;
            subscription?: ServerSubscriptionPayload;
            retryAfterSeconds?: number;
          };
          verified = Boolean(res.ok && payload.unlocked);
          if (verified && typeof payload.adminToken === 'string') {
            receivedToken = payload.adminToken;
          }
          if (verified && payload.subscription) {
            receivedSub = payload.subscription;
          }
          if (!verified && typeof payload.retryAfterSeconds === 'number') {
            retryAfter = Math.max(1, payload.retryAfterSeconds);
          }
        }
      } catch {
        serverResponded = false;
      }

      if (!serverResponded) {
        verified = await verifyPinClientFallback(candidate);
      }

      if (verified) {
        clearPersistedLockout();
        setPinInput('');
        setErrorMsg(null);
        onUnlockSuccess(receivedToken, receivedSub);
      } else {
        triggerLockout(retryAfter);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Secret Admin Key Vault"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-cyan-400/30 bg-[#0D1118] p-5 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/35 bg-cyan-400/15 text-cyan-300">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Admin Panel Unlock
              </h2>
              <p className="text-[11px] text-slate-400">
                Enter Admin PIN to access 11 API Keys Manager &amp; Rs. 300 Payment Approvals
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Admin PIN modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs font-semibold text-rose-200"
          >
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </span>
            {lockoutSeconds > 0 && (
              <span className="font-mono tabular-nums text-rose-300">
                {lockoutSeconds}s
              </span>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="admin-vault-pin"
              className="block text-xs font-semibold text-slate-300"
            >
              Admin PIN
            </label>
            <div className="relative flex items-center">
              <input
                id="admin-vault-pin"
                type={showPin ? 'text' : 'password'}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                disabled={lockoutSeconds > 0 || isVerifying}
                placeholder={
                  lockoutSeconds > 0
                    ? `Locked out for ${lockoutSeconds}s...`
                    : 'Enter Admin PIN...'
                }
                autoFocus
                autoComplete="off"
                className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#07090E] pl-3.5 pr-10 py-2 text-sm font-mono text-white placeholder:text-slate-600 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/25 disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                aria-label={showPin ? 'Hide Admin PIN' : 'Show Admin PIN'}
                className="absolute right-2.5 rounded p-1 text-slate-400 hover:text-white"
              >
                {showPin ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!pinInput.trim() || lockoutSeconds > 0 || isVerifying}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>
                {lockoutSeconds > 0
                  ? `Locked (${lockoutSeconds}s)`
                  : isVerifying
                  ? 'Verifying...'
                  : 'Unlock Admin Vault'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

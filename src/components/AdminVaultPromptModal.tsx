import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldAlert, Unlock, X } from 'lucide-react';
import { getPersistentDeviceFingerprint } from '../lib/deviceFingerprint';
import {
  getOrCreateClientId,
  type ServerSubscriptionPayload,
} from '../lib/subscriptionClient';

const ADMIN_LOCKOUT_STORAGE_KEY = 'jatt_cinegen_admin_lockout_until';
const ADMIN_FAILED_ATTEMPTS_STORAGE_KEY = 'jatt_cinegen_admin_failed_attempts';
const MAX_ADMIN_ATTEMPTS = 3;
const LOCKOUT_DURATION_SECONDS = 24 * 60 * 60; // 24 hours

const VAULT_SALT = 'jatt-cinegen-vault-v1';
const EXPECTED_SHA256_HEX =
  'c21116d17961424a60b0e2a58445e0bee2c5d2cc3a7a00a56471d376eb0eae44';

async function verifyMasterPasswordSha256(password: string): Promise<boolean> {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return false;
  const encoder = new TextEncoder();
  const digest = await window.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`${VAULT_SALT}:${password}`)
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

function readPersistedFailedAttempts(): number {
  try {
    const raw = localStorage.getItem(ADMIN_FAILED_ATTEMPTS_STORAGE_KEY);
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.min(MAX_ADMIN_ATTEMPTS, Math.floor(num));
  } catch {
    return 0;
  }
}

function persistFailedAttempts(count: number): void {
  try {
    localStorage.setItem(ADMIN_FAILED_ATTEMPTS_STORAGE_KEY, String(count));
  } catch {
    // Ignore storage quota errors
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
    localStorage.removeItem(ADMIN_FAILED_ATTEMPTS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

function formatLockoutDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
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
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [failedAttempts, setFailedAttempts] = useState<number>(() =>
    readPersistedFailedAttempts()
  );
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(() =>
    readPersistedLockoutRemaining()
  );

  useEffect(() => {
    if (!isOpen) {
      setPasswordInput('');
      setShowPassword(false);
      return;
    }
    const rem = readPersistedLockoutRemaining();
    const attempts = readPersistedFailedAttempts();
    setLockoutSeconds(rem);
    setFailedAttempts(attempts);
    if (rem > 0) {
      setErrorMsg(
        'Too many failed attempts (3/3). Admin access locked on this device for 24 hours.'
      );
    } else if (attempts > 0) {
      const left = Math.max(1, MAX_ADMIN_ATTEMPTS - attempts);
      setErrorMsg(
        `Incorrect Master Password. ${left} ${left === 1 ? 'attempt' : 'attempts'} remaining before 24-hour lockout.`
      );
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
        setFailedAttempts(0);
        setErrorMsg(null);
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds]);

  if (!isOpen) return null;

  const recordFailedAttempt = (forcedLocked?: boolean, retryAfter?: number) => {
    const nextAttempts = Math.min(MAX_ADMIN_ATTEMPTS, readPersistedFailedAttempts() + 1);
    persistFailedAttempts(nextAttempts);
    setFailedAttempts(nextAttempts);
    setPasswordInput('');

    if (forcedLocked || nextAttempts >= MAX_ADMIN_ATTEMPTS) {
      const durationSec = Math.max(60, retryAfter || LOCKOUT_DURATION_SECONDS);
      persistLockoutSeconds(durationSec);
      setLockoutSeconds(durationSec);
      setErrorMsg(
        'Too many failed attempts (3/3). Admin access locked on this device for 24 hours.'
      );
      return;
    }

    const remainingTries = MAX_ADMIN_ATTEMPTS - nextAttempts;
    setErrorMsg(
      `Incorrect Master Password. ${remainingTries} ${
        remainingTries === 1 ? 'attempt' : 'attempts'
      } remaining before 24-hour lockout.`
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isVerifying || lockoutSeconds > 0) return;
    const candidate = passwordInput.trim();
    if (!candidate) return;

    setIsVerifying(true);
    setErrorMsg(null);

    try {
      let verified = false;
      let serverResponded = false;
      let serverLocked = false;
      let retryAfter = LOCKOUT_DURATION_SECONDS;
      let receivedToken: string | undefined;
      let receivedSub: ServerSubscriptionPayload | undefined;

      try {
        const deviceFingerprint = await getPersistentDeviceFingerprint();
        const clientId = getOrCreateClientId();
        const res = await fetch('/api/admin/verify-vault-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password: candidate,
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
            locked?: boolean;
            adminToken?: string;
            subscription?: ServerSubscriptionPayload;
            retryAfterSeconds?: number;
          };
          verified = Boolean(res.ok && payload.unlocked);
          serverLocked = Boolean(payload.locked);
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
        verified = await verifyMasterPasswordSha256(candidate);
      }

      if (verified) {
        clearPersistedLockout();
        setFailedAttempts(0);
        setLockoutSeconds(0);
        setPasswordInput('');
        setErrorMsg(null);
        onUnlockSuccess(receivedToken, receivedSub);
      } else {
        recordFailedAttempt(serverLocked, retryAfter);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Secret Admin Master Lock"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-amber-400/35 bg-[#0D1118] p-5 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-400/15 text-amber-300">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Master Admin Lock
              </h2>
              <p className="text-[11px] text-slate-400">
                Enter Master Admin Code to unlock lifetime unlimited 10-Minute (10m) Pro access, Admin Code Generator &amp; 11 API Keys
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Master Admin Lock modal"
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
              <span className="font-mono tabular-nums text-rose-300 whitespace-nowrap">
                {formatLockoutDuration(lockoutSeconds)}
              </span>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="admin-vault-master-password"
                className="block text-xs font-semibold text-slate-300"
              >
                Master Password (Case-Sensitive)
              </label>
              <span className="text-[11px] font-mono tabular-nums text-slate-500">
                Attempts: {failedAttempts}/{MAX_ADMIN_ATTEMPTS}
              </span>
            </div>
            <div className="relative flex items-center">
              <input
                id="admin-vault-master-password"
                type={showPassword ? 'text' : 'password'}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                disabled={lockoutSeconds > 0 || isVerifying}
                placeholder={
                  lockoutSeconds > 0
                    ? `Locked for ${formatLockoutDuration(lockoutSeconds)}`
                    : 'Enter Master Password...'
                }
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="min-h-[42px] w-full rounded-xl border border-white/15 bg-[#07090E] pl-3.5 pr-10 py-2 text-sm font-mono text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/25 disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide Master Password' : 'Show Master Password'}
                className="absolute right-2.5 rounded p-1 text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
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
              disabled={!passwordInput.trim() || lockoutSeconds > 0 || isVerifying}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Unlock className="h-3.5 w-3.5" />
              <span>
                {lockoutSeconds > 0
                  ? `Locked (${formatLockoutDuration(lockoutSeconds)})`
                  : isVerifying
                  ? 'Verifying...'
                  : 'Unlock Admin Panel'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

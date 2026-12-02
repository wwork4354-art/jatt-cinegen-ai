const DEVICE_FP_STORAGE_KEY = 'jatt_cinegen_device_fp_v1';
const DEVICE_DB_NAME = 'jatt_cinegen_device_lock_db';
const DEVICE_DB_STORE = 'device_meta';
const DEVICE_DB_KEY = 'primary_fingerprint';

let cachedFingerprint: string | null = null;

function fallbackHashHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  const part3 = ((h1 ^ h2) >>> 0).toString(16).padStart(8, '0');
  const part4 = (Math.imul(h1, 31) >>> 0).toString(16).padStart(8, '0');
  return `${part1}${part2}${part3}${part4}`;
}

async function sha256Hex(input: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoded = new TextEncoder().encode(input);
      const digest = await crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 40);
    }
  } catch {
    // Fallback below
  }
  return fallbackHashHex(input);
}

function getWebGlTraits(): string {
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl') ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return 'no-webgl';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) {
      return `${gl.getParameter(gl.VENDOR) || ''}|${gl.getParameter(gl.RENDERER) || ''}`;
    }
    const vendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '';
    const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '';
    return `${vendor}|${renderer}`;
  } catch {
    return 'webgl-err';
  }
}

function getCanvasTraitHash(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 48;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'no-2d';
    ctx.textBaseline = 'top';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#06b6d4';
    ctx.fillRect(10, 6, 80, 22);
    ctx.fillStyle = '#0f172a';
    ctx.fillText('JattCineGen-DeviceLock-v1', 14, 10);
    return fallbackHashHex(canvas.toDataURL());
  } catch {
    return 'canvas-err';
  }
}

function collectStableHardwareSignalString(): string {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'ssr-default-device';
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const tz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const parts = [
    nav.platform || 'unknown-platform',
    String(nav.hardwareConcurrency || 0),
    String(nav.deviceMemory || 0),
    `${window.screen?.width || 0}x${window.screen?.height || 0}x${window.screen?.colorDepth || 0}`,
    String(window.devicePixelRatio || 1),
    tz,
    nav.language || 'en',
    getWebGlTraits(),
    getCanvasTraitHash(),
  ];

  return parts.join('||');
}

/**
 * Synchronous deterministic device fingerprint used on first render before async SHA-256 completes.
 * Independent of Gmail accounts, cookies, or browser profiles on the same device.
 */
export function getSyncDeviceFingerprint(): string {
  if (cachedFingerprint) return cachedFingerprint;

  try {
    const stored = localStorage.getItem(DEVICE_FP_STORAGE_KEY);
    if (stored && /^dev_[a-fA-F0-9]{16,64}$/.test(stored)) {
      cachedFingerprint = stored;
      return stored;
    }
  } catch {
    // Ignore storage read error
  }

  const syncFp = `dev_${fallbackHashHex(collectStableHardwareSignalString())}`;
  cachedFingerprint = syncFp;
  try {
    localStorage.setItem(DEVICE_FP_STORAGE_KEY, syncFp);
  } catch {
    // Ignore
  }
  return syncFp;
}

async function readIndexedDbFingerprint(): Promise<string | null> {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DEVICE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEVICE_DB_STORE)) {
          db.createObjectStore(DEVICE_DB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(DEVICE_DB_STORE, 'readonly');
          const getReq = tx.objectStore(DEVICE_DB_STORE).get(DEVICE_DB_KEY);
          getReq.onsuccess = () => {
            const val = typeof getReq.result === 'string' ? getReq.result : null;
            resolve(val && /^dev_[a-fA-F0-9]{16,64}$/.test(val) ? val : null);
          };
          getReq.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeIndexedDbFingerprint(fp: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DEVICE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEVICE_DB_STORE)) {
          db.createObjectStore(DEVICE_DB_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(DEVICE_DB_STORE, 'readwrite');
          tx.objectStore(DEVICE_DB_STORE).put(fp, DEVICE_DB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Resolves the authoritative SHA-256 hardware device fingerprint and keeps it mirrored in
 * localStorage + IndexedDB so clearing storage or switching Gmail accounts does not reset quota.
 */
export async function getPersistentDeviceFingerprint(): Promise<string> {
  const hardwareHash = `dev_${await sha256Hex(collectStableHardwareSignalString())}`;

  let fromStorage: string | null = null;
  try {
    const raw = localStorage.getItem(DEVICE_FP_STORAGE_KEY);
    if (raw && /^dev_[a-fA-F0-9]{24,64}$/.test(raw)) {
      fromStorage = raw;
    }
  } catch {
    // Ignore
  }

  const fromIdb = await readIndexedDbFingerprint();

  // Prefer deterministic SHA-256 hardware fingerprint (identical across Gmail/profile/storage clears)
  const resolved = hardwareHash || fromIdb || fromStorage || getSyncDeviceFingerprint();
  cachedFingerprint = resolved;

  try {
    localStorage.setItem(DEVICE_FP_STORAGE_KEY, resolved);
  } catch {
    // Ignore
  }
  await writeIndexedDbFingerprint(resolved);
  return resolved;
}

/**
 * Generates a unique, device-bound ID combining the browser/hardware fingerprint
 * and persistent local client ID for strict "1 Code = 1 Device Only" binding.
 */
export async function getCombinedDeviceId(persistentLocalId: string): Promise<string> {
  const fp = await getPersistentDeviceFingerprint();
  const cleanLocal = (persistentLocalId || '').trim() || 'anon';
  const digest = await sha256Hex(`${fp}::${cleanLocal}`);
  return `lock_${digest}`;
}

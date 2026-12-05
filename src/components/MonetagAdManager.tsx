import { useEffect } from 'react';

interface MonetagAdManagerProps {
  /** True whenever Admin Mode (1122@#0099 / 11220099) OR an active 30-Day Pro user code is unlocked */
  isAdFree: boolean;
}

const MONETAG_SELECTOR = [
  'script[src*="monetag"]',
  'script[src*="5gvci"]',
  'script[src*="al5sm"]',
  'script[src*="propush"]',
  'script[src*="onclk"]',
  'script[src*="nap5k"]',
  'script[src*="izcle"]',
  'script[data-monetag]',
  'script[data-zone]',
  'iframe[src*="monetag"]',
  'iframe[src*="5gvci"]',
  'iframe[src*="al5sm"]',
  '[data-monetag-ad]',
  '[id*="monetag"]',
  '[class*="monetag"]',
].join(', ');

function purgeAllMonetagElements(): void {
  if (typeof document === 'undefined') return;
  try {
    const nodes = document.querySelectorAll(MONETAG_SELECTOR);
    nodes.forEach((el) => {
      try {
        el.remove();
      } catch {
        // Ignore DOM removal errors
      }
    });
  } catch {
    // Ignore query errors
  }
}

function isSafeHttpsAdScriptUrl(rawUrl: string): boolean {
  const clean = rawUrl.trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

declare global {
  interface Window {
    __JATT_ADS_DISABLED__?: boolean;
  }
}

/**
 * Enforces strict Monetag ad visibility:
 * - Admin Mode & Pro User Code active: hides & purges ALL Monetag scripts/containers cleanly.
 * - Free User tier: allows configured Monetag script (`VITE_MONETAG_SCRIPT_URL`) to load.
 */
export function MonetagAdManager({ isAdFree }: MonetagAdManagerProps) {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    window.__JATT_ADS_DISABLED__ = isAdFree;

    let metaEl = document.querySelector('meta[name="jatt-ads-disabled"]');
    if (!metaEl) {
      metaEl = document.createElement('meta');
      metaEl.setAttribute('name', 'jatt-ads-disabled');
      document.head.appendChild(metaEl);
    }
    metaEl.setAttribute('content', isAdFree ? 'true' : 'false');

    if (isAdFree) {
      purgeAllMonetagElements();

      const observer = new MutationObserver(() => {
        purgeAllMonetagElements();
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });

      return () => {
        observer.disconnect();
      };
    }

    // Free users only: load Monetag tag if configured in Vite env
    const scriptUrl = (import.meta.env.VITE_MONETAG_SCRIPT_URL as string | undefined) ?? '';
    const zoneId = (import.meta.env.VITE_MONETAG_ZONE_ID as string | undefined) ?? '';
    const cleanUrl = scriptUrl.trim();

    if (!isSafeHttpsAdScriptUrl(cleanUrl)) {
      return;
    }

    const existingScripts = Array.from(
      document.querySelectorAll('script[data-monetag="free-tier"]')
    );
    if (existingScripts.some((el) => el.getAttribute('src') === cleanUrl)) return;

    const script = document.createElement('script');
    script.src = cleanUrl;
    script.async = true;
    script.setAttribute('data-cfasync', 'false');
    script.setAttribute('data-monetag', 'free-tier');
    if (zoneId.trim()) {
      script.setAttribute('data-zone', zoneId.trim().replace(/[^a-zA-Z0-9_-]/g, ''));
    }
    document.head.appendChild(script);

    return () => {
      script.remove();
    };
  }, [isAdFree]);

  return null;
}

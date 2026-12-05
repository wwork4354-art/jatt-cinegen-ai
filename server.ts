import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  generateLipSyncVideo,
  generateSmartMultiEngineVideo,
  getCachedHfVideo,
  getCachedRefImage,
  type HfAspectRatio,
  type HfVideoMode,
} from './server/hfVideoService.ts';
import {
  buildVideoNegativePrompt,
  detectPersonOrCharacter,
  enhanceTextToVideoPromptFraming,
  injectVideoContentTypePrompt,
  isCloseUpRequested,
  normalizeVideoContentType,
  type VideoContentTypeId,
} from './shared/videoPromptFraming.ts';
import {
  isSafeMediaDataUrl,
  redactSecrets,
  validateExternalEndpointUrl,
  validateSafePromptAndScript,
} from './shared/securityShield.ts';
import {
  extractSpokenScript,
  getLocalizedFallbackSpeech,
  resolveVoiceDialectProfile,
  type VoiceDialectProfile,
} from './shared/dialogueExtractor.ts';
import {
  approvePaymentRequest,
  consumeGenerationQuota,
  createAdminVoucherWithSupabaseSync,
  expireClientSubscriptionOnServer,
  extractTokenFromHeaders,
  getAdminEngineKeys,
  getLatestPaymentForClient,
  getOrEvaluateClientSubscription,
  grantAdminVipForDevice,
  isDeviceOrClientProActive,
  issueAdminSessionToken,
  listAllPaymentsAndVouchers,
  redeemVoucherCodeWithSupabaseCheck,
  rejectPaymentRequest,
  resolveServerApiKey,
  revokeAdminSessionToken,
  revokeAdminVipForDevice,
  saveAdminEngineKeys,
  submitPaymentRequest,
  verifyAdminSessionToken,
  type StoredEngineKeys,
} from './server/subscriptionStore.ts';
import {
  PRO_DURATION_LOCKED_MESSAGE,
  type PaymentMethod,
} from './shared/subscriptionTypes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

type StudioMode = 'text-to-image' | 'text-to-video' | 'image-to-video';
type AspectRatio = '16:9' | '9:16' | '1:1';
type StylePreset = 'realistic' | 'anime' | '3d-render' | 'cinematic' | 'none';

function getGeminiClient(overrideKey?: string): GoogleGenAI {
  const apiKey = resolveServerApiKey(
    overrideKey,
    'geminiKey',
    'GEMINI_API_KEY',
    'VITE_GEMINI_API_KEY'
  );
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a free-tier Gemini API key or Together AI key in Engine Settings to use Magic Enhance Prompt.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Dedicated v1beta client for Gemini 3.8 TTS (SDK 3.x defaults to v1 which rejects speechMetadata/speechConfig)
let cachedDefaultTtsKey = '';
let cachedDefaultTtsClient: GoogleGenAI | null = null;

function getGeminiTtsClient(overrideKey?: string): GoogleGenAI | null {
  const apiKey = resolveServerApiKey(
    overrideKey,
    'geminiKey',
    'GEMINI_API_KEY',
    'VITE_GEMINI_API_KEY'
  );
  if (!apiKey) return null;
  if (cachedDefaultTtsClient && cachedDefaultTtsKey === apiKey) {
    return cachedDefaultTtsClient;
  }
  cachedDefaultTtsKey = apiKey;
  cachedDefaultTtsClient = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return cachedDefaultTtsClient;
}

async function adaptSpokenLineForDialect(params: {
  script: string;
  profile: VoiceDialectProfile;
  extractionMode?: 'explicit-dialogue' | 'quoted-dialogue' | 'scene-narration';
  geminiKey?: string;
  groqKey?: string;
  openRouterKey?: string;
  togetherKey?: string;
}): Promise<string> {
  const { script, profile, extractionMode, geminiKey, groqKey, openRouterKey, togetherKey } = params;
  const trimmed = script.trim();
  const isNonEnglish = profile.id !== 'en';
  if (!trimmed) {
    return isNonEnglish ? getLocalizedFallbackSpeech(profile.id) : trimmed;
  }

  const hasLatinWords = /\b[a-zA-Z]{2,}\b/.test(trimmed);
  const hasNonAscii = /[^\x20-\x7E\r\n\t]/.test(trimmed);
  const alreadyMatchesTargetScript = profile.requiredScriptPattern
    ? profile.requiredScriptPattern.test(trimmed) && !hasLatinWords
    : !hasNonAscii;

  if (!isNonEnglish && alreadyMatchesTargetScript) {
    return trimmed;
  }
  if (isNonEnglish && alreadyMatchesTargetScript) {
    return trimmed;
  }
  if (profile.id === 'en' && !hasNonAscii) {
    return trimmed;
  }

  const systemPrompt = `You are a native ${profile.englishName} voiceover & dialogue writer. ${profile.dialectAdaptationRule} CRITICAL: Write 100% purely in ${profile.scriptName}. Transliterate every name or word phonetically into ${profile.scriptName} — NEVER output a single English or Latin letter (A-Z), no quotes, no stage directions, no camera notes, and no markdown.`;
  const userPrompt =
    extractionMode === 'scene-narration' && isNonEnglish
      ? `Based on this video scene description, write ONE short, expressive spoken line / character dialogue (8 to 20 words) strictly in ${profile.englishName} (${profile.scriptName}) matching the mood and action. Never output any English/Latin word: ${trimmed}`
      : `Adapt/translate this spoken line strictly into ${profile.englishName} (${profile.scriptName}). Never output any English/Latin word: ${trimmed}`;

  const normalizeDialectCandidate = (text: string): string | null => {
    const clean = text.trim().replace(/^["'“”]+|["'“”]+$/g, '');
    if (!clean) return null;
    if (!isNonEnglish) return clean;
    const hasScript = profile.requiredScriptPattern
      ? profile.requiredScriptPattern.test(clean)
      : /[^\x20-\x7E\r\n\t]/.test(clean);
    if (!hasScript) return null;
    if (!/\b[a-zA-Z]{2,}\b/.test(clean)) return clean;

    const stripped = clean
      .replace(/\b[a-zA-Z0-9_]{2,}\b/g, ' ')
      .replace(/[A-Za-z]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!stripped || stripped.length < 4) return null;
    const stillHasScript = profile.requiredScriptPattern
      ? profile.requiredScriptPattern.test(stripped)
      : /[^\x20-\x7E\r\n\t]/.test(stripped);
    return stillHasScript && !/\b[a-zA-Z]{2,}\b/.test(stripped) ? stripped : null;
  };

  const resolvedGeminiKey = resolveServerApiKey(
    geminiKey,
    'geminiKey',
    'GEMINI_API_KEY',
    'VITE_GEMINI_API_KEY'
  );
  if (resolvedGeminiKey) {
    try {
      const ai = getGeminiClient(resolvedGeminiKey);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: systemPrompt,
        },
      });
      const candidate = normalizeDialectCandidate(response.text ?? '');
      if (candidate) return candidate;
    } catch {
      // Fall through to secondary LLMs or Google Translate fallback
    }
  }

  const resolvedGroqKey = resolveServerApiKey(
    groqKey,
    'groqKey',
    'VITE_XAI_API_KEY',
    'XAI_API_KEY',
    'VITE_GROQ_API_KEY',
    'GROQ_API_KEY'
  );
  if (resolvedGroqKey) {
    try {
      const rawGroq = await enhancePromptWithGroq({
        groqKey: resolvedGroqKey,
        systemPrompt,
        userPrompt,
        maxTokens: 180,
        temperature: 0.35,
      });
      const candidate = normalizeDialectCandidate(rawGroq);
      if (candidate) return candidate;
    } catch {
      // Fall through
    }
  }

  const resolvedOpenRouterKey = resolveServerApiKey(
    openRouterKey,
    'openRouterKey',
    'VITE_OPENROUTER_API_KEY',
    'OPENROUTER_API_KEY'
  );
  if (resolvedOpenRouterKey) {
    try {
      const rawOr = await enhancePromptWithOpenRouter({
        openRouterKey: resolvedOpenRouterKey,
        systemPrompt,
        userPrompt,
        maxTokens: 180,
        temperature: 0.35,
      });
      const candidate = normalizeDialectCandidate(rawOr);
      if (candidate) return candidate;
    } catch {
      // Fall through
    }
  }

  const resolvedTogetherKey = resolveServerApiKey(
    togetherKey,
    'togetherKey',
    'VITE_TOGETHER_API_KEY',
    'TOGETHER_API_KEY'
  );
  if (resolvedTogetherKey) {
    try {
      const rawTogether = await enhancePromptWithTogetherAi({
        togetherKey: resolvedTogetherKey,
        systemPrompt,
        userPrompt,
        maxTokens: 180,
        temperature: 0.35,
      });
      const candidate = normalizeDialectCandidate(rawTogether);
      if (candidate) return candidate;
    } catch {
      // Fall through
    }
  }

  // Zero-key free Google Translate gtx fallback so Urdu/Punjabi/Saraiki/Hindi never fall back to English voice
  try {
    const gtxController = new AbortController();
    const gtxTimer = setTimeout(() => gtxController.abort(), 4500);
    const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
      profile.gtxTranslateCode
    )}&dt=t&q=${encodeURIComponent(trimmed)}`;
    const gtxRes = await fetch(gtxUrl, { signal: gtxController.signal });
    clearTimeout(gtxTimer);
    if (gtxRes.ok) {
      const parsed = (await gtxRes.json()) as unknown[];
      if (Array.isArray(parsed?.[0])) {
        const segments = (parsed[0] as unknown[])
          .map((row) => (Array.isArray(row) && typeof row[0] === 'string' ? row[0] : ''))
          .join('')
          .trim();
        const candidate = normalizeDialectCandidate(segments);
        if (candidate) {
          return candidate;
        }
      }
    }
  } catch {
    // Fall through to strict localized non-English dialogue fallback below
  }

  // Strictly disable English narrator fallback when any non-English language is selected
  if (isNonEnglish) {
    const validatedInput = normalizeDialectCandidate(trimmed);
    if (validatedInput) return validatedInput;
    return getLocalizedFallbackSpeech(profile.id);
  }

  return trimmed;
}

async function callOpenAiCompatibleChat(params: {
  url: string;
  apiKey: string;
  models: string[];
  systemPrompt: string;
  userPrompt: string;
  extraHeaders?: Record<string, string>;
  maxTokens?: number;
  temperature?: number;
  label: string;
}): Promise<string> {
  const {
    url,
    apiKey,
    models,
    systemPrompt,
    userPrompt,
    extraHeaders,
    maxTokens = 200,
    temperature = 0.7,
    label,
  } = params;
  let lastError = `${label} unavailable`;

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          ...(extraHeaders ?? {}),
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          max_tokens: maxTokens,
          temperature,
        }),
      });
      clearTimeout(timer);
      if (!res.ok) {
        lastError = `${label} HTTP ${res.status}`;
        if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) {
          throw new Error(lastError);
        }
        continue;
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = (data.choices?.[0]?.message?.content ?? '')
        .trim()
        .replace(/^["']|["']$/g, '');
      if (text) return text;
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err.message : lastError;
      if (
        lastError.includes('401') ||
        lastError.includes('402') ||
        lastError.includes('403') ||
        lastError.includes('429')
      ) {
        throw new Error(lastError);
      }
    }
  }

  throw new Error(lastError);
}

async function enhancePromptWithGroq(params: {
  groqKey: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  const key = params.groqKey.trim();
  const isXaiGrok = key.startsWith('xai-');
  return callOpenAiCompatibleChat({
    url: isXaiGrok
      ? 'https://api.x.ai/v1/chat/completions'
      : 'https://api.groq.com/openai/v1/chat/completions',
    apiKey: key,
    models: isXaiGrok
      ? ['grok-3-mini', 'grok-2-latest']
      : ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    maxTokens: params.maxTokens,
    temperature: params.temperature,
    label: isXaiGrok ? 'Grok xAI' : 'Groq AI',
  });
}

async function enhancePromptWithOpenRouter(params: {
  openRouterKey: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  return callOpenAiCompatibleChat({
    url: 'https://openrouter.ai/api/v1/chat/completions',
    apiKey: params.openRouterKey,
    models: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen-2.5-72b-instruct:free',
      'mistralai/mistral-7b-instruct:free',
    ],
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    extraHeaders: {
      'X-Title': 'Jatt CineGen AI',
    },
    maxTokens: params.maxTokens,
    temperature: params.temperature,
    label: 'OpenRouter AI',
  });
}

async function enhancePromptWithTogetherAi(params: {
  togetherKey: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  return callOpenAiCompatibleChat({
    url: 'https://api.together.ai/v1/chat/completions',
    apiKey: params.togetherKey,
    models: [
      'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'Qwen/Qwen2.5-72B-Instruct-Turbo',
      'meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo',
    ],
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    maxTokens: params.maxTokens,
    temperature: params.temperature,
    label: 'Together AI',
  });
}

function parseGeminiErrorMessage(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY is not configured')) {
    return { status: 400, message: raw };
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key is invalid or missing permissions. Please verify your key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Gemini free-tier rate limit reached. Please wait a moment and try again.',
    };
  }
  return { status: 500, message: redactSecrets(raw) || 'Unexpected server error.' };
}

const ipRateBuckets = new Map<string, number[]>();
const API_RATE_WINDOW_MS = 60_000;
const API_RATE_MAX_HITS = 35;

function enforceApiRateLimit(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const forwarded = typeof req.headers['x-forwarded-for'] === 'string'
    ? req.headers['x-forwarded-for'].split(',')[0].trim()
    : '';
  const clientIp = forwarded || req.ip || 'unknown';
  const now = Date.now();
  const prev = ipRateBuckets.get(clientIp) ?? [];
  const active = prev.filter((ts) => now - ts < API_RATE_WINDOW_MS);

  if (active.length >= API_RATE_MAX_HITS) {
    const oldest = active[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((oldest + API_RATE_WINDOW_MS - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({
      error: `Rate limit exceeded. Too many AI requests from this client — retry in ${retryAfter}s.`,
    });
    return;
  }

  active.push(now);
  ipRateBuckets.set(clientIp, active);
  if (ipRateBuckets.size > 2000) {
    for (const [key, list] of ipRateBuckets.entries()) {
      if (list.every((ts) => now - ts >= API_RATE_WINDOW_MS)) {
        ipRateBuckets.delete(key);
      }
    }
  }
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://*.run.app http://localhost:*"
    );
    next();
  });
  app.use(express.json({ limit: '50mb' }));
  app.use(
    [
      '/api/admin/verify-vault-pin',
      '/api/admin/session',
      '/api/admin/payments',
      '/api/admin/vouchers',
      '/api/admin/engine-keys',
      '/api/payments/submit',
      '/api/vouchers/redeem',
      '/api/subscription',
      '/api/enhance-prompt',
      '/api/generate-dialogue',
      '/api/translate-prompt',
      '/api/transcribe-audio',
      '/api/expand-scenes',
      '/api/generate',
      '/api/media',
      '/api/tts-audio',
      '/api/check-backend',
    ],
    enforceApiRateLimit
  );

  const ADMIN_VAULT_SALT = 'jatt-cinegen-vault-v1';
  const DEFAULT_ADMIN_SHA256_HEX_PRIMARY =
    'c21116d17961424a60b0e2a58445e0bee2c5d2cc3a7a00a56471d376eb0eae44';
  const DEFAULT_ADMIN_SHA256_HEX_COMPACT =
    'b1e7db3b3873f79019d5ae013823816e4dc46fef1445eba1a3375212ac0a18af';
  const ADMIN_MAX_FAILED_ATTEMPTS = 3;
  const ADMIN_LOCKOUT_MS = 24 * 60 * 60 * 1000;
  const adminAttemptTrackers = new Map<string, { attempts: number; lockedUntil: number }>();

  app.post('/api/admin/verify-vault-pin', (req, res) => {
    const forwarded =
      typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : '';
    const clientIp = forwarded || req.ip || 'unknown';
    const body = (req.body || {}) as {
      password?: unknown;
      pin?: unknown;
      clientId?: unknown;
      deviceFingerprint?: unknown;
    };
    const clientId = typeof body.clientId === 'string' ? body.clientId : '';
    const deviceFingerprint =
      typeof body.deviceFingerprint === 'string' ? body.deviceFingerprint : '';

    const trackerKeys = [`ip:${clientIp}`];
    if (deviceFingerprint) {
      trackerKeys.push(`fp:${deviceFingerprint}`);
    }

    const now = Date.now();
    for (const key of trackerKeys) {
      const entry = adminAttemptTrackers.get(key);
      if (entry && entry.lockedUntil > now) {
        const retryAfterSeconds = Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000));
        res.status(403).json({
          unlocked: false,
          locked: true,
          attemptsRemaining: 0,
          error: 'Access Denied: Locked for 24 hours after 3 failed attempts.',
          retryAfterSeconds,
        });
        return;
      }
      if (entry && entry.lockedUntil > 0 && entry.lockedUntil <= now) {
        adminAttemptTrackers.delete(key);
      }
    }

    const rawSecret =
      typeof body.password === 'string'
        ? body.password.trim()
        : typeof body.pin === 'string'
        ? body.pin.trim()
        : '';

    const expectedHashBufs: Buffer[] = [
      Buffer.from(DEFAULT_ADMIN_SHA256_HEX_PRIMARY, 'hex'),
      Buffer.from(DEFAULT_ADMIN_SHA256_HEX_COMPACT, 'hex'),
    ];
    const envSecret = (process.env.ADMIN_VAULT_PIN || '').trim();
    if (envSecret) {
      expectedHashBufs.push(
        crypto
          .createHash('sha256')
          .update(`${ADMIN_VAULT_SALT}:${envSecret}`, 'utf8')
          .digest()
      );
    }
    const submittedHashBuf = rawSecret
      ? crypto
          .createHash('sha256')
          .update(`${ADMIN_VAULT_SALT}:${rawSecret}`, 'utf8')
          .digest()
      : Buffer.alloc(32);

    let isMatch = false;
    if (rawSecret.length > 0) {
      for (const expectedBuf of expectedHashBufs) {
        if (
          submittedHashBuf.length === expectedBuf.length &&
          crypto.timingSafeEqual(submittedHashBuf, expectedBuf)
        ) {
          isMatch = true;
        }
      }
    }

    if (!isMatch) {
      let maxAttempts = 0;
      for (const key of trackerKeys) {
        const prev = adminAttemptTrackers.get(key) ?? { attempts: 0, lockedUntil: 0 };
        const nextAttempts = prev.attempts + 1;
        maxAttempts = Math.max(maxAttempts, nextAttempts);
        const lockedUntil =
          nextAttempts >= ADMIN_MAX_FAILED_ATTEMPTS ? now + ADMIN_LOCKOUT_MS : 0;
        adminAttemptTrackers.set(key, { attempts: nextAttempts, lockedUntil });
      }

      const isNowLocked = maxAttempts >= ADMIN_MAX_FAILED_ATTEMPTS;
      const retryAfterSeconds = isNowLocked
        ? Math.ceil(ADMIN_LOCKOUT_MS / 1000)
        : 0;
      const attemptsRemaining = Math.max(0, ADMIN_MAX_FAILED_ATTEMPTS - maxAttempts);

      res.status(403).json({
        unlocked: false,
        locked: isNowLocked,
        attemptsRemaining,
        error: isNowLocked
          ? 'Access Denied: Locked for 24 hours after 3 failed attempts.'
          : `Incorrect Master Password. ${attemptsRemaining} ${
              attemptsRemaining === 1 ? 'attempt' : 'attempts'
            } remaining.`,
        retryAfterSeconds,
      });
      return;
    }

    for (const key of trackerKeys) {
      adminAttemptTrackers.delete(key);
    }

    const subscription =
      clientId || deviceFingerprint
        ? grantAdminVipForDevice(clientId, deviceFingerprint)
        : undefined;
    const adminToken = issueAdminSessionToken();
    const isHttpsReq =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      isProduction;
    const cookieFlags = isHttpsReq
      ? 'Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=2592000'
      : 'Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000';
    res.setHeader(
      'Set-Cookie',
      `jatt_admin_session=${encodeURIComponent(adminToken)}; ${cookieFlags}`
    );
    res.json({ unlocked: true, adminToken, subscription });
  });

  app.post('/api/admin/logout', (req, res) => {
    revokeAdminSessionToken(req.headers.authorization, req.headers.cookie);
    const isHttpsReq =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      isProduction;
    const clearFlags = isHttpsReq
      ? 'Path=/; HttpOnly; SameSite=None; Secure; Partitioned; Max-Age=0'
      : 'Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
    res.setHeader('Set-Cookie', `jatt_admin_session=; ${clearFlags}`);
    const body = (req.body || {}) as {
      clientId?: unknown;
      deviceFingerprint?: unknown;
      clearAdminVip?: unknown;
    };
    if (body.clearAdminVip === true) {
      const clientId = typeof body.clientId === 'string' ? body.clientId : '';
      const deviceFingerprint =
        typeof body.deviceFingerprint === 'string' ? body.deviceFingerprint : '';
      if (clientId || deviceFingerprint) {
        const subscription = revokeAdminVipForDevice(clientId, deviceFingerprint);
        res.json({ ok: true, subscription });
        return;
      }
    }
    res.json({ ok: true });
  });

  // Subscription & JazzCash / EasyPaisa Payment Verification APIs
  app.get('/api/subscription/status', (req, res) => {
    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : '';
    const deviceFingerprint =
      typeof req.query.deviceFingerprint === 'string' ? req.query.deviceFingerprint : '';
    const proToken =
      typeof req.headers['x-pro-token'] === 'string'
        ? req.headers['x-pro-token']
        : typeof req.query.proToken === 'string'
        ? req.query.proToken
        : undefined;
    const subscription = getOrEvaluateClientSubscription(
      clientId,
      deviceFingerprint,
      proToken
    );
    const latestPayment = getLatestPaymentForClient(clientId, deviceFingerprint);
    res.json({
      subscription,
      latestPayment: latestPayment
        ? {
            id: latestPayment.id,
            status: latestPayment.status,
            tid: latestPayment.tid,
            paymentMethod: latestPayment.paymentMethod,
            amountPkr: latestPayment.amountPkr,
            createdAt: latestPayment.createdAt,
            reviewedAt: latestPayment.reviewedAt,
            adminNote: latestPayment.adminNote ?? null,
          }
        : null,
    });
  });

  app.post('/api/subscription/consume', (req, res) => {
    const body = (req.body || {}) as {
      clientId?: string;
      deviceFingerprint?: string;
      duration?: '5s' | '10m' | '10s' | '15s';
      kind?: 'video' | 'image';
      proToken?: string;
    };
    const proToken =
      (typeof req.headers['x-pro-token'] === 'string' && req.headers['x-pro-token']) ||
      (typeof body.proToken === 'string' ? body.proToken : undefined);
    const normalizedDuration =
      body.duration === '10m' || body.duration === '10s' || body.duration === '15s'
        ? '10m'
        : '5s';
    const result = consumeGenerationQuota({
      clientId: typeof body.clientId === 'string' ? body.clientId : '',
      deviceFingerprint:
        typeof body.deviceFingerprint === 'string' ? body.deviceFingerprint : '',
      duration: normalizedDuration,
      kind: body.kind === 'image' ? 'image' : 'video',
      proToken,
    });

    if (!result.allowed) {
      res.status(403).json({
        allowed: false,
        reason: result.reason,
        error: result.message,
        subscription: result.subscription,
      });
      return;
    }

    res.json({
      allowed: true,
      subscription: result.subscription,
    });
  });

  app.post('/api/subscription/expire', (req, res) => {
    const body = (req.body || {}) as { clientId?: unknown; deviceFingerprint?: unknown };
    const clientId = typeof body.clientId === 'string' ? body.clientId : '';
    const deviceFingerprint =
      typeof body.deviceFingerprint === 'string' ? body.deviceFingerprint : '';
    const subscription = expireClientSubscriptionOnServer(clientId, deviceFingerprint);
    res.json({ subscription });
  });

  app.post('/api/payments/submit', (req, res) => {
    const body = (req.body || {}) as {
      clientId?: string;
      deviceFingerprint?: string;
      payerName?: string;
      paymentMethod?: PaymentMethod;
      senderPhone?: string;
      tid?: string;
      screenshotDataUrl?: string | null;
    };

    const result = submitPaymentRequest({
      clientId: body.clientId || '',
      deviceFingerprint: body.deviceFingerprint || '',
      payerName: body.payerName || '',
      paymentMethod:
        body.paymentMethod === 'easypaisa'
          ? 'easypaisa'
          : body.paymentMethod === 'nayapay'
          ? 'nayapay'
          : 'jazzcash',
      senderPhone: body.senderPhone || '',
      tid: body.tid || '',
      screenshotDataUrl: body.screenshotDataUrl ?? null,
    });

    if (!result.ok || !result.record) {
      res.status(400).json({ error: result.error || 'Could not submit payment request.' });
      return;
    }

    res.status(201).json({
      ok: true,
      payment: {
        id: result.record.id,
        status: result.record.status,
        tid: result.record.tid,
        paymentMethod: result.record.paymentMethod,
        amountPkr: result.record.amountPkr,
        createdAt: result.record.createdAt,
      },
    });
  });

  app.post('/api/vouchers/redeem', async (req, res) => {
    const body = (req.body || {}) as {
      code?: string;
      clientId?: string;
      deviceFingerprint?: string;
      boundDeviceId?: string;
    };
    const result = await redeemVoucherCodeWithSupabaseCheck(
      body.code || '',
      body.clientId || '',
      body.deviceFingerprint || '',
      body.boundDeviceId || ''
    );
    if (!result.ok || !result.subscription) {
      const status = result.expired
        ? 410
        : result.lockedToOtherDevice
        ? 403
        : result.alreadyUsed
        ? 409
        : 400;
      res.status(status).json({
        error: result.error || 'Code Expired or already used.',
        alreadyUsed: Boolean(result.alreadyUsed),
        expired: Boolean(result.expired),
        lockedToOtherDevice: Boolean(result.lockedToOtherDevice),
      });
      return;
    }
    res.json({
      ok: true,
      alreadyLockedSameDevice: Boolean(result.alreadyLockedSameDevice),
      proActivationToken: result.proActivationToken || result.subscription.proActivationToken || null,
      subscription: result.subscription,
    });
  });

  const requireAdminAuth = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    const { token, viaCookie } = extractTokenFromHeaders(
      req.headers.authorization,
      req.headers.cookie
    );
    if (!token || !verifyAdminSessionToken(token)) {
      res.status(401).json({ error: 'Access Denied: Admin authentication required.' });
      return;
    }
    if (viaCookie && req.method !== 'GET' && req.method !== 'HEAD') {
      const host = (req.headers.host || '').split(':')[0].toLowerCase();
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer : '';
      const sourceUrl = originHeader || refererHeader;
      if (sourceUrl && host) {
        try {
          const parsedOriginHost = new URL(sourceUrl).hostname.toLowerCase();
          if (parsedOriginHost !== host) {
            res.status(403).json({ error: 'Cross-origin cookie mutation blocked.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'Invalid request origin.' });
          return;
        }
      }
    }
    next();
  };

  app.get('/api/admin/payments', requireAdminAuth, (_req, res) => {
    const data = listAllPaymentsAndVouchers();
    res.json(data);
  });

  app.post('/api/admin/payments/:id/approve', requireAdminAuth, (req, res) => {
    const paymentId = String(req.params.id || '').trim();
    const result = approvePaymentRequest(paymentId);
    if (!result.ok) {
      res.status(404).json({ error: result.error || 'Payment request not found.' });
      return;
    }
    res.json(result);
  });

  app.post('/api/admin/payments/:id/reject', requireAdminAuth, (req, res) => {
    const paymentId = String(req.params.id || '').trim();
    const note =
      typeof (req.body as { note?: unknown })?.note === 'string'
        ? (req.body as { note: string }).note
        : undefined;
    const result = rejectPaymentRequest(paymentId, note);
    if (!result.ok) {
      res.status(404).json({ error: result.error || 'Payment request not found.' });
      return;
    }
    res.json(result);
  });

  app.get('/api/admin/session', requireAdminAuth, (req, res) => {
    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : '';
    const deviceFingerprint =
      typeof req.query.deviceFingerprint === 'string' ? req.query.deviceFingerprint : '';
    const subscription =
      clientId || deviceFingerprint
        ? grantAdminVipForDevice(clientId, deviceFingerprint)
        : undefined;
    res.json({ valid: true, subscription });
  });

  app.post('/api/admin/vouchers/generate', requireAdminAuth, async (req, res) => {
    const body = (req.body || {}) as { note?: unknown; customCode?: unknown };
    const note = typeof body.note === 'string' ? body.note : undefined;
    const customCode = typeof body.customCode === 'string' ? body.customCode : undefined;
    const result = await createAdminVoucherWithSupabaseSync(note, customCode);
    if (!result.ok || !result.voucher) {
      res.status(400).json({ error: result.error || 'Could not create voucher code.' });
      return;
    }
    res.status(201).json({ ok: true, voucher: result.voucher });
  });

  app.get('/api/admin/engine-keys', requireAdminAuth, (_req, res) => {
    res.json(getAdminEngineKeys());
  });

  app.put('/api/admin/engine-keys', requireAdminAuth, (req, res) => {
    const body = (req.body || {}) as {
      keys?: Partial<StoredEngineKeys>;
      customBackendUrl?: string;
    };
    const saved = saveAdminEngineKeys(body.keys || {}, body.customBackendUrl);
    res.json({ ok: true, ...saved });
  });

  // 1. Magic Enhance Prompt using Gemini -> Groq (llama-3.3-70b-versatile) -> OpenRouter (free models) -> Together AI
  app.post('/api/enhance-prompt', async (req, res) => {
    try {
      const {
        prompt,
        mode,
        style,
        cameraMotion,
        voiceLanguageId,
        languageCode,
        geminiKey,
        groqKey,
        openRouterKey,
        togetherKey,
      } = req.body as {
        prompt?: string;
        mode?: StudioMode | 'lip-sync';
        style?: StylePreset;
        cameraMotion?: string;
        voiceLanguageId?: string;
        languageCode?: string;
        geminiKey?: string;
        groqKey?: string;
        openRouterKey?: string;
        togetherKey?: string;
      };

      const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
      if (!promptCheck.safe) {
        res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
        return;
      }
      const cleanPrompt = promptCheck.sanitized.trim();
      if (!cleanPrompt) {
        res.status(400).json({ error: 'Please enter a starting idea before enhancing.' });
        return;
      }

      const effectiveLang = (voiceLanguageId || languageCode || '').trim();
      const isFaisalabadi = effectiveLang === 'pa-FSD';
      const isPakPunjabi = effectiveLang === 'pa-PK';
      const isIndPunjabi = effectiveLang === 'pa-IN' || effectiveLang === 'pa';

      const isLipSync = mode === 'lip-sync';
      const targetFormat = isLipSync
        ? 'a natural, expressive spoken dialogue or song verse (under 45 words) for a talking-portrait video'
        : mode === 'text-to-image'
        ? 'a single high-resolution still photograph or artwork'
        : mode === 'image-to-video'
        ? 'animating a reference image with natural subject movement and camera motion'
        : 'a cohesive cinematic video clip';

      const styleHint = !isLipSync && style && style !== 'none' ? `Target visual style: ${style}.` : '';
      const cameraHint =
        !isLipSync && cameraMotion && mode !== 'text-to-image'
          ? `Desired camera movement: ${cameraMotion}.`
          : '';

      const characterFramingRule =
        !isLipSync &&
        !isFaisalabadi &&
        !isPakPunjabi &&
        !isIndPunjabi &&
        mode !== 'text-to-image' &&
        detectPersonOrCharacter(cleanPrompt) &&
        !isCloseUpRequested(cleanPrompt)
          ? ' Because the scene includes a person or character without a close-up request, include full-body framing from head to toe, wide angle, front-facing view, clear detailed face, and both arms and hands clearly visible.'
          : '';

      let systemPrompt: string;
      if (isFaisalabadi) {
        systemPrompt = isLipSync
          ? 'You are a witty, hilarious Faisalabadi Punjabi comedy writer. Rewrite or expand the user input into one energetic, funny Faisalabadi Punjabi spoken dialogue or playful jugat monologue (under 50 words) written strictly in authentic Shahmukhi (Urdu/Arabic) script. Naturally weave authentic Faisalabadi slang and energetic expressions like "اوئے ہوئے!", "کی گل اے استاد!", "چس آ گئی!", "ات چُک دتی!", "شغل میلہ". Keep humor clean and joyful. Return ONLY the Shahmukhi Punjabi text with no quotes or markdown.'
          : 'You are an expert cinematography director with a hilarious, energetic Faisalabadi Punjabi voice. Rewrite the user input into one vivid, funny, upbeat visual scene prompt (under 75 words) written strictly in Shahmukhi (Urdu/Arabic) Punjabi script, describing rich visual details, lighting, and action with lively Faisalabadi comedy flair and expressions like "اوئے ہوئے!", "کی گل اے استاد!", "چس آ گئی!". Return ONLY the Shahmukhi Punjabi text with no quotes, no preamble, and no markdown.';
      } else if (isPakPunjabi) {
        systemPrompt = isLipSync
          ? 'You are an authentic Pakistani Punjabi script and dialogue writer. Rewrite or expand the user input into one natural, expressive spoken dialogue or short verse under 45 words written strictly in Shahmukhi Punjabi (Urdu/Arabic script). Return ONLY the script text with no quotes or markdown.'
          : 'You are an expert cinematography director. Rewrite the user input into one vivid, cohesive visual scene prompt under 75 words written in Shahmukhi Punjabi (Urdu/Arabic script) focusing on concrete subjects, lighting, and natural motion. Return ONLY the Shahmukhi Punjabi prompt with no quotes or markdown.';
      } else if (isIndPunjabi) {
        systemPrompt = isLipSync
          ? 'You are an authentic Indian Punjabi script and dialogue writer. Rewrite or expand the user input into one natural, expressive spoken dialogue or short verse under 45 words written strictly in Gurmukhi Punjabi script (ਪੰਜਾਬੀ). Return ONLY the script text with no quotes or markdown.'
          : 'You are an expert cinematography director. Rewrite the user input into one vivid, cohesive visual scene prompt under 75 words written in Gurmukhi Punjabi script (ਪੰਜਾਬੀ) focusing on concrete subjects, lighting, and natural motion. Return ONLY the Gurmukhi Punjabi prompt with no quotes or markdown.';
      } else {
        systemPrompt = isLipSync
          ? 'You are a script and dialogue writer. Rewrite or expand the user input into one natural, expressive spoken script or short song verse under 45 words in the same language as the input. Return ONLY the script text with no quotes or markdown.'
          : `You are an expert cinematography and visual prompt director. Rewrite the user input into one vivid, cohesive, production-ready prompt under 75 words. Focus on concrete visual subjects, lighting, atmosphere, lens/texture details, and natural motion when video is requested.${characterFramingRule} Return ONLY the enhanced prompt text with no quotes, no preamble, and no markdown.`;
      }

      const userPrompt = `Enhance this creative prompt for ${targetFormat}: "${cleanPrompt}". ${styleHint} ${cameraHint}`.trim();

      const resolvedGroqKey = resolveServerApiKey(
        groqKey,
        'groqKey',
        'VITE_XAI_API_KEY',
        'XAI_API_KEY',
        'VITE_GROQ_API_KEY',
        'GROQ_API_KEY'
      );
      const resolvedOpenRouterKey = resolveServerApiKey(
        openRouterKey,
        'openRouterKey',
        'VITE_OPENROUTER_API_KEY',
        'OPENROUTER_API_KEY'
      );
      const resolvedTogetherKey = resolveServerApiKey(
        togetherKey,
        'togetherKey',
        'VITE_TOGETHER_API_KEY',
        'TOGETHER_API_KEY'
      );

      let enhancedPrompt = '';
      let lastError: unknown = null;

      try {
        const ai = getGeminiClient(geminiKey);
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: userPrompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction: systemPrompt,
          },
        });
        enhancedPrompt = (response.text ?? '').trim().replace(/^["']|["']$/g, '');
      } catch (err) {
        lastError = err;
      }

      if (!enhancedPrompt && resolvedGroqKey) {
        try {
          enhancedPrompt = await enhancePromptWithGroq({
            groqKey: resolvedGroqKey,
            systemPrompt,
            userPrompt,
            maxTokens: 180,
            temperature: isFaisalabadi ? 0.85 : 0.7,
          });
        } catch (err) {
          lastError = err;
        }
      }

      if (!enhancedPrompt && resolvedOpenRouterKey) {
        try {
          enhancedPrompt = await enhancePromptWithOpenRouter({
            openRouterKey: resolvedOpenRouterKey,
            systemPrompt,
            userPrompt,
            maxTokens: 180,
            temperature: isFaisalabadi ? 0.85 : 0.7,
          });
        } catch (err) {
          lastError = err;
        }
      }

      if (!enhancedPrompt && resolvedTogetherKey) {
        try {
          enhancedPrompt = await enhancePromptWithTogetherAi({
            togetherKey: resolvedTogetherKey,
            systemPrompt,
            userPrompt,
            maxTokens: 180,
            temperature: isFaisalabadi ? 0.85 : 0.7,
          });
        } catch (err) {
          lastError = err;
        }
      }

      if (!enhancedPrompt && isFaisalabadi) {
        enhancedPrompt = isLipSync
          ? `اوئے ہوئے استاد! کی گل اے، آج تاں چس آ گئی اے! ${cleanPrompt} — ہس کے بولو یار، سارا فیصل آباد جھوم اٹھے!`
          : `اوئے ہوئے! کی گل اے استاد، سنیما سٹائل فل روشن منظر: ${cleanPrompt} — چمکدار روشنی، زبردست کیمرہ موشن تے فیصل آبادی شغل میلہ، ات چُک دتی!`;
      }

      if (!enhancedPrompt) {
        if (lastError) throw lastError;
        throw new Error('Model returned an empty prompt enhancement.');
      }

      const hasIndicOrArabicScript = /[\u0600-\u06FF\u0A00-\u0A7F]/.test(enhancedPrompt);
      if ((mode === 'text-to-video' || !mode) && !hasIndicOrArabicScript && !isFaisalabadi && !isPakPunjabi && !isIndPunjabi) {
        enhancedPrompt = enhanceTextToVideoPromptFraming(enhancedPrompt);
      }

      res.json({ enhancedPrompt });
    } catch (error) {
      const parsed = parseGeminiErrorMessage(error);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // 1a-2. Multi-Character AI Dialogue Generator (with automatic Faisalabadi Funny Punjabi support)
  app.post('/api/generate-dialogue', async (req, res) => {
    try {
      const {
        sceneSetting,
        topic,
        voiceLanguageId,
        characters,
        geminiKey,
        groqKey,
        openRouterKey,
        togetherKey,
      } = req.body as {
        sceneSetting?: string;
        topic?: string;
        voiceLanguageId?: string;
        characters?: Array<{ name?: string; gender?: string; ageTone?: string; languageId?: string }>;
        geminiKey?: string;
        groqKey?: string;
        openRouterKey?: string;
        togetherKey?: string;
      };

      const settingCheck = validateSafePromptAndScript(sceneSetting || '', 'Scene setting');
      if (!settingCheck.safe) {
        res.status(400).json({ error: settingCheck.reason || 'Blocked unsafe scene setting.' });
        return;
      }
      const topicCheck = validateSafePromptAndScript(topic || '', 'Dialogue topic');
      if (!topicCheck.safe) {
        res.status(400).json({ error: topicCheck.reason || 'Blocked unsafe dialogue topic.' });
        return;
      }

      const cast = (Array.isArray(characters) ? characters : [])
        .slice(0, 6)
        .map((c, idx) => ({
          name: (c.name || `Character ${idx + 1}`).trim(),
          gender: c.gender || 'neutral',
          ageTone: c.ageTone || 'adult',
          languageId: (c.languageId || voiceLanguageId || 'en').trim(),
        }));

      if (cast.length === 0) {
        res.status(400).json({ error: 'At least one character is required.' });
        return;
      }

      const cleanSetting = settingCheck.sanitized.trim() || 'A lively film location with warm cinematic lighting';
      const cleanTopic = topicCheck.sanitized.trim();
      const usesFaisalabadi =
        voiceLanguageId === 'pa-FSD' || cast.some((c) => c.languageId === 'pa-FSD');
      const usesPakPunjabi =
        voiceLanguageId === 'pa-PK' || cast.some((c) => c.languageId === 'pa-PK');
      const usesIndPunjabi =
        voiceLanguageId === 'pa-IN' || cast.some((c) => c.languageId === 'pa-IN');

      const buildFallbackLines = () => {
        const c1 = cast[0]?.name || 'Ustad';
        const c2 = cast[1]?.name || c1;
        if (usesFaisalabadi) {
          return [
            {
              speakerName: c1,
              dialogue: `اوئے ہوئے ${c2}! کی گل اے استاد، اج تاں گھنٹہ گھر کول وی اینا رش نہیں جنی چس تیری گلاں وچ اے!`,
              sceneAction: `${c1} grins widely and gestures dramatically`,
            },
            {
              speakerName: c2,
              dialogue: `چس آ گئی استاد جی! ${cleanTopic ? cleanTopic + ' — ' : ''}جدوں ساڈی جوڑی میدان وچ آوے، سارا فیصل آباد ات چُک دیندا اے!`,
              sceneAction: `${c2} laughs energetically with witty comedy timing`,
            },
            ...(cast.length > 2
              ? [
                  {
                    speakerName: cast[2].name,
                    dialogue: 'اوئے بس کرو یارو، تہاڈیاں جگتاں سن کے کیمرہ وی ہس پیا اے!',
                    sceneAction: `${cast[2].name} shakes head laughing playfully`,
                  },
                ]
              : [
                  {
                    speakerName: c1,
                    dialogue: 'آہا! ہن چاء منگواؤ تے شغل میلہ شروع کرو، واہ بھئی واہ!',
                    sceneAction: `${c1} claps hands cheerfully`,
                  },
                ]),
          ];
        }
        if (usesPakPunjabi) {
          return [
            {
              speakerName: c1,
              dialogue: `کی حال اے ${c2}؟ اج دا دن بڑا سوہنا اے تے کم وی پورا کمال ہونا چاہیدا اے۔`,
              sceneAction: `${c1} speaks warmly looking directly ahead`,
            },
            {
              speakerName: c2,
              dialogue: `بالکل ٹھیک بھائی جان! ${cleanTopic || 'اسی پوری تیاری نال میدان وچ آئے آں۔'}`,
              sceneAction: `${c2} nods confidently and smiles`,
            },
          ];
        }
        if (usesIndPunjabi) {
          return [
            {
              speakerName: c1,
              dialogue: `ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ${c2} ਜੀ! ਅੱਜ ਮੌਸਮ ਬੜਾ ਸੁਹਾਵਣਾ ਹੈ, ਚਲੋ ਨਵੀਂ ਕਹਾਣੀ ਸ਼ੁਰੂ ਕਰੀਏ।`,
              sceneAction: `${c1} greets warmly on camera`,
            },
            {
              speakerName: c2,
              dialogue: `ਹਾਂਜੀ ਬਿਲਕੁਲ! ${cleanTopic || 'ਅੱਜ ਦਾ ਦਿਨ ਕਮਾਲ ਦਾ ਹੋਣ ਵਾਲਾ ਹੈ।'}`,
              sceneAction: `${c2} smiles and replies enthusiastically`,
            },
          ];
        }
        return cast.map((actor, idx) => ({
          speakerName: actor.name,
          dialogue:
            idx % 2 === 0
              ? cleanTopic || `Stay ready, ${cast[1]?.name || 'team'} — this moment changes everything.`
              : `Loud and clear, ${c1}. Let's bring this scene to life right now.`,
          sceneAction: `${actor.name} delivers line with expressive cinematic emotion`,
        }));
      };

      const styleInstruction = usesFaisalabadi
        ? 'CRITICAL STYLE: Use hilarious, energetic, witty Faisalabadi Funny Punjabi (Shahmukhi/Urdu script) packed with playful jugat-baazi, Faisalabadi banter, and comedic expressions like "اوئے ہوئے!", "کی گل اے استاد!", "چس آ گئی!", "ات چُک دتی!", "شغل میلہ". Keep humor clean and lively.'
        : usesPakPunjabi
        ? 'Write authentic Pakistani Punjabi dialogue strictly in Shahmukhi (Urdu/Arabic) script.'
        : usesIndPunjabi
        ? 'Write authentic Indian Punjabi dialogue strictly in Gurmukhi script (ਪੰਜਾਬੀ).'
        : 'Write each character line in the exact language specified by their languageId (e.g., Urdu in Urdu script, Sindhi in Sindhi script, Tamil in Tamil script, Telugu in Telugu script, English in English).';

      const sysPrompt = `You are a cinema dialogue screenwriter. ${styleInstruction} Return strictly valid JSON: {"lines":[{"speakerName":"...","dialogue":"...","sceneAction":"..."}]} with 2 to 4 crisp spoken lines (max 28 words each) and English sceneAction descriptions.`;
      const usrPrompt = `Scene setting: "${cleanSetting}".${cleanTopic ? ` Story/joke beat: "${cleanTopic}".` : ''} Cast: ${cast
        .map((c) => `${c.name} (${c.gender}, ${c.ageTone}, lang=${c.languageId})`)
        .join(', ')}. Generate engaging back-and-forth dialogue lines.`;

      const resolvedGroqKey = resolveServerApiKey(
        groqKey,
        'groqKey',
        'VITE_GROQ_API_KEY',
        'GROQ_API_KEY'
      );
      const resolvedOpenRouterKey = resolveServerApiKey(
        openRouterKey,
        'openRouterKey',
        'VITE_OPENROUTER_API_KEY',
        'OPENROUTER_API_KEY'
      );
      const resolvedTogetherKey = resolveServerApiKey(
        togetherKey,
        'togetherKey',
        'VITE_TOGETHER_API_KEY',
        'TOGETHER_API_KEY'
      );
      const resolvedGeminiKey = resolveServerApiKey(
        geminiKey,
        'geminiKey',
        'GEMINI_API_KEY',
        'VITE_GEMINI_API_KEY'
      );

      let generatedLines: Array<{ speakerName: string; dialogue: string; sceneAction: string }> | null = null;

      const parseJsonLines = (rawText: string) => {
        const match = rawText.match(/\{[\s\S]*\}/);
        if (!match) return null;
        const parsed = JSON.parse(match[0]) as {
          lines?: Array<{ speakerName?: string; dialogue?: string; sceneAction?: string }>;
        };
        if (!Array.isArray(parsed.lines) || parsed.lines.length === 0) return null;
        const cleaned = parsed.lines
          .filter((l) => l && typeof l.dialogue === 'string' && l.dialogue.trim().length > 0)
          .slice(0, 6)
          .map((l, idx) => ({
            speakerName: (l.speakerName || cast[idx % cast.length].name).trim(),
            dialogue: String(l.dialogue).trim(),
            sceneAction: (l.sceneAction || `${cast[idx % cast.length].name} speaks expressively`).trim(),
          }));
        return cleaned.length > 0 ? cleaned : null;
      };

      if (resolvedGeminiKey) {
        try {
          const ai = getGeminiClient(resolvedGeminiKey);
          const response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: usrPrompt,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              systemInstruction: sysPrompt,
            },
          });
          generatedLines = parseJsonLines((response.text ?? '').trim());
        } catch {
          // Fall through
        }
      }

      if (!generatedLines && resolvedGroqKey) {
        try {
          const raw = await enhancePromptWithGroq({
            groqKey: resolvedGroqKey,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            maxTokens: 380,
            temperature: usesFaisalabadi ? 0.9 : 0.75,
          });
          generatedLines = parseJsonLines(raw);
        } catch {
          // Fall through
        }
      }

      if (!generatedLines && resolvedOpenRouterKey) {
        try {
          const raw = await enhancePromptWithOpenRouter({
            openRouterKey: resolvedOpenRouterKey,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            maxTokens: 380,
            temperature: usesFaisalabadi ? 0.9 : 0.75,
          });
          generatedLines = parseJsonLines(raw);
        } catch {
          // Fall through
        }
      }

      if (!generatedLines && resolvedTogetherKey) {
        try {
          const raw = await enhancePromptWithTogetherAi({
            togetherKey: resolvedTogetherKey,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            maxTokens: 380,
            temperature: usesFaisalabadi ? 0.9 : 0.75,
          });
          generatedLines = parseJsonLines(raw);
        } catch {
          // Fall through
        }
      }

      res.json({
        lines: generatedLines || buildFallbackLines(),
        styleUsed: usesFaisalabadi ? 'pa-FSD' : usesPakPunjabi ? 'pa-PK' : usesIndPunjabi ? 'pa-IN' : voiceLanguageId || 'auto',
      });
    } catch (error) {
      const parsed = parseGeminiErrorMessage(error);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // 1b. Translate multilingual voice/text prompt into vivid English (Gemini -> Groq Llama -> OpenRouter -> Google GTX)
  app.post('/api/translate-prompt', async (req, res) => {
    try {
      const { prompt, sourceLanguage, translateHintCode, geminiKey, groqKey, openRouterKey } =
        req.body as {
          prompt?: string;
          sourceLanguage?: string;
          translateHintCode?: string;
          geminiKey?: string;
          groqKey?: string;
          openRouterKey?: string;
        };

      const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
      if (!promptCheck.safe) {
        res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
        return;
      }
      const cleanPrompt = promptCheck.sanitized.trim();
      if (!cleanPrompt) {
        res.status(400).json({ error: 'Prompt is required.' });
        return;
      }

      const hasNonAscii = /[^\x20-\x7E\r\n\t]/.test(cleanPrompt);
      if (!hasNonAscii && (!sourceLanguage || sourceLanguage === 'English')) {
        res.json({ translatedPrompt: cleanPrompt, wasTranslated: false });
        return;
      }

      const langNote = sourceLanguage ? ` (spoken/written in ${sourceLanguage})` : '';
      const sysPrompt =
        'You are a multilingual translator specializing in South Asian, Middle Eastern, East Asian, and European languages (including Urdu, Gurmukhi Punjabi pa-IN, Shahmukhi Punjabi pa-PK, Faisalabadi Funny Punjabi slang & jugat-baazi pa-FSD, Saraiki, Pashto, Balochi, Sindhi, Tamil, Telugu, Hindi, Bengali, Persian, Arabic, Marathi, Sanskrit, Russian, Chinese). Translate accurately to natural descriptive English. Return ONLY the translated English text.';
      const usrPrompt = `Translate this visual image/video generation prompt${langNote} into clear, vivid, natural English suitable for an AI image/video generator. If it is already English, refine grammar slightly without losing any meaning. Return ONLY the English prompt with no quotes or explanation:\n\n${cleanPrompt}`;

      const resolvedGeminiForTranslate = resolveServerApiKey(
        geminiKey,
        'geminiKey',
        'GEMINI_API_KEY',
        'VITE_GEMINI_API_KEY'
      );
      if (resolvedGeminiForTranslate) {
        try {
          const ai = getGeminiClient(resolvedGeminiForTranslate);
          const response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: usrPrompt,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              systemInstruction: sysPrompt,
            },
          });

          const translated = (response.text ?? '').trim().replace(/^["']|["']$/g, '');
          if (translated) {
            res.json({ translatedPrompt: translated, wasTranslated: translated !== cleanPrompt });
            return;
          }
        } catch {
          // Fall through to Groq / OpenRouter / Google GTX
        }
      }

      const resolvedGroqKey = resolveServerApiKey(
        groqKey,
        'groqKey',
        'VITE_GROQ_API_KEY',
        'GROQ_API_KEY'
      );
      if (resolvedGroqKey) {
        try {
          const translated = await enhancePromptWithGroq({
            groqKey: resolvedGroqKey,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            maxTokens: 220,
            temperature: 0.2,
          });
          if (translated) {
            res.json({ translatedPrompt: translated, wasTranslated: translated !== cleanPrompt });
            return;
          }
        } catch {
          // Fall through to OpenRouter
        }
      }

      const resolvedOpenRouterKey = resolveServerApiKey(
        openRouterKey,
        'openRouterKey',
        'VITE_OPENROUTER_API_KEY',
        'OPENROUTER_API_KEY'
      );
      if (resolvedOpenRouterKey) {
        try {
          const translated = await enhancePromptWithOpenRouter({
            openRouterKey: resolvedOpenRouterKey,
            systemPrompt: sysPrompt,
            userPrompt: usrPrompt,
            maxTokens: 220,
            temperature: 0.2,
          });
          if (translated) {
            res.json({ translatedPrompt: translated, wasTranslated: translated !== cleanPrompt });
            return;
          }
        } catch {
          // Fall through to free zero-key Google Translate GTX
        }
      }

      // Free zero-key translation fallback via Google Translate public GTX endpoint
      const sl = translateHintCode && translateHintCode !== 'en' ? translateHintCode : 'auto';
      const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
        sl
      )}&tl=en&dt=t&q=${encodeURIComponent(cleanPrompt)}`;
      const gtxRes = await fetch(gtxUrl);
      if (gtxRes.ok) {
        const gtxData = (await gtxRes.json()) as unknown[];
        if (Array.isArray(gtxData) && Array.isArray(gtxData[0])) {
          const translated = gtxData[0]
            .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
            .join('')
            .trim();
          if (translated) {
            res.json({ translatedPrompt: translated, wasTranslated: translated !== cleanPrompt });
            return;
          }
        }
      }

      res.json({ translatedPrompt: cleanPrompt, wasTranslated: false });
    } catch {
      res.json({ translatedPrompt: (req.body as { prompt?: string })?.prompt || '', wasTranslated: false });
    }
  });

  // 1b-2. Groq Whisper Voice Transcription (whisper-large-v3-turbo)
  app.post('/api/transcribe-audio', async (req, res) => {
    try {
      const { audioBase64, mimeType, languageCode, groqKey } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        languageCode?: string;
        groqKey?: string;
      };

      const cleanBase64 = (audioBase64 || '').trim();
      if (!cleanBase64) {
        res.status(400).json({ error: 'Audio recording data is required.' });
        return;
      }

      const apiKey = resolveServerApiKey(
        groqKey,
        'groqKey',
        'VITE_GROQ_API_KEY',
        'GROQ_API_KEY'
      );
      if (!apiKey) {
        res.status(400).json({ error: 'Groq Free API Key is not configured.' });
        return;
      }

      const rawBase64 = cleanBase64.includes(',') ? cleanBase64.split(',')[1] || '' : cleanBase64;
      const audioBuffer = Buffer.from(rawBase64, 'base64');
      if (audioBuffer.byteLength < 256) {
        res.status(400).json({ error: 'Recorded audio was too short.' });
        return;
      }

      const safeMime = (mimeType || 'audio/webm').split(';')[0].trim();
      const ext = safeMime.includes('mp4') || safeMime.includes('m4a') ? 'm4a' : safeMime.includes('ogg') ? 'ogg' : 'webm';
      const formData = new FormData();
      formData.append('file', new Blob([audioBuffer], { type: safeMime }), `voice.${ext}`);
      formData.append('model', 'whisper-large-v3-turbo');
      formData.append('response_format', 'json');
      const shortLang = (languageCode || '').split('-')[0].trim().toLowerCase();
      if (shortLang && shortLang !== 'auto' && shortLang.length === 2) {
        formData.append('language', shortLang);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
      });
      clearTimeout(timer);

      if (!groqRes.ok) {
        let errDetail = `Groq Whisper HTTP ${groqRes.status}`;
        try {
          const errJson = (await groqRes.json()) as { error?: { message?: string } };
          if (errJson.error?.message) errDetail = errJson.error.message;
        } catch {
          // Ignore parse error
        }
        res.status(groqRes.status).json({ error: errDetail });
        return;
      }

      const data = (await groqRes.json()) as { text?: string };
      res.json({ text: (data.text || '').trim() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Whisper transcription failed.' });
    }
  });

  // 1c. Expand a single prompt into 3 or 6 connected sequential scenes (supports 10m Pro 4K multi-scene)
  app.post('/api/expand-scenes', async (req, res) => {
    try {
      const {
        prompt,
        style,
        videoType,
        sceneCount: requestedSceneCount,
        cameraMotion,
        geminiKey,
        groqKey,
        openRouterKey,
      } = req.body as {
        prompt?: string;
        style?: StylePreset;
        videoType?: VideoContentTypeId;
        sceneCount?: number;
        cameraMotion?: string;
        geminiKey?: string;
        groqKey?: string;
        openRouterKey?: string;
      };

      const targetCount = requestedSceneCount === 6 ? 6 : 3;
      const safeVideoType = normalizeVideoContentType(videoType);

      const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
      if (!promptCheck.safe) {
        res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
        return;
      }
      const cleanPrompt = promptCheck.sanitized.trim();
      if (!cleanPrompt) {
        res.status(400).json({ error: 'Prompt is required.' });
        return;
      }

      const styleHint =
        safeVideoType === 'realistic-asli'
          ? 'Visual style: ultra-realistic 4K live-action real-life DSLR cinema with lifelike human skin texture, expressive eyes, and natural organic movement (strictly NOT cartoon or anime).'
          : style && style !== 'none'
          ? `Visual style: ${style}.`
          : '';
      const cameraHint = cameraMotion ? `Camera feel: ${cameraMotion}.` : '';

      const needsFullBody =
        detectPersonOrCharacter(cleanPrompt) && !isCloseUpRequested(cleanPrompt);
      const framingNote = needsFullBody
        ? ' Keep every scene framed clearly with full realistic human anatomy, natural lifelike facial features, and both arms/hands visible.'
        : '';

      const systemInstr =
        targetCount === 6
          ? 'You are a live-action 4K film director creating a 6-shot connected cinema sequence. Output exactly 6 vivid scene prompts in descriptive English (translate if input is non-English) covering: (1) Wide establishing shot, (2) Character medium shot with realistic face & emotion, (3) Natural motion action beat, (4) Environmental/atmospheric reaction shot, (5) Dramatic climax beat, (6) Golden-hour cinema finale.'
          : 'You are a film director creating a 3-shot storyboard. Always output the 3 scene prompts in vivid descriptive English (translate if the input prompt is in another language) representing Beginning, Middle Action, and Ending payoff.';

      const userInstr = `Break this single video idea into ${targetCount} connected sequential film scenes in clear descriptive English. Maintain identical clothing, face, lighting, and location continuity across all ${targetCount} scenes.${framingNote} Prompt: "${cleanPrompt}". ${styleHint} ${cameraHint}`;

      let scenes: string[] | null = null;
      let lastError: unknown = null;

      try {
        const ai = getGeminiClient(geminiKey);
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: userInstr,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                scenes: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: `Exactly ${targetCount} sequential visual scene prompts in English under 45 words each.`,
                },
              },
              required: ['scenes'],
            },
            systemInstruction: systemInstr,
          },
        });
        const parsed = JSON.parse((response.text ?? '{}').trim()) as { scenes?: string[] };
        if (Array.isArray(parsed.scenes) && parsed.scenes.length >= targetCount) {
          scenes = parsed.scenes;
        }
      } catch (err) {
        lastError = err;
      }

      const resolvedGroqKey = resolveServerApiKey(
        groqKey,
        'groqKey',
        'VITE_GROQ_API_KEY',
        'GROQ_API_KEY'
      );
      const resolvedOpenRouterKey = resolveServerApiKey(
        openRouterKey,
        'openRouterKey',
        'VITE_OPENROUTER_API_KEY',
        'OPENROUTER_API_KEY'
      );

      if (!scenes && (resolvedGroqKey || resolvedOpenRouterKey)) {
        const placeholderList = Array.from({ length: targetCount }, (_, idx) => `"scene ${idx + 1}"`).join(',');
        const jsonPrompt = `${userInstr}\n\nRespond strictly with JSON object: {"scenes":[${placeholderList}]}`;
        try {
          const rawJson = resolvedGroqKey
            ? await enhancePromptWithGroq({
                groqKey: resolvedGroqKey,
                systemPrompt: systemInstr,
                userPrompt: jsonPrompt,
                maxTokens: targetCount === 6 ? 560 : 320,
              })
            : await enhancePromptWithOpenRouter({
                openRouterKey: resolvedOpenRouterKey,
                systemPrompt: systemInstr,
                userPrompt: jsonPrompt,
                maxTokens: targetCount === 6 ? 560 : 320,
              });
          const match = rawJson.match(/\{[\s\S]*\}/);
          if (match) {
            const parsed = JSON.parse(match[0]) as { scenes?: string[] };
            if (Array.isArray(parsed.scenes) && parsed.scenes.length >= targetCount) {
              scenes = parsed.scenes;
            }
          }
        } catch (err) {
          lastError = err;
        }
      }

      if (!scenes || scenes.length < targetCount) {
        if (lastError) throw lastError;
        throw new Error(`Could not generate ${targetCount} sequential scenes.`);
      }

      const framedScenes = scenes
        .slice(0, targetCount)
        .map((scene) => {
          const framed = needsFullBody ? enhanceTextToVideoPromptFraming(scene) : scene;
          return injectVideoContentTypePrompt(framed, safeVideoType);
        });

      res.json({ scenes: framedScenes });
    } catch (error) {
      const parsed = parseGeminiErrorMessage(error);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  // 1d. Together AI Image Generation Proxy (black-forest-labs/FLUX.1-schnell-Free)
  app.post('/api/generate/together-image', async (req, res) => {
    try {
      const { prompt, width, height, togetherKey, videoType } = req.body as {
        prompt?: string;
        width?: number;
        height?: number;
        togetherKey?: string;
        videoType?: VideoContentTypeId;
      };

      const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
      if (!promptCheck.safe) {
        res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
        return;
      }
      const cleanPrompt = promptCheck.sanitized.trim();
      if (!cleanPrompt) {
        res.status(400).json({ error: 'Prompt is required.' });
        return;
      }
      const styledPrompt = injectVideoContentTypePrompt(
        cleanPrompt,
        normalizeVideoContentType(videoType)
      );

      const apiKey = resolveServerApiKey(
        togetherKey,
        'togetherKey',
        'VITE_TOGETHER_API_KEY',
        'TOGETHER_API_KEY'
      );

      if (!apiKey) {
        res.status(400).json({ error: 'Together AI key is not configured.' });
        return;
      }

      const safeWidth = Math.min(1440, Math.max(256, Number(width) || 1024));
      const safeHeight = Math.min(1440, Math.max(256, Number(height) || 576));
      const models = ['black-forest-labs/FLUX.1-schnell-Free', 'black-forest-labs/FLUX.1-schnell'];
      let lastStatus = 502;
      let lastError = 'Together AI FLUX image generation failed';

      for (const model of models) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 22000);
        try {
          const upstream = await fetch('https://api.together.ai/v1/images/generations', {
            method: 'POST',
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model,
              prompt: styledPrompt,
              width: safeWidth,
              height: safeHeight,
              steps: 4,
              n: 1,
              response_format: 'b64_json',
            }),
          });
          clearTimeout(timer);

          if (!upstream.ok) {
            lastStatus = upstream.status;
            lastError = `Together AI (${model}) HTTP ${upstream.status}`;
            if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403 || upstream.status === 429) {
              break;
            }
            continue;
          }

          const payload = (await upstream.json()) as {
            data?: Array<{ b64_json?: string; url?: string }>;
          };
          const first = payload.data?.[0];
          if (first?.b64_json) {
            res.json({
              imageDataUrl: `data:image/jpeg;base64,${first.b64_json}`,
              mimeType: 'image/jpeg',
              modelUsed: model,
              width: safeWidth,
              height: safeHeight,
            });
            return;
          }
          if (first?.url && first.url.startsWith('https://')) {
            const parsedImgUrl = new URL(first.url);
            const imgHost = parsedImgUrl.hostname.toLowerCase();
            const isPrivateHost =
              imgHost === 'localhost' ||
              imgHost === '127.0.0.1' ||
              imgHost === '::1' ||
              imgHost.startsWith('10.') ||
              imgHost.startsWith('192.168.') ||
              imgHost.startsWith('169.254.') ||
              /^172\.(1[6-9]|2\d|3[0-1])\./.test(imgHost);
            if (!isPrivateHost) {
              const imgRes = await fetch(parsedImgUrl.toString());
              if (imgRes.ok) {
                const buf = Buffer.from(await imgRes.arrayBuffer());
                const mime = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
                res.json({
                  imageDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
                  mimeType: mime,
                  modelUsed: model,
                  width: safeWidth,
                  height: safeHeight,
                });
                return;
              }
            }
          }
          lastError = `${model} returned empty image data`;
        } catch (err) {
          clearTimeout(timer);
          lastError = err instanceof Error ? err.message : lastError;
        }
      }

      res.status(lastStatus >= 400 ? lastStatus : 502).json({ error: lastError });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Together AI proxy error' });
    }
  });

  // 2. Smart Multi-Engine Video Router (SiliconFlow -> HF Inference -> Agnes -> Fal.ai -> Replicate -> Veo -> Live HF Spaces -> Pollinations)
  app.post('/api/generate/hf-video', async (req, res) => {
    const {
      prompt,
      mode,
      aspectRatio,
      style,
      videoType,
      duration,
      seed,
      imageDataUrl,
      geminiKey,
      hfToken,
      siliconFlowKey,
      pollinationsKey,
      agnesKey,
      falKey,
      replicateToken,
      digenKey,
      clientId,
      deviceFingerprint,
      proToken,
    } = req.body as {
      prompt?: string;
      mode?: HfVideoMode;
      aspectRatio?: HfAspectRatio;
      style?: StylePreset;
      videoType?: VideoContentTypeId;
      duration?: '5s' | '10m' | '10s' | '15s';
      seed?: number;
      imageDataUrl?: string;
      geminiKey?: string;
      hfToken?: string;
      siliconFlowKey?: string;
      pollinationsKey?: string;
      agnesKey?: string;
      falKey?: string;
      replicateToken?: string;
      digenKey?: string;
      clientId?: string;
      deviceFingerprint?: string;
      proToken?: string;
    };

    const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
    if (!promptCheck.safe) {
      res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
      return;
    }
    const cleanPrompt = promptCheck.sanitized.trim();
    if (!cleanPrompt) {
      res.status(400).json({ error: 'Prompt is required.' });
      return;
    }
    if (imageDataUrl && !isSafeMediaDataUrl(imageDataUrl, 'image')) {
      res.status(400).json({ error: 'Unsupported or unsafe image format. Only PNG, JPG, and WebP are allowed.' });
      return;
    }

    const safeMode: HfVideoMode = mode === 'image-to-video' ? 'image-to-video' : 'text-to-video';
    const safeRatio: HfAspectRatio =
      aspectRatio === '9:16' || aspectRatio === '1:1' ? aspectRatio : '16:9';
    const safeVideoType: VideoContentTypeId = normalizeVideoContentType(videoType);
    const safeDuration: '5s' | '10m' =
      duration === '10m' || duration === '10s' || duration === '15s' ? '10m' : '5s';
    const resolvedProToken =
      (typeof req.headers['x-pro-token'] === 'string' && req.headers['x-pro-token']) ||
      proToken;
    if (
      safeDuration === '10m' &&
      !isDeviceOrClientProActive(clientId, deviceFingerprint, resolvedProToken)
    ) {
      res.status(403).json({ error: PRO_DURATION_LOCKED_MESSAGE });
      return;
    }
    const safeSeed = typeof seed === 'number' && Number.isFinite(seed) ? Math.floor(seed) : undefined;

    const styleSuffix =
      safeVideoType === 'realistic-asli'
        ? style === 'cinematic'
          ? 'cinematic film lighting, natural camera motion, 4k sharp focus'
          : ''
        : style === 'cinematic'
        ? 'cinematic film lighting, dramatic motion, 4k sharp focus'
        : style === 'anime'
        ? 'theatrical anime animation, fluid motion, expressive lighting'
        : style === '3d-render'
        ? 'octane 3d animation, physically based materials, smooth fluid motion'
        : style === 'realistic'
        ? 'photorealistic live action footage, natural camera motion, sharp texture'
        : '';

    const framedPrompt =
      safeMode === 'text-to-video'
        ? enhanceTextToVideoPromptFraming(cleanPrompt)
        : cleanPrompt;
    const withStylePrompt = styleSuffix ? `${framedPrompt}, ${styleSuffix}` : framedPrompt;
    const fullPrompt = injectVideoContentTypePrompt(withStylePrompt, safeVideoType);
    const negativePrompt = buildVideoNegativePrompt(framedPrompt, undefined, safeVideoType);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    });

    const sendEvent = (payload: unknown) => {
      if (aborted || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const proto =
      (typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : req.protocol) || 'https';
    const hostHeader =
      (typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim()
        : req.headers.host) || '';
    const publicOrigin = hostHeader && !hostHeader.includes('localhost') && !hostHeader.includes('127.0.0.1')
      ? `${proto}://${hostHeader}`
      : undefined;

    sendEvent({
      type: 'progress',
      percent: 10,
      message:
        safeMode === 'image-to-video'
          ? 'Routing photo to real Image-to-Video AI model...'
          : 'Routing to real Text-to-Video AI model (Wan 2.1 / CogVideoX / LTX-Video)...',
    });

    let routeTimer: NodeJS.Timeout | undefined;
    try {
      const routeTimeout = new Promise<never>((_, reject) => {
        routeTimer = setTimeout(() => {
          aborted = true;
          reject(new Error('68-second video generation timeout reached'));
        }, 68000);
      });

      await Promise.race([
        generateSmartMultiEngineVideo({
          prompt: fullPrompt,
          negativePrompt,
          mode: safeMode,
          aspectRatio: safeRatio,
          duration: safeDuration,
          seed: safeSeed,
          imageDataUrl,
          publicOrigin,
          geminiKey: resolveServerApiKey(geminiKey, 'geminiKey', 'GEMINI_API_KEY', 'VITE_GEMINI_API_KEY') || undefined,
          hfToken: resolveServerApiKey(hfToken, 'hfToken', 'HF_TOKEN', 'VITE_HF_TOKEN') || undefined,
          siliconFlowKey: resolveServerApiKey(siliconFlowKey, 'siliconFlowKey', 'SILICONFLOW_API_KEY', 'VITE_SILICONFLOW_KEY') || undefined,
          pollinationsKey: resolveServerApiKey(pollinationsKey, 'pollinationsKey', 'POLLINATIONS_API_KEY', 'VITE_POLLINATIONS_KEY', 'VITE_POLLINATIONS_API_KEY') || undefined,
          agnesKey: resolveServerApiKey(agnesKey, 'agnesKey', 'AGNES_API_KEY', 'VITE_AGNES_API_KEY') || undefined,
          falKey: resolveServerApiKey(falKey, 'falKey', 'FAL_KEY', 'VITE_FAL_KEY') || undefined,
          replicateToken: resolveServerApiKey(replicateToken, 'replicateToken', 'REPLICATE_API_TOKEN', 'VITE_REPLICATE_API_TOKEN') || undefined,
          digenKey: resolveServerApiKey(digenKey, 'digenKey', 'DIGEN_API_KEY', 'VITE_DIGEN_API_KEY') || undefined,
          isAborted: () => aborted,
          onEvent: (event) => {
            sendEvent(event);
          },
        }),
        routeTimeout,
      ]);
    } catch (err) {
      if (!res.writableEnded) {
        aborted = false;
        sendEvent({
          type: 'busy',
          message:
            err instanceof Error
              ? redactSecrets(err.message)
              : 'Video endpoints timed out — switching to free CineGen motion renderer.',
        });
      }
    } finally {
      if (routeTimer) clearTimeout(routeTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // 2a. Serve temporary reference photo for Pollinations image[0] Image-to-Video requests
  app.get('/api/hf-video-ref/:id', (req, res) => {
    const entry = getCachedRefImage(req.params.id);
    if (!entry) {
      res.status(404).send('Reference image expired.');
      return;
    }
    res.setHeader('Content-Type', entry.mimeType || 'image/png');
    res.setHeader('Content-Length', String(entry.buffer.byteLength));
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.end(entry.buffer);
  });

  // 2b. Serve cached MP4 video with byte-range support for HTML5 <video> & direct download
  app.get('/api/hf-video-file/:id', (req, res) => {
    const entry = getCachedHfVideo(req.params.id);
    if (!entry) {
      res.status(404).send('Video expired or not found. Please generate again.');
      return;
    }

    const total = entry.buffer.byteLength;
    const rangeHeader = req.headers.range;

    res.setHeader('Content-Type', entry.mimeType || 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=600');

    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (start >= 0 && start < total && start <= end) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          res.end(entry.buffer.subarray(start, end + 1));
          return;
        }
      }
    }

    res.status(200);
    res.setHeader('Content-Length', String(total));
    res.end(entry.buffer);
  });

  // 2c. Multilingual AI Speech Synthesis (Gemini Native TTS + Regional Accent Fallback)
  app.post('/api/tts-audio', async (req, res) => {
    try {
      const {
        text,
        rawPrompt,
        explicitDialogue,
        voiceLanguageId,
        languageCode,
        adaptToLanguage,
        geminiKey,
        groqKey,
        openRouterKey,
        togetherKey,
      } = req.body as {
        text?: string;
        rawPrompt?: string;
        explicitDialogue?: string;
        voiceLanguageId?: string;
        languageCode?: string;
        adaptToLanguage?: boolean;
        geminiKey?: string;
        groqKey?: string;
        openRouterKey?: string;
        togetherKey?: string;
      };

      const sourceRaw = typeof rawPrompt === 'string' && rawPrompt.trim() ? rawPrompt : text || '';
      const rawCheck = validateSafePromptAndScript(sourceRaw, 'Dialogue script');
      if (!rawCheck.safe) {
        res.status(400).json({ error: rawCheck.reason || 'Blocked unsafe dialogue text.' });
        return;
      }

      const explicitCheck = validateSafePromptAndScript(explicitDialogue || '', 'Voiceover script');
      if (!explicitCheck.safe) {
        res.status(400).json({ error: explicitCheck.reason || 'Blocked unsafe voiceover script.' });
        return;
      }

      const effectiveLangId = (voiceLanguageId || languageCode || 'en').trim();
      const profile = resolveVoiceDialectProfile(effectiveLangId);
      const extracted = extractSpokenScript(
        rawCheck.sanitized,
        explicitCheck.sanitized,
        effectiveLangId
      );
      const rawScript = extracted.script.trim().replace(/\s+/g, ' ');
      if (!rawScript) {
        res.status(400).json({ error: 'Dialogue text is required to synthesize AI voice.' });
        return;
      }

      // Adapt/translate dialogue/narration strictly into the user's selected language & dialect
      const rawHasUnwantedLatin = /\b[a-zA-Z]{2,}\b/.test(rawScript);
      const adaptedText =
        adaptToLanguage === false &&
        (profile.id === 'en' ||
          (!rawHasUnwantedLatin &&
            (!profile.requiredScriptPattern || profile.requiredScriptPattern.test(rawScript))))
          ? rawScript
          : await adaptSpokenLineForDialect({
              script: rawScript,
              profile,
              extractionMode: extracted.mode,
              geminiKey,
              groqKey,
              openRouterKey,
              togetherKey,
            });

      // 1. Primary: Gemini 3.8 Native TTS (handles Pakistani Punjabi/Faisalabadi/Urdu/Saraiki accents natively)
      const ttsClient = getGeminiTtsClient(geminiKey);
      if (ttsClient) {
        try {
          const ttsResponse = await ttsClient.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: adaptedText.slice(0, 800),
                    speechMetadata: {
                      style: profile.geminiVoiceStyle,
                    },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: profile.defaultVoiceName,
                  },
                },
              },
            },
          });

          const base64Audio =
            ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (base64Audio) {
            const wavBuf = Buffer.from(base64Audio, 'base64');
            if (wavBuf.byteLength > 1000) {
              res.json({
                audioDataUrl: `data:audio/wav;base64,${base64Audio}`,
                mimeType: 'audio/wav',
                languageUsed: profile.id,
                adaptedText,
                extractionMode: extracted.mode,
                provider: 'gemini-tts',
              });
              return;
            }
          }
        } catch {
          // Gracefully fall back to zero-key multilingual MP3 engine below
        }
      }

      // 2. Fallback: Zero-key Multilingual MP3 TTS using native target script & regional candidates
      const chunks: string[] = [];
      let remaining = adaptedText.slice(0, 900);
      while (remaining.length > 0) {
        if (remaining.length <= 175) {
          chunks.push(remaining);
          break;
        }
        let splitIdx = remaining.lastIndexOf(' ', 175);
        if (splitIdx < 40) splitIdx = 175;
        chunks.push(remaining.slice(0, splitIdx).trim());
        remaining = remaining.slice(splitIdx).trim();
      }

      const hasShahmukhiScript = /[\u0600-\u06FF]/.test(adaptedText);
      const hasGurmukhiScript = /[\u0A00-\u0A7F]/.test(adaptedText);
      const nonEnglishSafeCandidates = profile.ttsLanguageCandidates.filter((c) => c !== 'en');
      const candidateLangs = Array.from(
        new Set(
          profile.id === 'en'
            ? ['en']
            : profile.id === 'ps'
            ? ['ps', 'fa', 'ur']
            : profile.id === 'bal'
            ? ['ur', 'fa', 'hi']
            : hasShahmukhiScript || profile.id === 'pa-PK' || profile.id === 'pa-FSD' || profile.id === 'skr' || profile.id === 'ur'
            ? ['ur', 'hi']
            : hasGurmukhiScript || profile.id === 'pa-IN'
            ? ['pa', 'hi', 'ur']
            : profile.id === 'hi'
            ? ['hi', 'ur']
            : [...nonEnglishSafeCandidates, 'ur', 'hi']
        )
      );

      let audioChunks: Buffer[] | null = null;
      let usedLang = candidateLangs[0];

      for (const tl of candidateLangs) {
        try {
          const buffers: Buffer[] = [];
          for (const chunk of chunks) {
            const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(
              tl
            )}&q=${encodeURIComponent(chunk)}`;
            const ttsRes = await fetch(ttsUrl, {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                Referer: 'https://translate.google.com/',
              },
            });
            if (!ttsRes.ok) {
              throw new Error(`TTS HTTP ${ttsRes.status}`);
            }
            const buf = Buffer.from(await ttsRes.arrayBuffer());
            if (buf.byteLength < 256) {
              throw new Error('TTS returned empty audio chunk');
            }
            buffers.push(buf);
          }
          audioChunks = buffers;
          usedLang = tl;
          break;
        } catch {
          // Try next fallback language code
        }
      }

      if (!audioChunks || audioChunks.length === 0) {
        res.status(502).json({ error: 'AI voice server temporarily unreachable.' });
        return;
      }

      const combined = Buffer.concat(audioChunks);
      res.json({
        audioDataUrl: `data:audio/mpeg;base64,${combined.toString('base64')}`,
        mimeType: 'audio/mpeg',
        languageUsed: usedLang,
        adaptedText,
        extractionMode: extracted.mode,
        provider: 'translate-tts',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TTS audio synthesis failed.';
      res.status(500).json({ error: msg });
    }
  });

  // 2d. AI Lip-Sync & Singing Photo SSE Endpoint (Digen AI / SadTalker / HallO / Wav2Lip / Replicate SadTalker)
  app.post('/api/generate/lip-sync', async (req, res) => {
    const { imageDataUrl, audioDataUrl, hfToken, replicateToken, digenKey } = req.body as {
      imageDataUrl?: string;
      audioDataUrl?: string;
      hfToken?: string;
      replicateToken?: string;
      digenKey?: string;
    };

    if (!imageDataUrl || !audioDataUrl) {
      res.status(400).json({ error: 'Portrait photo and audio track are both required.' });
      return;
    }
    if (!isSafeMediaDataUrl(imageDataUrl, 'image') || !isSafeMediaDataUrl(audioDataUrl, 'audio')) {
      res.status(400).json({
        error: 'Blocked unsupported media format. Only PNG/JPG/WebP portraits and MP3/WAV/M4A/OGG audio are accepted.',
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    });

    const sendEvent = (payload: unknown) => {
      if (aborted || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({
      type: 'progress',
      percent: 12,
      message: 'Routing portrait + audio to AI Lip-Sync Engine...',
    });

    try {
      await generateLipSyncVideo({
        imageDataUrl,
        audioDataUrl,
        hfToken: resolveServerApiKey(hfToken, 'hfToken', 'HF_TOKEN', 'VITE_HF_TOKEN') || undefined,
        replicateToken: resolveServerApiKey(replicateToken, 'replicateToken', 'REPLICATE_API_TOKEN', 'VITE_REPLICATE_API_TOKEN') || undefined,
        digenKey: resolveServerApiKey(digenKey, 'digenKey', 'DIGEN_API_KEY', 'VITE_DIGEN_API_KEY') || undefined,
        isAborted: () => aborted,
        onEvent: (event) => {
          sendEvent(event);
        },
      });
    } catch (err) {
      if (!aborted) {
        sendEvent({
          type: 'busy',
          message: `Lip-Sync GPU busy (${
            err instanceof Error ? err.message : 'Queue unavailable'
          }) — switching to CineGen Smart Lip-Sync Animator...`,
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // 3. Test custom Colab / Hugging Face backend URL reachability
  app.post('/api/check-backend', async (req, res) => {
    try {
      const { url } = req.body as { url?: string };
      if (!url) {
        res.status(400).json({ ok: false, error: 'Backend URL is required.' });
        return;
      }

      const check = validateExternalEndpointUrl(url);
      if (!check.valid || !check.parsed) {
        res.status(400).json({ ok: false, error: check.reason || 'Invalid URL.' });
        return;
      }
      const parsedUrl = check.parsed;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(parsedUrl.toString(), {
          method: 'GET',
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        res.json({
          ok: response.status < 500,
          status: response.status,
          message:
            response.status < 400
              ? `Endpoint responded (${response.status} OK).`
              : `Endpoint reachable (HTTP ${response.status}). Ready for POST requests.`,
        });
      } catch (err) {
        clearTimeout(timeoutId);
        const msg = err instanceof Error ? redactSecrets(err.message) : 'Unable to reach endpoint';
        res.status(502).json({ ok: false, error: `Could not connect: ${msg}` });
      }
    } catch (error) {
      const msg = error instanceof Error ? redactSecrets(error.message) : 'Connection test failed.';
      res.status(500).json({ ok: false, error: msg });
    }
  });

  // 4. Custom Backend URL Video Generation Proxy (Colab / Hugging Face / FastAPI)
  app.post('/api/generate/video-proxy', async (req, res) => {
    try {
      const {
        backendUrl,
        mode,
        prompt,
        style,
        videoType,
        duration,
        aspectRatio,
        cameraMotion,
        quality,
        imageDataUrl,
        clientId,
        deviceFingerprint,
        proToken,
      } = req.body as {
        backendUrl?: string;
        mode?: StudioMode;
        prompt?: string;
        style?: StylePreset;
        videoType?: VideoContentTypeId;
        duration?: string;
        aspectRatio?: AspectRatio;
        cameraMotion?: string;
        quality?: '1080p' | '720p' | '4k';
        imageDataUrl?: string;
        clientId?: string;
        deviceFingerprint?: string;
        proToken?: string;
      };

      if (!backendUrl?.trim()) {
        res.status(400).json({ error: 'Custom backend URL is required.' });
        return;
      }

      const resolvedProToken =
        (typeof req.headers['x-pro-token'] === 'string' && req.headers['x-pro-token']) ||
        proToken;
      if (
        (duration === '10m' || duration === '10s' || duration === '15s') &&
        !isDeviceOrClientProActive(clientId, deviceFingerprint, resolvedProToken)
      ) {
        res.status(403).json({ error: PRO_DURATION_LOCKED_MESSAGE });
        return;
      }

      const urlCheck = validateExternalEndpointUrl(backendUrl);
      if (!urlCheck.valid || !urlCheck.parsed) {
        res.status(400).json({ error: urlCheck.reason || 'Invalid backend URL.' });
        return;
      }
      const parsedUrl = urlCheck.parsed;

      const promptCheck = validateSafePromptAndScript(prompt || '', 'Prompt');
      if (!promptCheck.safe) {
        res.status(400).json({ error: promptCheck.reason || 'Blocked unsafe prompt.' });
        return;
      }
      if (imageDataUrl && !isSafeMediaDataUrl(imageDataUrl, 'image')) {
        res.status(400).json({ error: 'Unsupported or unsafe image format.' });
        return;
      }

      const safeVideoType = normalizeVideoContentType(videoType);
      const injectedPrompt = injectVideoContentTypePrompt(
        promptCheck.sanitized.trim(),
        safeVideoType
      );
      const negativePrompt = buildVideoNegativePrompt(injectedPrompt, undefined, safeVideoType);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 180000);

      try {
        const upstreamResponse = await fetch(parsedUrl.toString(), {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, video/mp4, video/webm, */*',
          },
          body: JSON.stringify({
            mode,
            prompt: injectedPrompt,
            negative_prompt: negativePrompt,
            videoType: safeVideoType,
            style,
            duration,
            aspectRatio,
            cameraMotion,
            quality,
            image: imageDataUrl ?? null,
          }),
        });
        clearTimeout(timeoutId);

        if (!upstreamResponse.ok) {
          const errText = await upstreamResponse.text().catch(() => '');
          res.status(502).json({
            error: `Custom backend returned HTTP ${upstreamResponse.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`,
          });
          return;
        }

        const contentType = upstreamResponse.headers.get('content-type') || '';

        // Binary video stream returned directly
        if (contentType.startsWith('video/')) {
          const buf = Buffer.from(await upstreamResponse.arrayBuffer());
          const mime = contentType.split(';')[0];
          res.json({
            videoDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
            mimeType: mime,
          });
          return;
        }

        const data = (await upstreamResponse.json()) as Record<string, unknown>;
        const directUrl =
          (typeof data.videoUrl === 'string' && data.videoUrl) ||
          (typeof data.video_url === 'string' && data.video_url) ||
          (typeof data.url === 'string' && data.url) ||
          (Array.isArray(data.data) && typeof data.data[0] === 'string' ? data.data[0] : null);

        if (directUrl) {
          if (directUrl.startsWith('data:video/')) {
            res.json({ videoDataUrl: directUrl, mimeType: 'video/mp4' });
            return;
          }
          // Fetch remote video URL through proxy so download & playback are CORS-safe
          const mediaRes = await fetch(directUrl);
          if (!mediaRes.ok) {
            res.json({ videoUrl: directUrl, mimeType: 'video/mp4' });
            return;
          }
          const mediaBuf = Buffer.from(await mediaRes.arrayBuffer());
          const mediaMime = mediaRes.headers.get('content-type')?.split(';')[0] || 'video/mp4';
          res.json({
            videoDataUrl: `data:${mediaMime};base64,${mediaBuf.toString('base64')}`,
            mimeType: mediaMime,
          });
          return;
        }

        const b64 =
          (typeof data.videoBase64 === 'string' && data.videoBase64) ||
          (typeof data.video_base64 === 'string' && data.video_base64);
        if (b64) {
          const normalized = b64.startsWith('data:') ? b64 : `data:video/mp4;base64,${b64}`;
          res.json({ videoDataUrl: normalized, mimeType: 'video/mp4' });
          return;
        }

        res.status(502).json({
          error:
            'Custom backend responded, but did not return a recognized video field (expected videoUrl, video_url, videoBase64, or binary video/mp4).',
        });
      } catch (err) {
        clearTimeout(timeoutId);
        const msg = err instanceof Error ? err.message : 'Upstream video request failed.';
        res.status(502).json({ error: `Backend request failed: ${msg}` });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Proxy error.';
      res.status(500).json({ error: msg });
    }
  });

  // 4. Mux Video + AI Voiceover / Ambient Audio into Playable MP4 (H.264 + AAC)
  const execFileAsync = promisify(execFile);
  app.post('/api/media/mux-mp4-audio', async (req, res) => {
    const body = (req.body || {}) as {
      videoBase64?: string;
      videoMimeType?: string;
      audioBase64?: string;
      audioMimeType?: string;
      keepExistingAudioIfPresent?: boolean;
    };

    const rawVideoB64 = typeof body.videoBase64 === 'string' ? body.videoBase64.trim() : '';
    const rawAudioB64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
    if (!rawVideoB64) {
      res.status(400).json({ error: 'Video payload is required.' });
      return;
    }

    const cleanVideoB64 = rawVideoB64.includes(',') ? rawVideoB64.split(',').pop() || '' : rawVideoB64;
    const cleanAudioB64 = rawAudioB64.includes(',') ? rawAudioB64.split(',').pop() || '' : rawAudioB64;
    const videoBuf = Buffer.from(cleanVideoB64, 'base64');
    const audioBuf = cleanAudioB64 ? Buffer.from(cleanAudioB64, 'base64') : null;

    if (videoBuf.byteLength < 1000 || videoBuf.byteLength > 36 * 1024 * 1024) {
      res.status(400).json({ error: 'Video size is invalid or exceeds 36 MB limit.' });
      return;
    }
    if (audioBuf && (audioBuf.byteLength < 256 || audioBuf.byteLength > 15 * 1024 * 1024)) {
      res.status(400).json({ error: 'Audio track size is invalid or exceeds 15 MB limit.' });
      return;
    }

    const videoMime = String(body.videoMimeType || 'video/mp4').toLowerCase();
    const audioMime = String(body.audioMimeType || 'audio/wav').toLowerCase();
    const videoExt = videoMime.includes('webm')
      ? 'webm'
      : videoMime.includes('quicktime')
      ? 'mov'
      : 'mp4';
    const audioExt = audioMime.includes('mpeg') || audioMime.includes('mp3')
      ? 'mp3'
      : audioMime.includes('ogg')
      ? 'ogg'
      : audioMime.includes('webm')
      ? 'webm'
      : 'wav';

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jatt-mux-'));
    const resolveSafeTmp = (name: string) => {
      const target = path.resolve(tmpDir, name);
      if (!target.startsWith(tmpDir + path.sep)) {
        throw new Error('Unsafe temp path.');
      }
      return target;
    };

    try {
      const inVideoPath = resolveSafeTmp(`input.${videoExt}`);
      const inAudioPath = audioBuf ? resolveSafeTmp(`audio.${audioExt}`) : null;
      const outVideoPath = resolveSafeTmp('output.mp4');

      await fs.promises.writeFile(inVideoPath, videoBuf);
      if (inAudioPath && audioBuf) {
        await fs.promises.writeFile(inAudioPath, audioBuf);
      }

      // Inspect streams with ffprobe
      let videoCodec = '';
      let hasAudioStream = false;
      try {
        const probe = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_type,codec_name',
            '-of',
            'json',
            inVideoPath,
          ],
          { timeout: 10000 }
        );
        const parsed = JSON.parse(probe.stdout || '{}') as {
          streams?: Array<{ codec_type?: string; codec_name?: string }>;
        };
        for (const st of parsed.streams || []) {
          if (st.codec_type === 'video' && !videoCodec) {
            videoCodec = String(st.codec_name || '').toLowerCase();
          }
          if (st.codec_type === 'audio') {
            hasAudioStream = true;
          }
        }
      } catch {
        // Proceed with standard transcode if ffprobe unavailable
      }

      const keepExisting = body.keepExistingAudioIfPresent !== false;
      // Fast short-circuit if already H.264 MP4 with existing audio track and keeping existing audio
      if (videoExt === 'mp4' && videoCodec === 'h264' && hasAudioStream && keepExisting) {
        res.json({
          videoBase64: videoBuf.toString('base64'),
          mimeType: 'video/mp4',
          alreadyHadAudio: true,
        });
        return;
      }

      const canCopyVideo = videoCodec === 'h264';
      const ffmpegArgs: string[] = ['-y', '-i', inVideoPath];

      if (hasAudioStream && (keepExisting || !inAudioPath)) {
        ffmpegArgs.push(
          '-map',
          '0:v:0',
          '-map',
          '0:a:0',
          ...(canCopyVideo
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']),
          '-c:a',
          'aac',
          '-b:a',
          '160k',
          '-movflags',
          '+faststart',
          outVideoPath
        );
      } else if (inAudioPath) {
        ffmpegArgs.push(
          '-stream_loop',
          '-1',
          '-i',
          inAudioPath,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          ...(canCopyVideo
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']),
          '-c:a',
          'aac',
          '-b:a',
          '160k',
          '-shortest',
          '-movflags',
          '+faststart',
          outVideoPath
        );
      } else {
        ffmpegArgs.push(
          '-f',
          'lavfi',
          '-i',
          'anullsrc=channel_layout=mono:sample_rate=22050',
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          ...(canCopyVideo
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']),
          '-c:a',
          'aac',
          '-shortest',
          '-movflags',
          '+faststart',
          outVideoPath
        );
      }

      await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 45000 });
      const outBuf = await fs.promises.readFile(outVideoPath);
      res.json({
        videoBase64: outBuf.toString('base64'),
        mimeType: 'video/mp4',
        alreadyHadAudio: hasAudioStream && keepExisting,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'MP4 audio muxing failed.';
      res.status(500).json({ error: redactSecrets(msg) });
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  app.use((req, res, next) => {
    if (req.path === '/sw.js') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    } else if (req.path === '/manifest.json') {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    }
    next();
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Jatt CineGen AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

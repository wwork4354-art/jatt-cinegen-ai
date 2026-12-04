import {
  extractSpokenScript,
  getLocalizedFallbackSpeech,
  isBlockedEnglishVoiceNameOrLang,
  isNonEnglishVoiceSelection,
  resolveVoiceDialectProfile,
  type VoiceDialectProfile,
} from '../../shared/dialogueExtractor';

const ENGINE_VAULT_STORAGE_KEY = 'jatt_cinegen_engine_vault';

export interface ClientAiKeyBundle {
  geminiKey: string;
  openRouterKey: string;
  groqKey: string;
  togetherKey: string;
}

function readVaultStorageKeys(): Partial<ClientAiKeyBundle> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(ENGINE_VAULT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      geminiKey: typeof parsed.geminiKey === 'string' ? parsed.geminiKey.trim() : '',
      openRouterKey: typeof parsed.openRouterKey === 'string' ? parsed.openRouterKey.trim() : '',
      groqKey: typeof parsed.groqKey === 'string' ? parsed.groqKey.trim() : '',
      togetherKey: typeof parsed.togetherKey === 'string' ? parsed.togetherKey.trim() : '',
    };
  } catch {
    return {};
  }
}

export function resolveClientAiKeys(overrides?: {
  geminiKey?: string;
  openRouterKey?: string;
  groqKey?: string;
  togetherKey?: string;
}): ClientAiKeyBundle {
  const vault = readVaultStorageKeys();
  const envGemini = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined) ?? '';
  const envOpenRouter = (import.meta.env.VITE_OPENROUTER_API_KEY as string | undefined) ?? '';
  const envGroq = (import.meta.env.VITE_GROQ_API_KEY as string | undefined) ?? '';
  const envTogether = (import.meta.env.VITE_TOGETHER_API_KEY as string | undefined) ?? '';

  return {
    geminiKey: (overrides?.geminiKey || vault.geminiKey || envGemini || '').trim(),
    openRouterKey: (overrides?.openRouterKey || vault.openRouterKey || envOpenRouter || '').trim(),
    groqKey: (overrides?.groqKey || vault.groqKey || envGroq || '').trim(),
    togetherKey: (overrides?.togetherKey || vault.togetherKey || envTogether || '').trim(),
  };
}

export function needsDialectScriptAdaptation(
  text: string,
  profile: VoiceDialectProfile
): boolean {
  const clean = text.trim();
  if (!clean) return profile.id !== 'en';
  if (profile.id === 'en') return false;
  if (profile.requiredScriptPattern) {
    return !profile.requiredScriptPattern.test(clean);
  }
  return !/[^\x20-\x7E\r\n\t]/.test(clean);
}

function isValidAdaptedOutput(text: string, profile: VoiceDialectProfile): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (profile.id === 'en') return true;
  if (profile.requiredScriptPattern) {
    return profile.requiredScriptPattern.test(clean);
  }
  return /[^\x20-\x7E\r\n\t]/.test(clean);
}

/**
 * Generates or translates spoken dialogue strictly in Punjabi / Urdu / Faisalabadi / Saraiki / Hindi
 * directly from client-side Gemini (`VITE_GEMINI_API_KEY`), OpenRouter (`VITE_OPENROUTER_API_KEY`),
 * Groq, or Google gtx fallback so dialogue NEVER remains in English or fails without backend keys.
 */
export async function adaptDialogueClientSide(params: {
  rawPrompt: string;
  explicitDialogue?: string;
  voiceLanguageId?: string;
  geminiKey?: string;
  openRouterKey?: string;
  groqKey?: string;
  togetherKey?: string;
}): Promise<{ adaptedText: string; provider: string }> {
  const profile = resolveVoiceDialectProfile(params.voiceLanguageId || 'en');
  const extracted = extractSpokenScript(
    params.rawPrompt,
    params.explicitDialogue,
    profile.id
  );
  const rawScript = extracted.script.trim();

  if (profile.id === 'en') {
    return { adaptedText: rawScript || 'A cinematic scene unfolds.', provider: 'native' };
  }

  if (rawScript && !needsDialectScriptAdaptation(rawScript, profile)) {
    return { adaptedText: rawScript, provider: 'native-script' };
  }

  const keys = resolveClientAiKeys(params);
  const systemPrompt = `You are a native ${profile.englishName} voiceover & dialogue writer. ${profile.dialectAdaptationRule} Return ONLY the spoken dialogue line ready for voice playback in ${profile.scriptName}, with zero English words, no quotes, no stage directions, and no markdown.`;
  const userPrompt =
    extracted.mode === 'scene-narration'
      ? `Based on this video scene prompt, write ONE short natural spoken character dialogue (8 to 20 words) strictly in ${profile.englishName} (${profile.scriptName}) fitting the scene. Never output English: ${rawScript || params.rawPrompt}`
      : `Adapt/translate this dialogue strictly into ${profile.englishName} (${profile.scriptName}). Never output English: ${rawScript}`;

  // 1. Client-side Gemini API (VITE_GEMINI_API_KEY / Vault)
  if (keys.geminiKey) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5500);
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': keys.geminiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: {
              thinkingConfig: { thinkingLevel: 'LOW' },
            },
          }),
        }
      );
      window.clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const candidate = (json.candidates?.[0]?.content?.parts?.[0]?.text ?? '')
          .trim()
          .replace(/^["'“”]+|["'“”]+$/g, '');
        if (isValidAdaptedOutput(candidate, profile)) {
          return { adaptedText: candidate, provider: 'client-gemini' };
        }
      }
    } catch {
      // Fall through to OpenRouter
    }
  }

  // 2. Client-side OpenRouter API (VITE_OPENROUTER_API_KEY / Vault)
  if (keys.openRouterKey) {
    const models = [
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen-2.5-72b-instruct:free',
      'mistralai/mistral-7b-instruct:free',
    ];
    for (const model of models) {
      try {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 5500);
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${keys.openRouterKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'Jatt CineGen AI',
          },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            max_tokens: 180,
            temperature: 0.35,
          }),
        });
        window.clearTimeout(timer);
        if (res.ok) {
          const data = (await res.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const candidate = (data.choices?.[0]?.message?.content ?? '')
            .trim()
            .replace(/^["'“”]+|["'“”]+$/g, '');
          if (isValidAdaptedOutput(candidate, profile)) {
            return { adaptedText: candidate, provider: 'client-openrouter' };
          }
        }
      } catch {
        // Try next OpenRouter model
      }
    }
  }

  // 3. Client-side Groq API if configured
  if (keys.groqKey) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5500);
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.groqKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          max_tokens: 180,
          temperature: 0.35,
        }),
      });
      window.clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const candidate = (data.choices?.[0]?.message?.content ?? '')
          .trim()
          .replace(/^["'“”]+|["'“”]+$/g, '');
        if (isValidAdaptedOutput(candidate, profile)) {
          return { adaptedText: candidate, provider: 'client-groq' };
        }
      }
    } catch {
      // Fall through to Google Translate gtx
    }
  }

  // 4. Zero-key Google Translate gtx fallback (translates English prompt into Urdu/Punjabi/Hindi script)
  if (rawScript) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 5000);
      const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
        profile.gtxTranslateCode
      )}&dt=t&q=${encodeURIComponent(rawScript.slice(0, 320))}`;
      const gtxRes = await fetch(gtxUrl, { signal: controller.signal });
      window.clearTimeout(timer);
      if (gtxRes.ok) {
        const parsed = (await gtxRes.json()) as unknown[];
        if (Array.isArray(parsed?.[0])) {
          const segments = (parsed[0] as unknown[])
            .map((row) => (Array.isArray(row) && typeof row[0] === 'string' ? row[0] : ''))
            .join('')
            .trim();
          if (isValidAdaptedOutput(segments, profile)) {
            return { adaptedText: segments, provider: 'client-gtx' };
          }
        }
      }
    } catch {
      // Fall through to guaranteed non-English localized script
    }
  }

  // 5. Strict non-English fallback: NEVER emit raw English text when Punjabi/Urdu/Saraiki/Hindi is selected
  return {
    adaptedText: getLocalizedFallbackSpeech(profile.id),
    provider: 'localized-fallback',
  };
}

/**
 * Direct client-side Gemini Audio API (`gemini-3.8-flash-lite-tts` v1beta) fallback
 * returning a WAV data URL when backend `/api/tts-audio` is unavailable or lacks a key.
 */
export async function synthesizeGeminiClientTtsAudio(params: {
  text: string;
  voiceLanguageId?: string;
  geminiKey?: string;
}): Promise<string | null> {
  const cleanText = params.text.trim().slice(0, 750);
  if (!cleanText) return null;
  const keys = resolveClientAiKeys({ geminiKey: params.geminiKey });
  if (!keys.geminiKey) return null;

  const profile = resolveVoiceDialectProfile(params.voiceLanguageId || 'en');
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 14000);
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': keys.geminiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: profile.geminiVoiceStyle,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: profile.defaultVoiceName,
                },
              },
            },
          },
        }),
      }
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> };
      }>;
    };
    const inline = json.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) return null;
    const mime = inline.mimeType || 'audio/wav';
    return `data:${mime};base64,${inline.data}`;
  } catch {
    return null;
  }
}

/**
 * Selects ONLY a South Asian / matching regional SpeechSynthesisVoice.
 * Strictly blocks all en-US / en-GB / English voices whenever a non-English language is selected.
 * Returns null if no eligible non-English voice is installed in the browser.
 */
export function findStrictSouthAsianSpeechVoice(
  voices: SpeechSynthesisVoice[],
  langIdOrCode?: string,
  spokenText?: string
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  const profile = resolveVoiceDialectProfile(langIdOrCode || 'en');

  if (!isNonEnglishVoiceSelection(profile.id) && !isNonEnglishVoiceSelection(langIdOrCode)) {
    return (
      voices.find((v) => v.lang.toLowerCase() === 'en-us') ??
      voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
      null
    );
  }

  const eligible = voices.filter(
    (v) => !isBlockedEnglishVoiceNameOrLang(v.lang, v.name)
  );
  if (eligible.length === 0) return null;

  const hasShahmukhi = Boolean(spokenText && /[\u0600-\u06FF]/.test(spokenText));
  const hasGurmukhi = Boolean(spokenText && /[\u0A00-\u0A7F]/.test(spokenText));

  const priorityCodes: string[] = (() => {
    if (profile.id === 'pa-FSD' || profile.id === 'pa-PK' || profile.id === 'skr' || profile.id === 'ur') {
      return ['ur-pk', 'ur-in', 'ur', 'pa-pk', 'pa-in', 'pa', 'hi-in', 'hi'];
    }
    if (profile.id === 'pa-IN' || hasGurmukhi) {
      return ['pa-in', 'pa', 'hi-in', 'hi', 'ur-pk', 'ur'];
    }
    if (profile.id === 'ps') {
      return ['ps', 'ps-af', 'ps-pk', 'fa-ir', 'fa', 'ur-pk', 'ur'];
    }
    if (profile.id === 'bal') {
      return ['ur-pk', 'ur', 'fa-ir', 'fa', 'hi-in'];
    }
    if (profile.id === 'hi') {
      return ['hi-in', 'hi', 'pa-in', 'ur-pk', 'ur'];
    }
    if (hasShahmukhi) {
      return ['ur-pk', 'ur', 'pa-in', 'hi-in'];
    }
    const base = profile.speechCode.toLowerCase();
    const prefix = base.split('-')[0];
    return [base, prefix, 'ur-pk', 'ur', 'pa-in', 'hi-in', 'hi'];
  })();

  for (const code of priorityCodes) {
    const exact = eligible.find((v) => v.lang.toLowerCase().replace('_', '-') === code);
    if (exact) return exact;
    const prefixMatch = eligible.find((v) =>
      v.lang.toLowerCase().replace('_', '-').startsWith(code)
    );
    if (prefixMatch) return prefixMatch;
  }

  // Match by South Asian language name if OS uses non-standard locale tags
  const nameHint = eligible.find((v) =>
    /\b(urdu|punjabi|hindi|saraiki|pashto|bengali|bangla|pakistan|india)\b/i.test(v.name)
  );
  return nameHint ?? null;
}

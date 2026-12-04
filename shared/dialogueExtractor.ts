export type ScriptExtractionMode =
  | 'explicit-dialogue'
  | 'quoted-dialogue'
  | 'scene-narration';

export interface ExtractedSpokenScript {
  script: string;
  mode: ScriptExtractionMode;
  quotedLines: string[];
}

export interface VoiceDialectProfile {
  id: string;
  nativeLabel: string;
  englishName: string;
  scriptName: string;
  speechCode: string;
  gtxTranslateCode: string;
  ttsLanguageCandidates: string[];
  requiredScriptPattern?: RegExp;
  preferNativeAdaptationPrompt: boolean;
  dialectAdaptationRule: string;
  geminiVoiceStyle: string;
  defaultVoiceName: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
}

const TECHNICAL_QUOTED_TOKEN_REGEX =
  /^(?:4k|8k|hd|uhd|1080p|720p|16:9|9:16|1:1|mp4|webm|dslr|raw|cinematic|realistic|photorealistic|anime|pixar|3d)$/i;

const VISUAL_BOILERPLATE_PHRASES_REGEX =
  /\b(?:photorealistic|real\s+life\s+footage|natural\s+human\s+skin\s+texture|8k\s+dslr\s+camera|8k\s+uhd|4k\s+uhd|ultra[-\s]?realistic|hyper[-\s]?realistic|cinematic\s+real\s+world\s+lighting|strictly\s+NOT\s+cartoon|NOT\s+anime|NOT\s+3D\s+illustration|vibrant\s+3D\s+Pixar-style\s+cartoon\s+animation|expressive\s+animated\s+characters|colorful\s+stylized\s+world|bright\s+colorful\s+nursery\s+rhyme\s+animation|cheerful\s+musical\s+kids\s+video|playful\s+characters|soft\s+lighting|anamorphic\s+70mm\s+cinema\s+still|studio\s+shinkai\s+lighting|octane\s+3d\s+render|full[-\s]?body\s+framing|head\s+to\s+toe|wide\s+angle|front[-\s]?facing\s+view|both\s+arms\s+and\s+hands\s+clearly\s+visible|depth\s+of\s+field|volumetric\s+lighting|golden\s+hour\s+lighting|dolly\s+push|slow\s+pan|aerial\s+orbit)\b/gi;

const LEADING_DIRECTOR_COMMAND_REGEX =
  /^(?:please\s+)?(?:create|generate|make|render|shoot|film|produce|animate|show)\s+(?:me\s+)?(?:a|an|the)?\s*(?:ultra[-\s]?realistic|hyper[-\s]?realistic|photorealistic|realistic|cinematic|8k|4k|hd|real[-\s]?life|3d|animated|short)?\s*(?:ai\s+)?(?:video|clip|scene|shot|movie|footage|animation|image|portrait)\s*(?:of|about|showing|featuring|with|where)?\s*/i;

export function stripVisualEngineeringBoilerplate(text: string): string {
  return text
    .replace(VISUAL_BOILERPLATE_PHRASES_REGEX, ' ')
    .replace(/--[a-z]+\s+\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,;:\-.\s]+|[,;\s]+$/g, '')
    .trim();
}

/**
 * Extracts ONLY quoted spoken dialogue ("...", “...”, «...», or speech-cued '...')
 * from a scene prompt, ignoring visual directions like "Create an ultra-realistic...".
 */
export function extractQuotedDialogueLines(rawPrompt: string): string[] {
  const input = rawPrompt.trim();
  if (!input) return [];

  const matches: Array<{ index: number; text: string }> = [];
  const doubleQuotePatterns = [
    /"([^"\r\n]{2,})"/g,
    /“([^”\r\n]{2,})”/g,
    /«([^»\r\n]{2,})»/g,
  ];

  for (const regex of doubleQuotePatterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(input)) !== null) {
      const candidate = m[1].trim();
      if (candidate && !TECHNICAL_QUOTED_TOKEN_REGEX.test(candidate)) {
        matches.push({ index: m.index, text: candidate });
      }
    }
  }

  // Single quotes ONLY when preceded by an explicit speech verb/noun so contractions ("boy's", "don't") never match
  const cuedSingleQuoteRegex =
    /(?:\b(?:say|says|saying|said|speak|speaks|speaking|spoke|ask|asks|asking|asked|reply|replies|replied|shout|shouts|shouting|whisper|whispers|dialogue|voiceover|narration|bolta|bolti|kehta|kehti|bola|boli)\b)\s*[:,-]?\s*'([^'\r\n]{3,})'/gi;
  let sm: RegExpExecArray | null;
  while ((sm = cuedSingleQuoteRegex.exec(input)) !== null) {
    const candidate = sm[1].trim();
    if (candidate && !TECHNICAL_QUOTED_TOKEN_REGEX.test(candidate)) {
      matches.push({ index: sm.index, text: candidate });
    }
  }

  matches.sort((a, b) => a.index - b.index);

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of matches) {
    const clean = item.text.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase();
    if (clean.length >= 2 && !seen.has(key)) {
      seen.add(key);
      deduped.push(clean);
    }
  }

  return deduped;
}

export function getLocalizedFallbackSpeech(langIdOrCode?: string): string {
  const raw = (langIdOrCode || 'en').trim().toLowerCase();
  if (raw === 'pa-fsd') {
    return 'اوئے ہوئے استاد! کی گل اے، چس آ گئی اے اج تاں!';
  }
  if (raw === 'pa-pk' || raw === 'pa-arab-pk') {
    return 'کی حال اے بھراوا، اج دا منظر بڑا سوہنا اے۔';
  }
  if (raw === 'ur' || raw === 'ur-pk' || raw === 'ur-in') {
    return 'السلام علیکم، دیکھیں یہ خوبصورت منظر کیسے زندہ ہوتا ہے۔';
  }
  if (raw === 'skr' || raw === 'skr-pk') {
    return 'کی حال ہِے سئیں، اے سوہنا منظر ݙیکھو۔';
  }
  if (raw === 'pa-in' || raw === 'pa' || raw === 'pa-guru-in') {
    return 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਦੇਖੋ ਇਹ ਖੂਬਸੂਰਤ ਦ੍ਰਿਸ਼ ਕਿਵੇਂ ਸਜਦਾ ਹੈ।';
  }
  if (raw === 'hi' || raw === 'hi-in') {
    return 'नमस्ते, देखिए यह शानदार दृश्य कैसे जीवंत होता है।';
  }
  if (raw === 'ps' || raw === 'ps-af' || raw === 'ps-pk') {
    return 'سلامونه، وګورئ دا ښکلی منظر څنګه ژوندی کېږي.';
  }
  if (raw === 'bal' || raw === 'bal-pk') {
    return 'سلام، بچار ات اے وشیں منظر چوں زندگ بیت۔';
  }
  if (raw === 'bn' || raw === 'bn-bd' || raw === 'bn-in') {
    return 'নমস্কার, দেখুন এই সুন্দর দৃশ্যটি কীভাবে জীবন্ত হয়ে ওঠে।';
  }
  if (raw === 'sd' || raw === 'sd-pk') {
    return 'اسلام عليڪم، ڏسو هي سهڻو منظر ڪيئن جيئرو ٿئي ٿو.';
  }
  if (raw === 'ar' || raw.startsWith('ar-')) {
    return 'أهلاً بكم، شاهدوا هذا المشهد الجميل.';
  }
  if (raw === 'fa' || raw.startsWith('fa-')) {
    return 'سلام، ببینید این صحنه زیبا چگونه جان می‌گیرد.';
  }
  if (raw === 'ta' || raw.startsWith('ta-')) {
    return 'வணக்கம், இந்த அழகான காட்சியைப் பாருங்கள்.';
  }
  if (raw === 'te' || raw.startsWith('te-')) {
    return 'నమస్కారం, ఈ అందమైన దృశ్యాన్ని చూడండి.';
  }
  if (raw === 'mr' || raw.startsWith('mr-')) {
    return 'नमस्कार, पहा हे सुंदर दृश्य कसे जिवंत होते.';
  }
  if (raw === 'ru' || raw.startsWith('ru-')) {
    return 'Посмотрите, как оживает эта красивая сцена.';
  }
  if (raw === 'zh' || raw.startsWith('zh-')) {
    return '请欣赏这一生动绚丽的画面。';
  }
  return 'A cinematic scene unfolds.';
}

export function isNonEnglishVoiceSelection(langIdOrCode?: string): boolean {
  const raw = (langIdOrCode || 'en').trim().toLowerCase();
  return Boolean(raw && raw !== 'en' && !raw.startsWith('en-'));
}

export function isBlockedEnglishVoiceNameOrLang(voiceLang?: string, voiceName?: string): boolean {
  const langLower = (voiceLang || '').trim().toLowerCase();
  const nameLower = (voiceName || '').trim().toLowerCase();
  if (langLower === 'en' || langLower.startsWith('en-') || langLower.startsWith('en_')) {
    return true;
  }
  if (/\b(english|united states|united kingdom|british|american|australian|us english|uk english)\b/i.test(nameLower)) {
    return true;
  }
  return false;
}

/**
 * Extracts spoken script with strict priority:
 * 1. Dedicated Voiceover / Dialogue box text (`explicitDialogue`)
 * 2. Quoted dialogue lines inside `rawPrompt` (dropping all visual directions)
 * 3. Unquoted `Dialogue:` / `Voiceover:` / `Narration:` / `Says:` clauses
 * 4. Cleaned concise narration (only if no dialogue was provided)
 */
export function extractSpokenScript(
  rawPrompt: string,
  explicitDialogue?: string,
  voiceLanguageId?: string
): ExtractedSpokenScript {
  const dedicated = (explicitDialogue || '').trim();
  if (dedicated) {
    const cleanExplicit = stripVisualEngineeringBoilerplate(dedicated) || dedicated;
    return {
      script: cleanExplicit.slice(0, 600),
      mode: 'explicit-dialogue',
      quotedLines: [],
    };
  }

  const promptText = (rawPrompt || '').trim();
  if (!promptText) {
    return {
      script: getLocalizedFallbackSpeech(voiceLanguageId),
      mode: 'scene-narration',
      quotedLines: [],
    };
  }

  const quotedLines = extractQuotedDialogueLines(promptText);
  if (quotedLines.length > 0) {
    const joined = quotedLines
      .map((line) => (/[.!?؟۔!।]$/.test(line) ? line : `${line}.`))
      .join(' ')
      .trim();
    return {
      script: joined.slice(0, 600),
      mode: 'quoted-dialogue',
      quotedLines,
    };
  }

  const cueMatch = promptText.match(
    /(?:\b(?:dialogue|voiceover|voice-over|narration|narrator|speaks|says|bolta\s+hai|kehta\s+hai)\b)\s*:\s*([^\r\n]+)$/i
  );
  if (cueMatch && cueMatch[1]?.trim().length >= 2) {
    const cueScript = stripVisualEngineeringBoilerplate(cueMatch[1].trim()) || cueMatch[1].trim();
    return {
      script: cueScript.slice(0, 500),
      mode: 'quoted-dialogue',
      quotedLines: [cueScript],
    };
  }

  const withoutDirectorLead = promptText.replace(LEADING_DIRECTOR_COMMAND_REGEX, '').trim();
  let narration = stripVisualEngineeringBoilerplate(withoutDirectorLead || promptText);
  if (!narration) {
    narration = isNonEnglishVoiceSelection(voiceLanguageId)
      ? getLocalizedFallbackSpeech(voiceLanguageId)
      : stripVisualEngineeringBoilerplate(promptText) || promptText;
  }
  if (narration.length > 180) {
    const sliced = narration.slice(0, 180);
    const lastSpace = sliced.lastIndexOf(' ');
    narration = (lastSpace > 60 ? sliced.slice(0, lastSpace) : sliced).trim();
  }

  return {
    script: narration,
    mode: 'scene-narration',
    quotedLines: [],
  };
}

export const VOICE_DIALECT_PROFILES: Record<string, VoiceDialectProfile> = {
  en: {
    id: 'en',
    nativeLabel: 'EN',
    englishName: 'English',
    scriptName: 'English (Latin script)',
    speechCode: 'en-US',
    gtxTranslateCode: 'en',
    ttsLanguageCandidates: ['en'],
    preferNativeAdaptationPrompt: false,
    dialectAdaptationRule:
      'Deliver natural, expressive conversational English spoken cleanly for video voiceover.',
    geminiVoiceStyle: 'Clear, expressive, natural conversational English speaker',
    defaultVoiceName: 'Kore',
  },
  ur: {
    id: 'ur',
    nativeLabel: 'اردو',
    englishName: 'Urdu (Pakistan)',
    scriptName: 'Pakistani Urdu in Arabic/Urdu Nastaliq script (اردو رسم الخط)',
    speechCode: 'ur-PK',
    gtxTranslateCode: 'ur',
    ttsLanguageCandidates: ['ur', 'hi'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic, natural Pakistani Urdu written strictly in Urdu script (اردو). Do NOT keep Roman Urdu or English words unless they are proper names.',
    geminiVoiceStyle:
      'Speak in an authentic, warm Pakistani Urdu (ur-PK) accent and natural intonation',
    defaultVoiceName: 'Charon',
  },
  'pa-PK': {
    id: 'pa-PK',
    nativeLabel: 'پنجابی (PK)',
    englishName: 'Pakistani Punjabi',
    scriptName: 'Pakistani Shahmukhi Punjabi script (شاہ مکھی پنجابی / اردو حروف)',
    speechCode: 'pa-PK',
    gtxTranslateCode: 'ur',
    ttsLanguageCandidates: ['ur', 'pa', 'hi'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic, natural Pakistani Punjabi (Lahori/Majhi style) written strictly in Shahmukhi Urdu script (e.g., کی حال اے، کیہ کر رہے او، آ جاؤ). Never output English or Gurmukhi.',
    geminiVoiceStyle:
      'Speak in an authentic, warm Pakistani Punjabi (Pakistani Punjab) accent and natural rhythmic tone',
    defaultVoiceName: 'Charon',
  },
  'pa-FSD': {
    id: 'pa-FSD',
    nativeLabel: 'فیصل آبادی',
    englishName: 'Faisalabadi Punjabi',
    scriptName: 'Faisalabadi Pakistani Punjabi in Shahmukhi Urdu script (فیصل آبادی پنجابی)',
    speechCode: 'pa-PK',
    gtxTranslateCode: 'ur',
    ttsLanguageCandidates: ['ur', 'pa', 'hi'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into lively, authentic Pakistani Faisalabadi Punjabi written strictly in Shahmukhi Urdu script with authentic Faisalabadi tone (e.g., اوئے بھرا، کی گل اے استاد، چس آ گئی، آ جاؤ یار). Keep the exact speaker meaning while sounding unmistakably Faisalabadi.',
    geminiVoiceStyle:
      'Speak in an authentic, energetic Pakistani Faisalabadi Punjabi accent with warm comedic desi inflection',
    defaultVoiceName: 'Puck',
  },
  'pa-IN': {
    id: 'pa-IN',
    nativeLabel: 'ਪੰਜਾਬੀ (IN)',
    englishName: 'Indian Punjabi (Gurmukhi)',
    scriptName: 'Gurmukhi Punjabi script (ਪੰਜਾਬੀ ਗੁਰਮੁਖੀ)',
    speechCode: 'pa-IN',
    gtxTranslateCode: 'pa',
    ttsLanguageCandidates: ['pa', 'hi', 'ur'],
    requiredScriptPattern: /[\u0A00-\u0A7F]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural Punjabi written strictly in Gurmukhi script (ਪੰਜਾਬੀ).',
    geminiVoiceStyle: 'Speak in a clear, warm authentic Punjabi (pa-IN) accent and expressive tone',
    defaultVoiceName: 'Kore',
  },
  skr: {
    id: 'skr',
    nativeLabel: 'سرائیکی',
    englishName: 'Saraiki',
    scriptName: 'Saraiki in Shahmukhi Urdu/Arabic script (سرائیکی)',
    speechCode: 'skr-PK',
    gtxTranslateCode: 'ur',
    ttsLanguageCandidates: ['ur', 'pa', 'hi'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic, sweet Pakistani Saraiki dialect (Multani/Bahawalpuri style, e.g., کی حال ہِے، آؤ جی، تساں کیویں ہو، چنگا تھی گیا) written strictly in Shahmukhi Saraiki/Urdu script.',
    geminiVoiceStyle:
      'Speak in a warm, gentle authentic Pakistani Saraiki accent and Pakistani Urdu/Punjabi vocal cadence',
    defaultVoiceName: 'Zephyr',
  },
  ps: {
    id: 'ps',
    nativeLabel: 'پښتو',
    englishName: 'Pashto',
    scriptName: 'Pashto Arabic script (پښتو)',
    speechCode: 'ps-AF',
    gtxTranslateCode: 'ps',
    ttsLanguageCandidates: ['ps', 'fa', 'ur'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic Pashto written strictly in Pashto script (پښتو).',
    geminiVoiceStyle: 'Speak in a natural, authentic Pashto (Peshawar/Kandahar) accent',
    defaultVoiceName: 'Charon',
  },
  bal: {
    id: 'bal',
    nativeLabel: 'بلوچی',
    englishName: 'Balochi',
    scriptName: 'Balochi Arabic script (بلوچی)',
    speechCode: 'bal-PK',
    gtxTranslateCode: 'fa',
    ttsLanguageCandidates: ['fa', 'ur'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic Balochi written strictly in Balochi/Arabic script (بلوچی).',
    geminiVoiceStyle: 'Speak in a dignified, authentic Pakistani Balochi accent and cadence',
    defaultVoiceName: 'Charon',
  },
  hi: {
    id: 'hi',
    nativeLabel: 'हिन्दी',
    englishName: 'Hindi',
    scriptName: 'Hindi in Devanagari script (हिन्दी)',
    speechCode: 'hi-IN',
    gtxTranslateCode: 'hi',
    ttsLanguageCandidates: ['hi', 'ur'],
    requiredScriptPattern: /[\u0900-\u097F]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural spoken Hindi written strictly in Devanagari script (हिन्दी).',
    geminiVoiceStyle: 'Speak in a clear, expressive natural Hindi (hi-IN) accent',
    defaultVoiceName: 'Kore',
  },
  bn: {
    id: 'bn',
    nativeLabel: 'বাংলা',
    englishName: 'Bangla / Bengali',
    scriptName: 'Bengali script (বাংলা)',
    speechCode: 'bn-BD',
    gtxTranslateCode: 'bn',
    ttsLanguageCandidates: ['bn', 'hi'],
    requiredScriptPattern: /[\u0980-\u09FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural spoken Bangla / Bengali written strictly in Bengali script (বাংলা).',
    geminiVoiceStyle: 'Speak in a natural, expressive Bengali (bn-BD) accent',
    defaultVoiceName: 'Zephyr',
  },
  fa: {
    id: 'fa',
    nativeLabel: 'فارسی',
    englishName: 'Persian / Farsi',
    scriptName: 'Persian script (فارسی)',
    speechCode: 'fa-IR',
    gtxTranslateCode: 'fa',
    ttsLanguageCandidates: ['fa', 'ur'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural Persian written strictly in Persian script.',
    geminiVoiceStyle: 'Speak in a natural Persian (fa-IR) accent',
    defaultVoiceName: 'Zephyr',
  },
  ar: {
    id: 'ar',
    nativeLabel: 'العربية',
    englishName: 'Arabic',
    scriptName: 'Arabic script (العربية)',
    speechCode: 'ar-SA',
    gtxTranslateCode: 'ar',
    ttsLanguageCandidates: ['ar', 'ur'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural spoken Arabic written strictly in Arabic script.',
    geminiVoiceStyle: 'Speak in a natural Arabic accent',
    defaultVoiceName: 'Charon',
  },
  ru: {
    id: 'ru',
    nativeLabel: 'Русский',
    englishName: 'Russian',
    scriptName: 'Cyrillic Russian script',
    speechCode: 'ru-RU',
    gtxTranslateCode: 'ru',
    ttsLanguageCandidates: ['ru'],
    requiredScriptPattern: /[\u0400-\u04FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural Russian written in Cyrillic script.',
    geminiVoiceStyle: 'Speak in a natural Russian accent',
    defaultVoiceName: 'Charon',
  },
  zh: {
    id: 'zh',
    nativeLabel: '中文',
    englishName: 'Chinese (Mandarin)',
    scriptName: 'Simplified Chinese characters',
    speechCode: 'zh-CN',
    gtxTranslateCode: 'zh-CN',
    ttsLanguageCandidates: ['zh-CN'],
    requiredScriptPattern: /[\u4E00-\u9FFF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural Mandarin Chinese.',
    geminiVoiceStyle: 'Speak in a natural Mandarin Chinese accent',
    defaultVoiceName: 'Kore',
  },
  ta: {
    id: 'ta',
    nativeLabel: 'தமிழ்',
    englishName: 'Tamil',
    scriptName: 'Tamil script',
    speechCode: 'ta-IN',
    gtxTranslateCode: 'ta',
    ttsLanguageCandidates: ['ta', 'hi'],
    requiredScriptPattern: /[\u0B80-\u0BFF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural spoken Tamil in Tamil script.',
    geminiVoiceStyle: 'Speak in a natural Tamil accent',
    defaultVoiceName: 'Kore',
  },
  te: {
    id: 'te',
    nativeLabel: 'తెలుగు',
    englishName: 'Telugu',
    scriptName: 'Telugu script',
    speechCode: 'te-IN',
    gtxTranslateCode: 'te',
    ttsLanguageCandidates: ['te', 'hi'],
    requiredScriptPattern: /[\u0C00-\u0C7F]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural spoken Telugu in Telugu script.',
    geminiVoiceStyle: 'Speak in a natural Telugu accent',
    defaultVoiceName: 'Zephyr',
  },
  sd: {
    id: 'sd',
    nativeLabel: 'سنڌي',
    englishName: 'Sindhi',
    scriptName: 'Sindhi Arabic script (سنڌي)',
    speechCode: 'sd-PK',
    gtxTranslateCode: 'sd',
    ttsLanguageCandidates: ['sd', 'ur'],
    requiredScriptPattern: /[\u0600-\u06FF]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into authentic Sindhi written in Sindhi Arabic script.',
    geminiVoiceStyle: 'Speak in a natural Pakistani Sindhi accent',
    defaultVoiceName: 'Charon',
  },
  mr: {
    id: 'mr',
    nativeLabel: 'मराठी',
    englishName: 'Marathi',
    scriptName: 'Devanagari Marathi script',
    speechCode: 'mr-IN',
    gtxTranslateCode: 'mr',
    ttsLanguageCandidates: ['mr', 'hi'],
    requiredScriptPattern: /[\u0900-\u097F]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into natural Marathi in Devanagari script.',
    geminiVoiceStyle: 'Speak in a natural Marathi accent',
    defaultVoiceName: 'Kore',
  },
  sa: {
    id: 'sa',
    nativeLabel: 'संस्कृतम्',
    englishName: 'Sanskrit',
    scriptName: 'Devanagari Sanskrit script',
    speechCode: 'sa-IN',
    gtxTranslateCode: 'hi',
    ttsLanguageCandidates: ['hi'],
    requiredScriptPattern: /[\u0900-\u097F]/,
    preferNativeAdaptationPrompt: true,
    dialectAdaptationRule:
      'Translate or adapt ONLY the spoken line into expressive classical Sanskrit in Devanagari script.',
    geminiVoiceStyle: 'Speak in clear classical Sanskrit articulation',
    defaultVoiceName: 'Charon',
  },
};

export function resolveVoiceDialectProfile(langIdOrCode?: string): VoiceDialectProfile {
  const raw = (langIdOrCode || 'en').trim();
  if (VOICE_DIALECT_PROFILES[raw]) {
    return VOICE_DIALECT_PROFILES[raw];
  }
  if (raw === 'pa' || raw === 'pa-Guru-IN') return VOICE_DIALECT_PROFILES['pa-IN'];
  if (raw === 'ur-PK' || raw === 'ur-IN') return VOICE_DIALECT_PROFILES.ur;
  if (raw === 'skr-PK') return VOICE_DIALECT_PROFILES.skr;
  if (raw === 'ps-AF' || raw === 'ps-PK') return VOICE_DIALECT_PROFILES.ps;
  if (raw === 'bal-PK') return VOICE_DIALECT_PROFILES.bal;
  if (raw === 'bn-BD' || raw === 'bn-IN') return VOICE_DIALECT_PROFILES.bn;
  if (raw === 'zh-CN' || raw === 'zh-TW') return VOICE_DIALECT_PROFILES.zh;

  const prefix = raw.split('-')[0].toLowerCase();
  if (prefix === 'pa') return VOICE_DIALECT_PROFILES['pa-IN'];
  if (VOICE_DIALECT_PROFILES[prefix]) return VOICE_DIALECT_PROFILES[prefix];
  return VOICE_DIALECT_PROFILES.en;
}

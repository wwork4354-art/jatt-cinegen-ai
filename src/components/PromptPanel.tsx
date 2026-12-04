import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Globe,
  ImagePlus,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Mic,
  MicOff,
  Music,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import {
  maskApiKey,
  sanitizeUserText,
  validateMediaUploadFile,
  validateSafePromptAndScript,
} from '../../shared/securityShield';
import {
  enhanceTextToVideoPromptFraming,
  type VideoContentTypeId,
} from '../../shared/videoPromptFraming';
import { LANGUAGES, type LanguageCode, type UIStrings } from '../lib/i18n';
import {
  speakVoiceConfirmation,
  stopVoiceReadback,
} from '../lib/voiceSpeaker';
import {
  getVoiceLanguageById,
  MORE_VOICE_LANGUAGES,
  QUICK_VOICE_LANGUAGES,
} from '../lib/voiceLanguages';
import { CharacterLockCard } from './CharacterLockCard';
import {
  CAMERA_MOTIONS,
  STYLE_PRESETS,
  type AspectRatio,
  type CameraMotionId,
  type CharacterFaceLockConfig,
  type CreationItem,
  type StudioTab,
  type StylePresetId,
  type VideoDuration,
  type VideoQuality,
  type VideoSourceMode,
} from '../types/studio';

interface PromptPanelProps {
  mode: Exclude<StudioTab, 'creations' | 'lifetime-free' | 'film-director'>;
  language: LanguageCode;
  onLanguageChange: (code: LanguageCode) => void;
  voiceLanguageId: string;
  onVoiceLanguageChange: (id: string) => void;
  strings: UIStrings;
  prompt: string;
  onPromptChange: (value: string) => void;
  previousPrompt: string | null;
  onUndoEnhance: () => void;
  onEnhancePrompt: () => Promise<void>;
  isEnhancing: boolean;
  aspectRatio: AspectRatio;
  onAspectRatioChange: (ratio: AspectRatio) => void;
  stylePreset: StylePresetId;
  onStylePresetChange: (style: StylePresetId) => void;
  videoType: VideoContentTypeId;
  onVideoTypeChange: (videoType: VideoContentTypeId) => void;
  duration: VideoDuration;
  onDurationChange: (duration: VideoDuration) => void;
  cameraMotion: CameraMotionId;
  onCameraMotionChange: (motion: CameraMotionId) => void;
  quality: VideoQuality;
  onQualityChange: (quality: VideoQuality) => void;
  voiceoverEnabled: boolean;
  onVoiceoverChange: (enabled: boolean) => void;
  voiceoverScript: string;
  onVoiceoverScriptChange: (value: string) => void;
  backgroundMusicFile: File | null;
  onBackgroundMusicChange: (file: File | null) => void;
  videoSourceMode: VideoSourceMode;
  onVideoSourceModeChange: (mode: VideoSourceMode) => void;
  hfToken: string;
  onHfTokenChange: (token: string) => void;
  digenKey: string;
  onDigenKeyChange: (key: string) => void;
  agnesApiKey: string;
  onAgnesApiKeyChange: (key: string) => void;
  falKey: string;
  onFalKeyChange: (key: string) => void;
  replicateToken: string;
  onReplicateTokenChange: (token: string) => void;
  togetherKey: string;
  onTogetherKeyChange: (key: string) => void;
  groqKey: string;
  onGroqKeyChange: (key: string) => void;
  openRouterKey: string;
  onOpenRouterKeyChange: (key: string) => void;
  hasGpuKeys: boolean;
  isAdminUnlocked: boolean;
  onOpenEngineVault: () => void;
  customBackendUrl: string;
  onCustomBackendUrlChange: (url: string) => void;
  uploadedImageUrl: string | null;
  onUploadedImageChange: (dataUrl: string | null) => void;
  lipSyncAudioMode: 'upload' | 'tts';
  onLipSyncAudioModeChange: (mode: 'upload' | 'tts') => void;
  lipSyncAudioFile: File | null;
  onLipSyncAudioFileChange: (file: File | null) => void;
  recentImages: CreationItem[];
  characterFaceLock: CharacterFaceLockConfig;
  onCharacterFaceLockChange: (next: CharacterFaceLockConfig) => void;
  voiceAutoGenerate: boolean;
  onVoiceAutoGenerateChange: (enabled: boolean) => void;
  voiceReadbackEnabled: boolean;
  onVoiceReadbackChange: (enabled: boolean) => void;
  cooldownSeconds: number;
  isProActive: boolean;
  proStatusLabel?: string;
  freeQuotaRemaining: number;
  freeQuotaTotal: number;
  onProDurationBlocked: () => void;
  onSecurityAlert: (message: string) => void;
  isGenerating: boolean;
  onGenerate: (overridePrompt?: string) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const SAMPLE_PROMPTS: Record<
  Exclude<StudioTab, 'creations' | 'lifetime-free' | 'film-director'>,
  string[]
> = {
  'text-to-video': [
    'A majestic lion walking in a glowing cyberpunk jungle at sunset',
    'Slow aerial reveal over volcanic black sand beaches with rolling surf',
    'High-speed magnetic train gliding across an alpine viaduct at twilight',
  ],
  'image-to-video': [
    'Gentle wind ripples across the scene while warm ambient light slowly shifts',
    'Subtle cinematic dolly push-in with drifting atmospheric dust motes',
    'Camera slowly pans right as reflections shimmer across the foreground',
  ],
  'text-to-image': [
    'Obsidian glass pavilion perched above misty basalt sea cliffs at blue hour',
    'Bioluminescent deep-sea jellyfish drifting through dark indigo ocean abyss',
    'Futuristic Kyoto tramway crossing a rain-drenched lantern bridge at dusk',
  ],
  'lip-sync': [
    'Welcome to Jatt CineGen AI! Today we are turning any still photo into a living talking video.',
    'اوئے ہوئے استاد! آج تاں چس آ گئی اے، ساڈی فوٹو وی ہس ہس کے بول پئی!',
    'Sat Sri Akal saareyan nu! Ajj assi AI naal apni photo nu bolan wali video vich badal rahe haan.',
  ],
};

export function PromptPanel({
  mode,
  language,
  onLanguageChange,
  voiceLanguageId,
  onVoiceLanguageChange,
  strings,
  prompt,
  onPromptChange,
  previousPrompt,
  onUndoEnhance,
  onEnhancePrompt,
  isEnhancing,
  aspectRatio,
  onAspectRatioChange,
  stylePreset,
  onStylePresetChange,
  videoType,
  onVideoTypeChange,
  duration,
  onDurationChange,
  cameraMotion,
  onCameraMotionChange,
  quality,
  onQualityChange,
  voiceoverEnabled,
  onVoiceoverChange,
  voiceoverScript,
  onVoiceoverScriptChange,
  backgroundMusicFile,
  onBackgroundMusicChange,
  videoSourceMode,
  onVideoSourceModeChange,
  hfToken,
  onHfTokenChange,
  digenKey,
  onDigenKeyChange,
  agnesApiKey,
  onAgnesApiKeyChange,
  falKey,
  onFalKeyChange,
  replicateToken,
  onReplicateTokenChange,
  togetherKey,
  onTogetherKeyChange,
  groqKey,
  onGroqKeyChange,
  openRouterKey,
  onOpenRouterKeyChange,
  hasGpuKeys,
  isAdminUnlocked,
  onOpenEngineVault,
  customBackendUrl,
  onCustomBackendUrlChange,
  uploadedImageUrl,
  onUploadedImageChange,
  lipSyncAudioMode,
  onLipSyncAudioModeChange,
  lipSyncAudioFile,
  onLipSyncAudioFileChange,
  recentImages,
  characterFaceLock,
  onCharacterFaceLockChange,
  voiceAutoGenerate,
  onVoiceAutoGenerateChange,
  voiceReadbackEnabled,
  onVoiceReadbackChange,
  cooldownSeconds,
  isProActive,
  proStatusLabel,
  freeQuotaRemaining,
  freeQuotaTotal,
  onProDurationBlocked,
  onSecurityAlert,
  isGenerating,
  onGenerate,
}: PromptPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const lipSyncAudioInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const voiceFirstSessionRef = useRef(false);
  const sessionCapturedTextRef = useRef('');
  const autoGenTimeoutRef = useRef<number | null>(null);
  const autoGenIntervalRef = useRef<number | null>(null);
  const voiceAutoGenRef = useRef(voiceAutoGenerate);
  voiceAutoGenRef.current = voiceAutoGenerate;
  const voiceReadbackRef = useRef(voiceReadbackEnabled);
  voiceReadbackRef.current = voiceReadbackEnabled;

  const [lipSyncAudioPreviewUrl, setLipSyncAudioPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!lipSyncAudioFile) {
      setLipSyncAudioPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(lipSyncAudioFile);
    setLipSyncAudioPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [lipSyncAudioFile]);

  const [isDragging, setIsDragging] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isVoiceFirstActive, setIsVoiceFirstActive] = useState(false);
  const [isTranscribingVoice, setIsTranscribingVoice] = useState(false);
  const [isEnrichingSpeech, setIsEnrichingSpeech] = useState(false);
  const [autoGenCountdown, setAutoGenCountdown] = useState<number | null>(null);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceStatusNote, setVoiceStatusNote] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isEngineSettingsOpen, setIsEngineSettingsOpen] = useState(false);
  const [showHfToken, setShowHfToken] = useState(false);
  const [showDigenKey, setShowDigenKey] = useState(false);
  const [digenSavedFlash, setDigenSavedFlash] = useState(false);
  const [showAgnesKey, setShowAgnesKey] = useState(false);
  const [showFalKey, setShowFalKey] = useState(false);
  const [showReplicateToken, setShowReplicateToken] = useState(false);
  const [showTogetherKey, setShowTogetherKey] = useState(false);
  const [showGroqKey, setShowGroqKey] = useState(false);
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [backendStatus, setBackendStatus] = useState<{
    checking: boolean;
    ok?: boolean;
    message?: string;
  }>({ checking: false });

  useEffect(() => {
    const raw = language as string;
    if (raw === 'ur') onVoiceLanguageChange('ur');
    else if (raw === 'pa-IN' || raw === 'pa') onVoiceLanguageChange('pa-IN');
    else if (raw === 'pa-PK') onVoiceLanguageChange('pa-PK');
    else if (raw === 'pa-FSD') onVoiceLanguageChange('pa-FSD');
    else if (raw === 'hi') onVoiceLanguageChange('hi');
    else if (raw === 'ar') onVoiceLanguageChange('ar');
    else if (raw === 'ru') onVoiceLanguageChange('ru');
    else if (raw === 'zh') onVoiceLanguageChange('zh');
    else if (raw === 'sd') onVoiceLanguageChange('sd');
    else if (raw === 'ta') onVoiceLanguageChange('ta');
    else if (raw === 'te') onVoiceLanguageChange('te');
    else if (raw === 'en') onVoiceLanguageChange('en');
  }, [language, onVoiceLanguageChange]);

  const clearAutoGenerateCountdown = () => {
    if (autoGenTimeoutRef.current !== null) {
      window.clearTimeout(autoGenTimeoutRef.current);
      autoGenTimeoutRef.current = null;
    }
    if (autoGenIntervalRef.current !== null) {
      window.clearInterval(autoGenIntervalRef.current);
      autoGenIntervalRef.current = null;
    }
    setAutoGenCountdown(null);
  };

  useEffect(() => {
    return () => {
      clearAutoGenerateCountdown();
      stopVoiceReadback();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore cleanup errors
        }
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore cleanup errors
        }
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const activeVoiceLang = getVoiceLanguageById(voiceLanguageId);
  const isMoreLanguageSelected = !activeVoiceLang.isQuickPill;

  const enrichSpokenPromptFallback = (spoken: string): string => {
    const clean = spoken.trim();
    if (!clean) return '';
    if (voiceLanguageId === 'pa-FSD') {
      return mode === 'lip-sync'
        ? `اوئے ہوئے! کی گل اے استاد، آج تاں چس آ گئی اے! ${clean} — ات چُک دیو یار!`
        : `اوئے ہوئے استاد! چس آ گئی — ${clean}، زبردست فیصل آبادی شغل میلہ، چمکدار سنیما لائٹنگ تے کمال فریم!`;
    }
    if (mode === 'lip-sync') return clean;
    const styleDesc =
      stylePreset === 'anime'
        ? 'theatrical anime animation, crisp linework, vibrant lighting'
        : stylePreset === '3d-render'
        ? 'octane 3D cinematic render, volumetric depth, sharp focus'
        : stylePreset === 'realistic'
        ? 'photorealistic live-action 8k cinematography, natural lighting'
        : 'cinematic film lighting, atmospheric depth, sharp 4k detail';
    const expanded = `${clean}, ${styleDesc}, dramatic balanced framing`;
    return mode === 'text-to-video' ? enhanceTextToVideoPromptFraming(expanded) : expanded;
  };

  const finalizeVoiceFirstSpeech = async (rawSpoken: string) => {
    const securityCheck = validateSafePromptAndScript(rawSpoken, 'Voice input');
    if (!securityCheck.safe) {
      const msg = securityCheck.reason || 'Blocked unsafe voice input.';
      setVoiceError(msg);
      onSecurityAlert(msg);
      return;
    }

    const cleanSpoken = securityCheck.sanitized.trim();
    if (!cleanSpoken) return;

    setIsEnrichingSpeech(true);
    setVoiceStatusNote('Converting speech into detailed AI prompt...');
    let enrichedPrompt = '';

    try {
      const res = await fetch('/api/enhance-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: cleanSpoken,
          mode,
          style: stylePreset,
          cameraMotion,
          voiceLanguageId,
          languageCode: language,
          groqKey: groqKey.trim() || undefined,
          openRouterKey: openRouterKey.trim() || undefined,
          togetherKey: togetherKey.trim() || undefined,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { enhancedPrompt?: string };
        if (data.enhancedPrompt?.trim()) {
          enrichedPrompt = sanitizeUserText(data.enhancedPrompt.trim());
        }
      }
    } catch {
      // Fallback to zero-key local enrichment
    }

    if (!enrichedPrompt) {
      enrichedPrompt = enrichSpokenPromptFallback(cleanSpoken);
    }

    onPromptChange(enrichedPrompt);
    setIsEnrichingSpeech(false);
    setVoiceStatusNote(`Ready (${activeVoiceLang.nativeLabel}): detailed prompt created from voice.`);

    if (voiceAutoGenRef.current && !isGenerating) {
      clearAutoGenerateCountdown();
      setAutoGenCountdown(2);
      if (voiceReadbackRef.current) {
        void speakVoiceConfirmation(voiceLanguageId, 'autoGeneratingIn2s');
      }
      let remaining = 2;
      autoGenIntervalRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          setAutoGenCountdown(remaining);
        }
      }, 1000);
      autoGenTimeoutRef.current = window.setTimeout(() => {
        clearAutoGenerateCountdown();
        onGenerate(enrichedPrompt);
      }, 2000);
    } else if (voiceReadbackRef.current) {
      void speakVoiceConfirmation(voiceLanguageId, 'promptEnhanced');
    }
  };

  const startRecognitionWithCodes = (
    SpeechRecCtor: new () => SpeechRecognitionInstanceLike,
    codeQueue: string[],
    queueIndex: number
  ) => {
    const activeCode = codeQueue[queueIndex];
    if (!activeCode) {
      setVoiceError(`Speech recognition is unavailable for ${activeVoiceLang.englishName} on this browser.`);
      setIsListening(false);
      return;
    }

    let retryingFallback = false;
    try {
      const recognition = new SpeechRecCtor();
      recognition.lang = activeCode;
      recognition.continuous = true;
      recognition.interimResults = true;

      if (queueIndex > 0) {
        setVoiceStatusNote(
          `Listening with ${activeCode} speech engine for ${activeVoiceLang.nativeLabel}`
        );
      } else {
        setVoiceStatusNote(
          activeVoiceLang.id !== 'en'
            ? `Speak in ${activeVoiceLang.englishName} — auto-translates to English for AI scenes`
            : null
        );
      }

      recognition.onresult = (event) => {
        try {
          const results = event?.results;
          if (!results || typeof results.length !== 'number') return;
          let finalChunk = '';
          let interimChunk = '';
          const startIdx = Math.max(0, Number(event.resultIndex) || 0);
          for (let i = startIdx; i < results.length; i += 1) {
            const result = results[i];
            if (!result) continue;
            const text = result[0]?.transcript ?? '';
            if (result.isFinal) {
              finalChunk += text;
            } else {
              interimChunk += text;
            }
          }
          if (finalChunk.trim()) {
            const safeChunk = sanitizeUserText(finalChunk.trim());
            sessionCapturedTextRef.current = sessionCapturedTextRef.current
              ? `${sessionCapturedTextRef.current} ${safeChunk}`
              : safeChunk;
            const current = promptRef.current.trim();
            const appended = current ? `${current} ${safeChunk}` : safeChunk;
            onPromptChange(appended);
          }
          setInterimTranscript(interimChunk.trim());
        } catch {
          // Ignore malformed browser SpeechRecognition result payloads
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'language-not-supported' && queueIndex + 1 < codeQueue.length) {
          retryingFallback = true;
          try {
            recognition.stop();
          } catch {
            // Ignore stop error before fallback retry
          }
          startRecognitionWithCodes(SpeechRecCtor, codeQueue, queueIndex + 1);
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setVoiceError('Microphone access denied. Please allow microphone permission.');
        } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
          setVoiceError(`Voice recognition error: ${event.error}`);
        }
        setIsListening(false);
        setIsVoiceFirstActive(false);
        voiceFirstSessionRef.current = false;
        setInterimTranscript('');
      };

      recognition.onend = () => {
        if (retryingFallback) return;
        const wasVoiceFirst = voiceFirstSessionRef.current;
        const captured = sessionCapturedTextRef.current.trim() || promptRef.current.trim();
        voiceFirstSessionRef.current = false;
        sessionCapturedTextRef.current = '';
        setIsListening(false);
        setIsVoiceFirstActive(false);
        setInterimTranscript('');
        recognitionRef.current = null;
        if (wasVoiceFirst && captured) {
          void finalizeVoiceFirstSpeech(captured);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch {
      if (queueIndex + 1 < codeQueue.length) {
        startRecognitionWithCodes(SpeechRecCtor, codeQueue, queueIndex + 1);
      } else {
        setVoiceError('Could not start voice recognition on this device.');
        setIsListening(false);
        setIsVoiceFirstActive(false);
        voiceFirstSessionRef.current = false;
      }
    }
  };

  const transcribeAudioWithGroqWhisper = async (audioBlob: Blob) => {
    setIsTranscribingVoice(true);
    setVoiceStatusNote(`Transcribing ${activeVoiceLang.englishName} via Groq whisper-large-v3-turbo...`);
    try {
      const whisperLang = activeVoiceLang.translateHintCode.split('-')[0] || 'en';
      const base64Audio = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
        reader.readAsDataURL(audioBlob);
      });

      let transcriptText = '';
      try {
        const apiRes = await fetch('/api/transcribe-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: base64Audio,
            mimeType: audioBlob.type || 'audio/webm',
            languageCode: whisperLang,
            groqKey: groqKey.trim() || undefined,
          }),
        });
        const contentType = apiRes.headers.get('content-type') || '';
        if (apiRes.ok && contentType.includes('application/json')) {
          const payload = (await apiRes.json()) as { text?: string };
          transcriptText = (payload.text ?? '').trim();
        } else if (apiRes.status !== 404) {
          const errPayload = contentType.includes('application/json')
            ? ((await apiRes.json().catch(() => ({}))) as { error?: string })
            : {};
          if (!groqKey.trim()) {
            throw new Error(errPayload.error || 'Voice transcription failed.');
          }
        }
      } catch (err) {
        if (!groqKey.trim()) throw err;
      }

      if (!transcriptText && groqKey.trim()) {
        const ext = (audioBlob.type || '').includes('mp4')
          ? 'm4a'
          : (audioBlob.type || '').includes('ogg')
          ? 'ogg'
          : 'webm';
        const form = new FormData();
        form.append('file', audioBlob, `voice-input.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');
        if (whisperLang) form.append('language', whisperLang);

        const directRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${groqKey.trim()}` },
          body: form,
        });
        if (!directRes.ok) {
          throw new Error(`Groq Whisper failed (${directRes.status})`);
        }
        const directData = (await directRes.json()) as { text?: string };
        transcriptText = (directData.text ?? '').trim();
      }

      if (transcriptText) {
        const safeTranscript = sanitizeUserText(transcriptText);
        const wasVoiceFirst = voiceFirstSessionRef.current;
        voiceFirstSessionRef.current = false;
        setIsVoiceFirstActive(false);
        const current = promptRef.current.trim();
        const combined = current ? `${current} ${safeTranscript}` : safeTranscript;
        onPromptChange(combined);
        setVoiceStatusNote(`Transcribed with Groq whisper-large-v3-turbo (${activeVoiceLang.nativeLabel}).`);
        if (wasVoiceFirst) {
          await finalizeVoiceFirstSpeech(safeTranscript);
        }
      } else {
        voiceFirstSessionRef.current = false;
        setIsVoiceFirstActive(false);
        setVoiceError('No clear speech detected in recording. Please speak closer to the mic.');
      }
    } catch (err) {
      voiceFirstSessionRef.current = false;
      setIsVoiceFirstActive(false);
      setVoiceError(err instanceof Error ? err.message : 'Groq Whisper voice transcription failed.');
    } finally {
      setIsTranscribingVoice(false);
    }
  };

  const startGroqWhisperRecording = async (): Promise<boolean> => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }
        mediaRecorderRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
        if (chunks.length > 0) {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          void transcribeAudioWithGroqWhisper(blob);
        } else {
          voiceFirstSessionRef.current = false;
          setIsVoiceFirstActive(false);
        }
      };

      recorder.start();
      setIsListening(true);
      setVoiceStatusNote(
        `Recording ${activeVoiceLang.englishName} for Groq Whisper — click button again to transcribe`
      );
      return true;
    } catch {
      setVoiceError('Microphone access denied. Please allow microphone permission.');
      voiceFirstSessionRef.current = false;
      setIsVoiceFirstActive(false);
      return true;
    }
  };

  const startVoiceCapture = async (voiceFirstMode: boolean) => {
    if (isTranscribingVoice || isEnrichingSpeech) return;
    clearAutoGenerateCountdown();
    setVoiceError(null);
    setVoiceStatusNote(null);

    if (isListening && mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      return;
    }

    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      return;
    }

    voiceFirstSessionRef.current = voiceFirstMode;
    sessionCapturedTextRef.current = '';
    setIsVoiceFirstActive(voiceFirstMode);

    if (voiceFirstMode) {
      if (!voiceReadbackEnabled) {
        onVoiceReadbackChange(true);
      }
      if (!promptRef.current.trim()) {
        sessionCapturedTextRef.current = '';
      }
      void speakVoiceConfirmation(voiceLanguageId, 'listeningStart');
    }

    if (groqKey.trim()) {
      const started = await startGroqWhisperRecording();
      if (started) return;
    }

    const SpeechRecCtor =
      (
        window as unknown as {
          SpeechRecognition?: new () => SpeechRecognitionInstanceLike;
          webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike;
        }
      ).SpeechRecognition ||
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike;
        }
      ).webkitSpeechRecognition;

    if (!SpeechRecCtor) {
      voiceFirstSessionRef.current = false;
      setIsVoiceFirstActive(false);
      setVoiceError(
        'Voice input needs Chrome/Edge/Safari SpeechRecognition or a Groq Free API Key (whisper-large-v3-turbo).'
      );
      return;
    }

    const codeQueue = [activeVoiceLang.speechCode, ...activeVoiceLang.fallbackCodes];
    startRecognitionWithCodes(SpeechRecCtor, codeQueue, 0);
  };

  const toggleVoiceInput = () => startVoiceCapture(false);
  const toggleSpeakToCreate = () => startVoiceCapture(true);

  const isVideoMode = mode === 'text-to-video' || mode === 'image-to-video';
  const isLipSyncMode = mode === 'lip-sync';
  const aspectOptions: AspectRatio[] = ['16:9', '9:16', '1:1'];

  const handleFileRead = (file: File) => {
    const check = validateMediaUploadFile(file, 'image');
    if (!check.valid) {
      onSecurityAlert(check.reason || 'Unsupported image file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUploadedImageChange(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleTestBackend = async () => {
    if (!customBackendUrl.trim()) {
      setBackendStatus({ checking: false, ok: false, message: 'Enter an endpoint URL first.' });
      return;
    }
    setBackendStatus({ checking: true });
    try {
      const res = await fetch('/api/check-backend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: customBackendUrl.trim() }),
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Backend proxy is unavailable in this environment.');
      }
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      setBackendStatus({
        checking: false,
        ok: Boolean(data.ok),
        message: data.message || data.error || 'Checked endpoint.',
      });
    } catch {
      setBackendStatus({
        checking: false,
        ok: false,
        message: 'Could not reach backend proxy.',
      });
    }
  };

  const canGenerate =
    !isGenerating &&
    cooldownSeconds === 0 &&
    (isLipSyncMode
      ? Boolean(uploadedImageUrl) &&
        (lipSyncAudioMode === 'upload'
          ? Boolean(lipSyncAudioFile)
          : prompt.trim().length > 0)
      : prompt.trim().length > 0 &&
        (mode !== 'image-to-video' || Boolean(uploadedImageUrl)) &&
        (!isVideoMode ||
          videoSourceMode !== 'custom-backend' ||
          customBackendUrl.trim().length > 0));

  const heading =
    mode === 'text-to-image'
      ? strings.navTextToImage
      : mode === 'lip-sync'
      ? strings.navLipSync
      : mode === 'text-to-video'
      ? strings.navTextToVideo
      : strings.navImageToVideo;

  const subtitle =
    mode === 'text-to-image'
      ? 'Generate Full HD images via Together AI (FLUX.1-schnell) or Pollinations AI.'
      : mode === 'lip-sync'
      ? 'Upload any Portrait Photo + Song or typed dialogue in 19 languages & Punjabi dialects — synced via Hugging Face & Replicate SadTalker GPUs with instant Animator backup.'
      : mode === 'text-to-video'
      ? 'Free users get 2 videos (5s) per day via Wan 2.1, Fal.ai, Replicate, Agnes AI & CogVideoX. Pro (Rs. 300/mo) unlocks unlimited 5s & 10-Minute videos.'
      : 'Animate any photo (5s Free, 2/day · Pro Rs. 300/mo unlocks unlimited 5s & 10-Minute videos) via Wan 2.1 I2V, Fal.ai, Replicate & Google Veo.';

  return (
    <section
      aria-label="Generation controls"
      className="flex flex-col gap-5 rounded-2xl border border-white/[0.08] bg-[#0D1118] p-4 sm:p-6"
    >
      {/* Header + 13-Language Selector */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 min-w-0 flex-1">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-white">
            {heading}
          </h1>
          <p className="text-xs sm:text-sm leading-relaxed text-slate-400">{subtitle}</p>
        </div>

        <div className="shrink-0">
          <label htmlFor="studio-language" className="sr-only">
            {strings.languageLabel}
          </label>
          <div className="relative flex items-center">
            <Globe className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-cyan-400" />
            <select
              id="studio-language"
              value={language}
              onChange={(e) => onLanguageChange(e.target.value as LanguageCode)}
              className="min-h-[36px] appearance-none rounded-lg border border-white/15 bg-[#07090E] pl-8 pr-6 py-1.5 text-xs font-medium text-slate-200 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeName} ({lang.name})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Helpful Tip Banner for Admin when no GPU keys are configured */}
      {isAdminUnlocked && !hasGpuKeys && (mode === 'image-to-video' || isLipSyncMode || mode === 'text-to-video') && (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-400/35 bg-amber-400/[0.08] px-3.5 py-2.5 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <span className="leading-relaxed">
            Tip: Deploy to Vercel (where your keys are saved) or paste your Free Hugging Face Token in Engine Settings for real GPU motion!
          </span>
          <button
            type="button"
            onClick={onOpenEngineVault}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-300/45 bg-amber-300/15 px-3 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-300/25 transition-colors whitespace-nowrap"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Engine Settings</span>
          </button>
        </div>
      )}

      {/* Image / Portrait Uploader for Image to Video & AI Lip-Sync */}
      {(mode === 'image-to-video' || isLipSyncMode) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold tracking-wide text-slate-300">
              {isLipSyncMode ? 'Portrait / Face Photo' : 'Reference Image'}
            </label>
            {uploadedImageUrl && (
              <button
                type="button"
                onClick={() => onUploadedImageChange(null)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-rose-300 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {strings.musicRemove}
              </button>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFileRead(file);
              e.target.value = '';
            }}
          />

          {uploadedImageUrl ? (
            <div className="group relative overflow-hidden rounded-xl border border-white/10 bg-[#07090E]">
              <img
                src={uploadedImageUrl}
                alt="Uploaded reference frame"
                className={isLipSyncMode ? 'h-52 w-full object-contain bg-black/50' : 'h-44 w-full object-cover'}
              />
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/45 to-transparent p-3">
                <span className="text-xs font-medium text-slate-200">
                  {isLipSyncMode ? 'Portrait ready for Lip-Sync' : 'Source frame ready'}
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg border border-white/20 bg-black/60 px-3 py-1.5 text-xs font-medium text-white hover:border-cyan-400/60 hover:text-cyan-200 transition-colors"
                >
                  Replace
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = e.dataTransfer?.files?.[0];
                if (file) handleFileRead(file);
              }}
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-7 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                isDragging
                  ? 'border-cyan-400 bg-cyan-400/10'
                  : 'border-white/15 bg-[#07090E]/60 hover:border-cyan-400/50 hover:bg-white/[0.02]'
              }`}
            >
              <Upload className="h-5 w-5 text-cyan-400" />
              <div className="text-sm font-medium text-slate-200">
                Drop an image here or click to browse
              </div>
              <div className="text-xs text-slate-500">PNG, JPG, or WebP</div>
            </button>
          )}

          {recentImages.length > 0 && !uploadedImageUrl && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-400">
                Or pick from {strings.navMyCreations}
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {recentImages.slice(0, 6).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onUploadedImageChange(item.mediaUrl)}
                    title={item.prompt}
                    className="relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-white/10 hover:border-cyan-400 transition-colors"
                  >
                    <img
                      src={item.mediaUrl}
                      alt={item.prompt}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Lip-Sync Audio Input Mode Switcher (Upload Song/Audio OR Type 15-Lang Speech) */}
      {isLipSyncMode && (
        <div className="space-y-3 rounded-xl border border-white/10 bg-[#07090E]/80 p-3.5">
          <div className="text-xs font-semibold tracking-wide text-slate-300">
            Audio / Voice Input
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onLipSyncAudioModeChange('upload')}
              className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                lipSyncAudioMode === 'upload'
                  ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
              }`}
            >
              <Music className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Upload Audio / Song (MP3/WAV)</span>
            </button>
            <button
              type="button"
              onClick={() => onLipSyncAudioModeChange('tts')}
              className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                lipSyncAudioMode === 'tts'
                  ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Type Speech (19 Languages)</span>
            </button>
          </div>

          {lipSyncAudioMode === 'upload' && (
            <div className="space-y-2.5 pt-1">
              <input
                ref={lipSyncAudioInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.ogg"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  if (file) {
                    const check = validateMediaUploadFile(file, 'audio');
                    if (!check.valid) {
                      onSecurityAlert(check.reason || 'Unsupported audio file.');
                      e.target.value = '';
                      return;
                    }
                  }
                  onLipSyncAudioFileChange(file);
                  e.target.value = '';
                }}
              />
              {lipSyncAudioFile ? (
                <div className="space-y-2 rounded-xl border border-cyan-400/40 bg-cyan-400/10 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-xs font-semibold text-cyan-200 truncate">
                      <Music className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                      <span className="truncate">{lipSyncAudioFile.name}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onLipSyncAudioFileChange(null)}
                      className="text-xs font-semibold text-rose-300 hover:text-rose-200 shrink-0"
                    >
                      {strings.musicRemove}
                    </button>
                  </div>
                  {lipSyncAudioPreviewUrl && (
                    <audio controls src={lipSyncAudioPreviewUrl} className="w-full h-9" />
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => lipSyncAudioInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/15 bg-[#0D1118]/70 px-4 py-6 text-center hover:border-cyan-400/50 transition-colors"
                >
                  <Upload className="h-5 w-5 text-cyan-400" />
                  <span className="text-xs font-semibold text-slate-200">
                    Upload any Song, Naat, or Voice Note
                  </span>
                  <span className="text-[11px] text-slate-500">MP3, WAV, M4A, OGG</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Prompt / Speech Script Input + Full Voice-First Control Mode */}
      {(!isLipSyncMode || lipSyncAudioMode === 'tts') && (
      <div className="space-y-2.5">
        {/* Prominent Hands-Free Voice-First CTA for Non-Readers */}
        <div className="rounded-xl border border-cyan-400/35 bg-gradient-to-r from-cyan-400/12 via-cyan-400/[0.06] to-indigo-400/10 p-3 space-y-2.5">
          <button
            type="button"
            onClick={toggleSpeakToCreate}
            disabled={isTranscribingVoice || isEnrichingSpeech || isGenerating}
            aria-pressed={isListening && isVoiceFirstActive}
            className={`flex min-h-[50px] w-full items-center justify-center gap-2.5 rounded-xl px-4 py-2.5 text-sm font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-60 ${
              isListening && isVoiceFirstActive
                ? 'border border-rose-400/80 bg-rose-500/25 text-rose-100 shadow-[0_0_24px_rgba(244,63,94,0.4)]'
                : 'bg-cyan-400 text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.28)] hover:bg-cyan-300'
            }`}
          >
            {isTranscribingVoice || isEnrichingSpeech ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin shrink-0" />
                <span>
                  {isEnrichingSpeech
                    ? 'Preparing Prompt From Your Voice...'
                    : 'Transcribing Speech...'}
                </span>
              </>
            ) : isListening && isVoiceFirstActive ? (
              <>
                <MicOff className="h-5 w-5 shrink-0" />
                <span>Finish Speaking ({activeVoiceLang.nativeLabel})</span>
              </>
            ) : (
              <>
                <Mic className="h-5 w-5 shrink-0" />
                <span>Speak to Create (Bol Kar Banayein) · {activeVoiceLang.nativeLabel}</span>
              </>
            )}
          </button>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={voiceAutoGenerate}
                onChange={(e) => {
                  onVoiceAutoGenerateChange(e.target.checked);
                  if (!e.target.checked) clearAutoGenerateCountdown();
                }}
                className="h-4 w-4 rounded border-white/25 bg-[#07090E] accent-cyan-400"
              />
              <span className="font-semibold">Voice Auto-Generate (2s)</span>
            </label>

            <button
              type="button"
              role="switch"
              aria-checked={voiceReadbackEnabled}
              onClick={() => {
                const next = !voiceReadbackEnabled;
                onVoiceReadbackChange(next);
                if (!next) stopVoiceReadback();
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-semibold transition-colors ${
                voiceReadbackEnabled
                  ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-[#07090E]/80 text-slate-400 hover:text-slate-200'
              }`}
            >
              {voiceReadbackEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-slate-400" />
              )}
              <span>Voice Readback: {voiceReadbackEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          {autoGenCountdown !== null && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/50 bg-amber-400/15 px-3 py-2 text-xs text-amber-100">
              <span className="font-semibold font-mono tabular-nums">
                Auto-creating in {autoGenCountdown}s...
              </span>
              <button
                type="button"
                onClick={() => {
                  clearAutoGenerateCountdown();
                  if (voiceReadbackEnabled) {
                    void speakVoiceConfirmation(voiceLanguageId, 'autoGenCancelled');
                  }
                }}
                className="rounded-md border border-amber-300/60 bg-black/40 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-black/60"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="studio-prompt"
            className="text-xs font-semibold tracking-wide text-slate-300"
          >
            {isLipSyncMode ? 'Dialogue / Speech Script (19 Languages AI Voice)' : strings.promptLabel}
          </label>
          <div className="flex items-center gap-2">
            {previousPrompt && (
              <button
                type="button"
                onClick={onUndoEnhance}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-400 hover:text-slate-100 transition-colors"
              >
                <RotateCcw className="h-3 w-3" />
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={onEnhancePrompt}
              disabled={isEnhancing || !prompt.trim()}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-3 py-1 text-xs font-semibold text-cyan-300 transition-colors hover:bg-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
            >
              {isEnhancing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              {isEnhancing ? strings.enhancing : strings.magicEnhance}
            </button>
          </div>
        </div>

        <div
          className={`relative rounded-xl border bg-[#07090E] transition-colors ${
            isListening
              ? 'border-cyan-400 ring-2 ring-cyan-400/25'
              : 'border-white/10 focus-within:border-cyan-400/70 focus-within:ring-2 focus-within:ring-cyan-400/25'
          }`}
        >
          <textarea
            id="studio-prompt"
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            rows={4}
            placeholder={
              isLipSyncMode
                ? 'Type or speak lyrics/dialogue in English, Urdu, Punjabi, Saraiki, Pashto, Sindhi, Tamil, Telugu, Hindi, Arabic...'
                : mode === 'image-to-video'
                ? strings.promptPlaceholderAnimate
                : mode === 'text-to-video'
                ? strings.promptPlaceholderVideo
                : strings.promptPlaceholderImage
            }
            className="w-full resize-y rounded-t-xl bg-transparent px-4 pt-3 pb-2 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />

          <div className="flex flex-col gap-2 border-t border-white/[0.06] px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Voice input languages">
              {QUICK_VOICE_LANGUAGES.map((vLang) => {
                const selected = voiceLanguageId === vLang.id;
                return (
                  <button
                    key={vLang.id}
                    type="button"
                    onClick={() => onVoiceLanguageChange(vLang.id)}
                    title={`${vLang.englishName} (${vLang.speechCode})`}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      selected
                        ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/45'
                        : 'text-slate-300 hover:bg-white/[0.06] hover:text-white border border-white/[0.06]'
                    }`}
                  >
                    {vLang.nativeLabel}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex items-center">
                <label htmlFor="voice-more-languages" className="sr-only">
                  More voice input languages
                </label>
                <select
                  id="voice-more-languages"
                  value={isMoreLanguageSelected ? voiceLanguageId : ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      onVoiceLanguageChange(e.target.value);
                    }
                  }}
                  aria-label="More voice input languages"
                  className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors focus:border-cyan-400 focus:outline-none ${
                    isMoreLanguageSelected
                      ? 'border-cyan-400/50 bg-cyan-400/15 text-cyan-200'
                      : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
                  }`}
                >
                  <option value="" disabled>
                    + More Languages
                  </option>
                  {MORE_VOICE_LANGUAGES.map((lang) => (
                    <option key={lang.id} value={lang.id}>
                      {lang.nativeLabel} — {lang.englishName}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={toggleVoiceInput}
                disabled={isTranscribingVoice}
                aria-pressed={isListening}
                aria-label={
                  isTranscribingVoice
                    ? 'Transcribing audio'
                    : isListening
                    ? 'Stop voice input'
                    : 'Speak prompt with microphone'
                }
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-60 ${
                  isListening
                    ? 'border border-rose-400/70 bg-rose-500/20 text-rose-200 shadow-[0_0_20px_rgba(244,63,94,0.45)]'
                    : 'border border-cyan-400/50 bg-cyan-400/15 text-cyan-200 shadow-[0_0_18px_rgba(34,211,238,0.35)] hover:bg-cyan-400/25 hover:shadow-[0_0_24px_rgba(34,211,238,0.55)]'
                }`}
              >
                {isTranscribingVoice ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                    <span>Transcribing (Whisper)...</span>
                  </>
                ) : isListening ? (
                  <>
                    <MicOff className="h-3.5 w-3.5 text-rose-300" />
                    <span>Stop ({activeVoiceLang.nativeLabel})</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5 text-cyan-300" />
                    <span>Voice Input ({activeVoiceLang.nativeLabel})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {(interimTranscript || voiceStatusNote || voiceError) && (
          <div className="space-y-0.5 text-xs px-1">
            {interimTranscript && (
              <p className="text-cyan-300/90 italic">Hearing: “{interimTranscript}”</p>
            )}
            {voiceStatusNote && !voiceError && (
              <p className="text-slate-400 text-[11px]">{voiceStatusNote}</p>
            )}
            {voiceError && <p className="text-amber-300">{voiceError}</p>}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-500">Try:</span>
            {(SAMPLE_PROMPTS[mode] ?? SAMPLE_PROMPTS['text-to-video']).map((sample, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => onPromptChange(sample)}
                className="rounded-md bg-white/[0.04] px-2 py-1 text-left text-xs text-slate-300 hover:bg-white/[0.08] hover:text-cyan-200 transition-colors truncate max-w-[165px]"
              >
                {sample}
              </button>
            ))}
          </div>
          <span className="font-mono tabular-nums text-slate-500">
            {prompt.length} chars
          </span>
        </div>
      </div>
      )}

      {/* Video Type / Style Selector (Right below Prompt Box in Text to Video, Image to Video & AI Lip-Sync) */}
      <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#07090E]/75 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-wide text-slate-200">
            Video Type / Style Mode
          </span>
          <span className="text-[11px] font-medium text-cyan-300/90">
            {videoType === 'realistic-asli'
              ? 'Anti-Cartoon Real Life Filter ON'
              : videoType === 'cartoon-3d'
              ? '3D Pixar Animation Active'
              : 'Kids Nursery Rhymes Active'}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Video Type Selector">
          {(
            [
              {
                id: 'realistic-asli' as VideoContentTypeId,
                label: '🎬 Realistic (Asli Video)',
                hint: '8K DSLR Real Life · No Cartoon',
              },
              {
                id: 'cartoon-3d' as VideoContentTypeId,
                label: '🎨 Cartoon / 3D Animation',
                hint: 'Pixar-Style Animated Characters',
              },
              {
                id: 'kids-rhymes' as VideoContentTypeId,
                label: '🎵 Kids Rhymes / Nursery',
                hint: 'Bright Musical Nursery Video',
              },
            ]
          ).map((opt) => {
            const active = videoType === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onVideoTypeChange(opt.id)}
                className={`flex min-h-[46px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  active
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-100 ring-1 ring-cyan-400/40'
                    : 'border-white/10 bg-[#0D1118]/90 text-slate-300 hover:border-white/25 hover:text-white'
                }`}
              >
                <span className="text-xs font-bold leading-tight">{opt.label}</span>
                <span className="mt-0.5 text-[10px] text-slate-400 leading-tight">{opt.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Character Face & Identity Consistency Lock (Image & Video) */}
      {!isLipSyncMode && (
        <CharacterLockCard
          config={characterFaceLock}
          onChange={onCharacterFaceLockChange}
          recentImages={recentImages}
        />
      )}

      {/* Aspect Ratio */}
      <div className="space-y-2.5">
        <span className="block text-xs font-semibold tracking-wide text-slate-300">
          {strings.aspectRatio}
        </span>
        <div className="grid grid-cols-3 gap-2">
          {aspectOptions.map((ratio) => {
            const active = aspectRatio === ratio;
            const label =
              ratio === '16:9'
                ? strings.ratioWide
                : ratio === '9:16'
                ? strings.ratioVertical
                : strings.ratioSquare;
            return (
              <button
                key={ratio}
                type="button"
                onClick={() => onAspectRatioChange(ratio)}
                className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  active
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-[#07090E]/70 text-slate-400 hover:border-white/25 hover:text-slate-200'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block shrink-0 rounded-[2px] border ${
                    active ? 'border-cyan-300' : 'border-slate-500'
                  } ${
                    ratio === '16:9'
                      ? 'h-2.5 w-4'
                      : ratio === '9:16'
                      ? 'h-4 w-2.5'
                      : 'h-3.5 w-3.5'
                  }`}
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Style Presets (not applicable to portrait lip-sync photos) */}
      {!isLipSyncMode && (
      <div className="space-y-2.5">
        <span className="block text-xs font-semibold tracking-wide text-slate-300">
          {strings.stylePreset}
        </span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {STYLE_PRESETS.map((preset) => {
            const active = stylePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onStylePresetChange(preset.id)}
                className={`group relative flex h-18 flex-col justify-end overflow-hidden rounded-xl border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  active
                    ? 'border-cyan-400 ring-1 ring-cyan-400/50'
                    : 'border-white/10 hover:border-white/25'
                }`}
              >
                {preset.thumbnail ? (
                  <>
                    <img
                      src={preset.thumbnail}
                      alt={preset.label}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-black/15" />
                  </>
                ) : (
                  <div className="absolute inset-0 bg-[#121722]" />
                )}

                <div className="relative z-10 flex items-center justify-between gap-1">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      {preset.label}
                    </div>
                    <div className="text-[11px] text-slate-300/90 truncate max-w-[115px]">
                      {preset.description}
                    </div>
                  </div>
                  {active && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
      )}

      {/* Export Quality Selector for Lip-Sync Mode */}
      {isLipSyncMode && (
        <div className="space-y-2 border-t border-white/[0.08] pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300">
              <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
              {strings.renderQuality}
            </span>
            {isAdminUnlocked && (
              <button
                type="button"
                onClick={onOpenEngineVault}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-400/20 transition-colors"
              >
                <KeyRound className="h-3 w-3" />
                <span>HF Token / Vault</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => onQualityChange('720p')}
              className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                quality === '720p'
                  ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
              }`}
            >
              <span className="text-xs font-semibold whitespace-nowrap">Fast 720p</span>
              <span className="text-[11px] text-slate-400 whitespace-nowrap">3GB RAM Friendly</span>
            </button>
            <button
              type="button"
              onClick={() => onQualityChange('1080p')}
              className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                quality === '1080p'
                  ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
              }`}
            >
              <span className="text-xs font-semibold whitespace-nowrap">{strings.fullHdMode}</span>
              <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">1920×1080</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (!isProActive) {
                  onProDurationBlocked();
                  return;
                }
                onQualityChange('4k');
              }}
              className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                isProActive && quality === '4k'
                  ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                  : !isProActive
                  ? 'border-amber-400/25 bg-[#07090E]/75 text-amber-200/90 hover:border-amber-400/50'
                  : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
              }`}
            >
              <span className="flex items-center gap-1 text-xs font-semibold whitespace-nowrap">
                {!isProActive && <Lock className="h-3 w-3 shrink-0 text-amber-300" />}
                <span>{strings.ultraHd}{!isProActive ? ' (Pro)' : ''}</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">3840×2160</span>
            </button>
          </div>
        </div>
      )}

      {/* Video-specific Controls */}
      {isVideoMode && (
        <div className="space-y-4 border-t border-white/[0.08] pt-4">
          {/* Duration (5s (Free) vs 10m (Pro)) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                {strings.duration}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-cyan-300/90">
                {isProActive
                  ? proStatusLabel || 'Pro Active · Unlimited 5s & 10m Unlocked'
                  : `${Math.min(freeQuotaTotal, Math.max(0, freeQuotaRemaining))}/${freeQuotaTotal} Free 5s Videos Left Today`}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#07090E] p-1">
              {(['5s', '10m'] as VideoDuration[]).map((dur) => {
                const isLockedPro = !isProActive && dur !== '5s';
                const isSelected = isProActive ? duration === dur : dur === '5s';
                return (
                  <button
                    key={dur}
                    type="button"
                    onClick={() => {
                      if (isLockedPro) {
                        onProDurationBlocked();
                        return;
                      }
                      onDurationChange(dur);
                    }}
                    className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold font-mono tabular-nums transition-colors ${
                      isSelected
                        ? 'bg-cyan-400/20 text-cyan-200 border border-cyan-400/35'
                        : isLockedPro
                        ? 'text-amber-300/90 hover:bg-amber-400/10 border border-transparent'
                        : 'text-slate-400 hover:text-slate-200 border border-transparent'
                    }`}
                  >
                    {isLockedPro && <Lock className="h-3 w-3 shrink-0 text-amber-300" />}
                    <span>{dur === '5s' ? '5s (Free)' : '10m (Pro)'}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-snug text-cyan-300/80">
              {isProActive
                ? 'Pro Plan active (Rs. 300/mo): Generate unlimited 5s and 10-Minute (10m) AI videos via Wan 2.1, CogVideoX-5b, LTX-Video & Veo.'
                : 'Free users get 2 videos (5s) per day. Upgrade to Pro (Rs. 300/mo) to unlock unlimited 5s and 10-Minute (10m) videos.'}
            </p>
          </div>

          {/* 4K / HD Quality Export Selector */}
          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300">
              <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
              {strings.renderQuality}
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => onQualityChange('720p')}
                className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  quality === '720p'
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
                }`}
              >
                <span className="text-xs font-semibold whitespace-nowrap">Fast 720p</span>
                <span className="text-[11px] text-slate-400 whitespace-nowrap">3GB RAM Friendly</span>
              </button>

              <button
                type="button"
                onClick={() => onQualityChange('1080p')}
                className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  quality === '1080p'
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
                }`}
              >
                <span className="text-xs font-semibold whitespace-nowrap">{strings.fullHdMode}</span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">1920×1080</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!isProActive) {
                    onProDurationBlocked();
                    return;
                  }
                  onQualityChange('4k');
                }}
                className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  isProActive && quality === '4k'
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : !isProActive
                    ? 'border-amber-400/25 bg-[#07090E]/75 text-amber-200/90 hover:border-amber-400/50'
                    : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
                }`}
              >
                <span className="flex items-center gap-1 text-xs font-semibold whitespace-nowrap">
                  {!isProActive && <Lock className="h-3 w-3 shrink-0 text-amber-300" />}
                  <span>{strings.ultraHd}{!isProActive ? ' (Pro)' : ''}</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">3840×2160</span>
              </button>
            </div>
          </div>

          {/* Camera Motion Controls */}
          <div className="space-y-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300">
              <Camera className="h-3.5 w-3.5 text-slate-400" />
              {strings.cameraMotion}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {CAMERA_MOTIONS.map((motion) => {
                const active = cameraMotion === motion.id;
                return (
                  <button
                    key={motion.id}
                    type="button"
                    onClick={() => onCameraMotionChange(motion.id)}
                    title={motion.hint}
                    className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                      active
                        ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                        : 'border-white/10 bg-[#07090E]/70 text-slate-400 hover:border-white/25 hover:text-slate-200'
                    }`}
                  >
                    <div className="truncate font-semibold">{motion.label}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* AI Voiceover & Background Music Audio Controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              role="switch"
              aria-checked={voiceoverEnabled}
              onClick={() => onVoiceoverChange(!voiceoverEnabled)}
              title={strings.voiceoverHint}
              className={`flex min-h-[44px] items-center justify-between rounded-xl border px-3.5 py-2 text-left transition-colors ${
                voiceoverEnabled
                  ? 'border-cyan-400/60 bg-cyan-400/10 text-cyan-200'
                  : 'border-white/10 bg-[#07090E]/75 text-slate-300 hover:border-white/25'
              }`}
            >
              <span className="flex items-center gap-2 text-xs font-semibold truncate">
                <Mic className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                <span className="truncate">{strings.voiceoverLabel}</span>
              </span>
              <span
                aria-hidden="true"
                className={`relative ml-2 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  voiceoverEnabled ? 'bg-cyan-400' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-slate-950 transition-transform ${
                    voiceoverEnabled ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </span>
            </button>

            <div>
              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  if (file) {
                    const check = validateMediaUploadFile(file, 'audio');
                    if (!check.valid) {
                      onSecurityAlert(check.reason || 'Unsupported audio file.');
                      e.target.value = '';
                      return;
                    }
                  }
                  onBackgroundMusicChange(file);
                  e.target.value = '';
                }}
              />
              {backgroundMusicFile ? (
                <div className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-cyan-400/50 bg-cyan-400/10 px-3 py-2">
                  <span className="flex items-center gap-2 text-xs font-medium text-cyan-200 truncate">
                    <Music className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span className="truncate">{backgroundMusicFile.name}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onBackgroundMusicChange(null)}
                    className="text-[11px] font-semibold text-rose-300 hover:text-rose-200 shrink-0"
                  >
                    {strings.musicRemove}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#07090E]/75 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 transition-colors"
                >
                    <Music className="h-3.5 w-3.5 text-cyan-400" />
                    <span className="truncate">{strings.musicUpload}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Dedicated Voiceover / Character Dialogue Script Box (Strictly spoken in selected language) */}
            <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-[#07090E]/75 p-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="studio-voiceover-dialogue"
                  className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-200"
                >
                  <Volume2 className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Voiceover / Character Dialogue ({activeVoiceLang.nativeLabel})</span>
                </label>
                {voiceoverScript.trim() && (
                  <button
                    type="button"
                    onClick={() => onVoiceoverScriptChange('')}
                    className="text-[11px] font-medium text-slate-400 hover:text-rose-300 transition-colors"
                  >
                    Clear
                  </button>
                )}
              </div>
              <textarea
                id="studio-voiceover-dialogue"
                rows={2}
                value={voiceoverScript}
                onChange={(e) => {
                  onVoiceoverScriptChange(e.target.value);
                  if (e.target.value.trim() && !voiceoverEnabled) {
                    onVoiceoverChange(true);
                  }
                }}
                placeholder={`Optional: type exact spoken dialogue or narration here (auto-spoken in ${activeVoiceLang.nativeLabel}), OR wrap spoken lines in "..." inside your scene prompt.`}
                className="w-full resize-y rounded-lg border border-white/10 bg-[#0D1118] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/20"
              />
              <p className="text-[11px] leading-snug text-slate-400">
                Only quoted <span className="font-mono text-cyan-300">&quot;...&quot;</span> dialogue from your prompt (or text typed above) is spoken — English scene directions are ignored and speech matches <span className="font-semibold text-cyan-200">{activeVoiceLang.nativeLabel}</span>.
              </p>
            </div>

          {/* Smart Multi-Engine Video Router Card + Engine Vault Button */}
          <div className="space-y-3 rounded-xl border border-white/10 bg-[#07090E]/75 p-3.5">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs font-semibold tracking-wide text-slate-200">
                  Smart Multi-Engine Video Router
                </div>
                <div className="text-[11px] text-slate-500">
                  {videoSourceMode === 'hf-gpu'
                    ? 'Auto-routes SiliconFlow → HF Inference → Digen AI → Agnes AI → Fal.ai → Replicate → Google Veo → Animated Pollinations fallback.'
                    : 'Connect your own Colab, Hugging Face, or FastAPI video server endpoint.'}
                </div>
              </div>

              {isAdminUnlocked && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={onOpenEngineVault}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-400/20 transition-colors"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>API Keys</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEngineSettingsOpen((open) => !open)}
                    aria-expanded={isEngineSettingsOpen || videoSourceMode === 'custom-backend'}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                      isEngineSettingsOpen ||
                      videoSourceMode === 'custom-backend' ||
                      hfToken.trim() ||
                      digenKey.trim() ||
                      agnesApiKey.trim() ||
                      falKey.trim() ||
                      replicateToken.trim() ||
                      togetherKey.trim() ||
                      groqKey.trim() ||
                      openRouterKey.trim()
                        ? 'border-cyan-400/45 bg-cyan-400/10 text-cyan-200'
                        : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    {isEngineSettingsOpen || videoSourceMode === 'custom-backend' ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => onVideoSourceModeChange('hf-gpu')}
                className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                  videoSourceMode === 'hf-gpu'
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
                }`}
              >
                <span className="text-[11px] font-semibold whitespace-nowrap">
                  Real Text-to-Video AI APIs
                </span>
                <span className="text-[10px] text-slate-400 whitespace-nowrap">
                  Wan 2.1 · Fal.ai · Replicate · Agnes
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onVideoSourceModeChange('custom-backend');
                  setIsEngineSettingsOpen(true);
                }}
                className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                  videoSourceMode === 'custom-backend'
                    ? 'border-cyan-400 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-[#0D1118] text-slate-300 hover:border-white/25'
                }`}
              >
                <span className="text-[11px] font-semibold whitespace-nowrap">
                  Custom Backend URL
                </span>
                <span className="text-[10px] text-slate-400 whitespace-nowrap">
                  Colab / FastAPI
                </span>
              </button>
            </div>

            {((isAdminUnlocked && isEngineSettingsOpen) || videoSourceMode === 'custom-backend') && (
              <div className="space-y-3.5 border-t border-white/[0.08] pt-3">
                {isAdminUnlocked && (
                  <>
                {/* Optional Free Hugging Face Token */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-hf-token"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                      Free Hugging Face Token (Optional - Faster Queue)
                    </label>
                    <div className="flex items-center gap-2">
                      {hfToken.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(hfToken)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onHfTokenChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-hf-token"
                      type={showHfToken ? 'text' : 'password'}
                      value={hfToken}
                      onChange={(e) => onHfTokenChange(e.target.value)}
                      placeholder="hf_... (optional free read token)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowHfToken((s) => !s)}
                      aria-label={showHfToken ? 'Hide token' : 'Show token'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showHfToken ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Saved locally in your browser. Unlocks faster priority on CogVideoX-2B, LTX-Video &amp; HunyuanVideo when free quotas allow.
                  </p>
                </div>

                {/* Digen AI API Key (VITE_DIGEN_API_KEY) */}
                <div className="space-y-1.5 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.03] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-digen-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                      Digen AI API Key (VITE_DIGEN_API_KEY)
                    </label>
                    <div className="flex items-center gap-2">
                      {digenKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(digenKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onDigenKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex flex-1 items-center">
                      <input
                        id="free-digen-key"
                        type={showDigenKey ? 'text' : 'password'}
                        value={digenKey}
                        onChange={(e) => onDigenKeyChange(e.target.value)}
                        placeholder="digen_... (Digen AI Video & Talking Avatar)"
                        autoComplete="off"
                        className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                      />
                      <button
                        type="button"
                        onClick={() => setShowDigenKey((s) => !s)}
                        aria-label={showDigenKey ? 'Hide Digen AI key' : 'Show Digen AI key'}
                        className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                      >
                        {showDigenKey ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onDigenKeyChange(digenKey.trim());
                        setDigenSavedFlash(true);
                        window.setTimeout(() => setDigenSavedFlash(false), 1800);
                      }}
                      className="min-h-[38px] shrink-0 rounded-lg border border-cyan-400/40 bg-cyan-400/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/25 transition-colors"
                    >
                      {digenSavedFlash ? 'Saved' : 'Save'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Connects Digen AI video &amp; talking avatar lip-sync alongside SiliconFlow, HF Inference, Agnes AI, Fal.ai, Replicate &amp; Google Veo.
                  </p>
                </div>

                {/* 5. Agnes AI Free Video Key (Agnes-Video-2.5) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-agnes-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                      5. Agnes AI Free Video Key (Agnes-Video-2.5)
                    </label>
                    <div className="flex items-center gap-2">
                      {agnesApiKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(agnesApiKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onAgnesApiKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-agnes-key"
                      type={showAgnesKey ? 'text' : 'password'}
                      value={agnesApiKey}
                      onChange={(e) => onAgnesApiKeyChange(e.target.value)}
                      placeholder="agnes_... (VITE_AGNES_API_KEY optional)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAgnesKey((s) => !s)}
                      aria-label={showAgnesKey ? 'Hide Agnes AI key' : 'Show Agnes AI key'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showAgnesKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Saved in Engine Vault / localStorage. Adds Agnes-Video-2.5 capacity alongside SiliconFlow and Hugging Face.
                  </p>
                </div>

                {/* 6. Fal.ai Video Key (Kling / Minimax / Wan) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-fal-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                      6. Fal.ai Video Key (Kling / Minimax / Wan)
                    </label>
                    <div className="flex items-center gap-2">
                      {falKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(falKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onFalKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-fal-key"
                      type={showFalKey ? 'text' : 'password'}
                      value={falKey}
                      onChange={(e) => onFalKeyChange(e.target.value)}
                      placeholder="key_id:secret (VITE_FAL_KEY optional)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowFalKey((s) => !s)}
                      aria-label={showFalKey ? 'Hide Fal.ai key' : 'Show Fal.ai key'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showFalKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {/* 7. Replicate API Token (Wan2.1 / SadTalker) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-replicate-token"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                      7. Replicate API Token (Wan2.1 / SadTalker)
                    </label>
                    <div className="flex items-center gap-2">
                      {replicateToken.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(replicateToken)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onReplicateTokenChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-replicate-token"
                      type={showReplicateToken ? 'text' : 'password'}
                      value={replicateToken}
                      onChange={(e) => onReplicateTokenChange(e.target.value)}
                      placeholder="r8_... (VITE_REPLICATE_API_TOKEN optional)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowReplicateToken((s) => !s)}
                      aria-label={showReplicateToken ? 'Hide Replicate token' : 'Show Replicate token'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showReplicateToken ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 8. Together AI Key (FLUX Images & Prompt Enhancer) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-together-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-emerald-300" />
                      8. Together AI Key (FLUX Images &amp; Prompt Enhancer)
                    </label>
                    <div className="flex items-center gap-2">
                      {togetherKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(togetherKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onTogetherKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-together-key"
                      type={showTogetherKey ? 'text' : 'password'}
                      value={togetherKey}
                      onChange={(e) => onTogetherKeyChange(e.target.value)}
                      placeholder="tgp_v1_... (VITE_TOGETHER_API_KEY optional)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowTogetherKey((s) => !s)}
                      aria-label={showTogetherKey ? 'Hide Together AI key' : 'Show Together AI key'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showTogetherKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 9. Groq Free API Key (VITE_GROQ_API_KEY) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-groq-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-emerald-300" />
                      9. Groq Free API Key (VITE_GROQ_API_KEY)
                    </label>
                    <div className="flex items-center gap-2">
                      {groqKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(groqKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onGroqKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-groq-key"
                      type={showGroqKey ? 'text' : 'password'}
                      value={groqKey}
                      onChange={(e) => onGroqKeyChange(e.target.value)}
                      placeholder="gsk_... (Llama 3.3 Enhance & Whisper Voice Input)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGroqKey((s) => !s)}
                      aria-label={showGroqKey ? 'Hide Groq API key' : 'Show Groq API key'}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showGroqKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 10. OpenRouter Free API Key (VITE_OPENROUTER_API_KEY) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="free-openrouter-key"
                      className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-emerald-300" />
                      10. OpenRouter Free API Key (VITE_OPENROUTER_API_KEY)
                    </label>
                    <div className="flex items-center gap-2">
                      {openRouterKey.trim() && (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Active · {maskApiKey(openRouterKey)}
                          </span>
                          <button
                            type="button"
                            onClick={() => onOpenRouterKeyChange('')}
                            className="text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="free-openrouter-key"
                      type={showOpenRouterKey ? 'text' : 'password'}
                      value={openRouterKey}
                      onChange={(e) => onOpenRouterKeyChange(e.target.value)}
                      placeholder="sk-or-... (Llama 3.3 :free & Gemini :free fallback)"
                      autoComplete="off"
                      className="min-h-[38px] w-full rounded-lg border border-white/10 bg-[#0D1118] pl-3 pr-10 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={() => setShowOpenRouterKey((s) => !s)}
                      aria-label={
                        showOpenRouterKey ? 'Hide OpenRouter key' : 'Show OpenRouter key'
                      }
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-200"
                    >
                      {showOpenRouterKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                  </>
                )}

                {/* Custom Backend URL */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="custom-backend-url"
                    className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                  >
                    <Link2 className="h-3.5 w-3.5 text-cyan-400" />
                    Custom Backend URL (Google Colab / Hugging Face / FastAPI)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="custom-backend-url"
                      type="url"
                      value={customBackendUrl}
                      onChange={(e) => {
                        onCustomBackendUrlChange(e.target.value);
                        setBackendStatus({ checking: false });
                      }}
                      placeholder="https://your-colab-tunnel.trycloudflare.com/generate"
                      className="min-h-[38px] flex-1 rounded-lg border border-white/10 bg-[#0D1118] px-3 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/25"
                    />
                    <button
                      type="button"
                      onClick={handleTestBackend}
                      disabled={backendStatus.checking || !customBackendUrl.trim()}
                      className="min-h-[38px] rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-40 transition-colors"
                    >
                      {backendStatus.checking ? 'Testing...' : 'Test URL'}
                    </button>
                  </div>

                  {backendStatus.message && (
                    <p
                      className={`text-xs ${
                        backendStatus.ok ? 'text-emerald-400' : 'text-amber-300'
                      }`}
                    >
                      {backendStatus.message}
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Primary Generate Button */}
      <button
        type="button"
        onClick={() => onGenerate()}
        disabled={!canGenerate}
        className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-cyan-400 px-6 py-3 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] transition-all hover:bg-cyan-300 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 disabled:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1118]"
      >
        {isGenerating ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {strings.generatingBtn}
          </>
        ) : cooldownSeconds > 0 ? (
          <span className="font-mono tabular-nums">
            Cooldown · Wait {cooldownSeconds}s
          </span>
        ) : isLipSyncMode ? (
          <>
            <Mic className="h-4 w-4" />
            {strings.generateLipSyncBtn}
          </>
        ) : mode === 'text-to-image' ? (
          <>
            <ImagePlus className="h-4 w-4" />
            {strings.generateImageBtn}
          </>
        ) : mode === 'text-to-video' ? (
          videoSourceMode === 'hf-gpu' ? (
            strings.generateVideoBtn
          ) : (
            'Generate Video via Custom URL'
          )
        ) : videoSourceMode === 'hf-gpu' ? (
          strings.animateBtn
        ) : (
          'Animate via Custom URL'
        )}
      </button>
    </section>
  );
}

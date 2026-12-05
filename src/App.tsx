import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { TopNav } from './components/TopNav';
import { PromptPanel } from './components/PromptPanel';
import { PreviewStage } from './components/PreviewStage';
import { CreationsGallery } from './components/CreationsGallery';
import { ShareModal } from './components/ShareModal';
import { DeveloperFooter } from './components/DeveloperFooter';
import { EngineVaultModal } from './components/EngineVaultModal';
import { AdminVaultPromptModal } from './components/AdminVaultPromptModal';
import { MonetagAdManager } from './components/MonetagAdManager';
import { ProPaymentModal, type PaymentModalReason } from './components/ProPaymentModal';
import {
  AdminPaymentApprovalModal,
  type AdminPanelTab,
} from './components/AdminPaymentApprovalModal';
import { JattLifetimeStudio } from './components/JattLifetimeStudio';
import { FilmDirectorPanel } from './components/FilmDirectorPanel';
import { dataUrlToBlob, deleteCreation, loadCreations, saveCreation } from './lib/creationsDb';
import {
  runDirectBrowserAiVideo,
  runDirectBrowserLipSync,
} from './lib/clientGpuVideo';
import { fetchFreeAiImageWithWaterfall } from './lib/freeImageWaterfall';
import {
  generateLifetimeFreeImage,
  renderLifetimeFreeVideo,
} from './lib/lifetimeFreeEngine';
import { renderFilmDirectorSequence } from './lib/filmDirectorEngine';
import { compressAudioPayloadIfNeeded, compressImageDataUrl } from './lib/payloadCompressor';
import { renderAnimatedPollinationsFallback } from './lib/animatedPollinationsFallback';
import {
  hasExplicitSpeechIntent,
  muxVideoWithAudioToMp4,
} from './lib/videoAudioEngine';
import {
  adaptDialogueClientSide,
  synthesizeGeminiClientTtsAudio,
} from './lib/clientDialogueAudio';
import {
  enhanceTextToVideoPromptFraming,
  type VideoContentTypeId,
} from '../shared/videoPromptFraming';
import {
  applyCharacterConsistencyLock,
  deriveSeedFromText,
} from '../shared/characterConsistency';
import {
  redactSecrets,
  validateExternalEndpointUrl,
  validateSafePromptAndScript,
} from '../shared/securityShield';
import { useGenerationRateLimit } from './lib/clientRateLimiter';
import {
  buildActivatedProState,
  consumeServerGenerationQuota,
  evaluateExpiryOnState,
  fetchServerSubscriptionStatus,
  getProRemainingStats,
  isProCurrentlyActive,
  loadLocalSubscription,
  mergeServerSubscriptionState,
  notifyServerSubscriptionExpired,
  readAdminUnlockedFlag,
  readStoredAdminToken,
  readStoredProToken,
  saveLocalSubscription,
  writeAdminUnlockedFlag,
  writeStoredAdminToken,
  type LatestPaymentSummary,
  type ServerSubscriptionPayload,
} from './lib/subscriptionClient';
import { getPersistentDeviceFingerprint } from './lib/deviceFingerprint';
import {
  DAILY_LIMIT_REACHED_MESSAGE,
  PRO_DURATION_LOCKED_MESSAGE,
  PRO_UNLIMITED_CREDITS,
  type UserSubscriptionState,
} from '../shared/subscriptionTypes';
import { getLanguageMeta, getUIStrings, type LanguageCode } from './lib/i18n';
import { renderCanvasLipSyncVideo } from './lib/lipSyncRenderer';
import { getVoiceLanguageById, translatePromptToEnglish } from './lib/voiceLanguages';
import { speakVoiceConfirmation } from './lib/voiceSpeaker';
import {
  type AspectRatio,
  type CameraMotionId,
  type CharacterFaceLockConfig,
  type CreationItem,
  type DeveloperProfile,
  type EngineVaultKeys,
  type FilmAmbienceMood,
  type FilmCharacter,
  type FilmDialogueShot,
  type FilmTransitionStyle,
  type GenerationProgress,
  type LifetimeCaptionStyle,
  type LifetimeKeyframeSource,
  type LifetimeParticleStyle,
  type LifetimeSoundtrackMood,
  type LifetimeStudioSubTab,
  type StudioTab,
  type StylePresetId,
  type VideoDuration,
  type VideoQuality,
  type VideoSourceMode,
} from './types/studio';

const CUSTOM_BACKEND_STORAGE_KEY = 'vesper_custom_video_backend_url';
const HF_TOKEN_STORAGE_KEY = 'jatt_cinegen_hf_token';
const ENGINE_VAULT_STORAGE_KEY = 'jatt_cinegen_engine_vault';
const LANGUAGE_STORAGE_KEY = 'jatt_cinegen_language';
const DEV_PROFILE_STORAGE_KEY = 'jatt_cinegen_developer_profile';
const CHARACTER_LOCK_STORAGE_KEY = 'jatt_cinegen_character_lock';
const DEFAULT_CREATOR_AVATAR = '/creator-avatar.png';

const DEFAULT_DEV_PROFILE: DeveloperProfile = {
  avatarDataUrl: DEFAULT_CREATOR_AVATAR,
  youtubeUrl: '',
  instagramUrl: '',
  websiteUrl: '',
};

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read media blob'));
    reader.readAsDataURL(blob);
  });
}

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('text-to-video');
  const [language, setLanguage] = useState<LanguageCode>(() => {
    try {
      const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (saved === 'pa') return 'pa-IN';
      return (saved as LanguageCode | null) || 'en';
    } catch {
      return 'en';
    }
  });
  const [voiceLanguageId, setVoiceLanguageId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (saved === 'pa') return 'pa-IN';
      if (saved && ['en', 'ur', 'pa-IN', 'pa-PK', 'pa-FSD', 'hi', 'ar', 'ru', 'zh', 'sd', 'ta', 'te'].includes(saved)) {
        return saved;
      }
      return 'en';
    } catch {
      return 'en';
    }
  });
  const [voiceAutoGenerate, setVoiceAutoGenerate] = useState<boolean>(false);
  const [voiceReadbackEnabled, setVoiceReadbackEnabled] = useState<boolean>(false);
  const { cooldownSeconds, tryAcquire } = useGenerationRateLimit();

  const [prompt, setPrompt] = useState('');
  const [previousPrompt, setPreviousPrompt] = useState<string | null>(null);
  const [isEnhancing, setIsEnhancing] = useState(false);

  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [stylePreset, setStylePreset] = useState<StylePresetId>('cinematic');
  const [videoType, setVideoType] = useState<VideoContentTypeId>('realistic-asli');
  const [duration, setDuration] = useState<VideoDuration>('5s');
  const [cameraMotion, setCameraMotion] = useState<CameraMotionId>('dolly-push');
  const [quality, setQuality] = useState<VideoQuality>('720p');
  const [voiceoverEnabled, setVoiceoverEnabled] = useState(false);
  const [voiceoverScript, setVoiceoverScript] = useState('');
  const [backgroundMusicFile, setBackgroundMusicFile] = useState<File | null>(null);
  const [videoSourceMode, setVideoSourceMode] = useState<VideoSourceMode>('hf-gpu');
  const [customBackendUrl, setCustomBackendUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(CUSTOM_BACKEND_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const envGemini = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined) ?? '';
  const envHf = (import.meta.env.VITE_HF_TOKEN as string | undefined) ?? '';
  const envSf = (import.meta.env.VITE_SILICONFLOW_KEY as string | undefined) ?? '';
  const envPollinations =
    (import.meta.env.VITE_POLLINATIONS_KEY as string | undefined) ??
    (import.meta.env.VITE_POLLINATIONS_API_KEY as string | undefined) ??
    '';
  const envAgnes = (import.meta.env.VITE_AGNES_API_KEY as string | undefined) ?? '';
  const envFal = (import.meta.env.VITE_FAL_KEY as string | undefined) ?? '';
  const envReplicate = (import.meta.env.VITE_REPLICATE_API_TOKEN as string | undefined) ?? '';
  const envTogether = (import.meta.env.VITE_TOGETHER_API_KEY as string | undefined) ?? '';
  const envGroq = (import.meta.env.VITE_GROQ_API_KEY as string | undefined) ?? '';
  const envOpenRouter = (import.meta.env.VITE_OPENROUTER_API_KEY as string | undefined) ?? '';
  const envDigen = (import.meta.env.VITE_DIGEN_API_KEY as string | undefined) ?? '';

  const [hfToken, setHfToken] = useState<string>(() => {
    try {
      return localStorage.getItem(HF_TOKEN_STORAGE_KEY) || envHf || '';
    } catch {
      return envHf || '';
    }
  });
  const [engineVaultKeys, setEngineVaultKeys] = useState<EngineVaultKeys>(() => {
    try {
      const saved = localStorage.getItem(ENGINE_VAULT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<EngineVaultKeys>;
        return {
          geminiKey: parsed.geminiKey || envGemini,
          hfToken: parsed.hfToken || localStorage.getItem(HF_TOKEN_STORAGE_KEY) || envHf,
          siliconFlowKey: parsed.siliconFlowKey || envSf,
          pollinationsKey: parsed.pollinationsKey || envPollinations,
          digenKey: parsed.digenKey || envDigen,
          agnesKey: parsed.agnesKey || envAgnes,
          falKey: parsed.falKey || envFal,
          replicateToken: parsed.replicateToken || envReplicate,
          togetherKey: parsed.togetherKey || envTogether,
          groqKey: parsed.groqKey || envGroq,
          openRouterKey: parsed.openRouterKey || envOpenRouter,
        };
      }
    } catch {
      // Ignore parse error
    }
    return {
      geminiKey: envGemini,
      hfToken: envHf,
      siliconFlowKey: envSf,
      pollinationsKey: envPollinations,
      digenKey: envDigen,
      agnesKey: envAgnes,
      falKey: envFal,
      replicateToken: envReplicate,
      togetherKey: envTogether,
      groqKey: envGroq,
      openRouterKey: envOpenRouter,
    };
  });
  const [isEngineVaultOpen, setIsEngineVaultOpen] = useState(false);
  const [isAdminVaultPromptOpen, setIsAdminVaultPromptOpen] = useState(false);
  const [adminToken, setAdminToken] = useState<string | null>(() => readStoredAdminToken());
  const [isAdminUnlocked, setIsAdminUnlocked] = useState<boolean>(() =>
    Boolean(readAdminUnlockedFlag())
  );
  const [isAdminVip, setIsAdminVip] = useState<boolean>(() =>
    Boolean(readAdminUnlockedFlag())
  );
  const [isAdminApprovalOpen, setIsAdminApprovalOpen] = useState(false);
  const [adminPanelTab, setAdminPanelTab] = useState<AdminPanelTab>('api-keys');
  const [subscription, setSubscription] = useState<UserSubscriptionState>(() =>
    loadLocalSubscription()
  );
  const [latestPayment, setLatestPayment] = useState<LatestPaymentSummary | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentModalReason, setPaymentModalReason] = useState<PaymentModalReason>('buy');
  const subscriptionRef = useRef<UserSubscriptionState>(subscription);
  useEffect(() => {
    subscriptionRef.current = subscription;
    saveLocalSubscription(subscription);
  }, [subscription]);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [lipSyncAudioMode, setLipSyncAudioMode] = useState<'upload' | 'tts'>('tts');
  const [lipSyncAudioFile, setLipSyncAudioFile] = useState<File | null>(null);
  const [lifetimeSubTab, setLifetimeSubTab] = useState<LifetimeStudioSubTab>('generate-image');
  const [lifetimeCaption, setLifetimeCaption] = useState('');
  const [lifetimeParticleStyle, setLifetimeParticleStyle] =
    useState<LifetimeParticleStyle>('cyber-dust');
  const [lifetimeCaptionStyle, setLifetimeCaptionStyle] =
    useState<LifetimeCaptionStyle>('cinema-fade');
  const [lifetimeSoundtrackMood, setLifetimeSoundtrackMood] =
    useState<LifetimeSoundtrackMood>('ambient-pad');
  const [lifetimeKeyframeSource, setLifetimeKeyframeSource] =
    useState<LifetimeKeyframeSource>('ai-pollinations');
  const [lifetimeOfflineImageMode, setLifetimeOfflineImageMode] = useState(false);
  const [characterFaceLock, setCharacterFaceLock] = useState<CharacterFaceLockConfig>(() => {
    try {
      const saved = localStorage.getItem(CHARACTER_LOCK_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<CharacterFaceLockConfig>;
        return {
          enabled: Boolean(parsed.enabled),
          characterName: parsed.characterName ?? 'Hero Character',
          traitsPrompt: parsed.traitsPrompt ?? '',
          fixedSeed: Number(parsed.fixedSeed) > 0 ? Number(parsed.fixedSeed) : 104277,
          referenceImageDataUrl: parsed.referenceImageDataUrl ?? null,
        };
      }
    } catch {
      // Ignore storage parse error
    }
    return {
      enabled: false,
      characterName: 'Hero Character',
      traitsPrompt: '',
      fixedSeed: 104277,
      referenceImageDataUrl: null,
    };
  });

  const [filmSceneSetting, setFilmSceneSetting] = useState(
    'Rain-soaked neon street outside a Lahore tea stall at night, warm lanterns'
  );
  const [filmCharacters, setFilmCharacters] = useState<FilmCharacter[]>(() => [
    {
      id: 'char-default-1',
      name: 'Hamza',
      appearancePrompt: 'handsome young man in dark leather jacket, intense expressive eyes',
      portraitDataUrl: null,
      gender: 'male',
      ageTone: 'adult',
      languageId: 'ur',
      seed: deriveSeedFromText('Hamza-leather-jacket'),
    },
    {
      id: 'char-default-2',
      name: 'Ayesha',
      appearancePrompt: 'graceful young woman in emerald shawl, warm studio rim lighting',
      portraitDataUrl: null,
      gender: 'female',
      ageTone: 'adult',
      languageId: 'ur',
      seed: deriveSeedFromText('Ayesha-emerald-shawl'),
    },
  ]);
  const [filmShots, setFilmShots] = useState<FilmDialogueShot[]>([
    {
      id: 'shot-default-1',
      characterId: 'char-default-1',
      dialogue: 'تم نے مجھ سے وعدہ کیا تھا کہ تم سچ بتاؤ گی۔',
      sceneAction: 'Hamza speaks firmly facing camera',
    },
    {
      id: 'shot-default-2',
      characterId: 'char-default-2',
      dialogue: 'میں نے سب کچھ تمہاری حفاظت کے لیے چھپایا تھا۔',
      sceneAction: 'Ayesha replies calmly with emotional expression',
    },
  ]);
  const [filmShowSubtitles, setFilmShowSubtitles] = useState(true);
  const [filmTransition, setFilmTransition] = useState<FilmTransitionStyle>('crossfade');
  const [filmAmbience, setFilmAmbience] = useState<FilmAmbienceMood>('cinema-drama');
  const [filmTryCloudLipSync, setFilmTryCloudLipSync] = useState(false);

  const [developerProfile, setDeveloperProfile] = useState<DeveloperProfile>(() => {
    try {
      const saved = localStorage.getItem(DEV_PROFILE_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<DeveloperProfile>;
        return {
          ...DEFAULT_DEV_PROFILE,
          ...parsed,
          avatarDataUrl: parsed.avatarDataUrl || DEFAULT_CREATOR_AVATAR,
        };
      }
    } catch {
      // Ignore storage parse error
    }
    return DEFAULT_DEV_PROFILE;
  });

  const [creations, setCreations] = useState<CreationItem[]>([]);
  const [activeCreationId, setActiveCreationId] = useState<string | null>(null);
  const [isLivePreviewActive, setIsLivePreviewActive] = useState(false);
  const [shareItem, setShareItem] = useState<CreationItem | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [progress, setProgress] = useState<GenerationProgress>({
    active: false,
    percent: 0,
    statusMessage: '',
    elapsedSeconds: 0,
  });

  const timerRef = useRef<number | null>(null);
  const stageTimersRef = useRef<number[]>([]);
  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const strings = useMemo(() => getUIStrings(language), [language]);
  const langMeta = useMemo(() => getLanguageMeta(language), [language]);

  // Load persisted creations on mount
  useEffect(() => {
    let mounted = true;
    loadCreations()
      .then((items) => {
        if (!mounted) return;
        const safeItems = Array.isArray(items)
          ? items.filter((item) => Boolean(item && item.id))
          : [];
        setCreations(safeItems);
        if (safeItems.length > 0 && safeItems[0]?.id) {
          setActiveCreationId(safeItems[0].id);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Persist language & custom backend URL
  useEffect(() => {
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // Ignore storage errors
    }
  }, [language]);

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_BACKEND_STORAGE_KEY, customBackendUrl);
    } catch {
      // Ignore storage quota errors
    }
  }, [customBackendUrl]);

  useEffect(() => {
    try {
      localStorage.setItem(HF_TOKEN_STORAGE_KEY, hfToken);
    } catch {
      // Ignore storage quota errors
    }
  }, [hfToken]);

  useEffect(() => {
    try {
      localStorage.setItem(ENGINE_VAULT_STORAGE_KEY, JSON.stringify(engineVaultKeys));
    } catch {
      // Ignore storage quota errors
    }
  }, [engineVaultKeys]);

  useEffect(() => {
    try {
      localStorage.setItem(DEV_PROFILE_STORAGE_KEY, JSON.stringify(developerProfile));
    } catch {
      // Ignore storage quota errors
    }
  }, [developerProfile]);

  useEffect(() => {
    try {
      localStorage.setItem(CHARACTER_LOCK_STORAGE_KEY, JSON.stringify(characterFaceLock));
    } catch {
      // Ignore storage quota errors if large data URL exceeds quota
      try {
        localStorage.setItem(
          CHARACTER_LOCK_STORAGE_KEY,
          JSON.stringify({ ...characterFaceLock, referenceImageDataUrl: null })
        );
      } catch {
        // Ignore
      }
    }
  }, [characterFaceLock]);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const id of stageTimersRef.current) {
      window.clearTimeout(id);
    }
    stageTimersRef.current = [];
  }, []);

  const startTimer = useCallback(
    (initialMessage: string) => {
      stopTimer();
      const startedAt = performance.now();
      setProgress({
        active: true,
        percent: 8,
        statusMessage: initialMessage,
        elapsedSeconds: 0,
      });

      timerRef.current = window.setInterval(() => {
        const elapsedSeconds = (performance.now() - startedAt) / 1000;
        setProgress((prev) =>
          prev.active ? { ...prev, elapsedSeconds } : prev
        );
      }, 100);
    },
    [stopTimer]
  );

  useEffect(() => () => stopTimer(), [stopTimer]);

  const runExpiryCheck = useCallback(() => {
    const current = subscriptionRef.current;
    const { nextState, justExpired } = evaluateExpiryOnState(current);
    if (justExpired) {
      const updatedWithPopup: UserSubscriptionState = {
        ...nextState,
        lastExpiredPopupShownForExpiry: nextState.subscriptionExpiryDate,
      };
      subscriptionRef.current = updatedWithPopup;
      setSubscription(updatedWithPopup);
      saveLocalSubscription(updatedWithPopup);
      setDuration('5s');
      setQuality((prev) => (prev === '4k' ? '1080p' : prev));
      void notifyServerSubscriptionExpired(
        updatedWithPopup.clientId,
        updatedWithPopup.deviceFingerprint
      );
      setPaymentModalReason('expired');
      setIsPaymentModalOpen(true);
      return true;
    }
    if (!isProCurrentlyActive(nextState)) {
      setDuration('5s');
      setQuality((prev) => (prev === '4k' ? '1080p' : prev));
    }
    if (
      nextState.planStatus !== current.planStatus ||
      nextState.credits !== current.credits ||
      nextState.quotaWindowStart !== current.quotaWindowStart
    ) {
      subscriptionRef.current = nextState;
      setSubscription(nextState);
      saveLocalSubscription(nextState);
    }
    return false;
  }, []);

  const syncSubscriptionFromServer = useCallback(async () => {
    const current = subscriptionRef.current;
    try {
      const fp = await getPersistentDeviceFingerprint();
      const baseWithFp: UserSubscriptionState =
        current.deviceFingerprint === fp
          ? current
          : { ...current, deviceFingerprint: fp };

      const remote = await fetchServerSubscriptionStatus(baseWithFp.clientId, fp);
      if (remote.latestPayment) {
        setLatestPayment(remote.latestPayment);
      }
      if (remote.subscription) {
        const rs = remote.subscription;
        const now = Date.now();
        let next = mergeServerSubscriptionState(baseWithFp, rs);

        if (rs.isAdminVip === true || readAdminUnlockedFlag() || readStoredAdminToken()) {
          if (rs.isAdminVip === true || readAdminUnlockedFlag()) {
            writeAdminUnlockedFlag(true);
            setIsAdminVip(true);
            setIsAdminUnlocked(true);
            next = {
              ...next,
              isAdminVip: true,
              planStatus: 'pro',
              credits: PRO_UNLIMITED_CREDITS,
            };
            subscriptionRef.current = next;
            setSubscription(next);
            saveLocalSubscription(next);
            return;
          }
        }

        if (
          rs.planStatus === 'pro' &&
          typeof rs.subscriptionExpiryDate === 'number' &&
          rs.subscriptionExpiryDate > now
        ) {
          next = buildActivatedProState(
            next,
            rs.subscriptionStartDate ?? now,
            rs.subscriptionExpiryDate
          );
          subscriptionRef.current = next;
          setSubscription(next);
          saveLocalSubscription(next);
          return;
        }

        if (
          rs.planStatus === 'expired' &&
          typeof rs.subscriptionExpiryDate === 'number' &&
          now > rs.subscriptionExpiryDate
        ) {
          const needsPopup =
            current.lastExpiredPopupShownForExpiry !== rs.subscriptionExpiryDate;
          next = {
            ...next,
            lastExpiredPopupShownForExpiry: needsPopup
              ? rs.subscriptionExpiryDate
              : current.lastExpiredPopupShownForExpiry,
          };
          subscriptionRef.current = next;
          setSubscription(next);
          saveLocalSubscription(next);
          setDuration('5s');
          setQuality((prev) => (prev === '4k' ? '1080p' : prev));
          if (needsPopup) {
            setPaymentModalReason('expired');
            setIsPaymentModalOpen(true);
          }
          return;
        }

        if (!isProCurrentlyActive(next)) {
          setDuration('5s');
          setQuality((prev) => (prev === '4k' ? '1080p' : prev));
        }
        subscriptionRef.current = next;
        setSubscription(next);
        saveLocalSubscription(next);
      }
    } catch {
      // Offline or static mode: rely cleanly on localStorage state
    }
  }, []);

  useEffect(() => {
    const savedToken = readStoredAdminToken();
    if (!savedToken) return;
    let cancelled = false;
    void (async () => {
      try {
        const fp = await getPersistentDeviceFingerprint();
        const res = await fetch(
          `/api/admin/session?clientId=${encodeURIComponent(
            subscriptionRef.current.clientId
          )}&deviceFingerprint=${encodeURIComponent(fp)}`,
          {
            headers: { Authorization: `Bearer ${savedToken}` },
          }
        );
        if (cancelled) return;
        if (res.status === 401) {
          writeStoredAdminToken(null);
          writeAdminUnlockedFlag(false);
          setAdminToken(null);
          setIsAdminUnlocked(false);
          setIsAdminVip(false);
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            valid?: boolean;
            subscription?: ServerSubscriptionPayload;
          };
          if (data.valid) {
            writeAdminUnlockedFlag(true);
            setIsAdminUnlocked(true);
            setIsAdminVip(true);
            setAdminToken(savedToken);
            if (data.subscription) {
              const merged = mergeServerSubscriptionState(subscriptionRef.current, {
                ...data.subscription,
                isAdminVip: true,
              });
              subscriptionRef.current = merged;
              setSubscription(merged);
              saveLocalSubscription(merged);
            }
          }
        }
      } catch {
        // Offline tolerance if server unreachable transiently
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    runExpiryCheck();
    void syncSubscriptionFromServer();
    const interval = window.setInterval(() => {
      runExpiryCheck();
    }, 30_000);
    const onFocus = () => {
      runExpiryCheck();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [runExpiryCheck, syncSubscriptionFromServer]);

  useEffect(() => {
    if (!isPaymentModalOpen && latestPayment?.status !== 'pending') return;
    const poll = window.setInterval(() => {
      void syncSubscriptionFromServer();
    }, 10_000);
    return () => window.clearInterval(poll);
  }, [isPaymentModalOpen, latestPayment?.status, syncSubscriptionFromServer]);

  const openProDurationModal = useCallback(() => {
    setDuration('5s');
    setQuality((prev) => (prev === '4k' ? '1080p' : prev));
    const isExpired = subscriptionRef.current.planStatus === 'expired';
    setErrorMessage(
      isExpired
        ? 'Your 1-Month Pro Plan has expired. Please renew for Rs. 300/mo to unlock unlimited 5s, 10-Minute (10m) & 4K videos.'
        : PRO_DURATION_LOCKED_MESSAGE
    );
    setPaymentModalReason(isExpired ? 'expired' : 'pro-duration');
    setIsPaymentModalOpen(true);
  }, []);

  const ensureAndConsumeGenerationQuota = useCallback(
    async (
      requestedDuration: VideoDuration,
      kind: 'video' | 'image'
    ): Promise<boolean> => {
      const expiredNow = runExpiryCheck();
      if (expiredNow) {
        return false;
      }

      const fp = await getPersistentDeviceFingerprint();
      const current: UserSubscriptionState =
        subscriptionRef.current.deviceFingerprint === fp
          ? subscriptionRef.current
          : { ...subscriptionRef.current, deviceFingerprint: fp };
      const adminVipNow =
        isAdminUnlocked ||
        isAdminVip ||
        readAdminUnlockedFlag() ||
        Boolean(current.isAdminVip);
      const hasStandalonePro =
        typeof current.proActivationToken === 'string' &&
        current.proActivationToken.startsWith('STANDALONE_LOCAL_') &&
        isProCurrentlyActive(current);
      const proActive = adminVipNow || hasStandalonePro || isProCurrentlyActive(current);

      if (adminVipNow || hasStandalonePro) {
        return true;
      }

      if (!proActive && kind === 'video' && requestedDuration !== '5s') {
        openProDurationModal();
        return false;
      }

      try {
        const res = await consumeServerGenerationQuota({
          clientId: current.clientId,
          deviceFingerprint: fp,
          duration: proActive ? requestedDuration : '5s',
          kind,
        });
        if (res.subscription) {
          const synced = mergeServerSubscriptionState(current, res.subscription);
          subscriptionRef.current = synced;
          setSubscription(synced);
          saveLocalSubscription(synced);
        }
        if (!res.allowed) {
          const reason =
            res.reason === 'pro-duration' ? 'pro-duration' : 'daily-limit-reached';
          setErrorMessage(
            res.error ||
              (reason === 'pro-duration'
                ? PRO_DURATION_LOCKED_MESSAGE
                : DAILY_LIMIT_REACHED_MESSAGE)
          );
          setPaymentModalReason(reason);
          setIsPaymentModalOpen(true);
          return false;
        }
        return true;
      } catch {
        // Offline fallback enforcement using device-locked local state
        if (proActive) return true;
        if (current.credits <= 0) {
          setErrorMessage(DAILY_LIMIT_REACHED_MESSAGE);
          setPaymentModalReason('daily-limit-reached');
          setIsPaymentModalOpen(true);
          return false;
        }
        const decremented: UserSubscriptionState = {
          ...current,
          credits: Math.max(0, current.credits - 1),
        };
        subscriptionRef.current = decremented;
        setSubscription(decremented);
        saveLocalSubscription(decremented);
        return true;
      }
    },
    [isAdminUnlocked, isAdminVip, runExpiryCheck, openProDurationModal]
  );

  const triggerAdminVault = useCallback(() => {
    if (isAdminUnlocked) {
      setAdminPanelTab('payments');
      setIsAdminApprovalOpen(true);
    } else {
      setIsAdminVaultPromptOpen(true);
    }
  }, [isAdminUnlocked]);

  const lockAndHideAdminVault = useCallback(() => {
    const tok = adminToken || readStoredAdminToken();
    if (tok) {
      void fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
      }).catch(() => {});
    }
    writeStoredAdminToken(null);
    writeAdminUnlockedFlag(false);
    setIsEngineVaultOpen(false);
    setIsAdminVaultPromptOpen(false);
    setIsAdminApprovalOpen(false);
    setIsAdminUnlocked(false);
    setIsAdminVip(false);
    setAdminToken(null);
  }, [adminToken]);

  useEffect(() => {
    const handleGlobalShortcut = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        triggerAdminVault();
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, [triggerAdminVault]);

  const activeCreation = useMemo(
    () => creations.find((c) => c.id === activeCreationId) ?? null,
    [creations, activeCreationId]
  );

  const recentImages = useMemo(
    () => creations.filter((c) => c.kind === 'image'),
    [creations]
  );

  const persistNewCreation = useCallback(async (item: CreationItem) => {
    await saveCreation(item);
    setCreations((prev) => [item, ...prev]);
    setActiveCreationId(item.id);
  }, []);

  const reportSafeError = useCallback(
    (err: unknown, fallback: string) => {
      const safe = redactSecrets(err instanceof Error ? err.message : fallback) || fallback;
      setErrorMessage(safe);
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationError');
      }
    },
    [voiceLanguageId, voiceReadbackEnabled]
  );

  const handleEnhancePrompt = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || isEnhancing) return;

    const promptSafety = validateSafePromptAndScript(trimmed, 'Prompt');
    if (!promptSafety.safe) {
      setErrorMessage(promptSafety.reason || 'Blocked unsafe prompt input.');
      return;
    }

    setIsEnhancing(true);
    setErrorMessage(null);
    const mode =
      activeTab === 'creations' || activeTab === 'film-director' ? 'text-to-video' : activeTab;
    const activeGeminiKey = (engineVaultKeys.geminiKey || envGemini).trim();
    const activeGroqKey = (engineVaultKeys.groqKey || envGroq).trim();
    const activeOpenRouterKey = (engineVaultKeys.openRouterKey || envOpenRouter).trim();
    const activeTogetherKey = (engineVaultKeys.togetherKey || envTogether).trim();

    try {
      const res = await fetch('/api/enhance-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          mode,
          style: stylePreset,
          cameraMotion,
          voiceLanguageId,
          languageCode: language,
          geminiKey: activeGeminiKey || undefined,
          groqKey: activeGroqKey || undefined,
          openRouterKey: activeOpenRouterKey || undefined,
          togetherKey: activeTogetherKey || undefined,
        }),
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Prompt enhancement server endpoint is unavailable.');
      }
      const data = (await res.json()) as { enhancedPrompt?: string; error?: string };
      if (!res.ok || !data.enhancedPrompt) {
        throw new Error(data.error || 'Could not enhance prompt.');
      }
      setPreviousPrompt(trimmed);
      setPrompt(data.enhancedPrompt);
    } catch (err) {
      const isFaisalabadi = voiceLanguageId === 'pa-FSD';
      const isPakPunjabi = voiceLanguageId === 'pa-PK';
      const isIndPunjabi = voiceLanguageId === 'pa-IN';

      let systemInstruction: string;
      if (isFaisalabadi) {
        systemInstruction =
          mode === 'lip-sync'
            ? 'You are a witty, hilarious Faisalabadi Punjabi comedy writer. Rewrite or expand the user input into one energetic, funny Faisalabadi Punjabi spoken monologue (under 50 words) written strictly in Shahmukhi (Urdu/Arabic) script using expressions like "اوئے ہوئے!", "کی گل اے استاد!", "چس آ گئی!", "ات چُک دتی!". Return ONLY the Shahmukhi Punjabi text.'
            : 'You are an expert cinematography director with a hilarious Faisalabadi Punjabi voice. Rewrite the user input into one vivid, funny scene prompt (under 75 words) written strictly in Shahmukhi (Urdu/Arabic) Punjabi script with lively Faisalabadi humor and expressions like "اوئے ہوئے!", "کی گل اے استاد!", "چس آ گئی!". Return ONLY the Shahmukhi Punjabi text.';
      } else if (isPakPunjabi) {
        systemInstruction =
          mode === 'lip-sync'
            ? 'You are an authentic Pakistani Punjabi dialogue writer. Rewrite the user input into a natural spoken monologue (under 50 words) written strictly in Shahmukhi Punjabi (Urdu/Arabic script). Return ONLY the script.'
            : 'You are an expert cinematography director. Rewrite the user input into one vivid scene prompt (under 75 words) written in Shahmukhi Punjabi (Urdu/Arabic script). Return ONLY the prompt.';
      } else if (isIndPunjabi) {
        systemInstruction =
          mode === 'lip-sync'
            ? 'You are an authentic Indian Punjabi dialogue writer. Rewrite the user input into a natural spoken monologue (under 50 words) written strictly in Gurmukhi Punjabi script (ਪੰਜਾਬੀ). Return ONLY the script.'
            : 'You are an expert cinematography director. Rewrite the user input into one vivid scene prompt (under 75 words) written in Gurmukhi Punjabi script (ਪੰਜਾਬੀ). Return ONLY the prompt.';
      } else {
        systemInstruction =
          mode === 'lip-sync'
            ? 'You are an expert dialogue and spoken script writer for talking avatars. Rewrite and polish the user input into a natural, expressive spoken monologue (2-4 crisp sentences, under 75 words) in the same language. Return ONLY the final spoken script text with no quotes or markdown.'
            : 'You are an expert cinematography and visual prompt director. Rewrite the user input into one vivid, cohesive prompt under 75 words. Return ONLY the enhanced prompt text with no quotes or markdown.';
      }
      const userMessage =
        mode === 'lip-sync'
          ? `Polish or expand this spoken dialogue script for a talking avatar video (${stylePreset}): "${trimmed}"`
          : `Enhance this creative prompt for ${mode} (${stylePreset}, ${cameraMotion}): "${trimmed}"`;

      const tryOpenAiCompatible = async (
        endpoint: string,
        apiKey: string,
        models: string[],
        extraHeaders?: Record<string, string>
      ): Promise<string | null> => {
        for (const model of models) {
          try {
            const directRes = await fetch(endpoint, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                ...(extraHeaders ?? {}),
              },
              body: JSON.stringify({
                model,
                messages: [
                  { role: 'system', content: systemInstruction },
                  { role: 'user', content: userMessage },
                ],
                max_tokens: 180,
                temperature: 0.7,
              }),
            });
            if (!directRes.ok) continue;
            const directData = (await directRes.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const text = (directData.choices?.[0]?.message?.content ?? '')
              .trim()
              .replace(/^["']|["']$/g, '');
            if (text) return text;
          } catch {
            // Try next model
          }
        }
        return null;
      };

      let fallbackText: string | null = null;
      if (!fallbackText && activeGroqKey) {
        fallbackText = await tryOpenAiCompatible(
          'https://api.groq.com/openai/v1/chat/completions',
          activeGroqKey,
          ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']
        );
      }
      if (!fallbackText && activeOpenRouterKey) {
        fallbackText = await tryOpenAiCompatible(
          'https://openrouter.ai/api/v1/chat/completions',
          activeOpenRouterKey,
          ['meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen-2.5-72b-instruct:free'],
          {
            'HTTP-Referer': window.location.origin,
            'X-Title': 'Jatt CineGen AI',
          }
        );
      }
      if (!fallbackText && activeTogetherKey) {
        fallbackText = await tryOpenAiCompatible(
          'https://api.together.ai/v1/chat/completions',
          activeTogetherKey,
          ['meta-llama/Llama-3.3-70B-Instruct-Turbo']
        );
      }

      if (fallbackText) {
        const hasNonLatin = /[\u0600-\u06FF\u0A00-\u0A7F]/.test(fallbackText);
        const finalEnhanced =
          mode === 'text-to-video' && !hasNonLatin && !isFaisalabadi && !isPakPunjabi && !isIndPunjabi
            ? enhanceTextToVideoPromptFraming(fallbackText)
            : fallbackText;
        setPreviousPrompt(trimmed);
        setPrompt(finalEnhanced);
        return;
      }

      if (isFaisalabadi) {
        const fsdFallback =
          mode === 'lip-sync'
            ? `اوئے ہوئے استاد! کی گل اے، آج تاں چس آ گئی اے! ${trimmed} — ہس کے بولو یار، ات چُک دتی!`
            : `اوئے ہوئے! کی گل اے استاد، سنیما سٹائل فل روشن منظر: ${trimmed} — زبردست فیصل آبادی شغل میلہ تے کمال کیمرہ، چس آ گئی!`;
        setPreviousPrompt(trimmed);
        setPrompt(fsdFallback);
        return;
      }

      reportSafeError(err, 'Prompt enhancement failed.');
    } finally {
      setIsEnhancing(false);
    }
  };


  const runLipSyncVideo = async (trimmedDialogue: string) => {
    if (!uploadedImageUrl) return;
    setErrorMessage(null);
    const activeHfToken = (engineVaultKeys.hfToken || hfToken || envHf).trim();
    const activeReplicateToken = (engineVaultKeys.replicateToken || envReplicate).trim();
    const activeDigenKey = (engineVaultKeys.digenKey || envDigen).trim();
    const activeGeminiKey = (engineVaultKeys.geminiKey || envGemini).trim();
    const activeGroqKey = (engineVaultKeys.groqKey || envGroq).trim();
    const activeOpenRouterKey = (engineVaultKeys.openRouterKey || envOpenRouter).trim();
    const activeTogetherKey = (engineVaultKeys.togetherKey || envTogether).trim();
    const activeVoice = getVoiceLanguageById(voiceLanguageId);
    let effectiveDisplayLabel =
      lipSyncAudioMode === 'upload' && lipSyncAudioFile
        ? `Lip-Sync: ${lipSyncAudioFile.name}`
        : trimmedDialogue;

    startTimer('Sending portrait & audio to Lip-Sync AI GPU...');

    try {
      let imagePayload = uploadedImageUrl;
      if (uploadedImageUrl.startsWith('blob:')) {
        const fetched = await fetch(uploadedImageUrl);
        imagePayload = await blobToDataUrl(await fetched.blob());
      }
      imagePayload = await compressImageDataUrl(imagePayload, 896, 0.84);

      let audioBlob: Blob | null = null;
      let audioDataUrl: string | null = null;

      if (lipSyncAudioMode === 'upload' && lipSyncAudioFile) {
        const compressedAudio = await compressAudioPayloadIfNeeded(lipSyncAudioFile, 1_500_000);
        audioBlob = compressedAudio.blob;
        audioDataUrl = compressedAudio.dataUrl;
      } else if (trimmedDialogue) {
        setProgress((p) =>
          p.active
            ? {
                ...p,
                percent: 12,
                statusMessage: `Synthesizing ${activeVoice.englishName} AI voice audio...`,
              }
            : p
        );
        const adaptedClient = await adaptDialogueClientSide({
          rawPrompt: trimmedDialogue,
          explicitDialogue: trimmedDialogue,
          voiceLanguageId: activeVoice.id,
          geminiKey: activeGeminiKey || undefined,
          groqKey: activeGroqKey || undefined,
          openRouterKey: activeOpenRouterKey || undefined,
          togetherKey: activeTogetherKey || undefined,
        });
        const preparedDialogue = adaptedClient.adaptedText.trim() || trimmedDialogue;
        effectiveDisplayLabel = preparedDialogue;

        let gotLipAudioUrl: string | null = null;
        try {
          const isShahmukhiLipSync =
            (activeVoice.id === 'pa-PK' ||
              activeVoice.id === 'pa-FSD' ||
              /[\u0600-\u06FF]/.test(preparedDialogue)) &&
            activeVoice.translateHintCode === 'pa';
          const ttsRes = await fetch('/api/tts-audio', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: preparedDialogue,
              explicitDialogue: preparedDialogue,
              voiceLanguageId: activeVoice.id,
              languageCode: isShahmukhiLipSync ? 'ur' : activeVoice.translateHintCode,
              adaptToLanguage: true,
              geminiKey: activeGeminiKey || undefined,
              groqKey: activeGroqKey || undefined,
              openRouterKey: activeOpenRouterKey || undefined,
              togetherKey: activeTogetherKey || undefined,
            }),
          });
          if (ttsRes.ok) {
            const ttsData = (await ttsRes.json()) as {
              audioDataUrl?: string;
              adaptedText?: string;
            };
            if (ttsData.adaptedText?.trim()) {
              effectiveDisplayLabel = ttsData.adaptedText.trim();
            }
            if (ttsData.audioDataUrl) {
              gotLipAudioUrl = ttsData.audioDataUrl;
            }
          }
        } catch {
          // Try direct client-side Gemini Audio API below
        }

        if (!gotLipAudioUrl && activeGeminiKey) {
          gotLipAudioUrl = await synthesizeGeminiClientTtsAudio({
            text: effectiveDisplayLabel,
            voiceLanguageId: activeVoice.id,
            geminiKey: activeGeminiKey,
          });
        }

        if (gotLipAudioUrl) {
          try {
            const rawBlob = dataUrlToBlob(gotLipAudioUrl);
            const compressedAudio = await compressAudioPayloadIfNeeded(rawBlob, 1_500_000);
            audioBlob = compressedAudio.blob;
            audioDataUrl = compressedAudio.dataUrl;
          } catch {
            // Proceed with Canvas Animator fallback speech cadence if decode fails
          }
        }
      }

      let generatedCloudLipSync = false;
      let shouldTryDirectBrowser = false;

      if (audioDataUrl && imagePayload) {
        const lipSyncAbort = new AbortController();
        const lipSyncTimer = window.setTimeout(() => lipSyncAbort.abort(), 29000);
        try {
          const response = await fetch('/api/generate/lip-sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: lipSyncAbort.signal,
            body: JSON.stringify({
              imageDataUrl: imagePayload,
              audioDataUrl,
              hfToken: activeHfToken || undefined,
              replicateToken: activeReplicateToken || undefined,
              digenKey: activeDigenKey || undefined,
            }),
          });

          if (!response.ok || !response.body) {
            shouldTryDirectBrowser = true;
          } else {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let cloudBusy = false;

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });

              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';

              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line.startsWith('data:')) continue;
                const jsonText = line.slice(5).trim();
                if (!jsonText) continue;

                const evt = JSON.parse(jsonText) as {
                  type: 'progress' | 'done' | 'busy';
                  percent?: number;
                  message: string;
                  providerLabel?: string;
                  videoApiPath?: string;
                  mimeType?: string;
                  width?: number;
                  height?: number;
                };

                if (evt.type === 'progress') {
                  setProgress((p) =>
                    p.active
                      ? { ...p, percent: evt.percent ?? p.percent, statusMessage: evt.message }
                      : p
                  );
                } else if (evt.type === 'busy') {
                  cloudBusy = true;
                  break;
                } else if (evt.type === 'done' && evt.videoApiPath) {
                  window.clearTimeout(lipSyncTimer);
                  setProgress((p) =>
                    p.active ? { ...p, percent: 95, statusMessage: 'Preparing MP4 playback...' } : p
                  );
                  const mediaRes = await fetch(evt.videoApiPath);
                  if (!mediaRes.ok) {
                    cloudBusy = true;
                    break;
                  }
                  const blob = await mediaRes.blob();
                  const muxed = await muxVideoWithAudioToMp4({
                    videoBlob: blob,
                    prompt: effectiveDisplayLabel,
                    voiceoverScript: effectiveDisplayLabel,
                    voiceLanguageId: activeVoice.id,
                    voiceLanguageCode: activeVoice.translateHintCode,
                    voiceoverEnabled: true,
                    durationSeconds: 8,
                    keepExistingAudioIfPresent: true,
                    geminiKey: activeGeminiKey || undefined,
                    groqKey: activeGroqKey || undefined,
                    openRouterKey: activeOpenRouterKey || undefined,
                    togetherKey: activeTogetherKey || undefined,
                  });
                  const mediaUrl = URL.createObjectURL(muxed.blob);

                  const item: CreationItem = {
                    id: crypto.randomUUID(),
                    kind: 'video',
                    sourceMode: 'lip-sync',
                    prompt: effectiveDisplayLabel,
                    style: 'realistic',
                    aspectRatio,
                    width: evt.width ?? 512,
                    height: evt.height ?? 512,
                    duration,
                    quality,
                    engineLabel: evt.providerLabel || 'Rendered via HF Lip-Sync GPU',
                    mediaUrl,
                    mimeType: muxed.mimeType,
                    createdAt: Date.now(),
                    blob: muxed.blob,
                    hasAudio: true,
                    hasSpokenVoice: true,
                    voiceoverText: muxed.narrationText || effectiveDisplayLabel,
                    voiceoverLang: activeVoice.id,
                  };

                  await persistNewCreation(item);
                  generatedCloudLipSync = true;
                }
              }

              if (cloudBusy || generatedCloudLipSync) break;
            }
          }
        } catch {
          // Only fall back to direct browser HF calls when backend route is unreachable, not after a 29s GPU timeout
          shouldTryDirectBrowser = !lipSyncAbort.signal.aborted;
        } finally {
          window.clearTimeout(lipSyncTimer);
        }
      }

      if (generatedCloudLipSync) {
        return;
      }

      // Direct Browser @gradio/client Lip-Sync (runs when /api/generate/lip-sync is unavailable, e.g. Vercel static hosting)
      if (shouldTryDirectBrowser && audioBlob) {
        try {
          const directLipSync = await runDirectBrowserLipSync({
            imageDataUrl: imagePayload,
            audioBlob,
            audioDataUrl: audioDataUrl || undefined,
            hfToken: activeHfToken,
            replicateToken: activeReplicateToken,
            digenKey: activeDigenKey,
            onProgress: (percent, statusMessage) => {
              setProgress((p) =>
                p.active ? { ...p, percent, statusMessage } : p
              );
            },
          });

          if (directLipSync) {
            const muxed = await muxVideoWithAudioToMp4({
              videoBlob: directLipSync.blob,
              prompt: effectiveDisplayLabel,
              voiceoverScript: effectiveDisplayLabel,
              voiceLanguageId: activeVoice.id,
              voiceLanguageCode: activeVoice.translateHintCode,
              voiceoverEnabled: true,
              durationSeconds: 8,
              keepExistingAudioIfPresent: true,
              geminiKey: activeGeminiKey || undefined,
              groqKey: activeGroqKey || undefined,
              openRouterKey: activeOpenRouterKey || undefined,
              togetherKey: activeTogetherKey || undefined,
            });
            URL.revokeObjectURL(directLipSync.mediaUrl);
            const item: CreationItem = {
              id: crypto.randomUUID(),
              kind: 'video',
              sourceMode: 'lip-sync',
              prompt: effectiveDisplayLabel,
              style: 'realistic',
              aspectRatio,
              width: directLipSync.width,
              height: directLipSync.height,
              duration,
              quality,
              engineLabel: directLipSync.engineLabel,
              mediaUrl: URL.createObjectURL(muxed.blob),
              mimeType: muxed.mimeType,
              createdAt: Date.now(),
              blob: muxed.blob,
              hasAudio: true,
              hasSpokenVoice: true,
              voiceoverText: muxed.narrationText || effectiveDisplayLabel,
              voiceoverLang: activeVoice.id,
            };
            await persistNewCreation(item);
            return;
          }
        } catch {
          // Proceed cleanly to Smart Canvas Lip-Sync Animator fallback
        }
      }

      // Smart Canvas Lip-Sync Animator Fallback (Never fails)
      setProgress((p) =>
        p.active
          ? {
              ...p,
              percent: 24,
              statusMessage: 'Animating talking portrait with CineGen Lip-Sync Engine...',
            }
          : p
      );

      const rendered = await renderCanvasLipSyncVideo({
        imageDataUrl: imagePayload,
        audioBlob,
        speechText: lipSyncAudioMode === 'tts' ? effectiveDisplayLabel : undefined,
        speechLocale: activeVoice.speechCode,
        voiceLanguageId: activeVoice.id,
        aspectRatio,
        quality,
        onFrameCanvas: (sourceCanvas) => {
          setIsLivePreviewActive((prev) => (prev ? prev : true));
          const target = liveCanvasRef.current;
          if (!target) return;
          const maxPreviewSide = 1280;
          const scale = Math.min(
            1,
            maxPreviewSide / Math.max(sourceCanvas.width, sourceCanvas.height)
          );
          const previewW = Math.round(sourceCanvas.width * scale);
          const previewH = Math.round(sourceCanvas.height * scale);
          if (target.width !== previewW || target.height !== previewH) {
            target.width = previewW;
            target.height = previewH;
          }
          const tctx = target.getContext('2d');
          if (tctx) {
            tctx.drawImage(sourceCanvas, 0, 0, previewW, previewH);
          }
        },
        onProgress: (percent, statusMessage, remainingSeconds) => {
          setProgress((p) =>
            p.active ? { ...p, percent, statusMessage, remainingSeconds } : p
          );
        },
      });

      const muxedLip = await muxVideoWithAudioToMp4({
        videoBlob: rendered.blob,
        prompt: effectiveDisplayLabel,
        voiceoverScript: effectiveDisplayLabel,
        voiceLanguageId: activeVoice.id,
        voiceLanguageCode: activeVoice.translateHintCode,
        voiceoverEnabled: true,
        durationSeconds: 8,
        keepExistingAudioIfPresent: true,
        geminiKey: activeGeminiKey || undefined,
        groqKey: activeGroqKey || undefined,
        openRouterKey: activeOpenRouterKey || undefined,
        togetherKey: activeTogetherKey || undefined,
      });
      URL.revokeObjectURL(rendered.mediaUrl);

      const item: CreationItem = {
        id: crypto.randomUUID(),
        kind: 'video',
        sourceMode: 'lip-sync',
        prompt: effectiveDisplayLabel,
        style: 'realistic',
        aspectRatio,
        width: rendered.width,
        height: rendered.height,
        duration,
        quality,
        engineLabel: 'Rendered via CineGen Lip-Sync Animator',
        mediaUrl: URL.createObjectURL(muxedLip.blob),
        mimeType: muxedLip.mimeType,
        createdAt: Date.now(),
        blob: muxedLip.blob,
        hasAudio: true,
        hasSpokenVoice: true,
        voiceoverText: muxedLip.narrationText || effectiveDisplayLabel,
        voiceoverLang: activeVoice.id,
      };

      await persistNewCreation(item);
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
      }
    } catch (err) {
      reportSafeError(err, 'Lip-Sync video rendering failed.');
    } finally {
      stopTimer();
      setIsLivePreviewActive(false);
      setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    }
  };

  const runHfGpuVideo = async (
    trimmedPrompt: string,
    targetMode: 'text-to-video' | 'image-to-video'
  ) => {
    setErrorMessage(null);
    const activeHfToken = (engineVaultKeys.hfToken || hfToken || envHf).trim();
    const activeGeminiKey = (engineVaultKeys.geminiKey || envGemini).trim();
    const activeSiliconKey = (engineVaultKeys.siliconFlowKey || envSf).trim();
    const activePollinationsKey = (engineVaultKeys.pollinationsKey || envPollinations).trim();
    const activeAgnesKey = (engineVaultKeys.agnesKey || envAgnes).trim();
    const activeFalKey = (engineVaultKeys.falKey || envFal).trim();
    const activeReplicateToken = (engineVaultKeys.replicateToken || envReplicate).trim();
    const activeDigenKey = (engineVaultKeys.digenKey || envDigen).trim();

    startTimer(
      targetMode === 'image-to-video'
        ? 'Routing photo to real Image-to-Video AI (Wan 2.1 / Fal.ai / Replicate)...'
        : 'Routing to real Text-to-Video AI (Wan 2.1 / Fal.ai / Replicate / Agnes 2.5)...'
    );

    let generatedRealMp4 = false;
    let shouldTryDirectBrowser = false;
    let busyReason = '';
    let imagePayload = uploadedImageUrl ?? undefined;

    try {
      const { englishPrompt } = await translatePromptToEnglish(
        trimmedPrompt,
        voiceLanguageId,
        {
          geminiKey: activeGeminiKey || undefined,
          groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
          openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
        }
      );
      const translatedBase = englishPrompt || trimmedPrompt;
      const { resolvedPrompt: lockedBasePrompt, seed: lockedSeed } =
        applyCharacterConsistencyLock(translatedBase, characterFaceLock);
      const effectivePrompt =
        targetMode === 'text-to-video'
          ? enhanceTextToVideoPromptFraming(lockedBasePrompt)
          : lockedBasePrompt;

      if (
        targetMode === 'image-to-video' &&
        !imagePayload &&
        characterFaceLock.enabled &&
        characterFaceLock.referenceImageDataUrl
      ) {
        imagePayload = characterFaceLock.referenceImageDataUrl;
      }

      if (targetMode === 'image-to-video' && imagePayload) {
        if (imagePayload.startsWith('blob:')) {
          const fetched = await fetch(imagePayload);
          imagePayload = await blobToDataUrl(await fetched.blob());
        }
        imagePayload = await compressImageDataUrl(imagePayload, 1024, 0.84);
      }

      const hfStreamAbort = new AbortController();
      const hfStreamTimer = window.setTimeout(() => hfStreamAbort.abort(), 70000);
      try {
        const response = await fetch('/api/generate/hf-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: hfStreamAbort.signal,
          body: JSON.stringify({
            prompt: effectivePrompt,
            mode: targetMode,
            aspectRatio,
            style: stylePreset,
            videoType,
            duration:
              isAdminVip || isProCurrentlyActive(subscriptionRef.current) ? duration : '5s',
            seed: characterFaceLock.enabled ? lockedSeed : undefined,
            imageDataUrl: targetMode === 'image-to-video' ? imagePayload : undefined,
            geminiKey: activeGeminiKey || undefined,
            hfToken: activeHfToken || undefined,
            siliconFlowKey: activeSiliconKey || undefined,
            pollinationsKey: activePollinationsKey || undefined,
            agnesKey: activeAgnesKey || undefined,
            falKey: activeFalKey || undefined,
            replicateToken: activeReplicateToken || undefined,
            digenKey: activeDigenKey || undefined,
            clientId: subscriptionRef.current.clientId,
            deviceFingerprint: subscriptionRef.current.deviceFingerprint,
            proToken:
              subscriptionRef.current.proActivationToken || readStoredProToken() || undefined,
          }),
        });

        if (!response.ok || !response.body) {
          shouldTryDirectBrowser = true;
        } else {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let streamDone = false;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line.startsWith('data:')) continue;
              const jsonText = line.slice(5).trim();
              if (!jsonText) continue;

              const evt = JSON.parse(jsonText) as {
                type: 'progress' | 'done' | 'busy';
                percent?: number;
                message: string;
                providerLabel?: string;
                videoApiPath?: string;
                mimeType?: string;
                width?: number;
                height?: number;
              };

              if (evt.type === 'progress') {
                setProgress((prev) =>
                  prev.active
                    ? {
                        ...prev,
                        percent: evt.percent ?? prev.percent,
                        statusMessage: evt.message,
                      }
                    : prev
                );
              } else if (evt.type === 'busy') {
                busyReason = evt.message;
                streamDone = true;
                break;
              } else if (evt.type === 'done' && evt.videoApiPath) {
                window.clearTimeout(hfStreamTimer);
                setProgress((prev) =>
                  prev.active
                    ? {
                        ...prev,
                        percent: 95,
                        statusMessage: 'Preparing real MP4 playback...',
                      }
                    : prev
                );

                const mediaRes = await fetch(evt.videoApiPath);
                if (!mediaRes.ok) {
                  busyReason = 'Could not stream generated MP4 video file.';
                  streamDone = true;
                  break;
                }
                const rawBlob = await mediaRes.blob();
                const activeVoice = getVoiceLanguageById(voiceLanguageId);
                const cleanSpeechScript = voiceoverScript.trim() || undefined;
                const speechRequested = hasExplicitSpeechIntent(
                  trimmedPrompt,
                  cleanSpeechScript,
                  voiceoverEnabled
                );
                const muxed = await muxVideoWithAudioToMp4({
                  videoBlob: rawBlob,
                  prompt: trimmedPrompt,
                  voiceoverScript: cleanSpeechScript,
                  voiceLanguageId: activeVoice.id,
                  voiceLanguageCode: activeVoice.translateHintCode,
                  voiceoverEnabled: speechRequested,
                  backgroundMusicFile,
                  style: stylePreset,
                  videoType,
                  durationSeconds: duration === '5s' ? 5 : 10,
                  keepExistingAudioIfPresent: !speechRequested && !backgroundMusicFile,
                  geminiKey: activeGeminiKey || undefined,
                  groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
                  openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
                  togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
                  onProgress: (pct, msg) => {
                    setProgress((prev) =>
                      prev.active ? { ...prev, percent: pct, statusMessage: msg } : prev
                    );
                  },
                });
                const mediaUrl = URL.createObjectURL(muxed.blob);

                const item: CreationItem = {
                  id: crypto.randomUUID(),
                  kind: 'video',
                  sourceMode: targetMode,
                  prompt: trimmedPrompt,
                  style: stylePreset,
                  aspectRatio,
                  width: evt.width ?? 1280,
                  height: evt.height ?? 720,
                  duration,
                  cameraMotion,
                  quality,
                  engineLabel: evt.providerLabel || 'Rendered via Pollinations.ai Video',
                  mediaUrl,
                  mimeType: muxed.mimeType,
                  createdAt: Date.now(),
                  blob: muxed.blob,
                  hasAudio: true,
                  hasSpokenVoice: muxed.hasSpokenTrack,
                  voiceoverText: muxed.narrationText,
                  voiceoverLang: activeVoice.id,
                };

                await persistNewCreation(item);
                generatedRealMp4 = true;
              }
            }

            if (streamDone || generatedRealMp4) break;
          }
        }
      } catch {
        if (hfStreamAbort.signal.aborted) {
          busyReason = 'Video generation timed out after 60 seconds. Please retry.';
        } else {
          shouldTryDirectBrowser = true;
        }
      } finally {
        window.clearTimeout(hfStreamTimer);
      }

      // Direct Browser SiliconFlow / HF Inference / Agnes AI / Veo / Gradio fallback (handles Vercel static deployments where /api/* returns 404)
      if (!generatedRealMp4 && shouldTryDirectBrowser) {
        const directResult = await runDirectBrowserAiVideo({
          prompt: effectivePrompt,
          mode: targetMode,
          aspectRatio,
          videoType,
          duration,
          seed: characterFaceLock.enabled ? lockedSeed : undefined,
          imageDataUrl: targetMode === 'image-to-video' ? imagePayload : undefined,
          geminiKey: activeGeminiKey,
          hfToken: activeHfToken,
          siliconFlowKey: activeSiliconKey,
          pollinationsKey: activePollinationsKey,
          agnesKey: activeAgnesKey,
          falKey: activeFalKey,
          replicateToken: activeReplicateToken,
          digenKey: activeDigenKey,
          onProgress: (percent, statusMessage) => {
            setProgress((prev) =>
              prev.active ? { ...prev, percent, statusMessage } : prev
            );
          },
        });

        if (directResult) {
          const activeVoice = getVoiceLanguageById(voiceLanguageId);
          const cleanSpeechScript = voiceoverScript.trim() || undefined;
          const speechRequested = hasExplicitSpeechIntent(
            trimmedPrompt,
            cleanSpeechScript,
            voiceoverEnabled
          );
          const muxed = await muxVideoWithAudioToMp4({
            videoBlob: directResult.blob,
            prompt: trimmedPrompt,
            voiceoverScript: cleanSpeechScript,
            voiceLanguageId: activeVoice.id,
            voiceLanguageCode: activeVoice.translateHintCode,
            voiceoverEnabled: speechRequested,
            backgroundMusicFile,
            style: stylePreset,
            videoType,
            durationSeconds: duration === '5s' ? 5 : 10,
            keepExistingAudioIfPresent: !speechRequested && !backgroundMusicFile,
            geminiKey: activeGeminiKey || undefined,
            groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
            openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
            togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
            onProgress: (pct, msg) => {
              setProgress((prev) =>
                prev.active ? { ...prev, percent: pct, statusMessage: msg } : prev
              );
            },
          });
          URL.revokeObjectURL(directResult.mediaUrl);
          const item: CreationItem = {
            id: crypto.randomUUID(),
            kind: 'video',
            sourceMode: targetMode,
            prompt: trimmedPrompt,
            style: stylePreset,
            aspectRatio,
            width: directResult.width,
            height: directResult.height,
            duration,
            cameraMotion,
            quality,
            engineLabel: directResult.engineLabel,
            mediaUrl: URL.createObjectURL(muxed.blob),
            mimeType: muxed.mimeType,
            createdAt: Date.now(),
            blob: muxed.blob,
            hasAudio: true,
            hasSpokenVoice: muxed.hasSpokenTrack,
            voiceoverText: muxed.narrationText,
            voiceoverLang: activeVoice.id,
          };

          await persistNewCreation(item);
          generatedRealMp4 = true;
        }
      }

      // Fallback ONLY when every real Text-to-Video / Image-to-Video API fails or times out
      if (!generatedRealMp4) {
        const activeVoice = getVoiceLanguageById(voiceLanguageId);
        const cleanSpeechScript = voiceoverScript.trim() || undefined;
        const speechRequested = hasExplicitSpeechIntent(
          trimmedPrompt,
          cleanSpeechScript,
          voiceoverEnabled
        );
        setProgress((prev) =>
          prev.active
            ? {
                ...prev,
                percent: 45,
                statusMessage:
                  busyReason ||
                  'Real video APIs unavailable — rendering animated Pollinations AI fallback...',
              }
            : prev
        );

        const fallbackResult = await renderAnimatedPollinationsFallback({
          mode: targetMode,
          prompt: effectivePrompt,
          rawSpeechPrompt: trimmedPrompt,
          voiceoverScript: cleanSpeechScript,
          aspectRatio,
          style: stylePreset,
          videoType,
          duration,
          cameraMotion,
          quality,
          imageDataUrl: targetMode === 'image-to-video' ? imagePayload : undefined,
          voiceoverEnabled: speechRequested,
          voiceLanguageId: activeVoice.id,
          voiceTranslateCode: activeVoice.translateHintCode,
          backgroundMusicFile,
          geminiKey: activeGeminiKey || undefined,
          groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
          openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
          onFrameCanvas: (sourceCanvas) => {
            setIsLivePreviewActive((prev) => (prev ? prev : true));
            const target = liveCanvasRef.current;
            if (!target) return;
            const maxPreviewSide = 1280;
            const scale = Math.min(
              1,
              maxPreviewSide / Math.max(sourceCanvas.width, sourceCanvas.height)
            );
            const previewW = Math.round(sourceCanvas.width * scale);
            const previewH = Math.round(sourceCanvas.height * scale);
            if (target.width !== previewW || target.height !== previewH) {
              target.width = previewW;
              target.height = previewH;
            }
            const tctx = target.getContext('2d');
            if (tctx) {
              tctx.drawImage(sourceCanvas, 0, 0, previewW, previewH);
            }
          },
          onProgress: (percent, statusMessage, remainingSeconds) => {
            setProgress((prev) =>
              prev.active
                ? { ...prev, percent, statusMessage, remainingSeconds }
                : prev
            );
          },
        });

        const muxedFallback = await muxVideoWithAudioToMp4({
          videoBlob: fallbackResult.blob,
          prompt: trimmedPrompt,
          voiceoverScript: cleanSpeechScript,
          voiceLanguageId: activeVoice.id,
          voiceLanguageCode: activeVoice.translateHintCode,
          voiceoverEnabled: speechRequested,
          backgroundMusicFile,
          style: stylePreset,
          videoType,
          durationSeconds: duration === '5s' ? 5 : 22,
          keepExistingAudioIfPresent: true,
          existingAudioWavBlob: fallbackResult.audioWavBlob,
          precomputedNarrationText: fallbackResult.narrationText,
          precomputedHasSpokenTrack: fallbackResult.hasSpokenTrack,
          geminiKey: activeGeminiKey || undefined,
          groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
          openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
          togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
          onProgress: (pct, msg) => {
            setProgress((prev) =>
              prev.active ? { ...prev, percent: pct, statusMessage: msg } : prev
            );
          },
        });
        URL.revokeObjectURL(fallbackResult.mediaUrl);

        const fallbackItem: CreationItem = {
          id: crypto.randomUUID(),
          kind: 'video',
          sourceMode: targetMode,
          prompt: trimmedPrompt,
          style: stylePreset,
          aspectRatio,
          width: fallbackResult.width,
          height: fallbackResult.height,
          duration,
          cameraMotion,
          quality,
          engineLabel: 'Fallback: Animated Pollinations AI',
          scenes: fallbackResult.scenes,
          mediaUrl: URL.createObjectURL(muxedFallback.blob),
          mimeType: muxedFallback.mimeType,
          createdAt: Date.now(),
          blob: muxedFallback.blob,
          hasAudio: true,
          hasSpokenVoice: Boolean(muxedFallback.hasSpokenTrack),
          voiceoverText: muxedFallback.narrationText || fallbackResult.narrationText,
          voiceoverLang: activeVoice.id,
        };

        await persistNewCreation(fallbackItem);
      }
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
      }
    } catch (err) {
      reportSafeError(err, 'Video generation failed.');
    } finally {
      stopTimer();
      setIsLivePreviewActive(false);
      setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    }
  };

  const runLifetimeFreeGeneration = async (overridePrompt?: string) => {
    const rawPrompt = (overridePrompt ?? prompt).trim();
    if (!rawPrompt || progress.active) return;

    const safety = validateSafePromptAndScript(rawPrompt, 'Prompt');
    if (!safety.safe) {
      setErrorMessage(safety.reason || 'Blocked unsafe prompt.');
      return;
    }
    const captionSafety = validateSafePromptAndScript(lifetimeCaption, 'Caption');
    if (!captionSafety.safe) {
      setErrorMessage(captionSafety.reason || 'Blocked unsafe caption text.');
      return;
    }
    const rate = tryAcquire('generation');
    if (!rate.allowed) {
      setErrorMessage(rate.reason || 'Rate limit active.');
      return;
    }

    const allowed = await ensureAndConsumeGenerationQuota(
      duration,
      lifetimeSubTab === 'generate-image' ? 'image' : 'video'
    );
    if (!allowed) return;

    const trimmedPrompt = safety.sanitized.trim();
    setErrorMessage(null);
    if (voiceReadbackEnabled) {
      void speakVoiceConfirmation(voiceLanguageId, 'generationStarted');
    }

    if (lifetimeSubTab === 'generate-image') {
      startTimer('Starting Jatt AI Image Engine...');
      try {
        const result = await generateLifetimeFreeImage({
          prompt: trimmedPrompt,
          aspectRatio,
          style: stylePreset,
          offlineProceduralOnly: lifetimeOfflineImageMode,
          onStatus: (msg) => {
            setProgress((p) => (p.active ? { ...p, percent: 52, statusMessage: msg } : p));
          },
        });

        setProgress((p) =>
          p.active
            ? { ...p, percent: 94, statusMessage: 'Saving free HD artwork to My Creations...' }
            : p
        );

        const item: CreationItem = {
          id: crypto.randomUUID(),
          kind: 'image',
          sourceMode: 'lifetime-free',
          prompt: trimmedPrompt,
          style: stylePreset,
          aspectRatio,
          width: result.width,
          height: result.height,
          engineLabel: result.providerLabel,
          mediaUrl: result.objectUrl,
          mimeType: result.blob.type || 'image/jpeg',
          createdAt: Date.now(),
          blob: result.blob,
        };

        await persistNewCreation(item);
        if (voiceReadbackEnabled) {
          void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
        }
      } catch (err) {
        reportSafeError(err, 'AI Motion Studio image generation failed.');
      } finally {
        stopTimer();
        setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
      }
      return;
    }

    startTimer('Starting Jatt AI Motion Studio...');
    try {
      const activeVoice = getVoiceLanguageById(voiceLanguageId);
      const cleanSpeechScript = voiceoverScript.trim() || undefined;
      const speechRequested = hasExplicitSpeechIntent(
        trimmedPrompt,
        cleanSpeechScript,
        voiceoverEnabled
      );
      const rendered = await renderLifetimeFreeVideo({
        prompt: trimmedPrompt,
        voiceoverScript: cleanSpeechScript,
        captionText: captionSafety.sanitized,
        aspectRatio,
        style: stylePreset,
        duration,
        quality,
        cameraMotion,
        particleStyle: lifetimeParticleStyle,
        captionStyle: lifetimeCaptionStyle,
        soundtrackMood: lifetimeSoundtrackMood,
        keyframeSource: lifetimeKeyframeSource,
        voiceLanguageId: activeVoice.id,
        voiceLanguageCode: activeVoice.translateHintCode,
        voiceoverEnabled: speechRequested,
        backgroundMusicFile,
        geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
        groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
        openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
        onFrameCanvas: (sourceCanvas) => {
          setIsLivePreviewActive((prev) => (prev ? prev : true));
          const target = liveCanvasRef.current;
          if (!target) return;
          const maxPreviewSide = 1280;
          const scale = Math.min(
            1,
            maxPreviewSide / Math.max(sourceCanvas.width, sourceCanvas.height)
          );
          const previewW = Math.round(sourceCanvas.width * scale);
          const previewH = Math.round(sourceCanvas.height * scale);
          if (target.width !== previewW || target.height !== previewH) {
            target.width = previewW;
            target.height = previewH;
          }
          const tctx = target.getContext('2d');
          if (tctx) {
            tctx.drawImage(sourceCanvas, 0, 0, previewW, previewH);
          }
        },
        onProgress: (percent, statusMessage, remainingSeconds) => {
          setProgress((p) =>
            p.active ? { ...p, percent, statusMessage, remainingSeconds } : p
          );
        },
      });

      const muxedMotion = await muxVideoWithAudioToMp4({
        videoBlob: rendered.blob,
        prompt: trimmedPrompt,
        voiceoverScript: cleanSpeechScript,
        voiceLanguageId: activeVoice.id,
        voiceLanguageCode: activeVoice.translateHintCode,
        voiceoverEnabled: speechRequested,
        backgroundMusicFile,
        style: stylePreset,
        durationSeconds: duration === '5s' ? 5 : 22,
        keepExistingAudioIfPresent: true,
        existingAudioWavBlob: rendered.audioWavBlob,
        precomputedNarrationText: rendered.narrationText,
        precomputedHasSpokenTrack: rendered.hasSpokenTrack,
        geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
        groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
        openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
        togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
        onProgress: (pct, msg) => {
          setProgress((p) => (p.active ? { ...p, percent: pct, statusMessage: msg } : p));
        },
      });
      URL.revokeObjectURL(rendered.mediaUrl);

      const item: CreationItem = {
        id: crypto.randomUUID(),
        kind: 'video',
        sourceMode: 'lifetime-free',
        prompt: trimmedPrompt,
        style: stylePreset,
        aspectRatio,
        width: rendered.width,
        height: rendered.height,
        duration,
        cameraMotion,
        quality,
        engineLabel: rendered.engineLabel,
        scenes: rendered.scenes,
        mediaUrl: URL.createObjectURL(muxedMotion.blob),
        mimeType: muxedMotion.mimeType,
        createdAt: Date.now(),
        blob: muxedMotion.blob,
        hasAudio: true,
        hasSpokenVoice: Boolean(muxedMotion.hasSpokenTrack),
        voiceoverText: muxedMotion.narrationText || rendered.narrationText,
        voiceoverLang: activeVoice.id,
      };

      await persistNewCreation(item);
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
      }
    } catch (err) {
      reportSafeError(err, 'Client-side video synthesis failed.');
    } finally {
      stopTimer();
      setIsLivePreviewActive(false);
      setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    }
  };

  const runFilmDirector = async (overrideShots?: FilmDialogueShot[]) => {
    if (progress.active) return;
    const shotsToRender = overrideShots ?? filmShots;

    const settingSafety = validateSafePromptAndScript(filmSceneSetting, 'Scene location');
    if (!settingSafety.safe) {
      setErrorMessage(settingSafety.reason || 'Blocked unsafe scene description.');
      return;
    }
    for (const shot of shotsToRender) {
      const shotSafety = validateSafePromptAndScript(shot.dialogue, 'Dialogue line');
      if (!shotSafety.safe) {
        setErrorMessage(shotSafety.reason || 'Blocked unsafe dialogue line.');
        return;
      }
    }
    const rate = tryAcquire('film sequence');
    if (!rate.allowed) {
      setErrorMessage(rate.reason || 'Rate limit active.');
      return;
    }

    const allowed = await ensureAndConsumeGenerationQuota(duration, 'video');
    if (!allowed) return;

    setErrorMessage(null);
    if (voiceReadbackEnabled) {
      const firstSpeakerChar = filmCharacters.find((c) => c.id === shotsToRender[0]?.characterId);
      void speakVoiceConfirmation(firstSpeakerChar?.languageId || voiceLanguageId, 'generationStarted');
    }
    startTimer('Preparing Multi-Character Film Scene & Cast Voices...');

    const activeTogetherKey = (engineVaultKeys.togetherKey || envTogether).trim();
    const activeHfToken = (engineVaultKeys.hfToken || hfToken || envHf).trim();
    const activeReplicateToken = (engineVaultKeys.replicateToken || envReplicate).trim();
    const activeDigenKey = (engineVaultKeys.digenKey || envDigen).trim();

    try {
      const rendered = await renderFilmDirectorSequence({
        sceneSetting: settingSafety.sanitized,
        characters: filmCharacters,
        shots: shotsToRender.map((s) => ({
          ...s,
          dialogue: validateSafePromptAndScript(s.dialogue, 'Dialogue').sanitized,
        })),
        showSubtitles: filmShowSubtitles,
        transitionStyle: filmTransition,
        ambienceMood: filmAmbience,
        tryCloudLipSync: filmTryCloudLipSync,
        aspectRatio,
        quality,
        togetherKey: activeTogetherKey || undefined,
        hfToken: activeHfToken || undefined,
        replicateToken: activeReplicateToken || undefined,
        digenKey: activeDigenKey || undefined,
        onFrameCanvas: (sourceCanvas) => {
          setIsLivePreviewActive((prev) => (prev ? prev : true));
          const target = liveCanvasRef.current;
          if (!target) return;
          const maxPreviewSide = 1280;
          const scale = Math.min(
            1,
            maxPreviewSide / Math.max(sourceCanvas.width, sourceCanvas.height)
          );
          const previewW = Math.round(sourceCanvas.width * scale);
          const previewH = Math.round(sourceCanvas.height * scale);
          if (target.width !== previewW || target.height !== previewH) {
            target.width = previewW;
            target.height = previewH;
          }
          const tctx = target.getContext('2d');
          if (tctx) {
            tctx.drawImage(sourceCanvas, 0, 0, previewW, previewH);
          }
        },
        onProgress: (percent, statusMessage) => {
          setProgress((p) => (p.active ? { ...p, percent, statusMessage } : p));
        },
      });

      const firstLine =
        shotsToRender.find((s) => s.dialogue.trim())?.dialogue.trim() ||
        'Multi-Character Film Scene';
      const firstSpeakerChar = filmCharacters.find((c) => c.id === shotsToRender[0]?.characterId);
      const firstSpeakerVoice = getVoiceLanguageById(
        firstSpeakerChar?.languageId || voiceLanguageId
      );
      const muxedFilm = await muxVideoWithAudioToMp4({
        videoBlob: rendered.blob,
        prompt: firstLine,
        voiceoverScript: firstLine,
        voiceLanguageId: firstSpeakerVoice.id,
        voiceLanguageCode: firstSpeakerVoice.translateHintCode,
        voiceoverEnabled: true,
        keepExistingAudioIfPresent: true,
        geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
        groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
        openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
        togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
        onProgress: (pct, msg) => {
          setProgress((p) => (p.active ? { ...p, percent: pct, statusMessage: msg } : p));
        },
      });
      URL.revokeObjectURL(rendered.mediaUrl);

      const item: CreationItem = {
        id: crypto.randomUUID(),
        kind: 'video',
        sourceMode: 'film-director',
        prompt: `${settingSafety.sanitized ? `${settingSafety.sanitized} — ` : ''}${firstLine}`,
        style: stylePreset,
        aspectRatio,
        width: rendered.width,
        height: rendered.height,
        duration,
        quality,
        engineLabel: filmTryCloudLipSync
          ? 'Film Director · Multi-Cast Lip-Sync (Cloud + Canvas)'
          : 'Film Director · Multi-Cast Lip-Sync Studio',
        scenes: rendered.scenes,
        mediaUrl: URL.createObjectURL(muxedFilm.blob),
        mimeType: muxedFilm.mimeType,
        createdAt: Date.now(),
        blob: muxedFilm.blob,
        hasAudio: true,
        hasSpokenVoice: true,
        voiceoverText: muxedFilm.narrationText || firstLine,
        voiceoverLang: firstSpeakerVoice.id,
      };

      await persistNewCreation(item);
      if (voiceReadbackEnabled) {
        const firstSpeakerChar = filmCharacters.find((c) => c.id === shotsToRender[0]?.characterId);
        void speakVoiceConfirmation(firstSpeakerChar?.languageId || voiceLanguageId, 'generationSuccess');
      }
    } catch (err) {
      reportSafeError(err, 'Film dialogue rendering failed.');
    } finally {
      stopTimer();
      setIsLivePreviewActive(false);
      setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    }
  };

  const handleGenerate = async (overridePrompt?: string) => {
    if (activeTab === 'creations' || progress.active) return;
    if (activeTab === 'lifetime-free') {
      await runLifetimeFreeGeneration(overridePrompt);
      return;
    }
    if (activeTab === 'film-director') {
      await runFilmDirector();
      return;
    }
    const rawPrompt = (overridePrompt ?? prompt).trim();

    if (rawPrompt) {
      const safety = validateSafePromptAndScript(rawPrompt, 'Prompt');
      if (!safety.safe) {
        setErrorMessage(safety.reason || 'Blocked unsafe input.');
        return;
      }
    }
    if (voiceoverScript.trim()) {
      const voiceSafety = validateSafePromptAndScript(voiceoverScript, 'Voiceover Dialogue');
      if (!voiceSafety.safe) {
        setErrorMessage(voiceSafety.reason || 'Blocked unsafe voiceover dialogue.');
        return;
      }
    }

    if (videoSourceMode === 'custom-backend' && activeTab !== 'text-to-image' && activeTab !== 'lip-sync') {
      const urlCheck = validateExternalEndpointUrl(customBackendUrl);
      if (!urlCheck.valid) {
        setErrorMessage(urlCheck.reason || 'Invalid custom backend URL.');
        return;
      }
    }

    const trimmedPrompt = validateSafePromptAndScript(rawPrompt, 'Prompt').sanitized.trim();
    if (activeTab === 'lip-sync' && !uploadedImageUrl) return;
    if (activeTab !== 'lip-sync' && !trimmedPrompt) return;

    const rate = tryAcquire('generation');
    if (!rate.allowed) {
      setErrorMessage(rate.reason || 'Rate limit active.');
      return;
    }

    const allowed = await ensureAndConsumeGenerationQuota(
      duration,
      activeTab === 'text-to-image' ? 'image' : 'video'
    );
    if (!allowed) return;

    if (activeTab === 'lip-sync') {
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationStarted');
      }
      await runLipSyncVideo(trimmedPrompt);
      return;
    }

    setErrorMessage(null);
    if (voiceReadbackEnabled) {
      void speakVoiceConfirmation(voiceLanguageId, 'generationStarted');
    }

    // Direct frontend Multi-Provider Free AI Image Waterfall (blocks rate-limit/refusal banners)
    if (activeTab === 'text-to-image') {
      startTimer('Preparing AI prompt...');
      try {
        const { englishPrompt } = await translatePromptToEnglish(trimmedPrompt, voiceLanguageId, {
          geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
          groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
          openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
        });
        const activeTogetherKey = (engineVaultKeys.togetherKey || envTogether).trim();
        const { resolvedPrompt, seed: lockedSeed } = applyCharacterConsistencyLock(
          englishPrompt || trimmedPrompt,
          characterFaceLock
        );
        const result = await fetchFreeAiImageWithWaterfall({
          prompt: resolvedPrompt,
          aspectRatio,
          style: stylePreset,
          videoType,
          seed: characterFaceLock.enabled ? lockedSeed : undefined,
          togetherKey: activeTogetherKey || undefined,
          onStatus: (msg) => {
            setProgress((p) =>
              p.active ? { ...p, percent: Math.max(p.percent, 48), statusMessage: msg } : p
            );
          },
          onProgress: (percent, msg) => {
            setProgress((p) => (p.active ? { ...p, percent, statusMessage: msg } : p));
          },
        });

        setProgress((p) =>
          p.active ? { ...p, percent: 94, statusMessage: 'Saving Full HD image to My Creations...' } : p
        );

        const item: CreationItem = {
          id: crypto.randomUUID(),
          kind: 'image',
          sourceMode: 'text-to-image',
          prompt: trimmedPrompt,
          style: stylePreset,
          aspectRatio,
          width: result.width,
          height: result.height,
          engineLabel: result.providerLabel,
          mediaUrl: result.objectUrl,
          mimeType: result.blob.type || 'image/jpeg',
          createdAt: Date.now(),
          blob: result.blob,
        };

        await persistNewCreation(item);
        if (voiceReadbackEnabled) {
          void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
        }
      } catch (err) {
        reportSafeError(
          err,
          'Could not generate image from free AI providers. Please try again.'
        );
      } finally {
        stopTimer();
        setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
      }
      return;
    }

    // Real AI Video generation (Text to Video OR Image to Video)
    if (videoSourceMode === 'hf-gpu') {
      await runHfGpuVideo(trimmedPrompt, activeTab);
      return;
    }

    // Custom Backend URL Mode
    startTimer('Sending request to custom video backend...');
    const proxyStageTimer = window.setTimeout(() => {
      setProgress((p) =>
        p.active
          ? {
              ...p,
              percent: 45,
              statusMessage: `Rendering ${duration} ${quality} video on your custom endpoint...`,
            }
          : p
      );
    }, 1400);

    try {
      let imagePayload = uploadedImageUrl;
      if (activeTab === 'image-to-video' && uploadedImageUrl?.startsWith('blob:')) {
        const fetched = await fetch(uploadedImageUrl);
        imagePayload = await blobToDataUrl(await fetched.blob());
      }

      const res = await fetch('/api/generate/video-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backendUrl: customBackendUrl.trim(),
          mode: activeTab,
          prompt: trimmedPrompt,
          style: stylePreset,
          videoType,
          duration:
            isAdminVip || isProCurrentlyActive(subscriptionRef.current) ? duration : '5s',
          aspectRatio,
          cameraMotion,
          quality,
          imageDataUrl: activeTab === 'image-to-video' ? imagePayload : undefined,
          clientId: subscriptionRef.current.clientId,
          deviceFingerprint: subscriptionRef.current.deviceFingerprint,
          proToken:
            subscriptionRef.current.proActivationToken || readStoredProToken() || undefined,
        }),
      });

      clearTimeout(proxyStageTimer);
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Video proxy endpoint returned an unexpected response.');
      }
      const data = (await res.json()) as {
        videoDataUrl?: string;
        videoUrl?: string;
        mimeType?: string;
        error?: string;
      };

      if (!res.ok || (!data.videoDataUrl && !data.videoUrl)) {
        throw new Error(data.error || 'Custom video backend returned an error.');
      }

      setProgress((p) => ({
        ...p,
        percent: 94,
        statusMessage: 'Preparing video playback...',
      }));

      const activeVoice = getVoiceLanguageById(voiceLanguageId);
      let blob: Blob | undefined;
      let mediaUrl = data.videoUrl ?? '';
      let finalMime = data.mimeType ?? 'video/mp4';
      let hasSpokenVoice = false;
      let voiceoverText = trimmedPrompt;

      if (data.videoDataUrl) {
        blob = dataUrlToBlob(data.videoDataUrl);
      } else if (mediaUrl) {
        try {
          const remoteRes = await fetch(mediaUrl);
          if (remoteRes.ok) blob = await remoteRes.blob();
        } catch {
          // Remote CORS video URL retained as fallback
        }
      }

      if (blob) {
        const cleanSpeechScript = voiceoverScript.trim() || undefined;
        const speechRequested = hasExplicitSpeechIntent(
          trimmedPrompt,
          cleanSpeechScript,
          voiceoverEnabled
        );
        const muxedCustom = await muxVideoWithAudioToMp4({
          videoBlob: blob,
          prompt: trimmedPrompt,
          voiceoverScript: cleanSpeechScript,
          voiceLanguageId: activeVoice.id,
          voiceLanguageCode: activeVoice.translateHintCode,
          voiceoverEnabled: speechRequested,
          backgroundMusicFile,
          style: stylePreset,
          videoType,
          durationSeconds: duration === '5s' ? 5 : 10,
          keepExistingAudioIfPresent: !speechRequested && !backgroundMusicFile,
          geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
          groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
          openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
          togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
        });
        blob = muxedCustom.blob;
        finalMime = muxedCustom.mimeType;
        hasSpokenVoice = muxedCustom.hasSpokenTrack;
        voiceoverText = muxedCustom.narrationText;
        mediaUrl = URL.createObjectURL(blob);
      }

      const dims =
        aspectRatio === '9:16'
          ? quality === '4k'
            ? { width: 2160, height: 3840 }
            : quality === '1080p'
            ? { width: 1080, height: 1920 }
            : { width: 720, height: 1280 }
          : aspectRatio === '1:1'
          ? quality === '4k'
            ? { width: 2160, height: 2160 }
            : quality === '1080p'
            ? { width: 1080, height: 1080 }
            : { width: 720, height: 720 }
          : quality === '4k'
          ? { width: 3840, height: 2160 }
          : quality === '1080p'
          ? { width: 1920, height: 1080 }
          : { width: 1280, height: 720 };

      const item: CreationItem = {
        id: crypto.randomUUID(),
        kind: 'video',
        sourceMode: activeTab,
        prompt: trimmedPrompt,
        style: stylePreset,
        aspectRatio,
        width: dims.width,
        height: dims.height,
        duration,
        cameraMotion,
        quality,
        engineLabel: 'Custom Backend API',
        mediaUrl,
        mimeType: finalMime,
        createdAt: Date.now(),
        blob,
        hasAudio: Boolean(blob),
        hasSpokenVoice,
        voiceoverText,
        voiceoverLang: activeVoice.id,
      };

      await persistNewCreation(item);
      if (voiceReadbackEnabled) {
        void speakVoiceConfirmation(voiceLanguageId, 'generationSuccess');
      }
    } catch (err) {
      clearTimeout(proxyStageTimer);
      reportSafeError(err, 'Custom video request failed.');
    } finally {
      stopTimer();
      setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    }
  };

  const handleDownload = useCallback(
    async (item: CreationItem) => {
      const safeMime = item.mimeType || '';
      const activeVoice = getVoiceLanguageById(voiceLanguageId);

      try {
        let resolvedBlob: Blob =
          item.blob ??
          (await fetch(item.mediaUrl).then((r) => {
            if (!r.ok) {
              throw new Error('Failed to fetch media for download.');
            }
            return r.blob();
          }));

        let ext: string;
        if (item.kind === 'image') {
          ext = safeMime.includes('png') ? 'png' : 'jpg';
        } else {
          // Guarantee downloaded video is MP4 with muxed AI voiceover / audio stream
          const needsAudioMux = !safeMime.includes('mp4') || item.hasAudio !== true;
          if (needsAudioMux) {
            const muxed = await muxVideoWithAudioToMp4({
              videoBlob: resolvedBlob,
              prompt: item.prompt,
              voiceoverScript: item.voiceoverText,
              voiceLanguageId: item.voiceoverLang || activeVoice.id,
              voiceLanguageCode:
                item.voiceoverLang?.split('-')[0] || activeVoice.translateHintCode,
              voiceoverEnabled: true,
              style: item.style,
              durationSeconds: item.duration === '5s' ? 5 : 10,
              keepExistingAudioIfPresent: item.hasAudio === true,
              geminiKey: (engineVaultKeys.geminiKey || envGemini).trim() || undefined,
              groqKey: (engineVaultKeys.groqKey || envGroq).trim() || undefined,
              openRouterKey: (engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined,
              togetherKey: (engineVaultKeys.togetherKey || envTogether).trim() || undefined,
            });
            resolvedBlob = muxed.blob;
          }
          ext = (resolvedBlob.type || safeMime).includes('webm') ? 'webm' : 'mp4';
        }

        const filename = `jatt-cinegen-ai-${item.kind}-${item.width}x${item.height}.${ext}`;
        const objectUrl = URL.createObjectURL(resolvedBlob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2500);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not download asset.'
        );
      }
    },
    [voiceLanguageId]
  );

  const handleDeleteCreation = useCallback(
    async (id: string) => {
      await deleteCreation(id);
      setCreations((prev) => {
        const target = prev.find((c) => c.id === id);
        if (target?.mediaUrl.startsWith('blob:')) {
          URL.revokeObjectURL(target.mediaUrl);
        }
        const remaining = prev.filter((c) => c.id !== id);
        if (activeCreationId === id) {
          setActiveCreationId(remaining[0]?.id ?? null);
        }
        return remaining;
      });
    },
    [activeCreationId]
  );

  const handleInspectCreation = useCallback((item: CreationItem) => {
    setActiveCreationId(item.id);
    setPrompt(item.prompt ?? '');
    setAspectRatio(item.aspectRatio ?? '16:9');
    setStylePreset(item.style ?? 'cinematic');
    if (item.duration) {
      const proUnlocked = isAdminVip || isProCurrentlyActive(subscriptionRef.current);
      setDuration(
        proUnlocked && item.duration !== '5s' ? '10m' : '5s'
      );
    }
    if (item.cameraMotion) setCameraMotion(item.cameraMotion);
    if (item.quality) setQuality(item.quality);
    const validTab: StudioTab =
      item.sourceMode === 'text-to-image' ||
      item.sourceMode === 'image-to-video' ||
      item.sourceMode === 'lip-sync' ||
      item.sourceMode === 'film-director' ||
      item.sourceMode === 'text-to-video' ||
      item.sourceMode === 'lifetime-free'
        ? item.sourceMode
        : 'text-to-video';
    if (validTab === 'lifetime-free') {
      setLifetimeSubTab(item.kind === 'image' ? 'generate-image' : 'generate-video');
    }
    setActiveTab(validTab);
  }, [isAdminVip]);

  const handleAnimateImage = useCallback(
    async (item: CreationItem) => {
      let sourceUrl = item.mediaUrl;
      if (item.blob) {
        sourceUrl = await blobToDataUrl(item.blob);
      }
      setUploadedImageUrl(sourceUrl);
      setActiveTab('image-to-video');
      setAspectRatio(item.aspectRatio);
      if (!prompt.trim()) {
        setPrompt('Subtle cinematic camera push-in with gentle atmospheric lighting drift');
      }
    },
    [prompt]
  );

  const handleResetWorkspace = useCallback(() => {
    setPrompt('');
    setVoiceoverScript('');
    setPreviousPrompt(null);
    stopTimer();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsLivePreviewActive(false);
    setProgress({ active: false, percent: 0, statusMessage: '', elapsedSeconds: 0 });
    setActiveCreationId(null);
    setErrorMessage(null);
    if (activeTab === 'creations') {
      setActiveTab('text-to-video');
    }
    if (activeTab === 'image-to-video' || activeTab === 'lip-sync') {
      setUploadedImageUrl(null);
      setLipSyncAudioFile(null);
    }
  }, [activeTab, stopTimer]);

  return (
    <div
      dir={langMeta.rtl ? 'rtl' : 'ltr'}
      className="min-h-screen bg-[#07090E] text-slate-100 flex flex-col"
    >
      <TopNav
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setErrorMessage(null);
          setActiveTab(tab);
        }}
        creationsCount={creations.length}
        onResetWorkspace={handleResetWorkspace}
        onTriggerAdminVault={triggerAdminVault}
        onOpenProModal={() => {
          setPaymentModalReason(
            subscription.planStatus === 'expired' ? 'expired' : 'buy'
          );
          setIsPaymentModalOpen(true);
        }}
        onOpenAdminApprovals={() => {
          if (isAdminUnlocked) {
            setAdminPanelTab('payments');
            setIsAdminApprovalOpen(true);
          } else {
            triggerAdminVault();
          }
        }}
        isAdminUnlocked={isAdminUnlocked}
        isAdminVip={isAdminVip}
        subscription={subscription}
        strings={strings}
        developerAvatarUrl={developerProfile.avatarDataUrl}
      />

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
        {activeTab === 'creations' ? (
          <motion.div
            key="creations"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
          >
            <CreationsGallery
              creations={creations}
              onInspect={handleInspectCreation}
              onDownload={handleDownload}
              onShare={(item) => setShareItem(item)}
              onDelete={handleDeleteCreation}
              onStartCreating={() => setActiveTab('text-to-video')}
              strings={strings}
            />
          </motion.div>
        ) : (
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
            className="space-y-8"
          >
            {/* Primary 2-Column Generation Studio */}
            <div className="flex flex-col gap-6 lg:flex-row lg:items-stretch">
              <div className="w-full lg:w-[460px] xl:w-[490px] shrink-0">
                {activeTab === 'lifetime-free' ? (
                  <JattLifetimeStudio
                    subTab={lifetimeSubTab}
                    onSubTabChange={setLifetimeSubTab}
                    prompt={prompt}
                    onPromptChange={setPrompt}
                    captionText={lifetimeCaption}
                    onCaptionTextChange={setLifetimeCaption}
                    aspectRatio={aspectRatio}
                    onAspectRatioChange={setAspectRatio}
                    stylePreset={stylePreset}
                    onStylePresetChange={setStylePreset}
                    duration={duration}
                    onDurationChange={setDuration}
                    quality={quality}
                    onQualityChange={setQuality}
                    cameraMotion={cameraMotion}
                    onCameraMotionChange={setCameraMotion}
                    particleStyle={lifetimeParticleStyle}
                    onParticleStyleChange={setLifetimeParticleStyle}
                    captionStyle={lifetimeCaptionStyle}
                    onCaptionStyleChange={setLifetimeCaptionStyle}
                    soundtrackMood={lifetimeSoundtrackMood}
                    onSoundtrackMoodChange={setLifetimeSoundtrackMood}
                    keyframeSource={lifetimeKeyframeSource}
                    onKeyframeSourceChange={setLifetimeKeyframeSource}
                    offlineImageMode={lifetimeOfflineImageMode}
                    onOfflineImageModeChange={setLifetimeOfflineImageMode}
                    cooldownSeconds={cooldownSeconds}
                    isProActive={isAdminVip || isProCurrentlyActive(subscription)}
                    onProDurationBlocked={openProDurationModal}
                    isGenerating={progress.active}
                    onGenerate={() => runLifetimeFreeGeneration()}
                  />
                ) : activeTab === 'film-director' ? (
                  <FilmDirectorPanel
                    sceneSetting={filmSceneSetting}
                    onChangeSceneSetting={setFilmSceneSetting}
                    characters={filmCharacters}
                    onChangeCharacters={setFilmCharacters}
                    shots={filmShots}
                    onChangeShots={setFilmShots}
                    showSubtitles={filmShowSubtitles}
                    onChangeShowSubtitles={setFilmShowSubtitles}
                    transitionStyle={filmTransition}
                    onChangeTransitionStyle={setFilmTransition}
                    ambienceMood={filmAmbience}
                    onChangeAmbienceMood={setFilmAmbience}
                    tryCloudLipSync={filmTryCloudLipSync}
                    onChangeTryCloudLipSync={setFilmTryCloudLipSync}
                    aspectRatio={aspectRatio}
                    onChangeAspectRatio={setAspectRatio}
                    quality={quality}
                    onChangeQuality={setQuality}
                    isGenerating={progress.active}
                    progressPercent={progress.percent}
                    togetherKey={(engineVaultKeys.togetherKey || envTogether).trim() || undefined}
                    geminiKey={(engineVaultKeys.geminiKey || envGemini).trim() || undefined}
                    groqKey={(engineVaultKeys.groqKey || envGroq).trim() || undefined}
                    openRouterKey={(engineVaultKeys.openRouterKey || envOpenRouter).trim() || undefined}
                    voiceLanguageId={voiceLanguageId}
                    voiceAutoGenerate={voiceAutoGenerate}
                    onVoiceAutoGenerateChange={setVoiceAutoGenerate}
                    voiceReadbackEnabled={voiceReadbackEnabled}
                    onVoiceReadbackChange={setVoiceReadbackEnabled}
                    cooldownSeconds={cooldownSeconds}
                    onSecurityAlert={(msg) => setErrorMessage(redactSecrets(msg))}
                    onRenderFilm={runFilmDirector}
                  />
                ) : (
                  <PromptPanel
                    mode={activeTab}
                    language={language}
                    onLanguageChange={setLanguage}
                    voiceLanguageId={voiceLanguageId}
                    onVoiceLanguageChange={setVoiceLanguageId}
                    strings={strings}
                    prompt={prompt}
                    onPromptChange={setPrompt}
                    previousPrompt={previousPrompt}
                    onUndoEnhance={() => {
                      if (previousPrompt !== null) {
                        setPrompt(previousPrompt);
                        setPreviousPrompt(null);
                      }
                    }}
                    onEnhancePrompt={handleEnhancePrompt}
                    isEnhancing={isEnhancing}
                    aspectRatio={aspectRatio}
                    onAspectRatioChange={setAspectRatio}
                    stylePreset={stylePreset}
                    onStylePresetChange={setStylePreset}
                    videoType={videoType}
                    onVideoTypeChange={(nextType) => {
                      setVideoType(nextType);
                      if (
                        nextType === 'realistic-asli' &&
                        (stylePreset === 'anime' || stylePreset === '3d-render')
                      ) {
                        setStylePreset('cinematic');
                      }
                    }}
                    duration={duration}
                    onDurationChange={setDuration}
                    cameraMotion={cameraMotion}
                    onCameraMotionChange={setCameraMotion}
                    quality={quality}
                    onQualityChange={setQuality}
                    voiceoverEnabled={voiceoverEnabled}
                    onVoiceoverChange={setVoiceoverEnabled}
                    voiceoverScript={voiceoverScript}
                    onVoiceoverScriptChange={setVoiceoverScript}
                    backgroundMusicFile={backgroundMusicFile}
                    onBackgroundMusicChange={setBackgroundMusicFile}
                    videoSourceMode={videoSourceMode}
                    onVideoSourceModeChange={setVideoSourceMode}
                    hfToken={engineVaultKeys.hfToken || hfToken || envHf}
                    onHfTokenChange={(nextToken) => {
                      setHfToken(nextToken);
                      setEngineVaultKeys((prev) => ({ ...prev, hfToken: nextToken }));
                    }}
                    digenKey={engineVaultKeys.digenKey || envDigen}
                    onDigenKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, digenKey: nextKey }));
                    }}
                    agnesApiKey={engineVaultKeys.agnesKey || envAgnes}
                    onAgnesApiKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, agnesKey: nextKey }));
                    }}
                    falKey={engineVaultKeys.falKey || envFal}
                    onFalKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, falKey: nextKey }));
                    }}
                    replicateToken={engineVaultKeys.replicateToken || envReplicate}
                    onReplicateTokenChange={(nextToken) => {
                      setEngineVaultKeys((prev) => ({ ...prev, replicateToken: nextToken }));
                    }}
                    togetherKey={engineVaultKeys.togetherKey || envTogether}
                    onTogetherKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, togetherKey: nextKey }));
                    }}
                    groqKey={engineVaultKeys.groqKey || envGroq}
                    onGroqKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, groqKey: nextKey }));
                    }}
                    openRouterKey={engineVaultKeys.openRouterKey || envOpenRouter}
                    onOpenRouterKeyChange={(nextKey) => {
                      setEngineVaultKeys((prev) => ({ ...prev, openRouterKey: nextKey }));
                    }}
                    hasGpuKeys={Boolean(
                      (engineVaultKeys.hfToken || hfToken || envHf).trim() ||
                        (engineVaultKeys.siliconFlowKey || envSf).trim() ||
                        (engineVaultKeys.digenKey || envDigen).trim() ||
                        (engineVaultKeys.agnesKey || envAgnes).trim() ||
                        (engineVaultKeys.falKey || envFal).trim() ||
                        (engineVaultKeys.replicateToken || envReplicate).trim() ||
                        (engineVaultKeys.geminiKey || envGemini).trim()
                    )}
                    isAdminUnlocked={isAdminUnlocked}
                    onOpenEngineVault={triggerAdminVault}
                    customBackendUrl={customBackendUrl}
                    onCustomBackendUrlChange={setCustomBackendUrl}
                    uploadedImageUrl={uploadedImageUrl}
                    onUploadedImageChange={setUploadedImageUrl}
                    lipSyncAudioMode={lipSyncAudioMode}
                    onLipSyncAudioModeChange={setLipSyncAudioMode}
                    lipSyncAudioFile={lipSyncAudioFile}
                    onLipSyncAudioFileChange={setLipSyncAudioFile}
                    recentImages={recentImages}
                    characterFaceLock={characterFaceLock}
                    onCharacterFaceLockChange={setCharacterFaceLock}
                    voiceAutoGenerate={voiceAutoGenerate}
                    onVoiceAutoGenerateChange={setVoiceAutoGenerate}
                    voiceReadbackEnabled={voiceReadbackEnabled}
                    onVoiceReadbackChange={setVoiceReadbackEnabled}
                    cooldownSeconds={cooldownSeconds}
                    isProActive={isAdminVip || isProCurrentlyActive(subscription)}
                    proStatusLabel={
                      isAdminVip
                        ? '👑 Admin Unlimited'
                        : getProRemainingStats(subscription).label
                    }
                    freeQuotaRemaining={subscription.credits}
                    freeQuotaTotal={subscription.dailyFreeTotal}
                    onProDurationBlocked={openProDurationModal}
                    onSecurityAlert={(msg) => setErrorMessage(redactSecrets(msg))}
                    isGenerating={progress.active}
                    onGenerate={handleGenerate}
                  />
                )}
              </div>

              <PreviewStage
                mode={activeTab}
                lifetimeSubTab={lifetimeSubTab}
                aspectRatio={aspectRatio}
                progress={progress}
                activeCreation={activeCreation}
                pendingImageUrl={null}
                pendingImageAlt=""
                onPendingImageLoad={() => {}}
                onPendingImageError={() => {}}
                liveCanvasRef={liveCanvasRef}
                isLivePreviewActive={isLivePreviewActive}
                errorMessage={errorMessage}
                onDismissError={() => setErrorMessage(null)}
                onDownload={handleDownload}
                onShare={(item) => setShareItem(item)}
                onAnimateImage={handleAnimateImage}
                strings={strings}
              />
            </div>

            {/* Compact Recent Creations Strip (capped at 6 for 3GB RAM efficiency) */}
            {creations.length > 0 && (
              <section
                aria-label="Recent creations"
                className="space-y-4 border-t border-white/[0.08] pt-6"
              >
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-semibold text-white">
                    {strings.navMyCreations}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('creations')}
                    className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 transition-colors"
                  >
                    View all ({creations.length})
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
                  {creations.slice(0, 6).map((item) => {
                    const isSelected = item.id === activeCreationId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleInspectCreation(item)}
                        className={`group overflow-hidden rounded-xl border text-left transition-colors ${
                          isSelected
                            ? 'border-cyan-400 bg-[#0D1118]'
                            : 'border-white/[0.08] bg-[#0D1118] hover:border-white/25'
                        }`}
                      >
                        <div className="aspect-video w-full overflow-hidden bg-black">
                          {item.kind === 'image' ? (
                            <img
                              src={item.mediaUrl}
                              alt={item.prompt}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <video
                              src={item.mediaUrl}
                              muted
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover"
                            />
                          )}
                        </div>
                        <div className="p-2.5">
                          <div className="truncate text-xs font-medium text-slate-200">
                            {item.prompt}
                          </div>
                          <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                            {item.kind === 'image' ? 'Image' : `Video · ${item.duration}`}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </motion.div>
        )}
      </main>

      <ShareModal
        item={shareItem}
        onClose={() => setShareItem(null)}
        onDownload={handleDownload}
      />

      <AdminVaultPromptModal
        isOpen={isAdminVaultPromptOpen}
        onUnlockSuccess={(issuedToken, unlockedSub) => {
          writeAdminUnlockedFlag(true);
          setIsAdminVip(true);
          setIsAdminVaultPromptOpen(false);
          setIsAdminUnlocked(true);
          if (issuedToken) {
            writeStoredAdminToken(issuedToken);
            setAdminToken(issuedToken);
          }
          if (unlockedSub) {
            const merged = mergeServerSubscriptionState(subscriptionRef.current, {
              ...unlockedSub,
              isAdminVip: true,
            });
            subscriptionRef.current = merged;
            setSubscription(merged);
            saveLocalSubscription(merged);
          } else {
            const upgraded: UserSubscriptionState = {
              ...subscriptionRef.current,
              isAdminVip: true,
              planStatus: 'pro',
              credits: PRO_UNLIMITED_CREDITS,
            };
            subscriptionRef.current = upgraded;
            setSubscription(upgraded);
            saveLocalSubscription(upgraded);
          }
          setAdminPanelTab('payments');
          setIsAdminApprovalOpen(true);
        }}
        onClose={() => setIsAdminVaultPromptOpen(false)}
      />

      <EngineVaultModal
        key={`${isEngineVaultOpen && isAdminUnlocked}-${engineVaultKeys.geminiKey}-${engineVaultKeys.hfToken}-${engineVaultKeys.siliconFlowKey}-${engineVaultKeys.pollinationsKey ?? ''}-${engineVaultKeys.digenKey ?? ''}-${engineVaultKeys.agnesKey ?? ''}-${engineVaultKeys.falKey ?? ''}-${engineVaultKeys.replicateToken ?? ''}-${engineVaultKeys.togetherKey ?? ''}-${engineVaultKeys.groqKey ?? ''}-${engineVaultKeys.openRouterKey ?? ''}-${customBackendUrl}`}
        isOpen={isEngineVaultOpen && isAdminUnlocked}
        keys={{
          ...engineVaultKeys,
          hfToken: engineVaultKeys.hfToken || hfToken,
          digenKey: engineVaultKeys.digenKey || envDigen,
          agnesKey: engineVaultKeys.agnesKey || envAgnes,
          falKey: engineVaultKeys.falKey || envFal,
          replicateToken: engineVaultKeys.replicateToken || envReplicate,
          togetherKey: engineVaultKeys.togetherKey || envTogether,
          groqKey: engineVaultKeys.groqKey || envGroq,
          openRouterKey: engineVaultKeys.openRouterKey || envOpenRouter,
        }}
        customBackendUrl={customBackendUrl}
        onSave={(nextKeys, nextBackendUrl) => {
          setEngineVaultKeys(nextKeys);
          setHfToken(nextKeys.hfToken);
          setCustomBackendUrl(nextBackendUrl);
        }}
        onOpenPaymentApprovals={() => {
          setIsEngineVaultOpen(false);
          setAdminPanelTab('payments');
          setIsAdminApprovalOpen(true);
        }}
        onLockAndHide={lockAndHideAdminVault}
        onClose={lockAndHideAdminVault}
      />

      <AdminPaymentApprovalModal
        isOpen={isAdminApprovalOpen && isAdminUnlocked}
        initialTab={adminPanelTab}
        adminToken={adminToken}
        engineKeys={{
          ...engineVaultKeys,
          hfToken: engineVaultKeys.hfToken || hfToken,
          digenKey: engineVaultKeys.digenKey || envDigen,
          agnesKey: engineVaultKeys.agnesKey || envAgnes,
          falKey: engineVaultKeys.falKey || envFal,
          replicateToken: engineVaultKeys.replicateToken || envReplicate,
          togetherKey: engineVaultKeys.togetherKey || envTogether,
          groqKey: engineVaultKeys.groqKey || envGroq,
          openRouterKey: engineVaultKeys.openRouterKey || envOpenRouter,
        }}
        customBackendUrl={customBackendUrl}
        onSaveGlobalKeys={(nextKeys, nextBackendUrl) => {
          setEngineVaultKeys(nextKeys);
          setHfToken(nextKeys.hfToken);
          setCustomBackendUrl(nextBackendUrl);
        }}
        onLockAndHide={lockAndHideAdminVault}
        onClose={() => setIsAdminApprovalOpen(false)}
        onLocalClientActivated={() => {
          void syncSubscriptionFromServer();
        }}
      />

      <ProPaymentModal
        isOpen={isPaymentModalOpen}
        reason={paymentModalReason}
        subscription={subscription}
        latestPayment={latestPayment}
        onClose={() => setIsPaymentModalOpen(false)}
        onPaymentSubmitted={(payment) => {
          setLatestPayment(payment);
          setSubscription((prev) => ({
            ...prev,
            pendingRequestId: payment.id,
          }));
        }}
        onProActivated={(startDate, expiryDate, proActivationToken) => {
          const activated = buildActivatedProState(
            subscriptionRef.current,
            startDate,
            expiryDate,
            proActivationToken
          );
          subscriptionRef.current = activated;
          setSubscription(activated);
          saveLocalSubscription(activated);
        }}
        onOpenAdminLogin={() => setIsAdminVaultPromptOpen(true)}
        onAdminUnlocked={(issuedToken, unlockedSub) => {
          writeAdminUnlockedFlag(true);
          setIsAdminVip(true);
          setIsAdminUnlocked(true);
          if (issuedToken) {
            writeStoredAdminToken(issuedToken);
            setAdminToken(issuedToken);
          }
          if (unlockedSub) {
            const merged = mergeServerSubscriptionState(subscriptionRef.current, {
              ...unlockedSub,
              isAdminVip: true,
            });
            subscriptionRef.current = merged;
            setSubscription(merged);
            saveLocalSubscription(merged);
          } else {
            const upgraded: UserSubscriptionState = {
              ...subscriptionRef.current,
              isAdminVip: true,
              planStatus: 'pro',
              credits: PRO_UNLIMITED_CREDITS,
            };
            subscriptionRef.current = upgraded;
            setSubscription(upgraded);
            saveLocalSubscription(upgraded);
          }
          setAdminPanelTab('payments');
          setIsAdminApprovalOpen(true);
        }}
        onRefreshStatus={syncSubscriptionFromServer}
      />

      <MonetagAdManager
        isAdFree={isAdminUnlocked || isAdminVip || isProCurrentlyActive(subscription)}
      />

      <DeveloperFooter
        profile={developerProfile}
        onUpdateProfile={setDeveloperProfile}
        footerCreditLabel={strings.footerCredit}
      />
    </div>
  );
}

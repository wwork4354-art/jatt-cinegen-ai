import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  isNonEnglishVoiceSelection,
  resolveVoiceDialectProfile,
} from '../../shared/dialogueExtractor';
import type { CreationItem } from '../types/studio';
import {
  adaptDialogueClientSide,
  findStrictSouthAsianSpeechVoice,
  needsDialectScriptAdaptation,
  resolveClientAiKeys,
  synthesizeGeminiClientTtsAudio,
} from '../lib/clientDialogueAudio';
import {
  detectVideoHasAudioTrack,
  extractCleanNarrationText,
  inferSoundMood,
} from '../lib/videoAudioEngine';

interface SyncedVideoPlayerProps {
  creation: CreationItem;
}

export function SyncedVideoPlayer({ creation }: SyncedVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [detectedNoAudioTrack, setDetectedNoAudioTrack] = useState(false);

  const voiceProfile = useMemo(
    () => resolveVoiceDialectProfile(creation.voiceoverLang || 'en'),
    [creation.voiceoverLang]
  );

  const [resolvedDialogueText, setResolvedDialogueText] = useState<string>(() => {
    const raw =
      creation.voiceoverText?.trim() ||
      extractCleanNarrationText(creation.prompt || '', undefined, creation.voiceoverLang);
    return raw;
  });

  const companionCtxRef = useRef<AudioContext | null>(null);
  const companionGainRef = useRef<GainNode | null>(null);
  const companionOscsRef = useRef<OscillatorNode[]>([]);
  const companionSpeechAudioRef = useRef<HTMLAudioElement | null>(null);
  const cachedTtsDataUrlRef = useRef<string | null>(null);
  const cachedTtsTextRef = useRef<string>('');
  const lastTimeRef = useRef(0);
  const isMutedRef = useRef(false);
  const volumeRef = useRef(1);
  const resolvedDialogueRef = useRef(resolvedDialogueText);

  isMutedRef.current = isMuted;
  volumeRef.current = volume;
  resolvedDialogueRef.current = resolvedDialogueText;

  // Ensure displayed dialogue on screen is never stale/English if a non-English dialect is active
  useEffect(() => {
    let cancelled = false;
    const initial =
      creation.voiceoverText?.trim() ||
      extractCleanNarrationText(creation.prompt || '', undefined, voiceProfile.id);

    setResolvedDialogueText(initial);
    cachedTtsDataUrlRef.current = null;
    cachedTtsTextRef.current = '';

    if (
      isNonEnglishVoiceSelection(voiceProfile.id) &&
      needsDialectScriptAdaptation(initial, voiceProfile)
    ) {
      void adaptDialogueClientSide({
        rawPrompt: creation.prompt || initial,
        explicitDialogue: creation.voiceoverText,
        voiceLanguageId: voiceProfile.id,
      }).then((res) => {
        if (!cancelled && res.adaptedText.trim()) {
          setResolvedDialogueText(res.adaptedText.trim());
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [creation.id, creation.prompt, creation.voiceoverText, voiceProfile]);

  const stopCompanionAudio = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speech cancel error
      }
    }
    if (companionSpeechAudioRef.current) {
      try {
        companionSpeechAudioRef.current.pause();
        companionSpeechAudioRef.current.currentTime = 0;
      } catch {
        // Ignore HTMLAudioElement cleanup error
      }
    }
    for (const osc of companionOscsRef.current) {
      try {
        osc.stop();
      } catch {
        // Ignore already stopped
      }
    }
    companionOscsRef.current = [];
    if (companionCtxRef.current) {
      companionCtxRef.current.close().catch(() => {});
      companionCtxRef.current = null;
    }
    companionGainRef.current = null;
  }, []);

  const startCompanionAmbientSynth = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (companionCtxRef.current) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const gain = ctx.createGain();
      gain.gain.value = isMutedRef.current ? 0 : volumeRef.current * 0.16;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 820;

      filter.connect(gain);
      gain.connect(ctx.destination);

      const mood = inferSoundMood(creation.prompt, creation.style, creation.sourceMode);
      const chord =
        mood === 'rhyme' || mood === 'cartoon'
          ? [261.63, 329.63, 392.0]
          : mood === 'upbeat'
          ? [110.0, 164.81, 220.0]
          : [130.81, 196.0, 246.94];

      const oscs: OscillatorNode[] = [];
      chord.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.value = freq;
        const vg = ctx.createGain();
        vg.gain.value = idx === 0 ? 0.35 : 0.16;
        osc.connect(vg);
        vg.connect(filter);
        osc.start();
        oscs.push(osc);
      });

      companionCtxRef.current = ctx;
      companionGainRef.current = gain;
      companionOscsRef.current = oscs;
    } catch {
      // Ignore Web Audio autoplay restriction
    }
  }, [creation.prompt, creation.style, creation.sourceMode]);

  const playTtsUrlInSync = useCallback(async (audioDataUrl: string) => {
    if (isMutedRef.current) return;
    try {
      if (companionSpeechAudioRef.current) {
        companionSpeechAudioRef.current.pause();
      }
      const audio = new Audio(audioDataUrl);
      audio.volume = Math.max(0, Math.min(1, volumeRef.current));
      audio.muted = isMutedRef.current;
      companionSpeechAudioRef.current = audio;
      await audio.play().catch(() => {});
    } catch {
      // Ignore HTMLAudio playback issue
    }
  }, []);

  const speakFallbackNarration = useCallback(async () => {
    if (isMutedRef.current || typeof window === 'undefined') return;

    let spokenText =
      resolvedDialogueRef.current?.trim() ||
      creation.voiceoverText?.trim() ||
      extractCleanNarrationText(creation.prompt || '', undefined, voiceProfile.id);

    if (
      isNonEnglishVoiceSelection(voiceProfile.id) &&
      needsDialectScriptAdaptation(spokenText, voiceProfile)
    ) {
      const adapted = await adaptDialogueClientSide({
        rawPrompt: creation.prompt || spokenText,
        explicitDialogue: creation.voiceoverText,
        voiceLanguageId: voiceProfile.id,
      });
      spokenText = adapted.adaptedText.trim();
      if (spokenText) {
        resolvedDialogueRef.current = spokenText;
        setResolvedDialogueText(spokenText);
      }
    }

    if (!spokenText || isMutedRef.current) return;

    // 1. Strictly prefer authentic native South Asian speech (ur-PK / pa-IN / hi-IN) via cached/API/Gemini TTS
    if (cachedTtsDataUrlRef.current && cachedTtsTextRef.current === spokenText) {
      await playTtsUrlInSync(cachedTtsDataUrlRef.current);
      return;
    }

    // 2. If browser has an authentic non-English South Asian voice (ur-PK / pa-IN / hi-IN), use it ONLY when verified non-English!
    if ('speechSynthesis' in window) {
      const voices = window.speechSynthesis.getVoices();
      const strictVoice = findStrictSouthAsianSpeechVoice(
        voices,
        voiceProfile.id,
        spokenText
      );
      if (strictVoice) {
        try {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(spokenText);
          utter.voice = strictVoice;
          utter.lang = strictVoice.lang;
          utter.volume = Math.max(0, Math.min(1, volumeRef.current));
          utter.rate = 0.96;
          window.speechSynthesis.speak(utter);
          return;
        } catch {
          // Fall through to Gemini / backend TTS
        }
      }
    }

    // 3. NEVER fall back to en-US/en-GB Web Speech! Use /api/tts-audio or client Gemini Audio API
    try {
      const keys = resolveClientAiKeys();
      const hasShahmukhiScript = /[\u0600-\u06FF]/.test(spokenText);
      const resolvedTtsLang =
        (voiceProfile.id === 'pa-PK' ||
          voiceProfile.id === 'pa-FSD' ||
          hasShahmukhiScript) &&
        voiceProfile.gtxTranslateCode === 'pa'
          ? 'ur'
          : voiceProfile.gtxTranslateCode;
      const res = await fetch('/api/tts-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: spokenText.slice(0, 600),
          rawPrompt: spokenText.slice(0, 600),
          explicitDialogue: spokenText.slice(0, 600),
          voiceLanguageId: voiceProfile.id,
          languageCode: resolvedTtsLang,
          adaptToLanguage: true,
          geminiKey: keys.geminiKey || undefined,
          openRouterKey: keys.openRouterKey || undefined,
          groqKey: keys.groqKey || undefined,
          togetherKey: keys.togetherKey || undefined,
        }),
      });
      if (res.ok && !isMutedRef.current) {
        const data = (await res.json()) as {
          audioDataUrl?: string;
          languageUsed?: string;
        };
        const langOk =
          !isNonEnglishVoiceSelection(voiceProfile.id) ||
          (data.languageUsed || '').toLowerCase() !== 'en';
        if (data.audioDataUrl && langOk) {
          cachedTtsDataUrlRef.current = data.audioDataUrl;
          cachedTtsTextRef.current = spokenText;
          await playTtsUrlInSync(data.audioDataUrl);
          return;
        }
      }
    } catch {
      // Fall through to direct client Gemini Audio API
    }

    const geminiUrl = await synthesizeGeminiClientTtsAudio({
      text: spokenText,
      voiceLanguageId: voiceProfile.id,
    });
    if (geminiUrl && !isMutedRef.current) {
      cachedTtsDataUrlRef.current = geminiUrl;
      cachedTtsTextRef.current = spokenText;
      await playTtsUrlInSync(geminiUrl);
    }
  }, [
    creation.prompt,
    creation.voiceoverText,
    playTtsUrlInSync,
    voiceProfile,
  ]);

  const startCompanionForPlayback = useCallback(
    (forceNoEmbeddedAudio = false) => {
      if (isMutedRef.current) return;
      const needsAmbient = forceNoEmbeddedAudio || detectedNoAudioTrack || creation.hasAudio === false;
      const needsSpeech = needsAmbient || creation.hasSpokenVoice === false;

      if (needsAmbient) {
        startCompanionAmbientSynth();
      }
      if (needsSpeech) {
        void speakFallbackNarration();
      }
    },
    [
      creation.hasAudio,
      creation.hasSpokenVoice,
      detectedNoAudioTrack,
      speakFallbackNarration,
      startCompanionAmbientSynth,
    ]
  );

  // Reset & start unmuted whenever creation changes
  useEffect(() => {
    stopCompanionAudio();
    setIsMuted(false);
    isMutedRef.current = false;
    setAutoplayBlocked(false);
    setDetectedNoAudioTrack(false);
    lastTimeRef.current = 0;

    const el = videoRef.current;
    if (!el) return;

    el.muted = false;
    el.volume = volumeRef.current;

    const tryPlayUnmuted = async () => {
      try {
        await el.play();
        setIsPlaying(true);
        setAutoplayBlocked(false);
      } catch {
        // Keep unmuted by default; prompt user to press Play so audio works cleanly
        setIsPlaying(false);
        setAutoplayBlocked(true);
      }
    };

    void tryPlayUnmuted();

    return () => {
      stopCompanionAudio();
    };
  }, [creation.id, stopCompanionAudio]);

  // Sync muted & volume directly onto <video> DOM element and companion audio
  useEffect(() => {
    const el = videoRef.current;
    if (el) {
      el.muted = isMuted;
      el.volume = isMuted ? 0 : volume;
    }
    if (companionSpeechAudioRef.current) {
      companionSpeechAudioRef.current.muted = isMuted;
      companionSpeechAudioRef.current.volume = isMuted ? 0 : volume;
    }
    if (companionGainRef.current && companionCtxRef.current) {
      companionGainRef.current.gain.setTargetAtTime(
        isMuted ? 0 : volume * 0.16,
        companionCtxRef.current.currentTime,
        0.04
      );
    }
    if (isMuted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }, [isMuted, volume]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = !isMutedRef.current;
    setIsMuted(nextMuted);
    isMutedRef.current = nextMuted;

    const el = videoRef.current;
    if (el) {
      el.muted = nextMuted;
      el.volume = nextMuted ? 0 : volumeRef.current;
    }
    if (companionSpeechAudioRef.current) {
      companionSpeechAudioRef.current.muted = nextMuted;
      companionSpeechAudioRef.current.volume = nextMuted ? 0 : volumeRef.current;
    }

    if (nextMuted) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      }
      if (companionSpeechAudioRef.current) {
        try {
          companionSpeechAudioRef.current.pause();
        } catch {
          // Ignore
        }
      }
      if (companionGainRef.current && companionCtxRef.current) {
        companionGainRef.current.gain.setTargetAtTime(
          0,
          companionCtxRef.current.currentTime,
          0.03
        );
      }
    } else if (el && !el.paused) {
      startCompanionForPlayback();
    }
  }, [startCompanionForPlayback]);

  const handleVolumeSlider = useCallback((nextVal: number) => {
    const clamped = Math.max(0, Math.min(1, nextVal));
    setVolume(clamped);
    volumeRef.current = clamped;
    const nextMuted = clamped === 0;
    setIsMuted(nextMuted);
    isMutedRef.current = nextMuted;

    const el = videoRef.current;
    if (el) {
      el.muted = nextMuted;
      el.volume = clamped;
    }
    if (companionSpeechAudioRef.current) {
      companionSpeechAudioRef.current.muted = nextMuted;
      companionSpeechAudioRef.current.volume = clamped;
    }
  }, []);

  const handlePlayPause = useCallback(async () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      el.muted = isMutedRef.current;
      el.volume = isMutedRef.current ? 0 : volumeRef.current;
      try {
        await el.play();
        setAutoplayBlocked(false);
      } catch {
        setAutoplayBlocked(true);
      }
    } else {
      el.pause();
    }
  }, []);

  const handleReplay = useCallback(async () => {
    const el = videoRef.current;
    if (!el) return;
    stopCompanionAudio();
    el.currentTime = 0;
    lastTimeRef.current = 0;
    el.muted = isMutedRef.current;
    el.volume = isMutedRef.current ? 0 : volumeRef.current;
    try {
      await el.play();
      setAutoplayBlocked(false);
      startCompanionForPlayback();
    } catch {
      setAutoplayBlocked(true);
    }
  }, [startCompanionForPlayback, stopCompanionAudio]);

  return (
    <div className="relative flex h-full w-full flex-col bg-black">
      <div className="relative flex-1 min-h-0 flex items-center justify-center bg-black">
        <video
          ref={videoRef}
          key={creation.id}
          src={creation.mediaUrl}
          controls
          autoPlay
          loop
          muted={isMuted}
          playsInline
          onPlay={() => {
            setIsPlaying(true);
            setAutoplayBlocked(false);
            startCompanionForPlayback();
          }}
          onPause={() => {
            setIsPlaying(false);
            stopCompanionAudio();
          }}
          onEnded={() => {
            setIsPlaying(false);
            stopCompanionAudio();
          }}
          onVolumeChange={(e) => {
            const el = e.currentTarget;
            const nativeMuted = el.muted || el.volume === 0;
            if (nativeMuted !== isMutedRef.current) {
              setIsMuted(nativeMuted);
              isMutedRef.current = nativeMuted;
              if (nativeMuted) {
                if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                  try {
                    window.speechSynthesis.cancel();
                  } catch {
                    // Ignore
                  }
                }
                if (companionSpeechAudioRef.current) {
                  try {
                    companionSpeechAudioRef.current.pause();
                  } catch {
                    // Ignore
                  }
                }
              } else if (!el.paused) {
                startCompanionForPlayback();
              }
            }
            if (!el.muted && el.volume > 0 && el.volume !== volumeRef.current) {
              setVolume(el.volume);
            }
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            const nowT = el.currentTime;
            // Detect video loop restart so companion audio/speech restarts cleanly in sync
            if (nowT + 0.45 < lastTimeRef.current && !el.paused && !isMutedRef.current) {
              stopCompanionAudio();
              startCompanionForPlayback();
            }
            lastTimeRef.current = nowT;

            if (!detectedNoAudioTrack && nowT > 0.4) {
              const hasTrack = detectVideoHasAudioTrack(el);
              if (hasTrack === false) {
                setDetectedNoAudioTrack(true);
                if (!el.paused && !isMutedRef.current) {
                  startCompanionForPlayback(true);
                }
              }
            }
          }}
          className="h-full w-full object-contain"
        />

        {/* Cold-load unmuted autoplay fallback button */}
        {autoplayBlocked && !isPlaying && (
          <button
            type="button"
            onClick={handlePlayPause}
            aria-label="Play video with sound"
            className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/45 backdrop-blur-[2px] transition-opacity hover:bg-black/35"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full border border-cyan-300/60 bg-cyan-400 text-slate-950 shadow-[0_0_25px_rgba(34,211,238,0.65)]">
              <Play className="h-6 w-6 fill-current ml-0.5" />
            </span>
            <span className="rounded-lg bg-black/80 px-3 py-1 text-xs font-semibold text-cyan-200 border border-cyan-400/30">
              Tap to Play with Sound
            </span>
          </button>
        )}

        {/* Top-Right Interactive Speaker Toggle Badge (Always Active & Unmuted by Default) */}
        <button
          type="button"
          onClick={handleToggleMute}
          aria-label={isMuted ? 'Unmute video audio' : 'Mute video audio'}
          title={isMuted ? 'Click to unmute sound' : 'Sound active (Click to mute)'}
          className={`absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-sm transition-colors ${
            isMuted
              ? 'border-rose-400/50 bg-black/80 text-rose-200 hover:border-rose-300'
              : 'border-cyan-400/50 bg-black/80 text-cyan-200 hover:border-cyan-300 shadow-[0_0_12px_rgba(34,211,238,0.28)]'
          }`}
        >
          {isMuted ? (
            <>
              <VolumeX className="h-3.5 w-3.5 text-rose-300" />
              <span>Muted</span>
            </>
          ) : (
            <>
              <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
              <span>Sound On</span>
            </>
          )}
        </button>
      </div>

      {/* Live Spoken Dialogue Subtitle Strip (visible under video frame) */}
      {resolvedDialogueText && (
        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#070A10] px-3 py-1.5 text-xs">
          <span className="shrink-0 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
            {voiceProfile.nativeLabel} Voice
          </span>
          <p
            dir="auto"
            className="flex-1 text-right sm:text-left font-medium text-slate-100 leading-snug line-clamp-2"
          >
            {resolvedDialogueText}
          </p>
        </div>
      )}

      {/* Synced Audio & Transport Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#0A0E15] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePlayPause}
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 text-xs font-semibold text-slate-100 hover:border-cyan-400/50 hover:text-cyan-200 transition-colors"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 text-cyan-300" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 text-cyan-300" />
                <span>Play</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleReplay}
            aria-label="Replay video with audio"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 text-xs font-semibold text-slate-200 hover:border-cyan-400/50 hover:text-cyan-200 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5 text-cyan-300" />
            <span>Replay</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={isMuted ? 'Unmute speaker' : 'Mute speaker'}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
              isMuted
                ? 'border-rose-400/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                : 'border-cyan-400/50 bg-cyan-400/15 text-cyan-200 hover:bg-cyan-400/25'
            }`}
          >
            {isMuted ? (
              <>
                <VolumeX className="h-3.5 w-3.5" />
                <span>Unmute</span>
              </>
            ) : (
              <>
                <Volume2 className="h-3.5 w-3.5" />
                <span>Audio Active</span>
              </>
            )}
          </button>

          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isMuted ? 0 : volume}
            onChange={(e) => handleVolumeSlider(Number(e.target.value))}
            aria-label="Video volume"
            className="w-20 accent-cyan-400 cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}

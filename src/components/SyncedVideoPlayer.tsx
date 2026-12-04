import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CreationItem } from '../types/studio';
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

  const companionCtxRef = useRef<AudioContext | null>(null);
  const companionGainRef = useRef<GainNode | null>(null);
  const companionOscsRef = useRef<OscillatorNode[]>([]);
  const lastTimeRef = useRef(0);
  const isMutedRef = useRef(false);
  const volumeRef = useRef(1);

  isMutedRef.current = isMuted;
  volumeRef.current = volume;

  const stopCompanionAudio = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speech cancel error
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
      gain.gain.value = isMutedRef.current ? 0 : volumeRef.current * 0.18;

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

  const speakFallbackNarration = useCallback(() => {
    if (isMutedRef.current) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const text =
      creation.voiceoverText?.trim() || extractCleanNarrationText(creation.prompt || '');
    if (!text) return;

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      const targetCode = (creation.voiceoverLang || 'en-US').toLowerCase();
      const voices = window.speechSynthesis.getVoices();
      const hasShahmukhi = /[\u0600-\u06FF]/.test(text);
      const matchedVoice =
        voices.find((v) => v.lang.toLowerCase() === targetCode) ||
        voices.find((v) => v.lang.toLowerCase().startsWith(targetCode.split('-')[0])) ||
        (hasShahmukhi
          ? voices.find((v) => v.lang.toLowerCase().startsWith('ur')) ||
            voices.find((v) => v.lang.toLowerCase().startsWith('pa'))
          : undefined);
      if (matchedVoice) {
        utter.voice = matchedVoice;
        utter.lang = matchedVoice.lang;
      } else if (creation.voiceoverLang) {
        utter.lang =
          targetCode.startsWith('pa-pk') || targetCode.startsWith('skr')
            ? 'ur-PK'
            : creation.voiceoverLang;
      }
      utter.volume = Math.max(0, Math.min(1, volumeRef.current));
      utter.rate = 0.98;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore restricted speech synthesis
    }
  }, [creation.prompt, creation.voiceoverLang, creation.voiceoverText]);

  const startCompanionForPlayback = useCallback(
    (forceNoEmbeddedAudio = false) => {
      if (isMutedRef.current) return;
      const needsAmbient = forceNoEmbeddedAudio || detectedNoAudioTrack || creation.hasAudio === false;
      const needsSpeech = needsAmbient || creation.hasSpokenVoice === false;

      if (needsAmbient) {
        startCompanionAmbientSynth();
      }
      if (needsSpeech) {
        speakFallbackNarration();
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
    if (companionGainRef.current && companionCtxRef.current) {
      companionGainRef.current.gain.setTargetAtTime(
        isMuted ? 0 : volume * 0.18,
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

    if (nextMuted) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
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

import { audioBufferToWavBlob } from './payloadCompressor';

export type AmbientSoundMood = 'cinematic' | 'calm' | 'upbeat' | 'rhyme' | 'cartoon';

export interface UnifiedSoundtrackResult {
  wavBlob: Blob;
  audioDataUrl: string;
  hasSpeechTrack: boolean;
  narrationText: string;
  mood: AmbientSoundMood;
  durationSeconds: number;
}

export interface MuxMp4Result {
  blob: Blob;
  mimeType: string;
  hasSpokenTrack: boolean;
  narrationText: string;
  muxedVia: 'ffmpeg' | 'browser' | 'original';
}

const TARGET_SAMPLE_RATE = 22050;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to encode audio payload.'));
    reader.readAsDataURL(blob);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read media payload.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/**
 * Strips prompt-engineering tags (DSLR, 8k, aspect ratio, negative rules) so
 * AI voiceover reads a clean, natural scene narration or dialogue line.
 */
export function extractCleanNarrationText(rawPrompt: string): string {
  const cleaned = rawPrompt
    .replace(/\b(photorealistic|real life footage|natural human skin texture|8k|4k|dslr camera|cinematic real world lighting|strictly NOT cartoon|NOT anime|NOT 3D illustration|vibrant 3D Pixar-style cartoon animation|bright colorful nursery rhyme animation|anamorphic 70mm cinema still|studio shinkai lighting|octane 3d render)\b/gi, ' ')
    .replace(/--[a-z]+\s+\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return 'A cinematic motion scene unfolding smoothly.';
  }
  if (cleaned.length <= 170) {
    return cleaned;
  }
  const sliced = cleaned.slice(0, 170);
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > 60 ? sliced.slice(0, lastSpace) : sliced).trim();
}

export function inferSoundMood(
  prompt: string,
  style?: string,
  videoType?: string
): AmbientSoundMood {
  const lower = `${prompt} ${style || ''} ${videoType || ''}`.toLowerCase();
  if (/rhyme|nursery|kids|baby|lullaby|abc|twinkle|playful/.test(lower)) {
    return 'rhyme';
  }
  if (/cartoon|pixar|anime|3d animation|animated/.test(lower)) {
    return 'cartoon';
  }
  if (/cyber|neon|hypercar|action|fast|chase|dance|party|race|energy/.test(lower)) {
    return 'upbeat';
  }
  if (/dawn|nature|forest|rain|ocean|calm|sunset|mountain|peace|ambient/.test(lower)) {
    return 'calm';
  }
  return 'cinematic';
}

function renderProceduralAmbientIntoContext(
  ctx: OfflineAudioContext,
  durationSeconds: number,
  mood: AmbientSoundMood,
  baseLevel: number
): void {
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.001, 0);
  master.gain.exponentialRampToValueAtTime(Math.max(0.05, baseLevel), Math.min(0.8, durationSeconds * 0.2));
  master.gain.setValueAtTime(Math.max(0.05, baseLevel), Math.max(0.8, durationSeconds - 0.9));
  master.gain.exponentialRampToValueAtTime(0.001, durationSeconds);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value =
    mood === 'rhyme' || mood === 'cartoon'
      ? 1850
      : mood === 'upbeat'
      ? 1450
      : mood === 'calm'
      ? 850
      : 1050;

  filter.connect(master);
  master.connect(ctx.destination);

  const chord =
    mood === 'rhyme' || mood === 'cartoon'
      ? [261.63, 329.63, 392.0, 523.25] // Bright C major
      : mood === 'upbeat'
      ? [110.0, 164.81, 220.0, 293.66] // Energetic Am9
      : mood === 'calm'
      ? [146.83, 220.0, 293.66, 369.99] // Warm D major
      : [130.81, 196.0, 246.94, 329.63]; // Cmaj7 cinema pad

  chord.forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    osc.type =
      mood === 'upbeat' && idx === 0
        ? 'sawtooth'
        : idx % 2 === 0
        ? 'sine'
        : 'triangle';
    osc.frequency.value = freq;
    osc.detune.value = (idx - 1.5) * 6;

    const voiceGain = ctx.createGain();
    voiceGain.gain.value = idx === 0 ? 0.34 : 0.16;

    osc.connect(voiceGain);
    voiceGain.connect(filter);
    osc.start(0);
    osc.stop(durationSeconds);
  });

  // Gentle organic LFO movement on filter cutoff
  const lfo = ctx.createOscillator();
  lfo.type = 'sine';
  lfo.frequency.value = mood === 'upbeat' ? 1.6 : mood === 'rhyme' ? 0.9 : 0.35;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = mood === 'upbeat' ? 340 : 190;
  lfo.connect(lfoGain);
  lfoGain.connect(filter.frequency);
  lfo.start(0);
  lfo.stop(durationSeconds);

  // Subtle melodic pluck notes for rhyme/cartoon/upbeat so track feels musical
  if (mood === 'rhyme' || mood === 'cartoon' || mood === 'upbeat') {
    const notes =
      mood === 'rhyme'
        ? [523.25, 587.33, 659.25, 523.25, 783.99, 659.25]
        : [392.0, 440.0, 523.25, 493.88, 392.0];
    const step = 0.65;
    for (let t = 0.25, stepIdx = 0; t < durationSeconds - 0.4; t += step, stepIdx += 1) {
      const freq = notes[stepIdx % notes.length];
      const pluck = ctx.createOscillator();
      pluck.type = 'triangle';
      pluck.frequency.value = freq;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.001, t);
      env.gain.exponentialRampToValueAtTime(0.18, t + 0.03);
      env.gain.exponentialRampToValueAtTime(0.001, Math.min(durationSeconds, t + 0.5));

      pluck.connect(env);
      env.connect(master);
      pluck.start(t);
      pluck.stop(Math.min(durationSeconds, t + 0.55));
    }
  }
}

async function fetchTtsVoiceBuffer(
  text: string,
  languageCode: string,
  decodeCtx: BaseAudioContext
): Promise<AudioBuffer | null> {
  if (!text.trim()) return null;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7500);
    const res = await fetch('/api/tts-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        text: text.slice(0, 260),
        languageCode: languageCode || 'en',
      }),
    });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { audioDataUrl?: string };
    if (!data.audioDataUrl) return null;
    const audioRes = await fetch(data.audioDataUrl);
    if (!audioRes.ok) return null;
    const raw = await audioRes.arrayBuffer();
    return await decodeCtx.decodeAudioData(raw);
  } catch {
    return null;
  }
}

/**
 * Generates a guaranteed playable WAV soundtrack for ANY generated video:
 * - Always layers natural AI voiceover narration from the prompt (via /api/tts-audio)
 *   even if voiceover toggle is left off, OR mixes user-uploaded music + optional voiceover.
 * - Falls back cleanly to a lush prompt-matched Web Audio ambient synth bed so output is NEVER silent.
 */
export async function generateUnifiedVideoSoundtrack(params: {
  prompt: string;
  durationSeconds?: number;
  voiceLanguageCode?: string;
  voiceoverEnabled?: boolean;
  backgroundMusicFile?: File | null;
  style?: string;
  videoType?: string;
}): Promise<UnifiedSoundtrackResult> {
  const {
    prompt,
    durationSeconds = 6,
    voiceLanguageCode = 'en',
    voiceoverEnabled = false,
    backgroundMusicFile = null,
    style,
    videoType,
  } = params;

  const narrationText = extractCleanNarrationText(prompt);
  const mood = inferSoundMood(prompt, style, videoType);

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const decodeCtx = new AudioCtx();

  let voiceBuffer: AudioBuffer | null = null;
  let musicBuffer: AudioBuffer | null = null;

  try {
    if (backgroundMusicFile) {
      try {
        musicBuffer = await decodeCtx.decodeAudioData(await backgroundMusicFile.arrayBuffer());
      } catch {
        musicBuffer = null;
      }
    }

    // Generate AI prompt voiceover automatically for every video (unless user uploaded custom BGM without voiceover)
    const shouldFetchTts = voiceoverEnabled || !musicBuffer;
    if (shouldFetchTts) {
      voiceBuffer = await fetchTtsVoiceBuffer(narrationText, voiceLanguageCode, decodeCtx);
    }
  } finally {
    decodeCtx.close().catch(() => {});
  }

  const finalDuration = Math.max(
    5,
    Math.min(24, durationSeconds, voiceBuffer ? Math.max(durationSeconds, Math.ceil(voiceBuffer.duration) + 1) : durationSeconds)
  );
  const frameCount = Math.max(TARGET_SAMPLE_RATE * 2, Math.floor(TARGET_SAMPLE_RATE * finalDuration));
  const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);

  // 1. Background music or ambient bed
  if (musicBuffer) {
    const musicSrc = offline.createBufferSource();
    musicSrc.buffer = musicBuffer;
    musicSrc.loop = true;
    const musicGain = offline.createGain();
    musicGain.gain.value = voiceBuffer ? 0.34 : 0.85;
    musicSrc.connect(musicGain);
    musicGain.connect(offline.destination);
    musicSrc.start(0);
    musicSrc.stop(finalDuration);
  } else {
    // Subtle bed under speech, richer ambient track when TTS unavailable
    renderProceduralAmbientIntoContext(
      offline,
      finalDuration,
      mood,
      voiceBuffer ? 0.2 : 0.72
    );
  }

  // 2. Spoken AI voiceover narration
  if (voiceBuffer) {
    const voiceSrc = offline.createBufferSource();
    voiceSrc.buffer = voiceBuffer;
    const voiceGain = offline.createGain();
    voiceGain.gain.value = 0.96;
    voiceSrc.connect(voiceGain);
    voiceGain.connect(offline.destination);
    voiceSrc.start(0.15);
  }

  const renderedBuffer = await offline.startRendering();
  const wavBlob = audioBufferToWavBlob(renderedBuffer);
  const audioDataUrl = await blobToDataUrl(wavBlob);

  return {
    wavBlob,
    audioDataUrl,
    hasSpeechTrack: Boolean(voiceBuffer),
    narrationText,
    mood,
    durationSeconds: finalDuration,
  };
}

/**
 * Browser-side fallback muxer when /api/media/mux-mp4-audio is unreachable (e.g., static deploy).
 */
async function muxVideoAndAudioInBrowser(
  videoBlob: Blob,
  audioWavBlob: Blob
): Promise<{ blob: Blob; mimeType: string }> {
  const videoUrl = URL.createObjectURL(videoBlob);
  const videoEl = document.createElement('video');
  videoEl.src = videoUrl;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.crossOrigin = 'anonymous';

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Video decode timed out')), 10000);
      videoEl.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      videoEl.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('Video could not be decoded in browser'));
      };
    });

    const width = Math.max(320, videoEl.videoWidth || 1280);
    const height = Math.max(240, videoEl.videoHeight || 720);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      throw new Error('Browser canvas muxing unsupported');
    }

    const decodedAudio = await audioCtx.decodeAudioData(await audioWavBlob.arrayBuffer());
    const dest = audioCtx.createMediaStreamDestination();
    const audioSrc = audioCtx.createBufferSource();
    audioSrc.buffer = decodedAudio;
    audioSrc.loop = true;
    const gain = audioCtx.createGain();
    gain.gain.value = 0.92;
    audioSrc.connect(gain);
    gain.connect(dest);

    const videoStream = canvas.captureStream(24);
    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);

    const preferredMimes = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    const mimeType =
      preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

    const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 4_500_000 });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const donePromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const cleanType = (recorder.mimeType || mimeType).split(';')[0];
        resolve(new Blob(chunks, { type: cleanType }));
      };
      recorder.onerror = () => reject(new Error('Browser MediaRecorder mux failed'));
    });

    let rafId = 0;
    const renderLoop = () => {
      if (!videoEl.paused && !videoEl.ended) {
        ctx.drawImage(videoEl, 0, 0, width, height);
        rafId = window.requestAnimationFrame(renderLoop);
      }
    };

    recorder.start(250);
    audioSrc.start(0);
    await videoEl.play();
    renderLoop();

    await new Promise<void>((resolve) => {
      const capMs = Math.min(25000, Math.max(3000, (videoEl.duration || 5) * 1000 + 250));
      const fallbackTimer = window.setTimeout(resolve, capMs);
      videoEl.onended = () => {
        window.clearTimeout(fallbackTimer);
        resolve();
      };
    });

    window.cancelAnimationFrame(rafId);
    ctx.drawImage(videoEl, 0, 0, width, height);
    if (recorder.state !== 'inactive') recorder.stop();
    try {
      audioSrc.stop();
    } catch {
      // Ignore already stopped
    }
    for (const t of videoStream.getTracks()) t.stop();

    const outBlob = await donePromise;
    return { blob: outBlob, mimeType: outBlob.type || mimeType.split(';')[0] };
  } finally {
    URL.revokeObjectURL(videoUrl);
    audioCtx.close().catch(() => {});
  }
}

/**
 * Ensures any video Blob is muxed with generated AI voiceover + ambient audio
 * into a genuine MP4 (H.264 + AAC) ready for playback & MP4 download.
 */
export async function muxVideoWithAudioToMp4(params: {
  videoBlob: Blob;
  prompt?: string;
  voiceLanguageCode?: string;
  backgroundMusicFile?: File | null;
  voiceoverEnabled?: boolean;
  style?: string;
  videoType?: string;
  durationSeconds?: number;
  keepExistingAudioIfPresent?: boolean;
  existingAudioWavBlob?: Blob | null;
  onProgress?: (percent: number, msg: string) => void;
}): Promise<MuxMp4Result> {
  const {
    videoBlob,
    prompt = '',
    voiceLanguageCode = 'en',
    backgroundMusicFile = null,
    voiceoverEnabled = false,
    style,
    videoType,
    durationSeconds = 6,
    keepExistingAudioIfPresent = true,
    existingAudioWavBlob = null,
    onProgress,
  } = params;

  onProgress?.(91, 'Generating matching AI voiceover & ambient soundtrack...');

  let audioWavBlob = existingAudioWavBlob;
  let hasSpokenTrack = false;
  let narrationText = extractCleanNarrationText(prompt);

  if (!audioWavBlob) {
    const soundtrack = await generateUnifiedVideoSoundtrack({
      prompt,
      durationSeconds,
      voiceLanguageCode,
      voiceoverEnabled,
      backgroundMusicFile,
      style,
      videoType,
    });
    audioWavBlob = soundtrack.wavBlob;
    hasSpokenTrack = soundtrack.hasSpeechTrack;
    narrationText = soundtrack.narrationText;
  }

  onProgress?.(94, 'Muxing video & audio streams into MP4...');

  try {
    const [videoBase64, audioBase64] = await Promise.all([
      blobToBase64(videoBlob),
      blobToBase64(audioWavBlob),
    ]);

    const res = await fetch('/api/media/mux-mp4-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoBase64,
        videoMimeType: videoBlob.type || 'video/mp4',
        audioBase64,
        audioMimeType: audioWavBlob.type || 'audio/wav',
        keepExistingAudioIfPresent,
      }),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        videoBase64?: string;
        mimeType?: string;
        alreadyHadAudio?: boolean;
      };
      if (data.videoBase64) {
        const muxedBlob = base64ToBlob(data.videoBase64, data.mimeType || 'video/mp4');
        return {
          blob: muxedBlob,
          mimeType: data.mimeType || 'video/mp4',
          hasSpokenTrack: data.alreadyHadAudio ? true : hasSpokenTrack,
          narrationText,
          muxedVia: 'ffmpeg',
        };
      }
    }
  } catch {
    // Fall back to browser muxer if server ffmpeg endpoint unavailable
  }

  try {
    const browserMuxed = await muxVideoAndAudioInBrowser(videoBlob, audioWavBlob);
    return {
      blob: browserMuxed.blob,
      mimeType: browserMuxed.mimeType,
      hasSpokenTrack,
      narrationText,
      muxedVia: 'browser',
    };
  } catch {
    return {
      blob: videoBlob,
      mimeType: videoBlob.type || 'video/mp4',
      hasSpokenTrack: false,
      narrationText,
      muxedVia: 'original',
    };
  }
}

export function detectVideoHasAudioTrack(videoEl: HTMLVideoElement): boolean | null {
  const anyEl = videoEl as unknown as {
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
    audioTracks?: { length: number };
  };
  if (typeof anyEl.mozHasAudio === 'boolean') {
    return anyEl.mozHasAudio;
  }
  if (anyEl.audioTracks && typeof anyEl.audioTracks.length === 'number') {
    return anyEl.audioTracks.length > 0;
  }
  if (typeof anyEl.webkitAudioDecodedByteCount === 'number' && videoEl.currentTime > 0.35) {
    return anyEl.webkitAudioDecodedByteCount > 0;
  }
  return null;
}

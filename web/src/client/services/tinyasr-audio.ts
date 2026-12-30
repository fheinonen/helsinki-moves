import { createVoiceError } from "@client/features/voice/voice-errors";
import { TINYASR_SAMPLE_RATE } from "@client/services/tinyasr-config";

export interface DecodeAudioToPcmOptions {
  AudioContextCtor?: typeof AudioContext | null;
  OfflineAudioContextCtor?: typeof OfflineAudioContext | null;
  content: string;
}

function resolveDefaultAudioContextCtor(): typeof AudioContext | null {
  if (typeof AudioContext === "function") {
    return AudioContext;
  }
  const webkitCtor = (
    globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }
  ).webkitAudioContext;
  return typeof webkitCtor === "function" ? webkitCtor : null;
}

function resolveDefaultOfflineAudioContextCtor(): typeof OfflineAudioContext | null {
  return typeof OfflineAudioContext === "function" ? OfflineAudioContext : null;
}

function decodeBase64ToArrayBuffer(content: string): ArrayBuffer {
  const normalized = String(content || "").trim();
  if (!normalized) {
    throw createVoiceError("voice_no_speech", "No speech detected.");
  }

  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function resampleToMono16k(
  decoded: AudioBuffer,
  OfflineAudioContextCtor: typeof OfflineAudioContext | null
): Promise<Float32Array> {
  if (decoded.sampleRate === TINYASR_SAMPLE_RATE && decoded.numberOfChannels === 1) {
    return decoded.getChannelData(0).slice();
  }

  if (!OfflineAudioContextCtor) {
    throw createVoiceError("voice_unsupported", "Voice recognition is unavailable right now.");
  }

  const frameCount = Math.max(1, Math.ceil(decoded.duration * TINYASR_SAMPLE_RATE));
  const offline = new OfflineAudioContextCtor(1, frameCount, TINYASR_SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0).slice();
}

export async function decodeAudioToPcm16k(
  options: DecodeAudioToPcmOptions
): Promise<Float32Array> {
  const AudioContextCtor =
    options.AudioContextCtor === undefined
      ? resolveDefaultAudioContextCtor()
      : options.AudioContextCtor;
  const OfflineAudioContextCtor =
    options.OfflineAudioContextCtor === undefined
      ? resolveDefaultOfflineAudioContextCtor()
      : options.OfflineAudioContextCtor;

  if (!AudioContextCtor) {
    throw createVoiceError("voice_unsupported", "Voice recognition is unavailable right now.");
  }

  const audioBytes = decodeBase64ToArrayBuffer(options.content);
  const context = new AudioContextCtor();
  try {
    const decoded = await context.decodeAudioData(audioBytes);
    return await resampleToMono16k(decoded, OfflineAudioContextCtor);
  } finally {
    if (typeof context.close === "function") {
      await context.close().catch(() => undefined);
    }
  }
}

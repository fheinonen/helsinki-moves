import type { SpeechTranscribeRequest } from "@shared/contracts/speech-contract";
import { createVoiceError, getVoiceErrorCode } from "@client/features/voice/voice-errors";
import { decodeAudioToPcm16k } from "@client/services/tinyasr-audio";
import type {
  TinyAsrWorkerRequest,
  TinyAsrWorkerResponse,
} from "@client/services/tinyasr-worker";

export interface SpeechTranscribeStreamOptions {
  onPartial?: (transcript: string) => void;
}

export interface SpeechTranscribeStream {
  cancel(): void;
  finish(): Promise<string>;
  push(pcm16k: Float32Array): void;
}

export interface SpeechTranscribeClient {
  startStream?(options?: SpeechTranscribeStreamOptions): Promise<SpeechTranscribeStream>;
  transcribe(payload: SpeechTranscribeRequest): Promise<string>;
}

export interface TinyAsrWorkerLike {
  addEventListener(type: "error", listener: (event: Event) => void): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<TinyAsrWorkerResponse>) => void
  ): void;
  postMessage(message: TinyAsrWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface CreateBrowserSpeechTranscribeClientOptions {
  AudioContextCtor?: typeof AudioContext | null;
  createWorker?: () => TinyAsrWorkerLike;
  decodeAudio?: (content: string) => Promise<Float32Array>;
  OfflineAudioContextCtor?: typeof OfflineAudioContext | null;
  WebAssemblyRef?: unknown;
  WorkerCtor?: typeof Worker | null;
}

interface PendingRequest {
  onPartial?: (transcript: string) => void;
  reject: (error: Error) => void;
  resolve: (transcript: string) => void;
}

const VOICE_UNAVAILABLE_MESSAGE = "Voice recognition is unavailable right now.";
const VOICE_NO_SPEECH_MESSAGE = "No speech detected.";
const VOICE_TRANSCRIBE_FAILED_MESSAGE = "Could not transcribe speech";

function mapWorkerError(code: "failed" | "unavailable", message: string): Error {
  if (code === "unavailable") {
    return createVoiceError("voice_unsupported", VOICE_UNAVAILABLE_MESSAGE);
  }
  const normalized = String(message || "").trim().toLowerCase();
  if (normalized.includes("no speech")) {
    return createVoiceError("voice_no_speech", VOICE_NO_SPEECH_MESSAGE);
  }
  return createVoiceError("voice_not_understood", message || VOICE_TRANSCRIBE_FAILED_MESSAGE);
}

function mapDecodeError(error: unknown): Error {
  const code = getVoiceErrorCode(error);
  if (code === "voice_unsupported" || code === "voice_no_speech") {
    return error as Error;
  }
  return createVoiceError("voice_not_understood", VOICE_TRANSCRIBE_FAILED_MESSAGE);
}

function resolveDefaultWebAssemblyRef(): unknown {
  return typeof WebAssembly === "object" ? WebAssembly : null;
}

export function createBrowserSpeechTranscribeClient(
  options: CreateBrowserSpeechTranscribeClientOptions = {}
): SpeechTranscribeClient {
  const pending = new Map<number, PendingRequest>();
  let worker: TinyAsrWorkerLike | null = null;
  let nextRequestId = 0;

  function failAllPending(error: Error): void {
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
  }

  function resetWorker(): void {
    if (worker) {
      worker.terminate();
      worker = null;
    }
  }

  function handleWorkerMessage(message: TinyAsrWorkerResponse): void {
    if (!message || typeof message.id !== "number") {
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) {
      return;
    }

    if (message.type === "partial") {
      entry.onPartial?.(String(message.partial || "").trim());
      return;
    }

    pending.delete(message.id);
    if (message.type === "error") {
      entry.reject(mapWorkerError(message.code, message.error));
      return;
    }

    const transcript = String(message.transcript || "").trim();
    if (!transcript) {
      entry.reject(createVoiceError("voice_no_speech", VOICE_NO_SPEECH_MESSAGE));
      return;
    }
    entry.resolve(transcript);
  }

  function getWorker(): TinyAsrWorkerLike {
    if (worker) {
      return worker;
    }

    const webAssemblyRef =
      options.WebAssemblyRef === undefined
        ? resolveDefaultWebAssemblyRef()
        : options.WebAssemblyRef;
    if (!webAssemblyRef) {
      throw createVoiceError("voice_unsupported", VOICE_UNAVAILABLE_MESSAGE);
    }

    let created: TinyAsrWorkerLike;
    if (options.createWorker) {
      created = options.createWorker();
    } else {
      const hasWorker =
        options.WorkerCtor === undefined
          ? typeof Worker === "function"
          : typeof options.WorkerCtor === "function";
      if (!hasWorker) {
        throw createVoiceError("voice_unsupported", VOICE_UNAVAILABLE_MESSAGE);
      }
      created = new Worker(new URL("./tinyasr-worker.ts", import.meta.url), {
        type: "module",
      });
    }

    created.addEventListener("message", (event) => {
      handleWorkerMessage(event.data);
    });

    created.addEventListener("error", () => {
      resetWorker();
      failAllPending(createVoiceError("voice_not_understood", VOICE_TRANSCRIBE_FAILED_MESSAGE));
    });

    worker = created;
    return created;
  }

  async function decodeRecording(content: string): Promise<Float32Array> {
    try {
      if (options.decodeAudio) {
        return await options.decodeAudio(content);
      }
      return await decodeAudioToPcm16k({
        AudioContextCtor: options.AudioContextCtor,
        content,
        OfflineAudioContextCtor: options.OfflineAudioContextCtor,
      });
    } catch (error) {
      throw mapDecodeError(error);
    }
  }

  return {
    async startStream(streamOptions = {}) {
      const activeWorker = getWorker();
      const id = ++nextRequestId;
      let settled = false;

      let resolveResult!: (transcript: string) => void;
      let rejectResult!: (error: Error) => void;
      const resultPromise = new Promise<string>((resolve, reject) => {
        resolveResult = resolve;
        rejectResult = reject;
      });
      // Prevent unhandled rejection if worker fails before finish() is awaited.
      resultPromise.catch(() => undefined);

      pending.set(id, {
        onPartial: streamOptions.onPartial,
        reject: (error) => {
          settled = true;
          rejectResult(error);
        },
        resolve: (transcript) => {
          settled = true;
          resolveResult(transcript);
        },
      });
      activeWorker.postMessage({ id, type: "stream-start" });

      return {
        cancel() {
          if (settled) {
            return;
          }
          settled = true;
          pending.delete(id);
          activeWorker.postMessage({ id, type: "stream-cancel" });
        },

        finish() {
          if (!settled) {
            activeWorker.postMessage({ id, type: "stream-finish" });
          }
          return resultPromise;
        },

        push(pcm16k) {
          if (settled || pcm16k.length === 0) {
            return;
          }
          const copy = pcm16k.slice();
          activeWorker.postMessage({ id, pcm: copy, type: "stream-chunk" }, [copy.buffer]);
        },
      };
    },

    async transcribe(payload) {
      const activeWorker = getWorker();
      const pcm = await decodeRecording(payload.content);
      if (pcm.length === 0) {
        throw createVoiceError("voice_no_speech", VOICE_NO_SPEECH_MESSAGE);
      }

      const id = ++nextRequestId;
      return new Promise<string>((resolve, reject) => {
        pending.set(id, { reject, resolve });
        activeWorker.postMessage({ id, pcm, type: "transcribe" }, [pcm.buffer]);
      });
    },
  };
}

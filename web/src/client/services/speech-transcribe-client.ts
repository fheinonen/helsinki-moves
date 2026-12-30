import type { SpeechTranscribeRequest } from "@shared/contracts/speech-contract";
import { createVoiceError } from "@client/features/voice/voice-errors";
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
  transcribe?(payload: SpeechTranscribeRequest): Promise<string>;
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
  createWorker?: () => TinyAsrWorkerLike;
  WebAssemblyRef?: unknown;
  WorkerCtor?: typeof Worker | null;
}

interface PendingStream {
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
  if (String(message || "").trim().toLowerCase().includes("no speech")) {
    return createVoiceError("voice_no_speech", VOICE_NO_SPEECH_MESSAGE);
  }
  return createVoiceError("voice_not_understood", message || VOICE_TRANSCRIBE_FAILED_MESSAGE);
}

export function createBrowserSpeechTranscribeClient(
  options: CreateBrowserSpeechTranscribeClientOptions = {}
): SpeechTranscribeClient {
  const pending = new Map<number, PendingStream>();
  let worker: TinyAsrWorkerLike | null = null;
  let nextRequestId = 0;

  function handleMessage(message: TinyAsrWorkerResponse): void {
    const entry = message && typeof message.id === "number" ? pending.get(message.id) : undefined;
    if (!entry) return;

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
    if (worker) return worker;

    const hasWasm =
      options.WebAssemblyRef === undefined
        ? typeof WebAssembly === "object"
        : Boolean(options.WebAssemblyRef);
    if (!hasWasm) {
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
      created = new Worker(new URL("./tinyasr-worker.ts", import.meta.url), { type: "module" });
    }

    created.addEventListener("message", (event) => handleMessage(event.data));
    created.addEventListener("error", () => {
      worker?.terminate();
      worker = null;
      const err = createVoiceError("voice_not_understood", VOICE_TRANSCRIBE_FAILED_MESSAGE);
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    });

    worker = created;
    return created;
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
      resultPromise.catch(() => undefined);

      pending.set(id, {
        onPartial: streamOptions.onPartial,
        reject: (err) => {
          settled = true;
          rejectResult(err);
        },
        resolve: (text) => {
          settled = true;
          resolveResult(text);
        },
      });
      activeWorker.postMessage({ id, type: "stream-start" });

      return {
        cancel() {
          if (settled) return;
          settled = true;
          pending.delete(id);
          activeWorker.postMessage({ id, type: "stream-cancel" });
        },
        finish() {
          if (!settled) activeWorker.postMessage({ id, type: "stream-finish" });
          return resultPromise;
        },
        push(pcm16k) {
          if (settled || pcm16k.length === 0) return;
          const copy = pcm16k.slice();
          activeWorker.postMessage({ id, pcm: copy, type: "stream-chunk" }, [copy.buffer]);
        },
      };
    },
  };
}

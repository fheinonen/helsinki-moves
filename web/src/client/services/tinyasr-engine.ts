import {
  fetchCachedBuffer,
  gunzipBuffer,
  loadTinyAsrWasm,
  type TinyAsrAssetFetchOptions,
} from "@client/services/tinyasr-assets";
import {
  getTinyAsrModelUrl,
  TINYASR_MODEL_BASE_URL,
  TINYASR_MODEL_FILES,
  TINYASR_SAMPLE_RATE,
  TINYASR_WASM_URLS,
  type TinyAsrLanguage,
} from "@client/services/tinyasr-config";
import {
  createTinyAsrRuntime,
  type TinyAsrRuntime,
  type TinyAsrStreamSession,
  type TinyAsrWasmExports,
} from "@client/services/tinyasr-runtime";

const STREAM_LID_MIN_SAMPLES = Math.round(TINYASR_SAMPLE_RATE * 1.2);

export interface TinyAsrTranscriptionResult {
  language: TinyAsrLanguage;
  transcript: string;
}

export interface TinyAsrStreamPartialResult {
  language: TinyAsrLanguage;
  partial: string;
}

export interface TinyAsrEngine {
  cancelStream(): void;
  dispose(): void;
  finishStream(): Promise<TinyAsrTranscriptionResult>;
  pushStream(pcm: Float32Array): Promise<TinyAsrStreamPartialResult>;
  startStream(initialLanguage?: TinyAsrLanguage): Promise<TinyAsrLanguage>;
  transcribe(pcm: Float32Array): Promise<TinyAsrTranscriptionResult>;
}

export interface CreateTinyAsrEngineOptions extends TinyAsrAssetFetchOptions {
  DecompressionStreamCtor?: typeof DecompressionStream;
  instantiateWasm?: (wasmBytes: ArrayBuffer) => Promise<TinyAsrWasmExports>;
  modelBaseUrl?: string;
  validateWasm?: (bytes: BufferSource) => boolean;
  wasmUrls?: {
    relaxed: string;
    standard: string;
  };
}

interface ActiveStreamState {
  chunks: Float32Array[];
  language: TinyAsrLanguage;
  languageChecked: boolean;
  session: TinyAsrStreamSession;
  totalSamples: number;
}

async function defaultInstantiateWasm(wasmBytes: ArrayBuffer): Promise<TinyAsrWasmExports> {
  if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") {
    throw new Error("WebAssembly is unavailable");
  }
  const { instance } = await WebAssembly.instantiate(wasmBytes, {
    env: {
      now: () => performance.now() / 1000,
    },
  });
  return instance.exports as unknown as TinyAsrWasmExports;
}

function concatPcmChunks(chunks: readonly Float32Array[], totalSamples: number): Float32Array {
  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export function createTinyAsrEngine(options: CreateTinyAsrEngineOptions = {}): TinyAsrEngine {
  const modelBaseUrl = options.modelBaseUrl ?? TINYASR_MODEL_BASE_URL;
  const instantiateWasm = options.instantiateWasm ?? defaultInstantiateWasm;
  const assetOptions: TinyAsrAssetFetchOptions = {
    cacheName: options.cacheName,
    cacheStorage: options.cacheStorage,
    fetchImpl: options.fetchImpl,
  };

  let runtime: TinyAsrRuntime | null = null;
  let vadBytes: Uint8Array | null = null;
  let initPromise: Promise<TinyAsrRuntime> | null = null;
  let activeStream: ActiveStreamState | null = null;
  let lastLanguage: TinyAsrLanguage = "fi";
  const modelLoads = new Map<TinyAsrLanguage, Promise<void>>();

  async function fetchModelBytes(fileName: string): Promise<Uint8Array> {
    const rawBuffer = await fetchCachedBuffer(
      getTinyAsrModelUrl(fileName, modelBaseUrl),
      assetOptions
    );
    const unpacked = await gunzipBuffer(rawBuffer, options.DecompressionStreamCtor);
    return new Uint8Array(unpacked);
  }

  function ensureInitialized(): Promise<TinyAsrRuntime> {
    if (runtime) {
      return Promise.resolve(runtime);
    }
    if (!initPromise) {
      initPromise = (async () => {
        const [wasmBytes, loadedVad, loadedLid] = await Promise.all([
          loadTinyAsrWasm({
            ...assetOptions,
            validateWasm: options.validateWasm,
            wasmUrls: options.wasmUrls ?? TINYASR_WASM_URLS,
          }),
          fetchModelBytes(TINYASR_MODEL_FILES.vad),
          fetchModelBytes(TINYASR_MODEL_FILES.lid),
        ]);

        const exports = await instantiateWasm(wasmBytes);
        const created = createTinyAsrRuntime(exports);
        created.loadLid(loadedLid, loadedVad);
        vadBytes = loadedVad;
        runtime = created;
        return created;
      })().catch((error) => {
        initPromise = null;
        throw error;
      });
    }
    return initPromise;
  }

  async function ensureLanguageModel(
    activeRuntime: TinyAsrRuntime,
    language: TinyAsrLanguage
  ): Promise<void> {
    if (activeRuntime.hasModel(language)) {
      return;
    }

    let pending = modelLoads.get(language);
    if (!pending) {
      pending = (async () => {
        const modelBytes = await fetchModelBytes(TINYASR_MODEL_FILES[language]);
        if (!vadBytes) {
          throw new Error("Silero VAD is not initialized");
        }
        activeRuntime.loadModel(language, modelBytes, vadBytes);
      })().finally(() => {
        modelLoads.delete(language);
      });
      modelLoads.set(language, pending);
    }

    await pending;
  }

  function clearActiveStream(): void {
    activeStream?.session.dispose();
    activeStream = null;
  }

  async function switchStreamLanguage(
    activeRuntime: TinyAsrRuntime,
    stream: ActiveStreamState,
    nextLanguage: TinyAsrLanguage
  ): Promise<string> {
    await ensureLanguageModel(activeRuntime, nextLanguage);
    stream.session.dispose();
    stream.language = nextLanguage;
    stream.session = activeRuntime.createSession(nextLanguage);
    let partial = "";
    for (const chunk of stream.chunks) {
      partial = stream.session.push(chunk);
    }
    return partial;
  }

  return {
    cancelStream() {
      clearActiveStream();
    },

    dispose() {
      clearActiveStream();
      runtime?.dispose();
      runtime = null;
      vadBytes = null;
      initPromise = null;
      modelLoads.clear();
    },

    async finishStream() {
      const stream = activeStream;
      if (!stream || !runtime) {
        return { language: lastLanguage, transcript: "" };
      }

      try {
        if (!stream.languageChecked && stream.totalSamples > 0) {
          stream.languageChecked = true;
          const detected = runtime.detectLanguage(
            concatPcmChunks(stream.chunks, stream.totalSamples)
          );
          if (detected !== stream.language) {
            await switchStreamLanguage(runtime, stream, detected);
          }
        }

        const transcript = stream.session.finish();
        lastLanguage = stream.language;
        return {
          language: stream.language,
          transcript,
        };
      } finally {
        clearActiveStream();
      }
    },

    async pushStream(pcm) {
      const activeRuntime = await ensureInitialized();
      if (!activeStream) {
        await ensureLanguageModel(activeRuntime, lastLanguage);
        activeStream = {
          chunks: [],
          language: lastLanguage,
          languageChecked: false,
          session: activeRuntime.createSession(lastLanguage),
          totalSamples: 0,
        };
      }

      const stream = activeStream;
      if (pcm.length > 0) {
        stream.chunks.push(pcm.slice());
        stream.totalSamples += pcm.length;
      }

      if (!stream.languageChecked && stream.totalSamples >= STREAM_LID_MIN_SAMPLES) {
        stream.languageChecked = true;
        const detected = activeRuntime.detectLanguage(
          concatPcmChunks(stream.chunks, stream.totalSamples)
        );
        if (detected !== stream.language) {
          const partial = await switchStreamLanguage(activeRuntime, stream, detected);
          lastLanguage = detected;
          return { language: detected, partial };
        }
      }

      const partial = stream.session.push(pcm);
      return {
        language: stream.language,
        partial,
      };
    },

    async startStream(initialLanguage = lastLanguage) {
      clearActiveStream();
      const activeRuntime = await ensureInitialized();
      await ensureLanguageModel(activeRuntime, initialLanguage);
      activeStream = {
        chunks: [],
        language: initialLanguage,
        languageChecked: false,
        session: activeRuntime.createSession(initialLanguage),
        totalSamples: 0,
      };
      return initialLanguage;
    },

    async transcribe(pcm) {
      const activeRuntime = await ensureInitialized();
      const language = activeRuntime.detectLanguage(pcm);
      await ensureLanguageModel(activeRuntime, language);
      const transcript = activeRuntime.transcribe(language, pcm);
      lastLanguage = language;
      return {
        language,
        transcript,
      };
    },
  };
}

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
  TINYASR_WASM_URLS,
  type TinyAsrLanguage,
} from "@client/services/tinyasr-config";
import {
  createTinyAsrRuntime,
  type TinyAsrRuntime,
  type TinyAsrWasmExports,
} from "@client/services/tinyasr-runtime";

export interface TinyAsrTranscriptionResult {
  language: TinyAsrLanguage;
  transcript: string;
}

export interface TinyAsrEngine {
  dispose(): void;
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

  return {
    dispose() {
      runtime?.dispose();
      runtime = null;
      vadBytes = null;
      initPromise = null;
      modelLoads.clear();
    },

    async transcribe(pcm) {
      const activeRuntime = await ensureInitialized();
      const language = activeRuntime.detectLanguage(pcm);
      await ensureLanguageModel(activeRuntime, language);
      const transcript = activeRuntime.transcribe(language, pcm);
      return {
        language,
        transcript,
      };
    },
  };
}

const SAMPLE_RATE = 16_000;
const STREAM_LID_MIN_SAMPLES = Math.round(SAMPLE_RATE * 1.2);
const CACHE_NAME = "helsinki-moves-tinyasr-v1";
const MODEL_BASE_URL = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/";
const WASM_URLS = {
  relaxed: "/wasm/tinyasr-relaxed.wasm",
  standard: "/wasm/tinyasr.wasm",
} as const;
const MODEL_FILES = {
  en: "en-ru-uk.tzf.gz",
  fi: "hu-fi-et.tzf.gz",
  lid: "tinylid.bin.gz",
  vad: "silero_vad.onnx.gz",
} as const;
const DEFAULT_LANGUAGE = "fi" as const;
const ENGLISH_MIN_CONFIDENCE = 0.75;
const ERROR_BUF_BYTES = 512;
const LANG_BUF_BYTES = 32;
const BEAM_WIDTH = 4;

export type TinyAsrLanguage = "en" | "fi";

export interface TinyAsrWordToken {
  join?: boolean;
  text: string;
}

export interface TinyAsrWasmExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(len: number): number;
  tinyasr_clock(): number;
  tinyasr_dealloc(ptr: number, len: number): void;
  tinyasr_free(modelPtr: number): void;
  tinyasr_load(m: number, ml: number, v: number, vl: number, err: number, el: number): number;
  tinyasr_session_finish(sessionPtr: number): number;
  tinyasr_session_free(sessionPtr: number): void;
  tinyasr_session_new(
    m: number,
    lang: number,
    clock: number,
    beam: number,
    lowCpu: number,
    err: number,
    el: number
  ): number;
  tinyasr_session_push(sessionPtr: number, pcm: number, len: number): number;
  tinylid_alloc(len: number): number;
  tinylid_dealloc(ptr: number, len: number): void;
  tinylid_detect(
    h: number,
    pcm: number,
    len: number,
    cands: number,
    out: number,
    outLen: number,
    prob: number
  ): number;
  tinylid_free(handle: number): void;
  tinylid_load(model: number, len: number): number;
  tinylid_set_vad(handle: number, vad: number, len: number): number;
}

export interface TinyAsrEngine {
  cancelStream(): void;
  dispose(): void;
  finishStream(): Promise<{ language: TinyAsrLanguage; transcript: string }>;
  pushStream(pcm: Float32Array): Promise<{ language: TinyAsrLanguage; partial: string }>;
  startStream(): Promise<TinyAsrLanguage>;
}

export interface CreateTinyAsrEngineOptions {
  cacheStorage?: CacheStorage | null;
  DecompressionStreamCtor?: typeof DecompressionStream;
  fetchImpl?: typeof fetch;
  instantiateWasm?: (wasmBytes: ArrayBuffer) => Promise<TinyAsrWasmExports>;
  modelBaseUrl?: string;
  validateWasm?: (bytes: BufferSource) => boolean;
}

interface StreamState {
  chunks: Float32Array[];
  committed: TinyAsrWordToken[];
  handle: number;
  language: TinyAsrLanguage;
  languageChecked: boolean;
  open: TinyAsrWordToken[];
  tail: TinyAsrWordToken[];
  totalSamples: number;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export function selectTinyAsrLanguage(input: {
  detected: boolean;
  lang: string;
  probability: number;
}): TinyAsrLanguage {
  return input.detected &&
    input.lang.trim().toLowerCase() === "en" &&
    input.probability >= ENGLISH_MIN_CONFIDENCE
    ? "en"
    : DEFAULT_LANGUAGE;
}

export function formatTinyAsrWords(
  chunks: ReadonlyArray<ReadonlyArray<TinyAsrWordToken>>
): string {
  const parts: string[] = [];
  for (const chunk of chunks) {
    for (const word of chunk) {
      const trimmed = String(word.text || "").trim();
      if (!trimmed) continue;
      if (parts.length > 0 && !word.join) parts.push(" ");
      parts.push(trimmed);
    }
  }
  return parts
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.,!?;:\s]+|[.,!?;:\s]+$/g, "");
}

function readCString(memory: WebAssembly.Memory, ptr: number): string {
  if (!ptr) return "";
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  return textDecoder.decode(bytes.subarray(ptr, end));
}

function allocBytes(
  memory: WebAssembly.Memory,
  alloc: (len: number) => number,
  data: Uint8Array
): [number, number] {
  const ptr = alloc(data.length);
  new Uint8Array(memory.buffer, ptr, data.length).set(data);
  return [ptr, data.length];
}

function filterWords(value: unknown): TinyAsrWordToken[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is TinyAsrWordToken =>
      typeof item === "object" && item !== null && typeof (item as { text?: unknown }).text === "string"
  );
}

function applyEvents(stream: StreamState, rawJson: string): string {
  const events: unknown = rawJson ? JSON.parse(rawJson) : null;
  if (Array.isArray(events)) {
    for (const entry of events) {
      if (typeof entry !== "object" || entry === null) continue;
      const ev = entry as Record<string, unknown>;
      if (ev.type === "commit") {
        stream.committed.push(...filterWords(ev.words));
        stream.open = [];
        stream.tail = [];
      } else if (ev.type === "replace") {
        stream.committed = filterWords(ev.words);
        stream.open = [];
        stream.tail = [];
      } else if (ev.type === "partial") {
        stream.open = filterWords(ev.open);
        stream.tail = filterWords(ev.tail);
      }
    }
  }
  return formatTinyAsrWords([stream.committed, stream.open, stream.tail]);
}

function concatPcm(chunks: readonly Float32Array[], totalSamples: number): Float32Array {
  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

export async function gunzipBuffer(
  buffer: ArrayBuffer,
  DecompressionStreamCtor: typeof DecompressionStream | undefined = globalThis.DecompressionStream
): Promise<ArrayBuffer> {
  const header = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (header[0] !== 0x1f || header[1] !== 0x8b) return buffer;
  if (typeof DecompressionStreamCtor !== "function") {
    throw new Error("Gzip decompression is unavailable");
  }
  const body = new Response(buffer).body;
  if (!body) throw new Error("Gzip decompression stream is unavailable");
  return new Response(body.pipeThrough(new DecompressionStreamCtor("gzip"))).arrayBuffer();
}

export async function fetchCachedBuffer(
  url: string,
  options: { cacheStorage?: CacheStorage | null; fetchImpl?: typeof fetch } = {}
): Promise<ArrayBuffer> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const cacheStorage =
    options.cacheStorage === undefined
      ? typeof caches === "object" && caches !== null
        ? caches
        : null
      : options.cacheStorage;

  let cache: Cache | null = null;
  try {
    cache = cacheStorage ? await cacheStorage.open(CACHE_NAME) : null;
    const hit = cache ? await cache.match(url) : null;
    if (hit) return hit.arrayBuffer();
  } catch {
    cache = null;
  }

  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  try {
    if (cache && typeof response.clone === "function") await cache.put(url, response.clone());
  } catch {
    // Ignore Cache Storage quota or private-mode errors.
  }
  return response.arrayBuffer();
}

async function loadWasmBytes(options: CreateTinyAsrEngineOptions): Promise<ArrayBuffer> {
  const validate =
    options.validateWasm ??
    ((bytes: BufferSource) =>
      typeof WebAssembly === "object" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(bytes));

  try {
    const relaxed = await fetchCachedBuffer(WASM_URLS.relaxed, options);
    if (validate(relaxed)) return relaxed;
  } catch {
    // Fall back to standard SIMD128 build.
  }
  const standard = await fetchCachedBuffer(WASM_URLS.standard, options);
  if (!validate(standard)) throw new Error("WebAssembly runtime is incompatible with TinyASR");
  return standard;
}

async function defaultInstantiateWasm(wasmBytes: ArrayBuffer): Promise<TinyAsrWasmExports> {
  if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") {
    throw new Error("WebAssembly is unavailable");
  }
  const { instance } = await WebAssembly.instantiate(wasmBytes, {
    env: { now: () => performance.now() / 1000 },
  });
  return instance.exports as unknown as TinyAsrWasmExports;
}

export function createTinyAsrEngine(options: CreateTinyAsrEngineOptions = {}): TinyAsrEngine {
  const baseUrl = (options.modelBaseUrl ?? MODEL_BASE_URL).replace(/\/?$/, "/");
  const instantiateWasm = options.instantiateWasm ?? defaultInstantiateWasm;

  let ex: TinyAsrWasmExports | null = null;
  let vadBytes: Uint8Array | null = null;
  let lidHandle = 0;
  let initPromise: Promise<TinyAsrWasmExports> | null = null;
  let stream: StreamState | null = null;
  const models = new Map<TinyAsrLanguage, number>();
  const modelLoads = new Map<TinyAsrLanguage, Promise<void>>();

  async function fetchModelBytes(fileName: string): Promise<Uint8Array> {
    const raw = await fetchCachedBuffer(`${baseUrl}${fileName}`, options);
    return new Uint8Array(await gunzipBuffer(raw, options.DecompressionStreamCtor));
  }

  function loadLid(wasm: TinyAsrWasmExports, lidData: Uint8Array, vadData: Uint8Array): number {
    const [lp, ll] = allocBytes(wasm.memory, wasm.tinylid_alloc, lidData);
    let handle = 0;
    try {
      handle = wasm.tinylid_load(lp, ll);
    } finally {
      wasm.tinylid_dealloc(lp, ll);
    }
    if (!handle) throw new Error("Could not load TinyLID model");

    const [vp, vl] = allocBytes(wasm.memory, wasm.tinylid_alloc, vadData);
    try {
      if (wasm.tinylid_set_vad(handle, vp, vl) !== 0) {
        wasm.tinylid_free(handle);
        throw new Error("Could not attach Silero VAD to TinyLID");
      }
    } finally {
      wasm.tinylid_dealloc(vp, vl);
    }
    return handle;
  }

  function ensureInit(): Promise<TinyAsrWasmExports> {
    if (ex) return Promise.resolve(ex);
    if (!initPromise) {
      initPromise = (async () => {
        const [wasmBytes, vad, lid] = await Promise.all([
          loadWasmBytes(options),
          fetchModelBytes(MODEL_FILES.vad),
          fetchModelBytes(MODEL_FILES.lid),
        ]);
        const wasm = await instantiateWasm(wasmBytes);
        lidHandle = loadLid(wasm, lid, vad);
        vadBytes = vad;
        ex = wasm;
        return wasm;
      })().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  }

  async function ensureModel(wasm: TinyAsrWasmExports, lang: TinyAsrLanguage): Promise<number> {
    const existing = models.get(lang);
    if (existing) return existing;

    let pending = modelLoads.get(lang);
    if (!pending) {
      pending = (async () => {
        const data = await fetchModelBytes(MODEL_FILES[lang]);
        if (!vadBytes) throw new Error("Silero VAD is not initialized");
        const [mp, ml] = allocBytes(wasm.memory, wasm.tinyasr_alloc, data);
        const [vp, vl] = allocBytes(wasm.memory, wasm.tinyasr_alloc, vadBytes);
        const errPtr = wasm.tinyasr_alloc(ERROR_BUF_BYTES);
        try {
          new Uint8Array(wasm.memory.buffer, errPtr, ERROR_BUF_BYTES).fill(0);
          const handle = wasm.tinyasr_load(mp, ml, vp, vl, errPtr, ERROR_BUF_BYTES);
          if (!handle) {
            throw new Error(readCString(wasm.memory, errPtr) || `Could not load TinyASR model for ${lang}`);
          }
          models.set(lang, handle);
        } finally {
          wasm.tinyasr_dealloc(mp, ml);
          wasm.tinyasr_dealloc(vp, vl);
          wasm.tinyasr_dealloc(errPtr, ERROR_BUF_BYTES);
        }
      })().finally(() => {
        modelLoads.delete(lang);
      });
      modelLoads.set(lang, pending);
    }
    await pending;
    return models.get(lang)!;
  }

  function detectLanguage(wasm: TinyAsrWasmExports, pcm: Float32Array): TinyAsrLanguage {
    if (!lidHandle || pcm.length === 0) return DEFAULT_LANGUAGE;
    const pcmBytes = pcm.length * 4;
    const pcmPtr = wasm.tinylid_alloc(pcmBytes);
    const [cp, cl] = allocBytes(wasm.memory, wasm.tinylid_alloc, textEncoder.encode("fi,en\0"));
    const outPtr = wasm.tinylid_alloc(LANG_BUF_BYTES);
    const probPtr = wasm.tinylid_alloc(4);
    try {
      new Float32Array(wasm.memory.buffer, pcmPtr, pcm.length).set(pcm);
      new Uint8Array(wasm.memory.buffer, outPtr, LANG_BUF_BYTES).fill(0);
      new Float32Array(wasm.memory.buffer, probPtr, 1)[0] = 0;
      const rc = wasm.tinylid_detect(lidHandle, pcmPtr, pcm.length, cp, outPtr, LANG_BUF_BYTES, probPtr);
      return selectTinyAsrLanguage({
        detected: rc === 1,
        lang: rc === 1 ? readCString(wasm.memory, outPtr) : "",
        probability: new Float32Array(wasm.memory.buffer, probPtr, 1)[0] ?? 0,
      });
    } finally {
      wasm.tinylid_dealloc(pcmPtr, pcmBytes);
      wasm.tinylid_dealloc(cp, cl);
      wasm.tinylid_dealloc(outPtr, LANG_BUF_BYTES);
      wasm.tinylid_dealloc(probPtr, 4);
    }
  }

  function openSession(wasm: TinyAsrWasmExports, modelHandle: number, lang: TinyAsrLanguage): number {
    const [lp, ll] = allocBytes(wasm.memory, wasm.tinyasr_alloc, textEncoder.encode(`${lang}\0`));
    const errPtr = wasm.tinyasr_alloc(ERROR_BUF_BYTES);
    try {
      new Uint8Array(wasm.memory.buffer, errPtr, ERROR_BUF_BYTES).fill(0);
      const handle = wasm.tinyasr_session_new(
        modelHandle,
        lp,
        wasm.tinyasr_clock(),
        BEAM_WIDTH,
        0,
        errPtr,
        ERROR_BUF_BYTES
      );
      if (!handle) {
        throw new Error(readCString(wasm.memory, errPtr) || `Could not start TinyASR session for ${lang}`);
      }
      return handle;
    } finally {
      wasm.tinyasr_dealloc(lp, ll);
      wasm.tinyasr_dealloc(errPtr, ERROR_BUF_BYTES);
    }
  }

  function pushSessionChunk(wasm: TinyAsrWasmExports, active: StreamState, pcm: Float32Array): string {
    if (pcm.length === 0) return formatTinyAsrWords([active.committed, active.open, active.tail]);
    const byteLen = pcm.length * 4;
    const ptr = wasm.tinyasr_alloc(byteLen);
    try {
      new Float32Array(wasm.memory.buffer, ptr, pcm.length).set(pcm);
      const rawJson = readCString(wasm.memory, wasm.tinyasr_session_push(active.handle, ptr, pcm.length));
      return applyEvents(active, rawJson);
    } finally {
      wasm.tinyasr_dealloc(ptr, byteLen);
    }
  }

  function clearStream(): void {
    if (stream && ex) ex.tinyasr_session_free(stream.handle);
    stream = null;
  }

  async function switchLanguage(
    wasm: TinyAsrWasmExports,
    active: StreamState,
    nextLang: TinyAsrLanguage
  ): Promise<string> {
    const modelHandle = await ensureModel(wasm, nextLang);
    wasm.tinyasr_session_free(active.handle);
    active.language = nextLang;
    active.handle = openSession(wasm, modelHandle, nextLang);
    active.committed = [];
    active.open = [];
    active.tail = [];
    let partial = "";
    for (const chunk of active.chunks) partial = pushSessionChunk(wasm, active, chunk);
    return partial;
  }

  return {
    cancelStream: clearStream,

    dispose() {
      clearStream();
      if (ex) {
        for (const handle of models.values()) ex.tinyasr_free(handle);
        if (lidHandle) ex.tinylid_free(lidHandle);
      }
      models.clear();
      modelLoads.clear();
      lidHandle = 0;
      vadBytes = null;
      initPromise = null;
      ex = null;
    },

    async finishStream() {
      if (!stream || !ex) return { language: DEFAULT_LANGUAGE, transcript: "" };
      const wasm = ex;
      const active = stream;
      try {
        if (!active.languageChecked && active.totalSamples > 0) {
          active.languageChecked = true;
          const detected = detectLanguage(wasm, concatPcm(active.chunks, active.totalSamples));
          if (detected !== active.language) await switchLanguage(wasm, active, detected);
        }
        const rawJson = readCString(wasm.memory, wasm.tinyasr_session_finish(active.handle));
        return { language: active.language, transcript: applyEvents(active, rawJson) };
      } finally {
        clearStream();
      }
    },

    async pushStream(pcm) {
      const wasm = await ensureInit();
      if (!stream) {
        const modelHandle = await ensureModel(wasm, DEFAULT_LANGUAGE);
        stream = {
          chunks: [],
          committed: [],
          handle: openSession(wasm, modelHandle, DEFAULT_LANGUAGE),
          language: DEFAULT_LANGUAGE,
          languageChecked: false,
          open: [],
          tail: [],
          totalSamples: 0,
        };
      }
      if (pcm.length > 0) {
        stream.chunks.push(pcm.slice());
        stream.totalSamples += pcm.length;
      }
      if (!stream.languageChecked && stream.totalSamples >= STREAM_LID_MIN_SAMPLES) {
        stream.languageChecked = true;
        const detected = detectLanguage(wasm, concatPcm(stream.chunks, stream.totalSamples));
        if (detected !== stream.language) {
          return { language: detected, partial: await switchLanguage(wasm, stream, detected) };
        }
      }
      return { language: stream.language, partial: pushSessionChunk(wasm, stream, pcm) };
    },

    async startStream() {
      clearStream();
      const wasm = await ensureInit();
      const modelHandle = await ensureModel(wasm, DEFAULT_LANGUAGE);
      stream = {
        chunks: [],
        committed: [],
        handle: openSession(wasm, modelHandle, DEFAULT_LANGUAGE),
        language: DEFAULT_LANGUAGE,
        languageChecked: false,
        open: [],
        tail: [],
        totalSamples: 0,
      };
      return DEFAULT_LANGUAGE;
    },
  };
}

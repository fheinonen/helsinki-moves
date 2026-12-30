import { TINYASR_CACHE_NAME, TINYASR_WASM_URLS } from "@client/services/tinyasr-config";

export interface TinyAsrAssetFetchOptions {
  cacheName?: string;
  cacheStorage?: CacheStorage | null;
  fetchImpl?: typeof fetch;
}

export interface LoadTinyAsrWasmOptions extends TinyAsrAssetFetchOptions {
  validateWasm?: (bytes: BufferSource) => boolean;
  wasmUrls?: {
    relaxed: string;
    standard: string;
  };
}

function isGzipBytes(buffer: ArrayBuffer): boolean {
  const header = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  return header[0] === 0x1f && header[1] === 0x8b;
}

export async function gunzipBuffer(
  buffer: ArrayBuffer,
  DecompressionStreamCtor: typeof DecompressionStream | undefined = globalThis.DecompressionStream
): Promise<ArrayBuffer> {
  if (!isGzipBytes(buffer)) {
    return buffer;
  }
  if (typeof DecompressionStreamCtor !== "function") {
    throw new Error("Gzip decompression is unavailable");
  }

  const body = new Response(buffer).body;
  if (!body) {
    throw new Error("Gzip decompression stream is unavailable");
  }
  const stream = body.pipeThrough(new DecompressionStreamCtor("gzip"));
  return new Response(stream).arrayBuffer();
}

async function openModelCache(
  cacheStorage: CacheStorage | null | undefined,
  cacheName: string
): Promise<Cache | null> {
  if (!cacheStorage || typeof cacheStorage.open !== "function") {
    return null;
  }
  try {
    return await cacheStorage.open(cacheName);
  } catch {
    return null;
  }
}

async function readCachedResponse(cache: Cache | null, url: string): Promise<Response | null> {
  if (!cache) {
    return null;
  }
  try {
    return (await cache.match(url)) ?? null;
  } catch {
    return null;
  }
}

async function writeCachedResponse(cache: Cache | null, url: string, response: Response): Promise<void> {
  if (!cache || typeof response.clone !== "function") {
    return;
  }
  try {
    await cache.put(url, response.clone());
  } catch {
    // Ignore Cache Storage quota or private-mode failures.
  }
}

function resolveDefaultCacheStorage(): CacheStorage | null {
  return typeof caches === "object" && caches !== null ? caches : null;
}

export async function fetchCachedBuffer(
  url: string,
  options: TinyAsrAssetFetchOptions = {}
): Promise<ArrayBuffer> {
  const cacheName = options.cacheName ?? TINYASR_CACHE_NAME;
  const cacheStorage =
    options.cacheStorage === undefined ? resolveDefaultCacheStorage() : options.cacheStorage;
  const fetchImpl = options.fetchImpl ?? fetch;

  const cache = await openModelCache(cacheStorage, cacheName);
  const cached = await readCachedResponse(cache, url);
  if (cached) {
    return cached.arrayBuffer();
  }

  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  }

  await writeCachedResponse(cache, url, response);
  return response.arrayBuffer();
}

export async function loadTinyAsrWasm(
  options: LoadTinyAsrWasmOptions = {}
): Promise<ArrayBuffer> {
  const wasmUrls = options.wasmUrls ?? TINYASR_WASM_URLS;
  const validateWasm =
    options.validateWasm ??
    ((bytes: BufferSource) =>
      typeof WebAssembly === "object" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(bytes));

  try {
    const relaxedBytes = await fetchCachedBuffer(wasmUrls.relaxed, options);
    if (validateWasm(relaxedBytes)) {
      return relaxedBytes;
    }
  } catch {
    // Fall back to standard SIMD128 build.
  }

  const standardBytes = await fetchCachedBuffer(wasmUrls.standard, options);
  if (!validateWasm(standardBytes)) {
    throw new Error("WebAssembly runtime is incompatible with TinyASR");
  }
  return standardBytes;
}

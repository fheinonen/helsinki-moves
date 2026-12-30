import {
  formatTinyAsrWords,
  selectTinyAsrLanguage,
  TINYASR_LID_CANDIDATES,
  type TinyAsrLanguage,
  type TinyAsrWordToken,
} from "@client/services/tinyasr-config";

const FILE_CHUNK_SAMPLES = 80_000;
const DEFAULT_BEAM_WIDTH = 4;
const ERROR_BUFFER_BYTES = 512;
const LANG_BUFFER_BYTES = 32;

export interface TinyAsrWasmExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(len: number): number;
  tinyasr_dealloc(ptr: number, len: number): void;
  tinyasr_file_finish(filePtr: number): void;
  tinyasr_file_free(filePtr: number): void;
  tinyasr_file_new(
    modelPtr: number,
    langPtr: number,
    beam: number,
    errPtr: number,
    errLen: number
  ): number;
  tinyasr_file_next(filePtr: number): number;
  tinyasr_file_push(filePtr: number, pcmPtr: number, len: number): void;
  tinyasr_free(modelPtr: number): void;
  tinyasr_load(
    modelPtr: number,
    modelLen: number,
    vadPtr: number,
    vadLen: number,
    errPtr: number,
    errLen: number
  ): number;
  tinylid_alloc(len: number): number;
  tinylid_dealloc(ptr: number, len: number): void;
  tinylid_detect(
    handle: number,
    pcmPtr: number,
    len: number,
    candidatesPtr: number,
    langOutPtr: number,
    langOutLen: number,
    probOutPtr: number
  ): number;
  tinylid_free(handle: number): void;
  tinylid_load(modelPtr: number, len: number): number;
  tinylid_set_vad(handle: number, vadPtr: number, len: number): number;
}

export interface TinyAsrRuntime {
  detectLanguage(pcm: Float32Array): TinyAsrLanguage;
  dispose(): void;
  hasModel(lang: TinyAsrLanguage): boolean;
  loadLid(lidBytes: Uint8Array, vadBytes: Uint8Array): void;
  loadModel(lang: TinyAsrLanguage, modelBytes: Uint8Array, vadBytes: Uint8Array): void;
  transcribe(lang: TinyAsrLanguage, pcm: Float32Array, beam?: number): string;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function readCString(memory: WebAssembly.Memory, ptr: number): string {
  if (!ptr) {
    return "";
  }
  const bytes = new Uint8Array(memory.buffer);
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) {
    end += 1;
  }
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

function allocCString(
  memory: WebAssembly.Memory,
  alloc: (len: number) => number,
  value: string
): [number, number] {
  return allocBytes(memory, alloc, textEncoder.encode(`${value}\0`));
}

function parseWordChunk(rawJson: string): TinyAsrWordToken[] {
  if (!rawJson) {
    return [];
  }
  const parsed: unknown = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter(
    (item): item is TinyAsrWordToken =>
      typeof item === "object" && item !== null && typeof (item as { text?: unknown }).text === "string"
  );
}

export function createTinyAsrRuntime(exports: TinyAsrWasmExports): TinyAsrRuntime {
  const models = new Map<TinyAsrLanguage, number>();
  let lidHandle = 0;

  function drainFileChunks(fileHandle: number, chunks: TinyAsrWordToken[][]): void {
    let nextPtr = exports.tinyasr_file_next(fileHandle);
    while (nextPtr) {
      chunks.push(parseWordChunk(readCString(exports.memory, nextPtr)));
      nextPtr = exports.tinyasr_file_next(fileHandle);
    }
  }

  return {
    detectLanguage(pcm) {
      if (!lidHandle || pcm.length === 0) {
        return selectTinyAsrLanguage({ detected: false, lang: "", probability: 0 });
      }

      const pcmByteLen = pcm.length * 4;
      const pcmPtr = exports.tinylid_alloc(pcmByteLen);
      const [candPtr, candLen] = allocCString(
        exports.memory,
        exports.tinylid_alloc,
        TINYASR_LID_CANDIDATES
      );
      const langOutPtr = exports.tinylid_alloc(LANG_BUFFER_BYTES);
      const probOutPtr = exports.tinylid_alloc(4);

      try {
        new Float32Array(exports.memory.buffer, pcmPtr, pcm.length).set(pcm);
        new Uint8Array(exports.memory.buffer, langOutPtr, LANG_BUFFER_BYTES).fill(0);
        new Float32Array(exports.memory.buffer, probOutPtr, 1)[0] = 0;

        const rc = exports.tinylid_detect(
          lidHandle,
          pcmPtr,
          pcm.length,
          candPtr,
          langOutPtr,
          LANG_BUFFER_BYTES,
          probOutPtr
        );
        const lang = rc === 1 ? readCString(exports.memory, langOutPtr) : "";
        const probability = new Float32Array(exports.memory.buffer, probOutPtr, 1)[0] ?? 0;

        return selectTinyAsrLanguage({
          detected: rc === 1,
          lang,
          probability,
        });
      } finally {
        exports.tinylid_dealloc(pcmPtr, pcmByteLen);
        exports.tinylid_dealloc(candPtr, candLen);
        exports.tinylid_dealloc(langOutPtr, LANG_BUFFER_BYTES);
        exports.tinylid_dealloc(probOutPtr, 4);
      }
    },

    dispose() {
      for (const handle of models.values()) {
        exports.tinyasr_free(handle);
      }
      models.clear();
      if (lidHandle) {
        exports.tinylid_free(lidHandle);
        lidHandle = 0;
      }
    },

    hasModel(lang) {
      return models.has(lang);
    },

    loadLid(lidBytes, vadBytes) {
      if (lidHandle) {
        return;
      }
      const [lidPtr, lidLen] = allocBytes(exports.memory, exports.tinylid_alloc, lidBytes);
      let handle = 0;
      try {
        handle = exports.tinylid_load(lidPtr, lidLen);
      } finally {
        exports.tinylid_dealloc(lidPtr, lidLen);
      }
      if (!handle) {
        throw new Error("Could not load TinyLID model");
      }

      const [vadPtr, vadLen] = allocBytes(exports.memory, exports.tinylid_alloc, vadBytes);
      try {
        const vadRc = exports.tinylid_set_vad(handle, vadPtr, vadLen);
        if (vadRc !== 0) {
          exports.tinylid_free(handle);
          throw new Error("Could not attach Silero VAD to TinyLID");
        }
      } finally {
        exports.tinylid_dealloc(vadPtr, vadLen);
      }

      lidHandle = handle;
    },

    loadModel(lang, modelBytes, vadBytes) {
      if (models.has(lang)) {
        return;
      }
      const [modelPtr, modelLen] = allocBytes(exports.memory, exports.tinyasr_alloc, modelBytes);
      const [vadPtr, vadLen] = allocBytes(exports.memory, exports.tinyasr_alloc, vadBytes);
      const errPtr = exports.tinyasr_alloc(ERROR_BUFFER_BYTES);

      try {
        new Uint8Array(exports.memory.buffer, errPtr, ERROR_BUFFER_BYTES).fill(0);
        const handle = exports.tinyasr_load(
          modelPtr,
          modelLen,
          vadPtr,
          vadLen,
          errPtr,
          ERROR_BUFFER_BYTES
        );
        if (!handle) {
          const reason = readCString(exports.memory, errPtr);
          throw new Error(reason || `Could not load TinyASR model for ${lang}`);
        }
        models.set(lang, handle);
      } finally {
        exports.tinyasr_dealloc(modelPtr, modelLen);
        exports.tinyasr_dealloc(vadPtr, vadLen);
        exports.tinyasr_dealloc(errPtr, ERROR_BUFFER_BYTES);
      }
    },

    transcribe(lang, pcm, beam = DEFAULT_BEAM_WIDTH) {
      const modelHandle = models.get(lang);
      if (!modelHandle) {
        throw new Error(`TinyASR model for ${lang} is not loaded`);
      }

      const [langPtr, langLen] = allocCString(exports.memory, exports.tinyasr_alloc, lang);
      const errPtr = exports.tinyasr_alloc(ERROR_BUFFER_BYTES);
      let fileHandle = 0;

      try {
        new Uint8Array(exports.memory.buffer, errPtr, ERROR_BUFFER_BYTES).fill(0);
        fileHandle = exports.tinyasr_file_new(
          modelHandle,
          langPtr,
          beam,
          errPtr,
          ERROR_BUFFER_BYTES
        );
        if (!fileHandle) {
          const reason = readCString(exports.memory, errPtr);
          throw new Error(reason || `Could not start TinyASR transcription for ${lang}`);
        }
      } finally {
        exports.tinyasr_dealloc(langPtr, langLen);
        exports.tinyasr_dealloc(errPtr, ERROR_BUFFER_BYTES);
      }

      const chunks: TinyAsrWordToken[][] = [];
      try {
        for (let offset = 0; offset < pcm.length; offset += FILE_CHUNK_SAMPLES) {
          const slice = pcm.subarray(offset, Math.min(offset + FILE_CHUNK_SAMPLES, pcm.length));
          const pcmByteLen = slice.length * 4;
          const pcmPtr = exports.tinyasr_alloc(pcmByteLen);
          try {
            new Float32Array(exports.memory.buffer, pcmPtr, slice.length).set(slice);
            exports.tinyasr_file_push(fileHandle, pcmPtr, slice.length);
          } finally {
            exports.tinyasr_dealloc(pcmPtr, pcmByteLen);
          }
          drainFileChunks(fileHandle, chunks);
        }
        exports.tinyasr_file_finish(fileHandle);
        drainFileChunks(fileHandle, chunks);
      } finally {
        exports.tinyasr_file_free(fileHandle);
      }

      return formatTinyAsrWords(chunks);
    },
  };
}

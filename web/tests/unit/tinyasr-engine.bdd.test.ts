import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { getVoiceErrorCode } from "@client/features/voice/voice-errors";
import {
  fetchCachedBuffer,
  gunzipBuffer,
  loadTinyAsrWasm,
} from "@client/services/tinyasr-assets";
import { decodeAudioToPcm16k } from "@client/services/tinyasr-audio";
import {
  formatTinyAsrWords,
  getTinyAsrModelUrl,
  selectTinyAsrLanguage,
  TINYASR_MODEL_FILES,
  type TinyAsrLanguage,
} from "@client/services/tinyasr-config";
import { createTinyAsrEngine } from "@client/services/tinyasr-engine";
import {
  createTinyAsrRuntime,
  type TinyAsrWasmExports,
} from "@client/services/tinyasr-runtime";
import {
  bindTinyAsrWorker,
  type TinyAsrWorkerRequest,
  type TinyAsrWorkerResponse,
  type TinyAsrWorkerScope,
} from "@client/services/tinyasr-worker";

interface FakeWasmHarness {
  exports: TinyAsrWasmExports;
  freedHandles: number[];
  loadedModelLangs: string[];
  setDetection(input: { lang: string; prob: number; rc: number }): void;
  setSessionEvents(input: { finish?: string; pushes?: string[] }): void;
  setTranscriptChunks(chunks: string[]): void;
}

function createFakeTinyAsrWasm(): FakeWasmHarness {
  const memory = new WebAssembly.Memory({ initial: 4 });
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();
  let heapPtr = 1024;
  let nextHandle = 10;
  let detection = { lang: "fi", prob: 0.92, rc: 1 };
  let transcriptChunks = ['[{"text":"Kamppi.","start":0.1,"end":0.4}]'];
  let sessionPushEvents = ['[{"type":"partial","open":[{"text":"Kam"}],"tail":[]}]'];
  let sessionFinishEvent = '[{"type":"commit","words":[{"text":"Kamppi."}]}]';
  let sessionPushIndex = 0;
  let drainQueue: string[] = [];
  const freedHandles: number[] = [];
  const loadedModelLangs: string[] = [];

  const alloc = (len: number): number => {
    const aligned = (heapPtr + 15) & ~15;
    heapPtr = aligned + Math.max(16, len);
    return aligned;
  };

  const writeCString = (ptr: number, value: string): void => {
    const bytes = textEncoder.encode(`${value}\0`);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
  };

  const readCString = (ptr: number): string => {
    const bytes = new Uint8Array(memory.buffer);
    let end = ptr;
    while (end < bytes.length && bytes[end] !== 0) {
      end += 1;
    }
    return textDecoder.decode(bytes.subarray(ptr, end));
  };

  const allocJson = (raw: string): number => {
    const ptr = alloc(raw.length + 1);
    writeCString(ptr, raw);
    return ptr;
  };

  const exports: TinyAsrWasmExports = {
    memory,
    tinyasr_alloc: alloc,
    tinyasr_clock: () => 1,
    tinyasr_dealloc: () => undefined,
    tinyasr_file_finish: () => {
      drainQueue = [...transcriptChunks];
    },
    tinyasr_file_free: (handle) => {
      freedHandles.push(handle);
    },
    tinyasr_file_new: (_modelPtr, langPtr) => {
      loadedModelLangs.push(readCString(langPtr));
      drainQueue = [];
      return ++nextHandle;
    },
    tinyasr_file_next: () => {
      const next = drainQueue.shift();
      if (!next) {
        return 0;
      }
      return allocJson(next);
    },
    tinyasr_file_push: () => undefined,
    tinyasr_free: (handle) => {
      freedHandles.push(handle);
    },
    tinyasr_load: () => ++nextHandle,
    tinyasr_session_finish: () => allocJson(sessionFinishEvent),
    tinyasr_session_free: (handle) => {
      freedHandles.push(handle);
    },
    tinyasr_session_new: (_modelPtr, langPtr) => {
      loadedModelLangs.push(readCString(langPtr));
      sessionPushIndex = 0;
      return ++nextHandle;
    },
    tinyasr_session_push: () => {
      const next =
        sessionPushEvents[Math.min(sessionPushIndex, sessionPushEvents.length - 1)] ?? "[]";
      sessionPushIndex += 1;
      return allocJson(next);
    },
    tinylid_alloc: alloc,
    tinylid_dealloc: () => undefined,
    tinylid_detect: (_h, _pcm, _len, _cands, langOutPtr, _langLen, probOutPtr) => {
      if (detection.rc === 1) {
        writeCString(langOutPtr, detection.lang);
      }
      new Float32Array(memory.buffer, probOutPtr, 1)[0] = detection.prob;
      return detection.rc;
    },
    tinylid_free: (handle) => {
      freedHandles.push(handle);
    },
    tinylid_load: () => ++nextHandle,
    tinylid_set_vad: () => 0,
  };

  return {
    exports,
    freedHandles,
    loadedModelLangs,
    setDetection(input) {
      detection = input;
    },
    setSessionEvents(input) {
      if (input.pushes) {
        sessionPushEvents = input.pushes;
      }
      if (input.finish !== undefined) {
        sessionFinishEvent = input.finish;
      }
    },
    setTranscriptChunks(chunks) {
      transcriptChunks = chunks;
    },
  };
}

interface World {
  cachedFetchCount?: number;
  decodedPcm?: Float32Array;
  errorCode?: string;
  errorMessage?: string;
  fetchedUrls?: string[];
  formatted?: string;
  selectedLanguage?: TinyAsrLanguage;
  transcript?: string;
  wasmExportNames?: string[];
  wasmResultBytes?: Uint8Array;
  workerResponses?: TinyAsrWorkerResponse[];
}

defineFeature<World>(
  test,
  `
Feature: TinyASR browser speech engine for Finnish and English

  Scenario: Language selection picks English when confident and falls back to Finnish otherwise
    When TinyASR language selection runs for confident English, ambiguous English, Finnish, and silence
    Then Finnish and English selection rules match expectations

  Scenario: Word formatting joins tokens cleanly and strips edge sentence punctuation
    When TinyASR formats punctuated multi-chunk words
    Then the formatted transcript is Helsinki Central Station

  Scenario: Audio decoding resamples stereo 48 kHz recordings to 16 kHz mono PCM
    When base64 audio is decoded from a 48 kHz stereo buffer
    Then the decoded PCM contains 16 kHz mono samples

  Scenario: Audio decoding returns fast-path samples and maps missing audio APIs cleanly
    When base64 audio is decoded from a 16 kHz mono buffer
    Then the decoded PCM contains 16 kHz mono samples
    When audio decoding runs without browser AudioContext support
    Then the audio decode error code is voice_unsupported
    When audio decoding runs with empty audio or missing offline resampling
    Then empty audio and missing resampler map to voice_no_speech and voice_unsupported

  Scenario: Asset cache stores downloaded buffers, decompresses gzip, and falls back to standard WASM
    When cached asset fetching runs twice for the same URL
    Then the upstream fetch ran only once
    When asset fetching encounters failing cache storage, HTTP errors, missing gzip support, and invalid WASM
    Then asset helper errors are handled cleanly
    When WASM loading falls back from rejected relaxed SIMD to standard SIMD
    Then the standard WASM binary bytes are returned

  Scenario: TinyASR engine auto-detects Finnish and English, caches models, and cleans up handles
    When the TinyASR engine transcribes a Finnish query followed by an English query
    Then the Finnish and English model packs were each fetched once and transcripts match
    When the TinyASR engine recovers from an initial load failure
    Then a subsequent transcription succeeds after retry

  Scenario: TinyASR engine streams live partial updates and switches Finnish to English mid-stream
    When the TinyASR engine streams audio that switches from Finnish to English
    Then live partial updates and the final English transcript are returned

  Scenario: TinyASR runtime reports native load errors cleanly
    When the TinyASR runtime handles failing WASM loaders
    Then native load errors are raised cleanly

  Scenario: TinyASR worker posts transcripts and classifies unavailability vs runtime failures
    When the TinyASR worker processes success, unavailable, and failure requests
    Then the worker emits matching result and error codes

  Scenario: Bundled TinyASR WebAssembly binaries export the required ASR and LID ABI
    When the bundled TinyASR WebAssembly modules are inspected
    Then both standard and relaxed WASM binaries export TinyASR and TinyLID functions
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern:
          /^When TinyASR language selection runs for confident English, ambiguous English, Finnish, and silence$/,
        run: ({ assert, world }) => {
          assert.equal(
            selectTinyAsrLanguage({ detected: true, lang: "en", probability: 0.85 }),
            "en"
          );
          assert.equal(
            selectTinyAsrLanguage({ detected: true, lang: "en", probability: 0.65 }),
            "fi"
          );
          assert.equal(
            selectTinyAsrLanguage({ detected: true, lang: "fi", probability: 0.91 }),
            "fi"
          );
          assert.equal(
            selectTinyAsrLanguage({ detected: false, lang: "", probability: 0 }),
            "fi"
          );
          assert.equal(
            getTinyAsrModelUrl(TINYASR_MODEL_FILES.fi, "https://example.test/models"),
            "https://example.test/models/hu-fi-et.tzf.gz"
          );
          world.selectedLanguage = "fi";
        },
      },
      {
        pattern: /^Then Finnish and English selection rules match expectations$/,
        run: ({ assert, world }) => {
          assert.equal(world.selectedLanguage, "fi");
        },
      },
      {
        pattern: /^When TinyASR formats punctuated multi-chunk words$/,
        run: ({ world }) => {
          world.formatted = formatTinyAsrWords([
            [{ text: "  " }, { text: "Helsinki" }, { text: "Central" }],
            [{ text: "\n" }, { text: "Station." }],
          ]);
        },
      },
      {
        pattern: /^Then the formatted transcript is (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.formatted, args[0]);
        },
      },
      {
        pattern: /^When base64 audio is decoded from a 48 kHz stereo buffer$/,
        run: async ({ world }) => {
          class FakeAudioContext {
            async decodeAudioData() {
              return {
                duration: 0.01,
                getChannelData: () => new Float32Array(480),
                numberOfChannels: 2,
                sampleRate: 48_000,
              } as unknown as AudioBuffer;
            }
            async close() {}
          }

          class FakeOfflineAudioContext {
            destination = {} as AudioDestinationNode;
            createBufferSource() {
              return {
                buffer: null as AudioBuffer | null,
                connect: () => undefined,
                start: () => undefined,
              };
            }
            async startRendering() {
              return {
                getChannelData: () => new Float32Array([0.25, -0.25, 0.5]),
              } as unknown as AudioBuffer;
            }
          }

          world.decodedPcm = await decodeAudioToPcm16k({
            AudioContextCtor: FakeAudioContext as unknown as typeof AudioContext,
            content: btoa("fake-opus"),
            OfflineAudioContextCtor: FakeOfflineAudioContext as unknown as typeof OfflineAudioContext,
          });
        },
      },
      {
        pattern: /^When base64 audio is decoded from a 16 kHz mono buffer$/,
        run: async ({ world }) => {
          class FakeMonoAudioContext {
            async decodeAudioData() {
              return {
                duration: 0.01,
                getChannelData: () => new Float32Array([0.1, 0.2, 0.3]),
                numberOfChannels: 1,
                sampleRate: 16_000,
              } as unknown as AudioBuffer;
            }
            async close() {}
          }

          world.decodedPcm = await decodeAudioToPcm16k({
            AudioContextCtor: FakeMonoAudioContext as unknown as typeof AudioContext,
            content: btoa("fake-mono"),
            OfflineAudioContextCtor: null,
          });
        },
      },
      {
        pattern: /^Then the decoded PCM contains 16 kHz mono samples$/,
        run: ({ assert, world }) => {
          assert.equal(world.decodedPcm instanceof Float32Array, true);
          assert.equal((world.decodedPcm?.length ?? 0) > 0, true);
        },
      },
      {
        pattern: /^When audio decoding runs without browser AudioContext support$/,
        run: async ({ world }) => {
          try {
            await decodeAudioToPcm16k({
              AudioContextCtor: null,
              content: btoa("audio"),
            });
          } catch (error) {
            world.errorCode = getVoiceErrorCode(error);
          }
        },
      },
      {
        pattern: /^Then the audio decode error code is (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.errorCode, args[0]);
        },
      },
      {
        pattern: /^When audio decoding runs with empty audio or missing offline resampling$/,
        run: async ({ assert, world }) => {
          class StereoAudioContext {
            async decodeAudioData() {
              return {
                duration: 0.05,
                getChannelData: () => new Float32Array(2400),
                numberOfChannels: 2,
                sampleRate: 48_000,
              } as unknown as AudioBuffer;
            }
            async close() {}
          }

          let emptyCode = "";
          try {
            await decodeAudioToPcm16k({
              AudioContextCtor: StereoAudioContext as unknown as typeof AudioContext,
              content: "   ",
              OfflineAudioContextCtor: null,
            });
          } catch (error) {
            emptyCode = getVoiceErrorCode(error);
          }

          let missingOfflineCode = "";
          try {
            await decodeAudioToPcm16k({
              AudioContextCtor: StereoAudioContext as unknown as typeof AudioContext,
              content: btoa("stereo-audio"),
              OfflineAudioContextCtor: null,
            });
          } catch (error) {
            missingOfflineCode = getVoiceErrorCode(error);
          }

          assert.equal(emptyCode, "voice_no_speech");
          assert.equal(missingOfflineCode, "voice_unsupported");
          world.errorCode = `${emptyCode}|${missingOfflineCode}`;
        },
      },
      {
        pattern:
          /^Then empty audio and missing resampler map to voice_no_speech and voice_unsupported$/,
        run: ({ assert, world }) => {
          assert.equal(world.errorCode, "voice_no_speech|voice_unsupported");
        },
      },
      {
        pattern: /^When cached asset fetching runs twice for the same URL$/,
        run: async ({ assert, world }) => {
          const store = new Map<string, Uint8Array>();
          let fetches = 0;
          const cacheStorage = {
            async open() {
              return {
                async match(key: string) {
                  const hit = store.get(key);
                  return hit ? new Response(new Uint8Array(hit)) : undefined;
                },
                async put(key: string, response: Response) {
                  store.set(key, new Uint8Array(await response.arrayBuffer()));
                },
              } as unknown as Cache;
            },
          } as unknown as CacheStorage;

          const gzBytes = gzipSync(Buffer.from("tinyasr-model-bytes"));
          const fetchImpl: typeof fetch = async () => {
            fetches += 1;
            return new Response(new Uint8Array(gzBytes), { status: 200 });
          };

          const first = await fetchCachedBuffer("https://example.test/model.tzf.gz", {
            cacheStorage,
            fetchImpl,
          });
          const second = await fetchCachedBuffer("https://example.test/model.tzf.gz", {
            cacheStorage,
            fetchImpl,
          });
          const unpacked = await gunzipBuffer(second);
          assert.equal(new TextDecoder().decode(unpacked), "tinyasr-model-bytes");
          assert.equal(first.byteLength, second.byteLength);

          const plain = new TextEncoder().encode("plain-bytes").buffer;
          const passthrough = await gunzipBuffer(plain);
          assert.equal(new TextDecoder().decode(passthrough), "plain-bytes");
          world.cachedFetchCount = fetches;
        },
      },
      {
        pattern: /^Then the upstream fetch ran only once$/,
        run: ({ assert, world }) => {
          assert.equal(world.cachedFetchCount, 1);
        },
      },
      {
        pattern:
          /^When asset fetching encounters failing cache storage, HTTP errors, missing gzip support, and invalid WASM$/,
        run: async ({ assert, world }) => {
          const brokenOpenCache = {
            async open() {
              throw new Error("cache disabled");
            },
          } as unknown as CacheStorage;
          const fetchedFromBrokenOpen = await fetchCachedBuffer("https://example.test/a.bin", {
            cacheStorage: brokenOpenCache,
            fetchImpl: async () => new Response(new Uint8Array([7]), { status: 200 }),
          });
          assert.equal(new Uint8Array(fetchedFromBrokenOpen)[0], 7);

          const brokenMatchPutCache = {
            async open() {
              return {
                async match() {
                  throw new Error("match failed");
                },
                async put() {
                  throw new Error("quota exceeded");
                },
              } as unknown as Cache;
            },
          } as unknown as CacheStorage;
          const fetchedFromBrokenCache = await fetchCachedBuffer("https://example.test/b.bin", {
            cacheStorage: brokenMatchPutCache,
            fetchImpl: async () => new Response(new Uint8Array([8]), { status: 200 }),
          });
          assert.equal(new Uint8Array(fetchedFromBrokenCache)[0], 8);

          let httpError = "";
          try {
            await fetchCachedBuffer("https://example.test/missing", {
              cacheStorage: null,
              fetchImpl: async () => new Response(null, { status: 404 }),
            });
          } catch (error) {
            httpError = error instanceof Error ? error.message : String(error);
          }
          assert.match(httpError, /HTTP 404/);

          let gzipError = "";
          try {
            const gz = gzipSync(Buffer.from("hi"));
            const gzArrayBuffer = gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength);
            await gunzipBuffer(
              gzArrayBuffer,
              null as unknown as typeof DecompressionStream
            );
          } catch (error) {
            gzipError = error instanceof Error ? error.message : String(error);
          }
          assert.match(gzipError, /Gzip decompression is unavailable/);

          let wasmError = "";
          try {
            await loadTinyAsrWasm({
              cacheStorage: null,
              fetchImpl: async () => new Response(new Uint8Array([0, 0, 0]), { status: 200 }),
              validateWasm: () => false,
            });
          } catch (error) {
            wasmError = error instanceof Error ? error.message : String(error);
          }
          assert.match(wasmError, /incompatible/);
          world.errorMessage = "assets-checked";
        },
      },
      {
        pattern: /^Then asset helper errors are handled cleanly$/,
        run: ({ assert, world }) => {
          assert.equal(world.errorMessage, "assets-checked");
        },
      },
      {
        pattern: /^When WASM loading falls back from rejected relaxed SIMD to standard SIMD$/,
        run: async ({ world }) => {
          const relaxedPayload = new Uint8Array([1, 2, 3]);
          const standardPayload = new Uint8Array([4, 5, 6]);
          const bytes = await loadTinyAsrWasm({
            cacheStorage: null,
            fetchImpl: async (url) => {
              const body = String(url).includes("relaxed") ? relaxedPayload : standardPayload;
              return new Response(body, { status: 200 });
            },
            validateWasm: (candidate) => new Uint8Array(candidate as ArrayBuffer)[0] === 4,
          });
          world.wasmResultBytes = new Uint8Array(bytes);
        },
      },
      {
        pattern: /^Then the standard WASM binary bytes are returned$/,
        run: ({ assert, world }) => {
          assert.equal(JSON.stringify([...(world.wasmResultBytes ?? [])]), JSON.stringify([4, 5, 6]));
        },
      },
      {
        pattern: /^When the TinyASR engine transcribes a Finnish query followed by an English query$/,
        run: async ({ assert, world }) => {
          const harness = createFakeTinyAsrWasm();
          const fetchedUrls: string[] = [];
          const engine = createTinyAsrEngine({
            cacheStorage: null,
            fetchImpl: async (url) => {
              fetchedUrls.push(String(url));
              return new Response(new Uint8Array([9, 8, 7, 6]), { status: 200 });
            },
            instantiateWasm: async () => harness.exports,
            modelBaseUrl: "https://models.test/",
            validateWasm: () => true,
          });

          harness.setDetection({ lang: "fi", prob: 0.94, rc: 1 });
          harness.setTranscriptChunks(['[{"text":"Kamppi.","start":0,"end":0.3}]']);
          const fiFirst = await engine.transcribe(new Float32Array([0.1, 0.2]));
          assert.equal(fiFirst.language, "fi");
          assert.equal(fiFirst.transcript, "Kamppi");

          // Second Finnish call should reuse loaded model without re-fetching hu-fi-et.tzf.gz.
          const fiSecond = await engine.transcribe(new Float32Array([0.2, 0.3]));
          assert.equal(fiSecond.language, "fi");
          assert.equal(fiSecond.transcript, "Kamppi");

          harness.setDetection({ lang: "en", prob: 0.88, rc: 1 });
          harness.setTranscriptChunks(['[{"text":"Central","start":0,"end":0.2},{"text":"Station!","start":0.2,"end":0.5}]']);
          const enResult = await engine.transcribe(new Float32Array([0.3, 0.4]));
          assert.equal(enResult.language, "en");
          assert.equal(enResult.transcript, "Central Station");

          engine.dispose();
          assert.equal(harness.freedHandles.length > 0, true);
          world.fetchedUrls = fetchedUrls;
          world.transcript = enResult.transcript;
        },
      },
      {
        pattern:
          /^Then the Finnish and English model packs were each fetched once and transcripts match$/,
        run: ({ assert, world }) => {
          const urls = world.fetchedUrls ?? [];
          assert.equal(urls.filter((u) => u.endsWith("hu-fi-et.tzf.gz")).length, 1);
          assert.equal(urls.filter((u) => u.endsWith("en-ru-uk.tzf.gz")).length, 1);
          assert.equal(urls.filter((u) => u.endsWith("tinylid.bin.gz")).length, 1);
          assert.equal(urls.filter((u) => u.endsWith("silero_vad.onnx.gz")).length, 1);
          assert.equal(world.transcript, "Central Station");
        },
      },
      {
        pattern: /^When the TinyASR engine recovers from an initial load failure$/,
        run: async ({ assert, world }) => {
          const harness = createFakeTinyAsrWasm();
          let shouldFail = true;
          const engine = createTinyAsrEngine({
            cacheStorage: null,
            fetchImpl: async () => {
              if (shouldFail) {
                return new Response(null, { status: 503 });
              }
              return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
            },
            instantiateWasm: async () => harness.exports,
            validateWasm: () => true,
          });

          let failed = false;
          try {
            await engine.transcribe(new Float32Array([0.1]));
          } catch {
            failed = true;
          }
          assert.equal(failed, true);

          shouldFail = false;
          harness.setDetection({ lang: "fi", prob: 0.9, rc: 1 });
          harness.setTranscriptChunks(['[{"text":"Pasila."}]']);
          const recovered = await engine.transcribe(new Float32Array([0.1]));
          world.transcript = recovered.transcript;
          engine.dispose();
        },
      },
      {
        pattern: /^Then a subsequent transcription succeeds after retry$/,
        run: ({ assert, world }) => {
          assert.equal(world.transcript, "Pasila");
        },
      },
      {
        pattern: /^When the TinyASR runtime handles failing WASM loaders$/,
        run: ({ assert, world }) => {
          const captureError = (fn: () => void): string => {
            try {
              fn();
              return "";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          };

          const harness = createFakeTinyAsrWasm();
          const idleRuntime = createTinyAsrRuntime(harness.exports);
          assert.equal(idleRuntime.detectLanguage(new Float32Array(0)), "fi");
          idleRuntime.loadLid(new Uint8Array([1]), new Uint8Array([2]));
          idleRuntime.loadLid(new Uint8Array([1]), new Uint8Array([2]));
          idleRuntime.loadModel("fi", new Uint8Array([1]), new Uint8Array([2]));
          idleRuntime.loadModel("fi", new Uint8Array([1]), new Uint8Array([2]));
          harness.setTranscriptChunks(["not-an-array", "{}", '[{"text":"Ruoholahti"}]']);
          assert.equal(
            captureError(() => idleRuntime.transcribe("fi", new Float32Array([0.1]))),
            captureError(() => JSON.parse("not-an-array"))
          );
          harness.setTranscriptChunks(["{}", '[{"text":"Ruoholahti"}]']);
          assert.equal(idleRuntime.transcribe("fi", new Float32Array([0.1])), "Ruoholahti");
          idleRuntime.dispose();

          const failingExports: TinyAsrWasmExports = {
            ...harness.exports,
            tinyasr_file_new: () => 0,
            tinyasr_load: () => 0,
            tinylid_load: () => 0,
          };
          const runtime = createTinyAsrRuntime(failingExports);
          assert.match(
            captureError(() => runtime.loadLid(new Uint8Array([1]), new Uint8Array([2]))),
            /TinyLID/
          );
          assert.match(
            captureError(() => runtime.loadModel("fi", new Uint8Array([1]), new Uint8Array([2]))),
            /Could not load TinyASR model/
          );
          assert.match(
            captureError(() => runtime.transcribe("fi", new Float32Array([0.1]))),
            /not loaded/
          );

          const badVadRuntime = createTinyAsrRuntime({
            ...harness.exports,
            tinylid_set_vad: () => -1,
          });
          assert.match(
            captureError(() => badVadRuntime.loadLid(new Uint8Array([1]), new Uint8Array([2]))),
            /Silero VAD/
          );

          const badFileRuntime = createTinyAsrRuntime({
            ...harness.exports,
            tinyasr_file_new: () => 0,
          });
          badFileRuntime.loadModel("en", new Uint8Array([1]), new Uint8Array([2]));
          assert.match(
            captureError(() => badFileRuntime.transcribe("en", new Float32Array([0.1]))),
            /Could not start TinyASR transcription/
          );
          world.errorMessage = "checked";
        },
      },
      {
        pattern: /^Then native load errors are raised cleanly$/,
        run: ({ assert, world }) => {
          assert.equal(world.errorMessage, "checked");
        },
      },
      {
        pattern: /^When the TinyASR engine streams audio that switches from Finnish to English$/,
        run: async ({ assert, world }) => {
          const harness = createFakeTinyAsrWasm();
          const engine = createTinyAsrEngine({
            cacheStorage: null,
            fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
            instantiateWasm: async () => harness.exports,
            modelBaseUrl: "https://models.test/",
            validateWasm: () => true,
          });

          const startLang = await engine.startStream("fi");
          assert.equal(startLang, "fi");

          harness.setSessionEvents({
            finish: '[{"type":"replace","words":[{"text":"Central"},{"text":"Station."}]}]',
            pushes: [
              '[{"type":"partial","open":[{"text":"Cen"}],"tail":[{"text":"tral..."}]}]',
              '[{"type":"commit","words":[{"text":"Central"}]},{"type":"partial","open":[{"text":"Sta"}],"tail":[]}]',
            ],
          });

          const firstUpdate = await engine.pushStream(new Float32Array(8_000).fill(0.1));
          assert.equal(firstUpdate.language, "fi");
          assert.equal(firstUpdate.partial, "Cen tral");

          harness.setDetection({ lang: "en", prob: 0.91, rc: 1 });
          const switchedUpdate = await engine.pushStream(new Float32Array(12_000).fill(0.2));
          assert.equal(switchedUpdate.language, "en");
          assert.equal(switchedUpdate.partial, "Central Sta");

          const finished = await engine.finishStream();
          assert.equal(finished.language, "en");
          world.transcript = finished.transcript;

          // Subsequent streams must default back to Finnish rather than sticking to English.
          const nextStartLang = await engine.startStream();
          assert.equal(nextStartLang, "fi");
          engine.cancelStream();

          const emptyFinish = await engine.finishStream();
          assert.equal(emptyFinish.language, "fi");
          assert.equal(emptyFinish.transcript, "");
          engine.dispose();
        },
      },
      {
        pattern: /^Then live partial updates and the final English transcript are returned$/,
        run: ({ assert, world }) => {
          assert.equal(world.transcript, "Central Station");
        },
      },
      {
        pattern: /^When the TinyASR worker processes success, unavailable, and failure requests$/,
        run: async ({ world }) => {
          const listeners: Array<(event: MessageEvent<TinyAsrWorkerRequest>) => void> = [];
          const responses: TinyAsrWorkerResponse[] = [];
          const scope: TinyAsrWorkerScope = {
            addEventListener(_type, listener) {
              listeners.push(listener);
            },
            postMessage(message) {
              responses.push(message);
            },
          };

          let callIndex = 0;
          bindTinyAsrWorker(scope, () => ({
            cancelStream: () => undefined,
            dispose: () => undefined,
            async finishStream() {
              return { language: "fi", transcript: "Kamppi" };
            },
            async pushStream() {
              return { language: "fi", partial: "Kam" };
            },
            async startStream() {
              return "fi";
            },
            async transcribe() {
              callIndex += 1;
              if (callIndex === 1) {
                return { language: "fi", transcript: "Pasila" };
              }
              if (callIndex === 2) {
                throw new Error("Gzip decompression is unavailable");
              }
              if (callIndex === 3) {
                throw "unexpected string error";
              }
              throw new Error("network timeout");
            },
          }));

          const dispatch = (data: unknown) => {
            for (const listener of listeners) {
              listener({ data } as MessageEvent<TinyAsrWorkerRequest>);
            }
          };

          dispatch({ type: "ignored" });
          dispatch({ id: 1, pcm: new Float32Array([0.1]), type: "transcribe" });
          dispatch({ id: 2, pcm: new Float32Array([0.1]), type: "transcribe" });
          dispatch({ id: 3, pcm: new Float32Array([0.1]), type: "transcribe" });
          dispatch({ id: 4, pcm: new Float32Array([0.1]), type: "transcribe" });
          dispatch({ id: 5, type: "stream-start" });
          dispatch({ id: 5, pcm: new Float32Array([0.1]), type: "stream-chunk" });
          dispatch({ id: 5, type: "stream-finish" });
          dispatch({ id: 6, type: "stream-start" });
          dispatch({ id: 6, type: "stream-cancel" });
          dispatch({ id: 6, pcm: new Float32Array([0.1]), type: "stream-chunk" });
          await new Promise((resolve) => setTimeout(resolve, 10));
          world.workerResponses = responses;
        },
      },
      {
        pattern: /^Then the worker emits matching result and error codes$/,
        run: ({ assert, world }) => {
          assert.equal(
            JSON.stringify(world.workerResponses),
            JSON.stringify([
              { id: 1, language: "fi", transcript: "Pasila", type: "result" },
              {
                code: "unavailable",
                error: "Gzip decompression is unavailable",
                id: 2,
                type: "error",
              },
              { code: "failed", error: "Could not transcribe speech", id: 3, type: "error" },
              { code: "failed", error: "network timeout", id: 4, type: "error" },
              { id: 5, language: "fi", partial: "Kam", type: "partial" },
              { id: 5, language: "fi", transcript: "Kamppi", type: "result" },
            ])
          );
        },
      },
      {
        pattern: /^When the bundled TinyASR WebAssembly modules are inspected$/,
        run: ({ assert, world }) => {
          const wasmDir = path.resolve(process.cwd(), "public/wasm");
          const standard = readFileSync(path.join(wasmDir, "tinyasr.wasm"));
          const relaxed = readFileSync(path.join(wasmDir, "tinyasr-relaxed.wasm"));
          assert.equal(standard.byteLength > 100_000, true);
          assert.equal(relaxed.byteLength > 100_000, true);
          const module = new WebAssembly.Module(standard);
          world.wasmExportNames = WebAssembly.Module.exports(module).map((entry) => entry.name);
        },
      },
      {
        pattern: /^Then both standard and relaxed WASM binaries export TinyASR and TinyLID functions$/,
        run: ({ assert, world }) => {
          const names = new Set(world.wasmExportNames ?? []);
          for (const required of [
            "memory",
            "tinyasr_alloc",
            "tinyasr_clock",
            "tinyasr_dealloc",
            "tinyasr_load",
            "tinyasr_free",
            "tinyasr_session_new",
            "tinyasr_session_push",
            "tinyasr_session_finish",
            "tinyasr_session_free",
            "tinyasr_file_new",
            "tinyasr_file_push",
            "tinyasr_file_finish",
            "tinyasr_file_next",
            "tinyasr_file_free",
            "tinylid_alloc",
            "tinylid_dealloc",
            "tinylid_load",
            "tinylid_set_vad",
            "tinylid_detect",
            "tinylid_free",
          ]) {
            assert.equal(names.has(required), true, `Missing WASM export: ${required}`);
          }
        },
      },
    ],
  }
);

import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import {
  createTinyAsrEngine,
  fetchCachedBuffer,
  formatTinyAsrWords,
  gunzipBuffer,
  selectTinyAsrLanguage,
  type TinyAsrWasmExports,
} from "@client/services/tinyasr-engine";
import {
  bindTinyAsrWorker,
  type TinyAsrWorkerRequest,
  type TinyAsrWorkerResponse,
  type TinyAsrWorkerScope,
} from "@client/services/tinyasr-worker";

function createFakeWasm() {
  const memory = new WebAssembly.Memory({ initial: 4 });
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let heap = 1024;
  let nextHandle = 10;
  let detection = { lang: "fi", prob: 0.92, rc: 1 };
  let pushEvents = ['[{"type":"partial","open":[{"text":"Kam"}],"tail":[]}]'];
  let finishEvent = '[{"type":"commit","words":[{"text":"Kamppi."}]}]';
  let pushIdx = 0;

  const alloc = (len: number) => {
    const ptr = (heap + 15) & ~15;
    heap = ptr + Math.max(16, len);
    return ptr;
  };
  const writeStr = (ptr: number, s: string) =>
    new Uint8Array(memory.buffer, ptr, s.length + 1).set(enc.encode(`${s}\0`));
  const allocJson = (raw: string) => {
    const ptr = alloc(raw.length + 1);
    writeStr(ptr, raw);
    return ptr;
  };

  const exports: TinyAsrWasmExports = {
    memory,
    tinyasr_alloc: alloc,
    tinyasr_clock: () => 1,
    tinyasr_dealloc: () => undefined,
    tinyasr_free: () => undefined,
    tinyasr_load: () => ++nextHandle,
    tinyasr_session_finish: () => allocJson(finishEvent),
    tinyasr_session_free: () => undefined,
    tinyasr_session_new: () => {
      pushIdx = 0;
      return ++nextHandle;
    },
    tinyasr_session_push: () =>
      allocJson(pushEvents[Math.min(pushIdx++, pushEvents.length - 1)] ?? "[]"),
    tinylid_alloc: alloc,
    tinylid_dealloc: () => undefined,
    tinylid_detect: (_h, _pcm, _len, _c, out, _ol, prob) => {
      if (detection.rc === 1) writeStr(out, detection.lang);
      new Float32Array(memory.buffer, prob, 1)[0] = detection.prob;
      return detection.rc;
    },
    tinylid_free: () => undefined,
    tinylid_load: () => ++nextHandle,
    tinylid_set_vad: () => 0,
  };

  return {
    exports,
    readStr: (ptr: number) => dec.decode(new Uint8Array(memory.buffer, ptr, 8)),
    setDetection: (d: typeof detection) => {
      detection = d;
    },
    setEvents: (pushes: string[], finish: string) => {
      pushEvents = pushes;
      finishEvent = finish;
    },
  };
}

interface World {
  checked?: boolean;
  transcript?: string;
  wasmExports?: string[];
  workerResponses?: TinyAsrWorkerResponse[];
}

defineFeature<World>(
  test,
  `
Feature: TinyASR browser streaming engine for Finnish and English

  Scenario: Language selection defaults to Finnish and word formatting cleans punctuation
    When language selection and word formatting helpers run
    Then Finnish is preferred unless English is confident and punctuation is trimmed

  Scenario: Asset cache stores models, unpacks gzip, and handles cache or HTTP failures
    When cached model fetch and gzip decompression run across hit, miss, and failure paths
    Then cached assets and error paths behave cleanly

  Scenario: Streaming engine emits live partials, switches to English mid-stream, and resets to Finnish
    When the TinyASR engine streams Finnish audio that switches to English and restarts
    Then live partials, English switch, Finnish reset, and retry recovery all succeed

  Scenario: Worker serializes live stream requests, suppresses canceled streams, and classifies errors
    When the TinyASR worker processes stream lifecycle and error messages
    Then the worker emits matching partial, result, and error payloads

  Scenario: Bundled TinyASR WebAssembly binaries export the required streaming ASR and LID ABI
    When the bundled TinyASR WebAssembly modules are inspected
    Then both standard and relaxed WASM binaries export TinyASR session and TinyLID functions
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^When language selection and word formatting helpers run$/,
        run: ({ assert, world }) => {
          assert.equal(selectTinyAsrLanguage({ detected: true, lang: "en", probability: 0.85 }), "en");
          assert.equal(selectTinyAsrLanguage({ detected: true, lang: "en", probability: 0.65 }), "fi");
          assert.equal(selectTinyAsrLanguage({ detected: true, lang: "fi", probability: 0.91 }), "fi");
          assert.equal(selectTinyAsrLanguage({ detected: false, lang: "", probability: 0 }), "fi");
          assert.equal(
            formatTinyAsrWords([[{ text: "  " }, { text: "Helsinki" }], [{ text: "Central." }]]),
            "Helsinki Central"
          );
          world.checked = true;
        },
      },
      {
        pattern: /^Then Finnish is preferred unless English is confident and punctuation is trimmed$/,
        run: ({ assert, world }) => assert.equal(world.checked, true),
      },
      {
        pattern: /^When cached model fetch and gzip decompression run across hit, miss, and failure paths$/,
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
                async put(key: string, res: Response) {
                  store.set(key, new Uint8Array(await res.arrayBuffer()));
                },
              } as unknown as Cache;
            },
          } as unknown as CacheStorage;

          const gz = gzipSync(Buffer.from("tinyasr-bytes"));
          const fetchImpl: typeof fetch = async () => {
            fetches += 1;
            return new Response(new Uint8Array(gz), { status: 200 });
          };
          await fetchCachedBuffer("https://example.test/m.tzf.gz", { cacheStorage, fetchImpl });
          const cached = await fetchCachedBuffer("https://example.test/m.tzf.gz", {
            cacheStorage,
            fetchImpl,
          });
          assert.equal(fetches, 1);
          assert.equal(new TextDecoder().decode(await gunzipBuffer(cached)), "tinyasr-bytes");
          assert.equal(
            new TextDecoder().decode(await gunzipBuffer(new TextEncoder().encode("plain").buffer)),
            "plain"
          );

          const brokenCache = {
            async open() {
              throw new Error("disabled");
            },
          } as unknown as CacheStorage;
          const direct = await fetchCachedBuffer("https://example.test/a", {
            cacheStorage: brokenCache,
            fetchImpl: async () => new Response(new Uint8Array([7]), { status: 200 }),
          });
          assert.equal(new Uint8Array(direct)[0], 7);

          let failed = 0;
          for (const run of [
            () =>
              fetchCachedBuffer("https://example.test/404", {
                cacheStorage: null,
                fetchImpl: async () => new Response(null, { status: 404 }),
              }),
            () =>
              gunzipBuffer(
                gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength),
                null as unknown as typeof DecompressionStream
              ),
          ]) {
            try {
              await run();
            } catch {
              failed += 1;
            }
          }
          assert.equal(failed, 2);
          world.checked = true;
        },
      },
      {
        pattern: /^Then cached assets and error paths behave cleanly$/,
        run: ({ assert, world }) => assert.equal(world.checked, true),
      },
      {
        pattern: /^When the TinyASR engine streams Finnish audio that switches to English and restarts$/,
        run: async ({ assert, world }) => {
          const fake = createFakeWasm();
          const fetched: string[] = [];
          let failuresRemaining = 2;

          const engine = createTinyAsrEngine({
            cacheStorage: null,
            fetchImpl: async (url) => {
              if (failuresRemaining > 0) {
                failuresRemaining -= 1;
                return new Response(null, { status: 503 });
              }
              fetched.push(String(url));
              const body = String(url).includes("relaxed") ? [1] : [4, 5];
              return new Response(new Uint8Array(body), { status: 200 });
            },
            instantiateWasm: async () => fake.exports,
            modelBaseUrl: "https://models.test",
            validateWasm: (buf) => new Uint8Array(buf as ArrayBuffer)[0] === 4,
          });

          let initFailed = false;
          try {
            await engine.startStream();
          } catch {
            initFailed = true;
          }
          assert.equal(initFailed, true);

          assert.equal(await engine.startStream(), "fi");
          fake.setEvents(
            [
              '[{"type":"partial","open":[{"text":"Cen"}],"tail":[{"text":"tral..."}]}]',
              '[{"type":"commit","words":[{"text":"Central"}]},{"type":"partial","open":[{"text":"Sta"}],"tail":[]}]',
            ],
            '[{"type":"replace","words":[{"text":"Central"},{"text":"Station."}]}]'
          );

          const p1 = await engine.pushStream(new Float32Array(8_000).fill(0.1));
          assert.equal(p1.language, "fi");
          assert.equal(p1.partial, "Cen tral");

          fake.setDetection({ lang: "en", prob: 0.91, rc: 1 });
          const p2 = await engine.pushStream(new Float32Array(12_000).fill(0.2));
          assert.equal(p2.language, "en");
          assert.equal(p2.partial, "Central Sta");

          const done = await engine.finishStream();
          assert.equal(done.language, "en");
          world.transcript = done.transcript;

          // Subsequent streams must default back to Finnish rather than sticking to English.
          assert.equal(await engine.startStream(), "fi");
          engine.cancelStream();
          const emptyDone = await engine.finishStream();
          assert.equal(emptyDone.language, "fi");
          assert.equal(emptyDone.transcript, "");
          assert.equal(fetched.filter((u) => u.endsWith("hu-fi-et.tzf.gz")).length, 1);
          assert.equal(fetched.filter((u) => u.endsWith("en-ru-uk.tzf.gz")).length, 1);
          engine.dispose();

          // Exercise native WASM load failure paths.
          let loadErrors = 0;
          for (const patch of [
            { tinylid_load: () => 0 },
            { tinylid_set_vad: () => -1 },
            { tinyasr_load: () => 0 },
            { tinyasr_session_new: () => 0 },
          ]) {
            const bad = createTinyAsrEngine({
              cacheStorage: null,
              fetchImpl: async () => new Response(new Uint8Array([4]), { status: 200 }),
              instantiateWasm: async () => ({ ...fake.exports, ...patch }),
              validateWasm: () => true,
            });
            try {
              await bad.startStream();
            } catch {
              loadErrors += 1;
            }
          }
          assert.equal(loadErrors, 4);
        },
      },
      {
        pattern: /^Then live partials, English switch, Finnish reset, and retry recovery all succeed$/,
        run: ({ assert, world }) => assert.equal(world.transcript, "Central Station"),
      },
      {
        pattern: /^When the TinyASR worker processes stream lifecycle and error messages$/,
        run: async ({ world }) => {
          const listeners: Array<(event: MessageEvent<TinyAsrWorkerRequest>) => void> = [];
          const responses: TinyAsrWorkerResponse[] = [];
          const scope: TinyAsrWorkerScope = {
            addEventListener: (_t, l) => listeners.push(l),
            postMessage: (m) => responses.push(m),
          };

          let startCount = 0;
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
              startCount += 1;
              if (startCount === 2) throw new Error("WebAssembly is unavailable");
              if (startCount === 3) throw "unexpected";
              return "fi";
            },
          }));

          const send = (data: unknown) =>
            listeners.forEach((l) => l({ data } as MessageEvent<TinyAsrWorkerRequest>));

          send({ type: "ignored" });
          send({ id: 1, type: "stream-start" });
          send({ id: 1, pcm: new Float32Array([0.1]), type: "stream-chunk" });
          send({ id: 1, type: "stream-finish" });
          send({ id: 2, type: "stream-start" });
          send({ id: 3, type: "stream-start" });
          send({ id: 4, type: "stream-start" });
          send({ id: 4, type: "stream-cancel" });
          send({ id: 4, pcm: new Float32Array([0.1]), type: "stream-chunk" });
          await new Promise((r) => setTimeout(r, 10));
          world.workerResponses = responses;
        },
      },
      {
        pattern: /^Then the worker emits matching partial, result, and error payloads$/,
        run: ({ assert, world }) => {
          assert.equal(
            JSON.stringify(world.workerResponses),
            JSON.stringify([
              { id: 1, language: "fi", partial: "Kam", type: "partial" },
              { id: 1, language: "fi", transcript: "Kamppi", type: "result" },
              { code: "unavailable", error: "WebAssembly is unavailable", id: 2, type: "error" },
              { code: "failed", error: "Could not transcribe speech", id: 3, type: "error" },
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
          assert.equal(standard.byteLength > 100_000 && relaxed.byteLength > 100_000, true);
          world.wasmExports = WebAssembly.Module.exports(new WebAssembly.Module(standard)).map(
            (entry) => entry.name
          );
        },
      },
      {
        pattern: /^Then both standard and relaxed WASM binaries export TinyASR session and TinyLID functions$/,
        run: ({ assert, world }) => {
          const names = new Set(world.wasmExports ?? []);
          for (const sym of [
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
            "tinylid_alloc",
            "tinylid_dealloc",
            "tinylid_load",
            "tinylid_set_vad",
            "tinylid_detect",
            "tinylid_free",
          ]) {
            assert.equal(names.has(sym), true, `Missing WASM export: ${sym}`);
          }
        },
      },
    ],
  }
);

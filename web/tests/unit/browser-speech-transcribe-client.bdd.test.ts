import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import {
  createBrowserSpeechTranscribeClient,
  type SpeechTranscribeClient,
  type TinyAsrWorkerLike,
} from "@client/services/speech-transcribe-client";
import type {
  TinyAsrWorkerRequest,
  TinyAsrWorkerResponse,
} from "@client/services/tinyasr-worker";
import { getVoiceErrorCode } from "@client/features/voice/voice-errors";

interface World {
  client?: SpeechTranscribeClient;
  errorCode?: string;
  errorMessage?: string;
  partials?: string[];
  terminatedCount?: number;
  transcript?: string;
}

function createWorkerClient(
  world: World,
  onPost: (
    msg: TinyAsrWorkerRequest,
    emit: (res: TinyAsrWorkerResponse) => void,
    crash: () => void
  ) => void
): SpeechTranscribeClient {
  world.terminatedCount = 0;
  return createBrowserSpeechTranscribeClient({
    createWorker: () => {
      const errorListeners: Array<(e: Event) => void> = [];
      const messageListeners: Array<(e: MessageEvent<TinyAsrWorkerResponse>) => void> = [];
      const worker: TinyAsrWorkerLike = {
        addEventListener(type, listener) {
          if (type === "error") errorListeners.push(listener as (e: Event) => void);
          else messageListeners.push(listener as (e: MessageEvent<TinyAsrWorkerResponse>) => void);
        },
        postMessage(message) {
          onPost(
            message,
            (res) => messageListeners.forEach((l) => l({ data: res } as MessageEvent<TinyAsrWorkerResponse>)),
            () => errorListeners.forEach((l) => l(new Event("error")))
          );
        },
        terminate() {
          world.terminatedCount = (world.terminatedCount ?? 0) + 1;
        },
      };
      return worker;
    },
    WebAssemblyRef: {},
  });
}

defineFeature<World>(
  test,
  `
Feature: Browser speech transcribe client

  Scenario: Live streaming forwards partial updates and resolves the final transcript
    Given the speech client streams Kam then Kamppi
    When live audio chunks are streamed and finished
    Then the streamed partials equal Kam|Kamppi and final transcript equals Kamppi

  Scenario: Missing WebAssembly or Worker support maps to voice unsupported
    When streaming starts without WebAssembly or Worker support
    Then both missing runtimes map to voice_unsupported

  Scenario: Worker error responses and empty transcripts map to voice error codes
    Given the speech client emits unavailable, no-speech, empty, and generic failures
    When streams finish across each error condition
    Then the mapped error codes match voice_unsupported, voice_no_speech, and voice_not_understood

  Scenario: Worker crash terminates the worker and rejects pending streams
    Given the speech client crashes in the worker
    When a live stream is finished
    Then the error code is voice_not_understood and the worker was terminated once
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given the speech client streams Kam then Kamppi$/,
        run: ({ world }) => {
          let chunks = 0;
          world.client = createWorkerClient(world, (msg, emit) => {
            if (msg.type === "stream-chunk") {
              chunks += 1;
              emit({ id: msg.id, language: "fi", partial: chunks === 1 ? "Kam" : "Kamppi", type: "partial" });
            } else if (msg.type === "stream-finish") {
              emit({ id: msg.id, language: "fi", transcript: "Kamppi", type: "result" });
            }
          });
        },
      },
      {
        pattern: /^When live audio chunks are streamed and finished$/,
        run: async ({ world }) => {
          const partials: string[] = [];
          const stream = await world.client!.startStream!({ onPartial: (t) => partials.push(t) });
          stream.push(new Float32Array([0.1, 0.2]));
          stream.push(new Float32Array([0.3, 0.4]));
          world.transcript = await stream.finish();
          world.partials = partials;
          const canceled = await world.client!.startStream!();
          canceled.cancel();
          canceled.cancel();
        },
      },
      {
        pattern: /^Then the streamed partials equal Kam\|Kamppi and final transcript equals Kamppi$/,
        run: ({ assert, world }) => {
          assert.equal((world.partials ?? []).join("|"), "Kam|Kamppi");
          assert.equal(world.transcript, "Kamppi");
        },
      },
      {
        pattern: /^When streaming starts without WebAssembly or Worker support$/,
        run: async ({ assert, world }) => {
          const codes: string[] = [];
          for (const client of [
            createBrowserSpeechTranscribeClient({ WebAssemblyRef: null }),
            createBrowserSpeechTranscribeClient({ WebAssemblyRef: {}, WorkerCtor: null }),
          ]) {
            try {
              await client.startStream!();
            } catch (err) {
              codes.push(getVoiceErrorCode(err));
            }
          }
          assert.equal(codes.join("|"), "voice_unsupported|voice_unsupported");
          world.errorCode = "voice_unsupported";
        },
      },
      {
        pattern: /^Then both missing runtimes map to voice_unsupported$/,
        run: ({ assert, world }) => assert.equal(world.errorCode, "voice_unsupported"),
      },
      {
        pattern: /^Given the speech client emits unavailable, no-speech, empty, and generic failures$/,
        run: ({ world }) => {
          let n = 0;
          world.client = createWorkerClient(world, (msg, emit) => {
            if (msg.type !== "stream-finish") return;
            n += 1;
            if (n === 1) emit({ code: "unavailable", error: "no wasm", id: msg.id, type: "error" });
            else if (n === 2) emit({ code: "failed", error: "No speech found", id: msg.id, type: "error" });
            else if (n === 3) emit({ id: msg.id, language: "fi", transcript: "   ", type: "result" });
            else emit({ code: "failed", error: "model error", id: msg.id, type: "error" });
          });
        },
      },
      {
        pattern: /^When streams finish across each error condition$/,
        run: async ({ world }) => {
          const codes: string[] = [];
          for (let i = 0; i < 4; i += 1) {
            const stream = await world.client!.startStream!();
            try {
              await stream.finish();
            } catch (err) {
              codes.push(getVoiceErrorCode(err));
            }
          }
          world.errorCode = codes.join("|");
        },
      },
      {
        pattern:
          /^Then the mapped error codes match voice_unsupported, voice_no_speech, and voice_not_understood$/,
        run: ({ assert, world }) => {
          assert.equal(
            world.errorCode,
            "voice_unsupported|voice_no_speech|voice_no_speech|voice_not_understood"
          );
        },
      },
      {
        pattern: /^Given the speech client crashes in the worker$/,
        run: ({ world }) => {
          world.client = createWorkerClient(world, (msg, _emit, crash) => {
            if (msg.type === "stream-finish") crash();
          });
        },
      },
      {
        pattern: /^When a live stream is finished$/,
        run: async ({ world }) => {
          const stream = await world.client!.startStream!();
          try {
            await stream.finish();
          } catch (err) {
            world.errorCode = getVoiceErrorCode(err);
            world.errorMessage = err instanceof Error ? err.message : String(err);
          }
        },
      },
      {
        pattern: /^Then the error code is voice_not_understood and the worker was terminated once$/,
        run: ({ assert, world }) => {
          assert.equal(world.errorCode, "voice_not_understood");
          assert.equal(world.terminatedCount, 1);
        },
      },
    ],
  }
);

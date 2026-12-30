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
  postedMessages?: TinyAsrWorkerRequest[];
  terminatedCount?: number;
  transcript?: string;
}

class FakeTinyAsrWorker implements TinyAsrWorkerLike {
  private readonly errorListeners: Array<(event: Event) => void> = [];
  private readonly messageListeners: Array<(event: MessageEvent<TinyAsrWorkerResponse>) => void> =
    [];

  constructor(
    private readonly onPost: (
      message: TinyAsrWorkerRequest,
      emit: (response: TinyAsrWorkerResponse) => void,
      emitCrash: () => void
    ) => void,
    private readonly onTerminate: () => void
  ) {}

  addEventListener(
    type: "error" | "message",
    listener:
      | ((event: Event) => void)
      | ((event: MessageEvent<TinyAsrWorkerResponse>) => void)
  ): void {
    if (type === "error") {
      this.errorListeners.push(listener as (event: Event) => void);
      return;
    }
    this.messageListeners.push(listener as (event: MessageEvent<TinyAsrWorkerResponse>) => void);
  }

  postMessage(message: TinyAsrWorkerRequest): void {
    this.onPost(
      message,
      (response) => {
        for (const listener of this.messageListeners) {
          listener({ data: response } as MessageEvent<TinyAsrWorkerResponse>);
        }
      },
      () => {
        for (const listener of this.errorListeners) {
          listener(new Event("error"));
        }
      }
    );
  }

  terminate(): void {
    this.onTerminate();
  }
}

function createWorkerClient(
  world: World,
  onPost: (
    message: TinyAsrWorkerRequest,
    emit: (response: TinyAsrWorkerResponse) => void,
    emitCrash: () => void
  ) => void
): SpeechTranscribeClient {
  world.postedMessages = [];
  world.terminatedCount = 0;

  return createBrowserSpeechTranscribeClient({
    createWorker: () =>
      new FakeTinyAsrWorker(
        (message, emit, emitCrash) => {
          world.postedMessages?.push(message);
          onPost(message, emit, emitCrash);
        },
        () => {
          world.terminatedCount = (world.terminatedCount ?? 0) + 1;
        }
      ),
    decodeAudio: async () => new Float32Array([0.1, -0.1, 0.2, -0.2]),
    WebAssemblyRef: {},
  });
}

defineFeature<World>(
  test,
  `
Feature: Browser speech transcribe client

  Scenario: Successful TinyASR transcription returns the transcript
    Given the browser speech transcribe client resolves transcript Kamppi
    When speech is transcribed from encoded audio
    Then the transcript equals Kamppi
    And one PCM transcription message was sent to the worker

  Scenario: Missing WebAssembly support maps to voice unsupported
    Given the browser speech transcribe client lacks WebAssembly support
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_unsupported
    And the speech transcribe error message is Voice recognition is unavailable right now.

  Scenario: Missing Worker support maps to voice unsupported
    Given the browser speech transcribe client lacks Worker support
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_unsupported
    And the speech transcribe error message is Voice recognition is unavailable right now.

  Scenario: Worker unavailability errors map to voice unsupported
    Given the browser speech transcribe client returns a worker unavailable error
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_unsupported
    And the speech transcribe error message is Voice recognition is unavailable right now.

  Scenario: Empty transcripts map to voice no speech
    Given the browser speech transcribe client resolves an empty transcript
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_no_speech
    And the speech transcribe error message is No speech detected.

  Scenario: Worker transcription failures map to voice not understood
    Given the browser speech transcribe client fails with message Could not load model
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_not_understood
    And the speech transcribe error message is Could not load model

  Scenario: Worker runtime crashes reset the worker and fail cleanly
    Given the browser speech transcribe client crashes in the worker
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_not_understood
    And the speech transcribe error message is Could not transcribe speech
    And the worker was terminated once

  Scenario: Empty decoded PCM maps to voice no speech
    Given the browser speech transcribe client decodes empty audio
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_no_speech
    And the speech transcribe error message is No speech detected.

  Scenario: Unexpected audio decode failures map to voice not understood
    Given the browser speech transcribe client fails while decoding audio
    When speech is transcribed from encoded audio
    Then the speech transcribe error code is voice_not_understood
    And the speech transcribe error message is Could not transcribe speech

  Scenario: Reusing the worker handles repeated calls and no-speech worker errors
    Given the browser speech transcribe client reuses a worker across calls
    When speech is transcribed twice with a no-speech worker error on the second call
    Then the first transcript equals Pasila and the second error code is voice_no_speech

  Scenario: Live streaming forwards partial updates and resolves the final transcript
    Given the browser speech transcribe client streams live partials for Kamppi
    When live audio chunks are streamed and finished
    Then the streamed partials equal Kam|Kamppi and final transcript equals Kamppi
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given the browser speech transcribe client resolves transcript (.+)$/,
        run: ({ args, world }) => {
          world.client = createWorkerClient(world, (message, emit) => {
            emit({
              id: message.id,
              language: "fi",
              transcript: args[0] ?? "",
              type: "result",
            });
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client lacks WebAssembly support$/,
        run: ({ world }) => {
          world.client = createBrowserSpeechTranscribeClient({
            decodeAudio: async () => new Float32Array([0.1]),
            WebAssemblyRef: null,
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client lacks Worker support$/,
        run: ({ world }) => {
          world.client = createBrowserSpeechTranscribeClient({
            decodeAudio: async () => new Float32Array([0.1]),
            WebAssemblyRef: {},
            WorkerCtor: null,
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client returns a worker unavailable error$/,
        run: ({ world }) => {
          world.client = createWorkerClient(world, (message, emit) => {
            emit({
              code: "unavailable",
              error: "WebAssembly is unavailable",
              id: message.id,
              type: "error",
            });
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client resolves an empty transcript$/,
        run: ({ world }) => {
          world.client = createWorkerClient(world, (message, emit) => {
            emit({
              id: message.id,
              language: "fi",
              transcript: "   ",
              type: "result",
            });
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client fails with message (.+)$/,
        run: ({ args, world }) => {
          world.client = createWorkerClient(world, (message, emit) => {
            emit({
              code: "failed",
              error: args[0] ?? "",
              id: message.id,
              type: "error",
            });
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client crashes in the worker$/,
        run: ({ world }) => {
          world.client = createWorkerClient(world, (_message, _emit, emitCrash) => {
            emitCrash();
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client decodes empty audio$/,
        run: ({ world }) => {
          world.client = createBrowserSpeechTranscribeClient({
            createWorker: () =>
              new FakeTinyAsrWorker(
                () => undefined,
                () => undefined
              ),
            decodeAudio: async () => new Float32Array(0),
            WebAssemblyRef: {},
          });
        },
      },
      {
        pattern: /^Given the browser speech transcribe client fails while decoding audio$/,
        run: ({ world }) => {
          world.client = createBrowserSpeechTranscribeClient({
            createWorker: () =>
              new FakeTinyAsrWorker(
                () => undefined,
                () => undefined
              ),
            decodeAudio: async () => {
              throw new Error("corrupt opus stream");
            },
            WebAssemblyRef: {},
          });
        },
      },
      {
        pattern: /^When speech is transcribed from encoded audio$/,
        run: async ({ world }) => {
          if (!world.client) {
            throw new Error("Expected speech client");
          }
          try {
            world.transcript = await world.client.transcribe({
              content: "ZmFrZS1hdWRpby1ieXRlcw==",
              fileName: "clip.webm",
              mimeType: "audio/webm",
            });
          } catch (error) {
            world.errorCode = getVoiceErrorCode(error);
            world.errorMessage = error instanceof Error ? error.message : String(error);
          }
        },
      },
      {
        pattern: /^Then the transcript equals (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.transcript, args[0]);
        },
      },
      {
        pattern: /^Then one PCM transcription message was sent to the worker$/,
        run: ({ assert, world }) => {
          const message = world.postedMessages?.[0];
          assert.equal(world.postedMessages?.length, 1);
          assert.equal(message?.type, "transcribe");
          assert.equal(
            message?.type === "transcribe" && message.pcm instanceof Float32Array,
            true
          );
        },
      },
      {
        pattern: /^Then the speech transcribe error code is (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.errorCode, args[0]);
        },
      },
      {
        pattern: /^Then the speech transcribe error message is (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.errorMessage, args[0]);
        },
      },
      {
        pattern: /^Then the worker was terminated once$/,
        run: ({ assert, world }) => {
          assert.equal(world.terminatedCount, 1);
        },
      },
      {
        pattern: /^Given the browser speech transcribe client reuses a worker across calls$/,
        run: ({ world }) => {
          let callCount = 0;
          world.client = createWorkerClient(world, (message, emit) => {
            callCount += 1;
            emit({ id: 9999, language: "fi", transcript: "ignored", type: "result" });
            if (callCount === 1) {
              emit({ id: message.id, language: "fi", transcript: "Pasila", type: "result" });
              return;
            }
            emit({
              code: "failed",
              error: "No speech found in clip",
              id: message.id,
              type: "error",
            });
          });
        },
      },
      {
        pattern: /^When speech is transcribed twice with a no-speech worker error on the second call$/,
        run: async ({ world }) => {
          if (!world.client) {
            throw new Error("Expected speech client");
          }
          world.transcript = await world.client.transcribe({
            content: "ZmFrZS1hdWRpby1ieXRlcw==",
          });
          try {
            await world.client.transcribe({
              content: "ZmFrZS1hdWRpby1ieXRlcw==",
            });
          } catch (error) {
            world.errorCode = getVoiceErrorCode(error);
          }
        },
      },
      {
        pattern: /^Then the first transcript equals Pasila and the second error code is voice_no_speech$/,
        run: ({ assert, world }) => {
          assert.equal(world.transcript, "Pasila");
          assert.equal(world.errorCode, "voice_no_speech");
        },
      },
      {
        pattern: /^Given the browser speech transcribe client streams live partials for Kamppi$/,
        run: ({ world }) => {
          let chunkCount = 0;
          world.client = createWorkerClient(world, (message, emit) => {
            if (message.type === "stream-chunk") {
              chunkCount += 1;
              emit({
                id: message.id,
                language: "fi",
                partial: chunkCount === 1 ? "Kam" : "Kamppi",
                type: "partial",
              });
              return;
            }
            if (message.type === "stream-finish") {
              emit({
                id: message.id,
                language: "fi",
                transcript: "Kamppi",
                type: "result",
              });
            }
          });
        },
      },
      {
        pattern: /^When live audio chunks are streamed and finished$/,
        run: async ({ world }) => {
          if (!world.client?.startStream) {
            throw new Error("Expected streaming speech client");
          }
          const partials: string[] = [];
          const stream = await world.client.startStream({
            onPartial(text) {
              partials.push(text);
            },
          });
          stream.push(new Float32Array([0.1, 0.2]));
          stream.push(new Float32Array([0.3, 0.4]));
          world.transcript = await stream.finish();
          world.partials = partials;

          const canceled = await world.client.startStream();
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
    ],
  }
);

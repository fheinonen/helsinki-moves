import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppStore } from "@client/app/app-store";
import { createAppController, type AppController } from "@client/app/app-controller";
import { renderAppShell } from "@client/app/app-shell";
import type { DeparturesClient } from "@client/services/departures-client";
import type { LocationService } from "@client/services/location-service";
import type { SpeechTranscribeClient } from "@client/services/speech-transcribe-client";
import type { VoiceRecorder } from "@client/features/voice/browser-voice-recorder";

interface World {
  cleanup?: () => void;
  controller?: AppController;
  root?: HTMLElement;
}

defineFeature<World>(
  test,
  `
Feature: Voice search controller

  Scenario: Voice search captures and stores a transcribed query
    Given the app controller has available voice recording and transcription
    When voice search is requested
    Then the voice phase returns to idle
    And the pending voice query is Kamppi
    And the status message is Captured voice query: Kamppi

  Scenario: App shell displays recognized speech and clears it on location refresh
    Given the app shell is rendered with available voice search and device location
    When voice search is requested
    Then the rendered recognized speech reads Heard: "Kamppi"
    When nearby departures are refreshed from device location
    Then the rendered recognized speech is empty

  Scenario: App shell updates recognized speech in realtime while listening
    Given the app shell is rendered with live streaming voice search
    When live voice search streams partial speech before finishing
    Then live partial speech appeared while listening and finalized as Kamppi
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given the app controller has available voice recording and transcription$/,
        run: ({ world }) => {
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { code: "unavailable", ok: false };
            },
          };
          const departuresClient: DeparturesClient = {
            async getLaterDepartures() {
              throw new Error("later departures are not part of this scenario");
            },
            async getDepartures() {
              throw new Error("Departures client should not be called");
            },
          };
          const voiceRecorder: VoiceRecorder = {
            async capture() {
              return {
                content: "ZmFrZQ==",
                fileName: "voice-query.webm",
                mimeType: "audio/webm",
              };
            },
          };
          const speechTranscribeClient: SpeechTranscribeClient = {
            async transcribe() {
              return "Kamppi";
            },
          };
          const store = createAppStore();
          world.controller = createAppController({
            departuresClient,
            locationService,
            speechTranscribeClient,
            store,
            voiceAvailability: "available",
            voiceRecorder,
          });
        },
      },
      {
        pattern: /^Given the app shell is rendered with available voice search and device location$/,
        run: ({ world }) => {
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { ok: true, value: { lat: 60.17, lon: 24.94 } };
            },
          };
          const departuresClient: DeparturesClient = {
            async getLaterDepartures() {
              return { departures: [] };
            },
            async getDepartures() {
              return {
                filterOptions: { destinations: [], lines: [] },
                mode: "BUS",
                selectedStopId: "HSL:STOP_A",
                station: {
                  departures: [],
                  distanceMeters: 80,
                  stopCode: "A1",
                  stopCodes: ["A1"],
                  stopName: "Kamppi",
                  type: "stop",
                },
                stops: [],
              };
            },
          };
          const voiceRecorder: VoiceRecorder = {
            async capture() {
              return {
                content: "ZmFrZQ==",
                fileName: "voice-query.webm",
                mimeType: "audio/webm",
              };
            },
          };
          const speechTranscribeClient: SpeechTranscribeClient = {
            async transcribe() {
              return "Kamppi";
            },
          };
          const store = createAppStore();
          const controller = createAppController({
            departuresClient,
            locationService,
            speechTranscribeClient,
            store,
            voiceAvailability: "available",
            voiceRecorder,
          });
          const doc = document.implementation.createHTMLDocument("voice-query");
          doc.body.innerHTML = "<div id='app'></div>";
          const root = doc.querySelector<HTMLElement>("#app");
          if (!root) {
            throw new Error("Expected app root");
          }
          world.controller = controller;
          world.root = root;
          world.cleanup = renderAppShell({
            controller,
            documentRef: doc,
            openVehicleSpan: () => () => undefined,
            root,
          });
        },
      },
      {
        pattern: /^When voice search is requested$/,
        run: async ({ world }) => {
          if (!world.controller) {
            throw new Error("Expected app controller");
          }
          await world.controller.startVoiceSearch();
        },
      },
      {
        pattern: /^When nearby departures are refreshed from device location$/,
        run: async ({ world }) => {
          if (!world.controller) {
            throw new Error("Expected app controller");
          }
          await world.controller.refreshNearbyDepartures();
        },
      },
      {
        pattern: /^Then the voice phase returns to idle$/,
        run: ({ assert, world }) => {
          assert.equal(world.controller?.store.getState().voice.phase, "idle");
        },
      },
      {
        pattern: /^Then the pending voice query is Kamppi$/,
        run: ({ assert, world }) => {
          assert.equal(world.controller?.store.getState().voice.pendingQuery, "Kamppi");
        },
      },
      {
        pattern: /^Then the status message is Captured voice query: Kamppi$/,
        run: ({ assert, world }) => {
          assert.equal(world.controller?.store.getState().statusMessage, "Captured voice query: Kamppi");
        },
      },
      {
        pattern: /^Then the rendered recognized speech reads (.+)$/,
        run: ({ args, assert, world }) => {
          const text = world.root?.querySelector("[data-voice-query]")?.textContent || "";
          assert.equal(text, args[0]);
        },
      },
      {
        pattern: /^Then the rendered recognized speech is empty$/,
        run: ({ assert, world }) => {
          const text = world.root?.querySelector("[data-voice-query]")?.textContent || "";
          assert.equal(text, "");
          world.cleanup?.();
        },
      },
      {
        pattern: /^Given the app shell is rendered with live streaming voice search$/,
        run: ({ world }) => {
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { code: "unavailable", ok: false };
            },
          };
          const departuresClient: DeparturesClient = {
            async getLaterDepartures() {
              return { departures: [] };
            },
            async getDepartures() {
              throw new Error("Departures client should not be called");
            },
          };

          let liveTextWhileListening = "";
          let hadLiveClassWhileListening = false;
          let onPartialCallback: ((text: string) => void) | undefined;

          const voiceRecorder: VoiceRecorder = {
            async capture(captureOptions) {
              captureOptions?.onAudioChunk?.(new Float32Array([0.1, 0.2]));
              liveTextWhileListening =
                world.root?.querySelector("[data-voice-query]")?.textContent || "";
              hadLiveClassWhileListening = Boolean(
                world.root?.querySelector("[data-voice-query]")?.classList.contains("is-live")
              );
              return {
                content: "ZmFrZQ==",
                fileName: "voice-query.webm",
                mimeType: "audio/webm",
              };
            },
          };

          const speechTranscribeClient: SpeechTranscribeClient = {
            async startStream(streamOptions) {
              onPartialCallback = streamOptions?.onPartial;
              return {
                cancel: () => undefined,
                async finish() {
                  return "Kamppi";
                },
                push() {
                  onPartialCallback?.("Kam");
                },
              };
            },
            async transcribe() {
              throw new Error("Batch transcribe should not run when streaming chunks arrived");
            },
          };

          const store = createAppStore();
          const controller = createAppController({
            departuresClient,
            locationService,
            speechTranscribeClient,
            store,
            voiceAvailability: "available",
            voiceRecorder,
          });
          const doc = document.implementation.createHTMLDocument("voice-live");
          doc.body.innerHTML = "<div id='app'></div>";
          const root = doc.querySelector<HTMLElement>("#app");
          if (!root) {
            throw new Error("Expected app root");
          }
          world.controller = controller;
          world.root = root;
          world.cleanup = () => {
            const queryEl = root.querySelector("[data-voice-query]");
            if (queryEl) {
              queryEl.setAttribute("data-observed-live", `${liveTextWhileListening}|${hadLiveClassWhileListening}`);
            }
          };
          const unmount = renderAppShell({
            controller,
            documentRef: doc,
            openVehicleSpan: () => () => undefined,
            root,
          });
          const recordLive = world.cleanup;
          world.cleanup = () => {
            recordLive();
            unmount();
          };
        },
      },
      {
        pattern: /^When live voice search streams partial speech before finishing$/,
        run: async ({ world }) => {
          if (!world.controller) {
            throw new Error("Expected app controller");
          }
          await world.controller.startVoiceSearch();
        },
      },
      {
        pattern: /^Then live partial speech appeared while listening and finalized as Kamppi$/,
        run: ({ assert, world }) => {
          const queryEl = world.root?.querySelector("[data-voice-query]");
          const finalText = queryEl?.textContent || "";
          const stillLive = Boolean(queryEl?.classList.contains("is-live"));
          world.cleanup?.();
          const observedLive = queryEl?.getAttribute("data-observed-live") || "";
          assert.equal(observedLive, 'Heard: "Kam"|true');
          assert.equal(finalText, 'Heard: "Kamppi"');
          assert.equal(stillLive, false);
        },
      },
    ],
  }
);

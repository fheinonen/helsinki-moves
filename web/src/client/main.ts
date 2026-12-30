import "@client/styles/main.css";
import { createAppStore } from "@client/app/app-store";
import { createAppController } from "@client/app/app-controller";
import { detectVoiceCapability } from "@client/features/voice/voice-capability";
import type { VoiceRecorder } from "@client/features/voice/browser-voice-recorder";
import type { GeocodeClient } from "@client/services/geocode-client";
import type { SpeechTranscribeClient } from "@client/services/speech-transcribe-client";
import { bootstrapApp } from "@client/app/bootstrap";
import { installClientErrorReporter } from "@client/services/client-error-reporter";
import { createBrowserDeparturesClient } from "@client/services/departures-client";
import { createBrowserLocationService } from "@client/services/location-service";

const boundFetch = window.fetch.bind(window);

installClientErrorReporter({
  fetchImpl: boundFetch,
  sendBeacon:
    typeof navigator.sendBeacon === "function"
      ? navigator.sendBeacon.bind(navigator)
      : undefined,
  windowRef: window,
});

const root = document.querySelector<HTMLElement>("#app");

if (!root) {
  throw new Error('Could not find app root element "#app"');
}

let voiceFeaturePromise: Promise<typeof import("@client/app/shell-voice-feature")> | null = null;
let loadedVoiceFeature: typeof import("@client/app/shell-voice-feature") | null = null;

function loadVoiceFeature(): Promise<typeof import("@client/app/shell-voice-feature")> {
  if (!voiceFeaturePromise) {
    voiceFeaturePromise = import("@client/app/shell-voice-feature").then((mod) => {
      loadedVoiceFeature = mod;
      return mod;
    });
  }
  return voiceFeaturePromise;
}

function createLazyGeocodeClient(): GeocodeClient {
  let inner: GeocodeClient | null = null;
  return {
    async resolve(input) {
      if (!inner) {
        const mod = await loadVoiceFeature();
        inner = mod.createBrowserGeocodeClient({ fetchImpl: boundFetch });
      }
      return inner.resolve(input);
    },
  };
}

function createLazySpeechTranscribeClient(): SpeechTranscribeClient {
  let inner: SpeechTranscribeClient | null = null;
  async function loadInner(): Promise<SpeechTranscribeClient> {
    if (!inner) {
      const mod = await loadVoiceFeature();
      inner = mod.createBrowserSpeechTranscribeClient();
    }
    return inner;
  }
  return {
    async startStream(options) {
      const client = await loadInner();
      if (!client.startStream) {
        throw new Error("Voice streaming is unavailable");
      }
      return client.startStream(options);
    },
    async transcribe(recording) {
      const client = await loadInner();
      return client.transcribe(recording);
    },
  };
}

function createLazyVoiceRecorder(): VoiceRecorder {
  let inner: VoiceRecorder | null = null;
  return {
    async capture(options) {
      if (!inner) {
        const mod = await loadVoiceFeature();
        inner = mod.createBrowserVoiceRecorder({
          MediaRecorderCtor: window.MediaRecorder,
          mediaDevices: navigator.mediaDevices,
        });
      }
      return inner.capture(options);
    },
  };
}

const store = createAppStore();
const voiceCapability = detectVoiceCapability({
  mediaDevices: navigator.mediaDevices,
  MediaRecorderCtor: window.MediaRecorder,
});
const promptImpl = typeof window.prompt === "function" ? window.prompt.bind(window) : null;
const controller = createAppController({
  departuresClient: createBrowserDeparturesClient({
    fetchImpl: boundFetch,
  }),
  geocodeClient: createLazyGeocodeClient(),
  locationService: createBrowserLocationService({
    geolocation: navigator.geolocation,
  }),
  speechTranscribeClient: voiceCapability.available ? createLazySpeechTranscribeClient() : null,
  store,
  voiceAvailability: voiceCapability.available ? "available" : "unavailable",
  voiceRecorder: voiceCapability.available ? createLazyVoiceRecorder() : null,
  voiceTypedFallbackPrompt: {
    request(error) {
      return loadedVoiceFeature
        ? loadedVoiceFeature.createBrowserVoiceTypedFallbackPrompt({ promptImpl }).request(error)
        : null;
    },
  },
});

bootstrapApp({
  controller,
  documentRef: document,
  historyRef: window.history,
  locationRef: window.location,
  root,
  storage: window.localStorage,
});

controller.initializeVoice();
void controller.loadInitialDepartures();

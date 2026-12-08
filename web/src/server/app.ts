import { Hono } from "hono";
import { registerClientErrorRoute } from "./routes/client-error.js";
import { registerDeparturesRoute } from "./routes/departures.js";
import { registerGeocodeRoute } from "./routes/geocode.js";
import { registerSpeechTranscribeRoute } from "./routes/speech-transcribe.js";
import { registerMapTileRoute } from "./routes/map-tile.js";
import { registerRideRoute } from "./routes/ride.js";
import { registerTransfersRoute } from "./routes/transfers.js";
import { registerVehicleSpanRoute } from "./routes/vehicle-span.js";
import { registerWalkRoute } from "./routes/walk.js";
import { createDigitransitService } from "./services/digitransit/client.js";
import type { DigitransitService } from "./services/digitransit/types.js";
import type { GeocodeService } from "./services/geocode/geocode-service.js";
import type { SpeechTranscriptionService } from "./services/voice/transcribe-service.js";
import type { ClientErrorPayload } from "../shared/contracts/client-error-contract.js";

interface AppOptions {
  digitransitService?: DigitransitService;
  geocodeService?: GeocodeService;
  logClientPayload?: (payload: ClientErrorPayload) => void;
  logServerError?: (entry: { message: string; method: string; path: string }) => void;
  now?: () => number;
  getApiKey?: () => string | undefined;
  liveVehicleFetch?: typeof fetch;
  mapTileFetch?: typeof fetch;
  speechTranscriptionService?: SpeechTranscriptionService | null;
  vehicleSpanSleep?: (ms: number) => Promise<void>;
}

function defaultLogClientPayload(payload: ClientErrorPayload): void {
  console.error(JSON.stringify({ event: "client_error", ...payload }));
}

function defaultLogServerError(entry: { message: string; method: string; path: string }): void {
  console.error(JSON.stringify({ event: "server_error", ...entry }));
}

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  const digitransitService = options.digitransitService || createDigitransitService({ now: options.now });
  const logServerError = options.logServerError ?? defaultLogServerError;

  app.onError((err, context) => {
    logServerError({
      message: err instanceof Error ? err.message : String(err),
      method: context.req.method,
      path: new URL(context.req.url).pathname,
    });
    return context.json({ error: "Internal server error" }, 500);
  });

  app.get("/api/health", (context) => context.json({ ok: true }, 200));

  registerDeparturesRoute(app, { digitransitService, now: options.now });
  registerClientErrorRoute(app, {
    logPayload: options.logClientPayload ?? defaultLogClientPayload,
  });
  registerGeocodeRoute(app, {
    digitransitService,
    geocodeService: options.geocodeService,
  });
  registerSpeechTranscribeRoute(app, {
    speechTranscriptionService: options.speechTranscriptionService,
  });
  registerRideRoute(app, {
    digitransitService,
    liveVehicleFetch: options.liveVehicleFetch,
    now: options.now,
  });
  registerTransfersRoute(app, { digitransitService });
  registerVehicleSpanRoute(app, {
    digitransitService,
    liveVehicleFetch: options.liveVehicleFetch,
    now: options.now,
    sleep: options.vehicleSpanSleep,
  });
  registerWalkRoute(app, { digitransitService });
  registerMapTileRoute(app, {
    fetchImpl: options.mapTileFetch,
    getApiKey: options.getApiKey,
  });

  app.notFound((context) => context.json({ error: "not found" }, 404));
  return app;
}

export const app = createApp();

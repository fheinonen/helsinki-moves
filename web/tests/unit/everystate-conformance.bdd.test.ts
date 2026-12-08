import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { conform, type Observation } from "everystate";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppController, type AppController } from "@client/app/app-controller";
import { createAppStore, type AppStore } from "@client/app/app-store";
import { createWalkSession } from "@client/features/departures/walk-session";
import { createRideTransfersController } from "@client/features/ride/ride-transfers-view";
import type { DeparturesClient } from "@client/services/departures-client";
import type { LocationService } from "@client/services/location-service";
import type { SpeechTranscribeClient } from "@client/services/speech-transcribe-client";
import { createBrowserVoiceRecorder, type VoiceRecorder } from "@client/features/voice/browser-voice-recorder";
import { createDigitransitService } from "@server/services/digitransit/client";
import { createLiveVehicleReader } from "@server/services/hsl-realtime/vehicle-feed";
import { readVehicleSpan } from "@server/services/vehicle-span/stream";
import type { DeparturesSuccessResponse } from "@shared/contracts/departures-contract";
import type { Departure } from "@shared/domain/departure";
import type { Mode } from "@shared/domain/mode";
import type { RideStop } from "@shared/domain/ride";
import type { TransfersResponse } from "@shared/domain/transfer";
import type { WalkRoute } from "@shared/domain/walk-route";

const SPECS_DIR = path.resolve(process.cwd(), "specs");
const CLOCK_MS = Date.parse("2026-03-07T10:00:00.000Z");

interface Deferred<T> {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

function loadSpec(name: string): { config: string; modules: Record<string, string>; root: string } {
  const source = readFileSync(path.join(SPECS_DIR, `${name}.tla`), "utf8");
  const config = readFileSync(path.join(SPECS_DIR, `${name}.cfg`), "utf8");
  return { config, modules: { [name]: source }, root: name };
}

function verifyConformance(specName: string, trace: Observation[]): string {
  const spec = loadSpec(specName);
  const result = conform({ ...spec, trace });
  if (result.status !== "conforms") {
    return `${result.status}: ${result.message ?? `line ${String(result.line)}`}`;
  }
  return "conforms";
}

function makeDeparture(line: string, minutes: number, destination = "Pasila"): Departure {
  return {
    departureIso: new Date(CLOCK_MS + minutes * 60_000).toISOString(),
    destination,
    line,
    stopId: "HSL:STOP1",
  };
}

function makeDeparturesResponse(input: {
  departures?: Departure[];
  line?: string;
  mode: Mode;
  stopId: string;
  stopName: string;
}): DeparturesSuccessResponse {
  const line = input.line ?? "67";
  const departures = input.departures ?? [makeDeparture(line, 5)];
  return {
    filterOptions: {
      destinations: [{ count: departures.length, value: "Pasila" }],
      lines: [{ count: departures.length, value: line }],
    },
    mode: input.mode,
    selectedStopId: input.stopId,
    station: {
      departures,
      distanceMeters: 80,
      stopCode: "S1",
      stopCodes: ["S1"],
      stopName: input.stopName,
      type: "stop",
    },
    stops: [
      {
        code: "S1",
        distanceMeters: 80,
        id: input.stopId,
        memberStopIds: [input.stopId],
        name: input.stopName,
        stopCodes: ["S1"],
      },
    ],
  };
}

function makeExitStop(stopId: string, name: string): RideStop {
  return {
    arrivalIso: new Date(CLOCK_MS + 10 * 60_000).toISOString(),
    code: stopId,
    lat: 60.17,
    lon: 24.94,
    name,
    platform: "1",
    realtime: true,
    stopId,
  };
}

function makeTransfersResponse(mode: Mode, tripId: string, stopName: string): TransfersResponse {
  return {
    availableModes: ["BUS", "TRAM"],
    mode,
    options: [
      {
        departureIso: new Date(CLOCK_MS + 15 * 60_000).toISOString(),
        destination: "Kamppi",
        distanceMeters: 60,
        line: mode === "BUS" ? "550" : "4",
        mode,
        platform: "2",
        stopId: `HSL:T_${mode}`,
        stopName,
        tripId,
      },
    ],
  };
}

function makeWalkCard(documentRef: Document, stopId: string, line: string): HTMLTableRowElement {
  const row = documentRef.createElement("tr");
  row.dataset.stopId = stopId;
  row.dataset.line = line;
  row.dataset.destination = "Pasila";
  row.dataset.tripId = `HSL:TRIP_${line}`;
  const time = documentRef.createElement("time");
  time.setAttribute("datetime", new Date(CLOCK_MS + 10 * 60_000).toISOString());
  row.appendChild(time);
  return row;
}

const SAMPLE_WALK_ROUTE: WalkRoute = {
  points: [
    { lat: 60.17, lon: 24.94 },
    { lat: 60.171, lon: 24.941 },
  ],
  seconds: 180,
};

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

interface World {
  conformanceStatus?: string;
  controller?: AppController;
  extendCallCount: number;
  finalStationName?: string | null;
  finalMode?: Mode;
  finalTransferStopName?: string | null;
  finalTransferMode?: Mode | null;
  finalWalkShown?: boolean;
  finalWalkLoading?: boolean;
  upstreamFetchCount: number;
  cacheRecovered?: boolean;
  store?: AppStore;
  trace: Observation[];
}

defineFeature<World>(
  test,
  `
Feature: Formal model conformance of helsinki-moves state machines

  Scenario: Voice line intent preempts an in-flight departures refresh without stale overwrite
    Given an app controller ready for concurrent refresh and voice line-intent searches
    When a normal refresh starts, voice line intent resolves first, and the stale refresh finishes last
    Then the recorded departures trace conforms to DeparturesLifecycle
    And the board keeps the voice line-intent station Tram 67 Stop

  Scenario: A newer departures refresh preempts an in-flight voice line intent
    Given an app controller ready for concurrent refresh and voice line-intent searches
    When voice line intent starts, a newer refresh resolves first, and the stale voice intent finishes last
    Then the recorded departures trace conforms to DeparturesLifecycle
    And the board keeps the refreshed station Fresh Rail Stop

  Scenario: An aborted later-departures extend does not prematurely unlock a newer in-flight extend
    Given an app controller loaded with a departure board at the bottom scroll edge
    When the rider triggers an extend, scrolls up, triggers a second extend, and the first extend rejects
    Then the recorded departures trace conforms to DeparturesLifecycle
    And a subsequent downward push does not launch a third extend while the second is in flight

  Scenario: Walk session preserves a shown map on refresh failure and ignores late arrivals after close
    Given a walk session attached to a departure table
    When the first walk arrives, a refresh fails, and a later attempt resolves after close
    Then the recorded walk trace conforms to WalkSession
    And the closed walk session has no mounted map and no loading indicator

  Scenario: Nearby stops cache deduplicates concurrent calls and recovers after an upstream failure
    Given a Digitransit nearby stops service with a controllable upstream transport
    When two callers share a failing fetch and a third caller retries after failure
    Then the recorded cache trace conforms to NearbyStopsCache
    And the upstream was called twice and the retry caller succeeded

  Scenario: Changing a ride exit stop discards a late-resolving transfer poll
    Given a ride transfers controller watching exit stop E1 with a pending poll
    When the rider switches the exit stop to E2 and the stale E1 poll resolves afterward
    Then the recorded transfers trace conforms to RideTransfersPolling
    And the transfers drawer does not display stale E1 transfer options

  Scenario: Watching a transfer during an auto-mode poll ignores a mismatched mode response
    Given a ride transfers controller that opened exit stop E1 in auto mode
    When the rider watches a BUS transfer while a second auto-mode poll resolves with TRAM
    Then the recorded transfers trace conforms to RideTransfersPolling
    And the watched BUS transfer remains visible in the watch card

  Scenario: Browser voice recorder clears both timers and stops microphone tracks on late dataavailable settlement
    When a browser voice recorder capture stops and receives late audio data before grace expiry
    Then the recorded voice recorder trace conforms to BrowserVoiceRecorder

  Scenario: Vehicle span SSE stream survives transient polling errors and preserves span-before-position ordering
    When a vehicle span stream opens with place, emits span, hits a transient poll failure, and emits a newer position
    Then the recorded vehicle span trace conforms to VehicleSpanStream

  Scenario: Live vehicle feed cache deduplicates concurrent callers under single-flight semantics
    When two concurrent live vehicle readers request the same trip during a shared fetch
    Then the live feed upstream is called once and the trace conforms to NearbyStopsCache
  `,
  {
    createWorld: () => ({
      extendCallCount: 0,
      trace: [],
      upstreamFetchCount: 0,
    }),
    stepDefinitions: [
      {
        pattern: /^Given an app controller ready for concurrent refresh and voice line-intent searches$/,
        run: ({ world }) => {
          world.store = createAppStore({
            activeMode: "RAIL",
            coords: { lat: 60.17, lon: 24.94 },
          });
          world.trace = [{ state: { loadState: "idle", lastWriterReq: 0, activeReq: 0 } }];
        },
      },
      {
        pattern:
          /^When a normal refresh starts, voice line intent resolves first, and the stale refresh finishes last$/,
        run: async ({ world }) => {
          const store = world.store;
          if (!store) throw new Error("Expected store");

          const normalDeferred = createDeferred<DeparturesSuccessResponse>();
          const voiceDeferred = createDeferred<DeparturesSuccessResponse>();
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { ok: true, value: { lat: 60.17, lon: 24.94 } };
            },
          };
          const departuresClient: DeparturesClient = {
            async getLaterDepartures() {
              return { departures: [] };
            },
            async getDepartures(input) {
              if (input.lineIntent) {
                return voiceDeferred.promise;
              }
              return normalDeferred.promise;
            },
          };
          const voiceRecorder: VoiceRecorder = {
            async capture() {
              return { content: "ZmFrZQ==", fileName: "q.webm", mimeType: "audio/webm" };
            },
          };
          const speechTranscribeClient: SpeechTranscribeClient = {
            async transcribe() {
              return "tram 67";
            },
          };

          const controller = createAppController({
            departuresClient,
            locationService,
            speechTranscribeClient,
            store,
            voiceAvailability: "available",
            voiceRecorder,
          });
          world.controller = controller;

          const refreshPromise = controller.refreshNearbyDepartures();
          await flushMicrotasks();
          world.trace.push({
            action: "StartNormalRequest",
            state: { loadState: store.getState().loadState },
          });

          const voicePromise = controller.startVoiceSearch();
          await flushMicrotasks();
          world.trace.push({ action: "StartVoiceLineIntent" });

          voiceDeferred.resolve(
            makeDeparturesResponse({
              line: "67",
              mode: "TRAM",
              stopId: "HSL:TRAM67",
              stopName: "Tram 67 Stop",
            })
          );
          await voicePromise;
          world.trace.push({
            action: "CompletePrimary",
            params: [2],
            state: {
              loadState: store.getState().loadState,
              lastWriterReq: store.getState().station?.stopName === "Tram 67 Stop" ? 2 : 1,
            },
          });

          normalDeferred.resolve(
            makeDeparturesResponse({
              line: "A",
              mode: "RAIL",
              stopId: "HSL:STALE",
              stopName: "Stale Rail Stop",
            })
          );
          await refreshPromise;
          world.finalStationName = store.getState().station?.stopName ?? null;
          world.trace.push({
            action: "CompletePrimary",
            params: [1],
            state: {
              loadState: store.getState().loadState,
              lastWriterReq: store.getState().station?.stopName === "Tram 67 Stop" ? 2 : 1,
            },
          });
        },
      },
      {
        pattern:
          /^When voice line intent starts, a newer refresh resolves first, and the stale voice intent finishes last$/,
        run: async ({ world }) => {
          const store = world.store;
          if (!store) throw new Error("Expected store");

          const voiceDeferred = createDeferred<DeparturesSuccessResponse>();
          const normalDeferred = createDeferred<DeparturesSuccessResponse>();
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { ok: true, value: { lat: 60.17, lon: 24.94 } };
            },
          };
          const departuresClient: DeparturesClient = {
            async getLaterDepartures() {
              return { departures: [] };
            },
            async getDepartures(input) {
              if (input.lineIntent) {
                return voiceDeferred.promise;
              }
              return normalDeferred.promise;
            },
          };
          const voiceRecorder: VoiceRecorder = {
            async capture() {
              return { content: "ZmFrZQ==", fileName: "q.webm", mimeType: "audio/webm" };
            },
          };
          const speechTranscribeClient: SpeechTranscribeClient = {
            async transcribe() {
              return "tram 67";
            },
          };

          const controller = createAppController({
            departuresClient,
            locationService,
            speechTranscribeClient,
            store,
            voiceAvailability: "available",
            voiceRecorder,
          });
          world.controller = controller;

          const voicePromise = controller.startVoiceSearch();
          await flushMicrotasks();
          world.trace.push({ action: "StartVoiceLineIntent" });

          const refreshPromise = controller.refreshNearbyDepartures();
          await flushMicrotasks();
          world.trace.push({
            action: "StartNormalRequest",
            state: { loadState: store.getState().loadState },
          });

          normalDeferred.resolve(
            makeDeparturesResponse({
              line: "A",
              mode: "RAIL",
              stopId: "HSL:FRESH",
              stopName: "Fresh Rail Stop",
            })
          );
          await refreshPromise;
          world.trace.push({
            action: "CompletePrimary",
            params: [2],
            state: {
              loadState: store.getState().loadState,
              lastWriterReq: store.getState().station?.stopName === "Fresh Rail Stop" ? 2 : 1,
            },
          });

          voiceDeferred.resolve(
            makeDeparturesResponse({
              line: "67",
              mode: "TRAM",
              stopId: "HSL:STALE_TRAM",
              stopName: "Stale Tram Stop",
            })
          );
          await voicePromise;
          world.finalStationName = store.getState().station?.stopName ?? null;
          world.trace.push({
            action: "CompletePrimary",
            params: [1],
            state: {
              loadState: store.getState().loadState,
              lastWriterReq: store.getState().station?.stopName === "Fresh Rail Stop" ? 2 : 1,
            },
          });
        },
      },
      {
        pattern: /^Given an app controller loaded with a departure board at the bottom scroll edge$/,
        run: async ({ world }) => {
          const store = createAppStore({
            activeMode: "RAIL",
            coords: { lat: 60.17, lon: 24.94 },
          });
          world.store = store;
          world.trace = [{ state: { loadState: "idle", holdPhase: "idle" } }];
        },
      },
      {
        pattern:
          /^When the rider triggers an extend, scrolls up, triggers a second extend, and the first extend rejects$/,
        run: async ({ world }) => {
          const store = world.store;
          if (!store) throw new Error("Expected store");

          const extendDeferreds: Array<Deferred<{ departures: Departure[] }>> = [];
          const departuresClient: DeparturesClient = {
            async getDepartures() {
              return makeDeparturesResponse({
                departures: [makeDeparture("A", 5), makeDeparture("A", 10)],
                line: "A",
                mode: "RAIL",
                stopId: "HSL:PASILA",
                stopName: "Pasila",
              });
            },
            getLaterDepartures() {
              world.extendCallCount += 1;
              const deferred = createDeferred<{ departures: Departure[] }>();
              extendDeferreds.push(deferred);
              return deferred.promise;
            },
          };

          const controller = createAppController({
            departuresClient,
            locationService: {
              async getCurrentPosition() {
                return { ok: true, value: { lat: 60.17, lon: 24.94 } };
              },
            },
            store,
          });
          world.controller = controller;

          const atBottom = { clientHeight: 200, scrollHeight: 240, scrollTop: 40 };
          const downPush = { deltaY: 120, kind: "wheel" as const };
          const upPush = { deltaY: -120, kind: "wheel" as const };

          await controller.refreshNearbyDepartures();
          world.trace.push({ action: "StartNormalRequest" });
          world.trace.push({
            action: "CompletePrimary",
            params: [1],
            state: { loadState: store.getState().loadState },
          });

          controller.noteScrollPush(downPush, atBottom);
          world.trace.push({ action: "PushDownArrive", state: { holdPhase: "arrived" } });

          controller.noteScrollPush(downPush, atBottom);
          world.trace.push({ action: "PushDownExtend", state: { holdPhase: "held" } });

          controller.noteScrollPush(upPush, atBottom);
          world.trace.push({ action: "ScrollUp", state: { holdPhase: "idle" } });

          controller.noteScrollPush(downPush, atBottom);
          world.trace.push({ action: "PushDownArrive", state: { holdPhase: "arrived" } });

          controller.noteScrollPush(downPush, atBottom);
          world.trace.push({ action: "PushDownExtend", state: { holdPhase: "held" } });

          extendDeferreds[0].reject(new DOMException("Aborted", "AbortError"));
          await flushMicrotasks();

          const callsBeforeExtraPush = world.extendCallCount;
          controller.noteScrollPush(downPush, atBottom);
          const stayedHeld = world.extendCallCount === callsBeforeExtraPush;

          world.trace.push({
            action: "SettleExtend",
            params: [1, "failed"],
            state: { holdPhase: stayedHeld ? "held" : "arrived" },
          });

          extendDeferreds[1].resolve({ departures: [makeDeparture("Z", 30)] });
          await flushMicrotasks();
          world.trace.push({
            action: "SettleExtend",
            params: [2, "grew"],
            state: { holdPhase: "arrived" },
          });
        },
      },
      {
        pattern: /^Then the recorded departures trace conforms to DeparturesLifecycle$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("DeparturesLifecycle", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern: /^Then the board keeps the voice line-intent station (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.finalStationName, args[0]);
        },
      },
      {
        pattern: /^Then the board keeps the refreshed station (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.finalStationName, args[0]);
        },
      },
      {
        pattern: /^Then a subsequent downward push does not launch a third extend while the second is in flight$/,
        run: ({ assert, world }) => {
          assert.equal(world.extendCallCount, 2);
        },
      },
      {
        pattern: /^Given a walk session attached to a departure table$/,
        run: ({ world }) => {
          world.trace = [{ state: { status: "idle", shownId: 0, pendingId: 0, loadingId: 0 } }];
        },
      },
      {
        pattern: /^When the first walk arrives, a refresh fails, and a later attempt resolves after close$/,
        run: async ({ world }) => {
          const container = document.createElement("div");
          const table = document.createElement("table");
          const tbody = document.createElement("tbody");
          const card1 = makeWalkCard(document, "HSL:W1", "4");
          const card2 = makeWalkCard(document, "HSL:W2", "6");
          const card3 = makeWalkCard(document, "HSL:W3", "7");
          tbody.append(card1, card2, card3);
          table.appendChild(tbody);
          container.appendChild(table);
          document.body.appendChild(container);

          const deferreds = [
            createDeferred<WalkRoute | null>(),
            createDeferred<WalkRoute | null>(),
            createDeferred<WalkRoute | null>(),
          ];
          let callIndex = 0;

          const session = createWalkSession({
            closeVehicle() {},
            documentRef: document,
            fetchWalk: () => deferreds[callIndex++].promise,
            readCoords: () => ({ lat: 60.17, lon: 24.94 }),
            table,
          });

          const hasMap = () => container.querySelector("[data-walk-map='true']") !== null;
          const hasLoading = () => container.querySelector("[data-walk-loading='true']") !== null;

          session.openForCard(card1);
          world.trace.push({
            action: "Hold",
            state: { status: "pending", pendingId: 1, loadingId: hasLoading() ? 1 : 0 },
          });

          deferreds[0].resolve(SAMPLE_WALK_ROUTE);
          await flushMicrotasks();
          world.trace.push({
            action: "Arrive",
            params: [1],
            state: {
              status: hasMap() ? "shown" : "idle",
              shownId: hasMap() ? 1 : 0,
              pendingId: 0,
              loadingId: hasLoading() ? 1 : 0,
            },
          });

          session.openForCard(card2);
          world.trace.push({
            action: "Hold",
            state: { status: "shown", shownId: 1, pendingId: 2, loadingId: hasLoading() ? 2 : 0 },
          });

          deferreds[1].reject(new Error("walk unavailable"));
          await flushMicrotasks();
          world.trace.push({
            action: "Fail",
            params: [2],
            state: {
              status: hasMap() ? "shown" : "failed",
              shownId: hasMap() ? 1 : 0,
              pendingId: 0,
              loadingId: hasLoading() ? 2 : 0,
            },
          });

          session.openForCard(card3);
          world.trace.push({
            action: "Hold",
            state: { status: "shown", shownId: 1, pendingId: 3, loadingId: hasLoading() ? 3 : 0 },
          });

          session.close();
          world.trace.push({
            action: "Close",
            state: {
              status: hasMap() ? "shown" : "idle",
              shownId: hasMap() ? 1 : 0,
              pendingId: 0,
              loadingId: hasLoading() ? 3 : 0,
            },
          });

          deferreds[2].resolve(SAMPLE_WALK_ROUTE);
          await flushMicrotasks();
          world.finalWalkShown = hasMap();
          world.finalWalkLoading = hasLoading();
          world.trace.push({
            action: "Fail",
            params: [3],
            state: {
              status: hasMap() ? "shown" : "idle",
              shownId: hasMap() ? 1 : 0,
              pendingId: 0,
              loadingId: hasLoading() ? 3 : 0,
            },
          });

          container.remove();
        },
      },
      {
        pattern: /^Then the recorded walk trace conforms to WalkSession$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("WalkSession", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern: /^Then the closed walk session has no mounted map and no loading indicator$/,
        run: ({ assert, world }) => {
          assert.equal(world.finalWalkShown, false);
          assert.equal(world.finalWalkLoading, false);
        },
      },
      {
        pattern: /^Given a Digitransit nearby stops service with a controllable upstream transport$/,
        run: ({ world }) => {
          world.trace = [{ state: { cacheState: "empty", cacheGen: 0 } }];
        },
      },
      {
        pattern: /^When two callers share a failing fetch and a third caller retries after failure$/,
        run: async ({ world }) => {
          const firstFetch = createDeferred<Response>();
          const secondFetch = createDeferred<Response>();

          const service = createDigitransitService({
            fetchImpl: async () => {
              world.upstreamFetchCount += 1;
              return world.upstreamFetchCount === 1 ? firstFetch.promise : secondFetch.promise;
            },
            getApiKey: () => "test-key",
            nearbyStopsCacheTtlMs: 60_000,
            now: () => CLOCK_MS,
          });

          const call1 = service.getNearbyStops({ lat: 60.17, lon: 24.94, radius: 1200 });
          world.trace.push({
            action: "RequestMiss",
            params: ["c1"],
            state: { cacheState: "inflight", cacheGen: 1 },
          });

          const call2 = service.getNearbyStops({ lat: 60.17, lon: 24.94, radius: 1200 });
          world.trace.push({
            action: "RequestJoinInFlight",
            params: ["c2"],
            state: { cacheState: "inflight", cacheGen: 1 },
          });

          firstFetch.reject(new Error("upstream outage"));
          world.trace.push({ action: "UpstreamFail", params: [1] });

          const [r1, r2] = await Promise.allSettled([call1, call2]);
          world.trace.push({
            action: "CallerReceiveFailure",
            params: ["c1"],
            state: { cacheState: "empty", callerState: { c1: r1.status === "rejected" ? "err" : "ok", "...": 0 } },
          });
          world.trace.push({
            action: "CallerReceiveFailure",
            params: ["c2"],
            state: { callerState: { c2: r2.status === "rejected" ? "err" : "ok", "...": 0 } },
          });

          const call3 = service.getNearbyStops({ lat: 60.17, lon: 24.94, radius: 1200 });
          world.trace.push({
            action: "RequestMiss",
            params: ["c3"],
            state: { cacheState: "inflight", cacheGen: 2 },
          });

          secondFetch.resolve(
            new Response(
              JSON.stringify({
                data: {
                  stopsByRadius: {
                    edges: [
                      {
                        node: {
                          distance: 50,
                          stop: {
                            code: "S1",
                            gtfsId: "HSL:1",
                            lat: 60.17,
                            lon: 24.94,
                            name: "Central",
                            vehicleMode: "RAIL",
                          },
                        },
                      },
                    ],
                  },
                },
              }),
              { headers: { "content-type": "application/json" }, status: 200 }
            )
          );
          world.trace.push({
            action: "UpstreamSucceed",
            params: [2],
            state: { cacheState: "value", cacheGen: 2 },
          });

          const stops = await call3;
          world.cacheRecovered = stops.length === 1;
          world.trace.push({
            action: "CallerReceiveSuccess",
            params: ["c3"],
            state: { callerState: { c3: world.cacheRecovered ? "ok" : "err", "...": 0 } },
          });
        },
      },
      {
        pattern: /^Then the recorded cache trace conforms to NearbyStopsCache$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("NearbyStopsCache", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern: /^Then the upstream was called twice and the retry caller succeeded$/,
        run: ({ assert, world }) => {
          assert.equal(world.upstreamFetchCount, 2);
          assert.equal(world.cacheRecovered, true);
        },
      },
      {
        pattern: /^Given a ride transfers controller watching exit stop E1 with a pending poll$/,
        run: ({ world }) => {
          world.trace = [{ state: { rideActive: false, currentExit: "none", hasResponse: false } }];
        },
      },
      {
        pattern: /^When the rider switches the exit stop to E2 and the stale E1 poll resolves afterward$/,
        run: async ({ world }) => {
          const store = createAppStore();
          const controller = createAppController({
            departuresClient: {
              async getDepartures() {
                throw new Error("not used");
              },
              async getLaterDepartures() {
                return { departures: [] };
              },
            },
            locationService: {
              async getCurrentPosition() {
                return { code: "unavailable", ok: false };
              },
            },
            store,
          });

          const poll1 = createDeferred<TransfersResponse | null>();
          const transfers = createRideTransfersController({
            controller,
            destinationColorFor: () => "#44aa99",
            documentRef: document,
            fetchTransfers: () => poll1.promise,
            onChange() {},
          });

          const e1 = makeExitStop("HSL:E1", "Exit 1");
          const e2 = makeExitStop("HSL:E2", "Exit 2");

          controller.startRide({ tripId: "HSL:RIDE1" });
          world.trace.push({ action: "StartRide", state: { rideActive: true } });

          controller.setRideExitStop(e1.stopId);
          transfers.sync({
            active: true,
            exitStop: e1,
            rideMode: "RAIL",
            transferMode: null,
            transferTripId: null,
          });
          world.trace.push({ action: "ChangeExit", params: ["e1"], state: { currentExit: "e1" } });

          transfers.toggleDrawer();
          world.trace.push({ action: "OpenDrawer", state: { drawerOpen: true } });

          controller.setRideExitStop(e2.stopId);
          transfers.sync({
            active: true,
            exitStop: e2,
            rideMode: "RAIL",
            transferMode: null,
            transferTripId: null,
          });
          world.trace.push({
            action: "ChangeExit",
            params: ["e2"],
            state: { currentExit: "e2", drawerOpen: false, hasResponse: false },
          });

          poll1.resolve(makeTransfersResponse("BUS", "HSL:T_E1", "Stale E1 Stop"));
          await flushMicrotasks();

          transfers.toggleDrawer();
          const drawer = transfers.renderDrawer({
            arrivalIso: e2.arrivalIso,
            transferTripId: null,
          });
          const staleText = drawer?.textContent ?? "";
          const leakedStale = staleText.includes("Stale E1 Stop");
          world.finalTransferStopName = leakedStale ? "Stale E1 Stop" : null;

          world.trace.push({
            action: "PollResolve",
            params: [1, "BUS"],
            state: { hasResponse: leakedStale },
          });

          transfers.cleanup();
        },
      },
      {
        pattern: /^Given a ride transfers controller that opened exit stop E1 in auto mode$/,
        run: ({ world }) => {
          world.trace = [{ state: { rideActive: false, currentExit: "none", hasResponse: false } }];
        },
      },
      {
        pattern: /^When the rider watches a BUS transfer while a second auto-mode poll resolves with TRAM$/,
        run: async ({ world }) => {
          const store = createAppStore();
          const controller = createAppController({
            departuresClient: {
              async getDepartures() {
                throw new Error("not used");
              },
              async getLaterDepartures() {
                return { departures: [] };
              },
            },
            locationService: {
              async getCurrentPosition() {
                return { code: "unavailable", ok: false };
              },
            },
            store,
          });

          const polls = [
            createDeferred<TransfersResponse | null>(),
            createDeferred<TransfersResponse | null>(),
          ];
          let pollIndex = 0;

          const transfers = createRideTransfersController({
            controller,
            destinationColorFor: () => "#44aa99",
            documentRef: document,
            fetchTransfers: () => polls[pollIndex++].promise,
            fetchWalk: async () => SAMPLE_WALK_ROUTE,
            onChange() {},
          });

          const e1 = makeExitStop("HSL:E1", "Exit 1");
          controller.startRide({ tripId: "HSL:RIDE1" });
          world.trace.push({ action: "StartRide", state: { rideActive: true } });

          controller.setRideExitStop(e1.stopId);
          transfers.sync({
            active: true,
            exitStop: e1,
            rideMode: "RAIL",
            transferMode: null,
            transferTripId: null,
          });
          world.trace.push({ action: "ChangeExit", params: ["e1"], state: { currentExit: "e1" } });

          transfers.toggleDrawer();
          world.trace.push({ action: "OpenDrawer", state: { drawerOpen: true } });

          polls[0].resolve(makeTransfersResponse("BUS", "HSL:BUS_550", "Bus Stop"));
          await flushMicrotasks();
          world.trace.push({
            action: "PollResolve",
            params: [1, "BUS"],
            state: { hasResponse: true, responseMode: "BUS" },
          });

          transfers.toggleDrawer();
          world.trace.push({ action: "CloseDrawer", state: { drawerOpen: false } });

          transfers.toggleDrawer();
          world.trace.push({ action: "OpenDrawer", state: { drawerOpen: true } });

          const drawer = transfers.renderDrawer({
            arrivalIso: e1.arrivalIso,
            transferTripId: null,
          });
          const row = drawer?.querySelector<HTMLButtonElement>("[data-transfer-option='HSL:BUS_550']");
          row?.click();
          world.trace.push({
            action: "WatchTransfer",
            state: { watchedTransfer: true, drawerOpen: false, requestedMode: "BUS" },
          });

          polls[1].resolve(makeTransfersResponse("TRAM", "HSL:TRAM_4", "Tram Stop"));
          await flushMicrotasks();

          const watchCard = transfers.renderWatchCard({
            arrivalIso: e1.arrivalIso,
            transferTripId: store.getState().ride.transferTripId,
          });
          const keptBusWatch = Boolean(watchCard && watchCard.textContent?.includes("550"));
          world.finalTransferMode = keptBusWatch ? "BUS" : "TRAM";

          world.trace.push({
            action: "PollResolve",
            params: [2, "TRAM"],
            state: { hasResponse: true, responseMode: keptBusWatch ? "BUS" : "TRAM" },
          });

          transfers.cleanup();
        },
      },
      {
        pattern: /^Then the recorded transfers trace conforms to RideTransfersPolling$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("RideTransfersPolling", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern: /^Then the transfers drawer does not display stale E1 transfer options$/,
        run: ({ assert, world }) => {
          assert.equal(world.finalTransferStopName, null);
        },
      },
      {
        pattern: /^Then the watched BUS transfer remains visible in the watch card$/,
        run: ({ assert, world }) => {
          assert.equal(world.finalTransferMode, "BUS");
        },
      },
      {
        pattern:
          /^When a browser voice recorder capture stops and receives late audio data before grace expiry$/,
        run: async ({ world }) => {
          const scheduled = new Map<number, () => void>();
          let nextTimerId = 1;
          let tracksOpen = true;
          let settlementCount = 0;
          const listeners = new Map<string, Array<(event: unknown) => void>>();

          class FakeMediaRecorder {
            static isTypeSupported() {
              return true;
            }
            state = "inactive";
            addEventListener(type: string, cb: (event: unknown) => void) {
              const list = listeners.get(type) ?? [];
              list.push(cb);
              listeners.set(type, list);
            }
            requestData() {}
            start() {
              this.state = "recording";
            }
            stop() {
              this.state = "inactive";
              for (const cb of listeners.get("stop") ?? []) {
                cb(new Event("stop"));
              }
            }
          }

          const recorder = createBrowserVoiceRecorder({
            MediaRecorderCtor: FakeMediaRecorder as unknown as typeof MediaRecorder,
            clearTimeoutImpl: (handle) => {
              scheduled.delete(handle as unknown as number);
            },
            mediaDevices: {
              async getUserMedia() {
                return {
                  getTracks: () => [
                    {
                      stop() {
                        tracksOpen = false;
                      },
                    },
                  ],
                } as unknown as MediaStream;
              },
            },
            setTimeoutImpl: (cb) => {
              const id = nextTimerId++;
              scheduled.set(id, cb);
              return id as unknown as ReturnType<typeof setTimeout>;
            },
          });

          const capturePromise = recorder.capture().then(() => {
            settlementCount += 1;
          });
          await flushMicrotasks();

          world.trace = [
            {
              state: {
                graceTimerArmed: scheduled.size > 1,
                hasData: false,
                phase: "recording",
                settlementCount,
                stopTimerArmed: scheduled.has(1),
                tracksOpen,
              },
            },
          ];

          const stopTimer = scheduled.get(1);
          scheduled.delete(1);
          stopTimer?.();
          world.trace.push({
            action: "StopTimerFire",
            state: {
              graceTimerArmed: scheduled.has(2),
              phase: "stopping",
              stopTimerArmed: scheduled.has(1),
              tracksOpen,
            },
          });

          const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
          for (const cb of listeners.get("dataavailable") ?? []) {
            cb({ data: blob });
          }
          await capturePromise;

          world.trace.push({
            action: "DataAvailableAfterStop",
            state: {
              graceTimerArmed: scheduled.has(2),
              hasData: true,
              phase: "settled",
              settlementCount,
              stopTimerArmed: scheduled.has(1),
              tracksOpen,
            },
          });
        },
      },
      {
        pattern: /^Then the recorded voice recorder trace conforms to BrowserVoiceRecorder$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("BrowserVoiceRecorder", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern:
          /^When a vehicle span stream opens with place, emits span, hits a transient poll failure, and emits a newer position$/,
        run: async ({ world }) => {
          let active = true;
          let readIndex = 0;
          const reads: Array<() => Promise<{ lat: number; lon: number } | null>> = [
            async () => null,
            async () => ({ lat: 60.17, lon: 24.94 }),
            async () => {
              throw new Error("transient feed timeout");
            },
            async () => ({ lat: 60.175, lon: 24.945 }),
          ];

          const stream = readVehicleSpan({
            intervalMs: 1,
            isActive: () => active,
            readStop: async () => ({ lat: 60.18, lon: 24.95 }),
            readVehicle: () => {
              const fn = reads[Math.min(readIndex, reads.length - 1)];
              readIndex += 1;
              return fn ? fn() : Promise.resolve(null);
            },
            sleep: async () => undefined,
          });

          world.trace = [
            { state: { clientActive: true, emittedPos: false, emittedSpan: false, phase: "init" } },
          ];

          const first = await stream.next();
          if (!first.done && first.value.type === "place") {
            world.trace.push({
              action: "EmitPlaceAndWait",
              state: { emittedPos: false, emittedSpan: false, phase: "waiting" },
            });
          }

          const second = await stream.next();
          if (!second.done && second.value.type === "span") {
            world.trace.push({
              action: "EmitSpan",
              state: { emittedPos: false, emittedSpan: true, phase: "streaming" },
            });
          }

          const third = await stream.next();
          world.trace.push({
            action: "TransientPollFailure",
            state: { emittedSpan: true, phase: third.done ? "crashed" : "streaming" },
          });
          if (!third.done && third.value.type === "position") {
            world.trace.push({
              action: "EmitPosition",
              state: { emittedPos: true, emittedSpan: true, phase: "streaming" },
            });
          }

          active = false;
          await stream.return(undefined);
          world.trace.push({
            action: "ClientDisconnect",
            state: { clientActive: false, phase: "closed" },
          });
        },
      },
      {
        pattern: /^Then the recorded vehicle span trace conforms to VehicleSpanStream$/,
        run: ({ assert, world }) => {
          world.conformanceStatus = verifyConformance("VehicleSpanStream", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
      {
        pattern: /^When two concurrent live vehicle readers request the same trip during a shared fetch$/,
        run: async ({ world }) => {
          const deferred = createDeferred<Response>();
          let fetchCount = 0;
          const reader = createLiveVehicleReader({
            fetchImpl: async () => {
              fetchCount += 1;
              return deferred.promise;
            },
            now: () => CLOCK_MS,
          });

          world.trace = [{ state: { cacheGen: 0, cacheState: "empty" } }];
          const p1 = reader("HSL:1004_20260307_La_1_1000");
          world.trace.push({
            action: "RequestMiss",
            params: ["c1"],
            state: { cacheGen: fetchCount, cacheState: "inflight" },
          });
          const p2 = reader("HSL:1004_20260307_La_1_1000");
          world.trace.push({
            action: "RequestJoinInFlight",
            params: ["c2"],
            state: { cacheGen: fetchCount, cacheState: "inflight" },
          });

          deferred.resolve(new Response(new Uint8Array(), { status: 200 }));
          await Promise.all([p1, p2]);
          world.upstreamFetchCount = fetchCount;
          world.trace.push({
            action: "UpstreamSucceed",
            params: [1],
            state: { cacheGen: 1, cacheState: "value" },
          });
          world.trace.push({
            action: "CallerReceiveSuccess",
            params: ["c1"],
            state: { callerState: { "...": 0, c1: "ok" } },
          });
          world.trace.push({
            action: "CallerReceiveSuccess",
            params: ["c2"],
            state: { callerState: { "...": 0, c2: "ok" } },
          });
        },
      },
      {
        pattern: /^Then the live feed upstream is called once and the trace conforms to NearbyStopsCache$/,
        run: ({ assert, world }) => {
          assert.equal(world.upstreamFetchCount, 1);
          world.conformanceStatus = verifyConformance("NearbyStopsCache", world.trace);
          assert.equal(world.conformanceStatus, "conforms");
        },
      },
    ],
  }
);

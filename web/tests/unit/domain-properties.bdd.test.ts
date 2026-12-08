import fc from "fast-check";
import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppStore, deriveRidePhase } from "@client/app/app-store";
import { createDigitransitService } from "@server/services/digitransit/client";
import { createLiveVehicleReader } from "@server/services/hsl-realtime/vehicle-feed";
import {
  parseDeparturesSuccessResponse,
  parseGeocodeSuccessResponse,
  parseLaterDeparturesResponse,
  parseRideSnapshot,
  parseSpeechTranscribeSuccessResponse,
  parseTransfersResponse,
  parseVehicleSpanEvent,
} from "@shared/contracts/response-parsers";
import {
  formatBoardCursor,
  isStrictlyAfter,
  mergeLaterDepartures,
  parseBoardCursor,
  tailCursor,
} from "@shared/domain/board-rank";
import type { Departure } from "@shared/domain/departure";
import {
  DESTINATION_COLORS,
  separateNeighbors,
} from "@shared/domain/destination-separation";
import { sanitizeFilterState } from "@shared/domain/filter";
import { MODES, type Mode } from "@shared/domain/mode";

const BASE_MS = Date.parse("2026-03-07T10:00:00.000Z");

const departureArb: fc.Arbitrary<Departure> = fc
  .record({
    destination: fc.string({ maxLength: 16, minLength: 1 }),
    line: fc.string({ maxLength: 6, minLength: 1 }),
    offsetSeconds: fc.integer({ max: 7200, min: 0 }),
    stopId: fc.option(fc.string({ maxLength: 12, minLength: 1 }), { nil: null }),
    track: fc.option(fc.string({ maxLength: 4, minLength: 1 }), { nil: null }),
  })
  .map((item) => ({
    departureIso: new Date(BASE_MS + item.offsetSeconds * 1000).toISOString(),
    destination: item.destination,
    line: item.line,
    stopId: item.stopId,
    track: item.track,
  }));

interface World {
  fetchCount?: number;
  passed?: boolean;
}

defineFeature<World>(
  test,
  `
Feature: Property-based and fuzz invariants across parsers and domain logic

  Scenario: Hand-rolled GTFS-RT protobuf decoder never crashes on arbitrary byte streams
    When arbitrary binary payloads are decoded by the live vehicle feed reader
    Then the property check holds without errors

  Scenario: Board cursor formatting round-trips and later merges stay monotonic and idempotent
    When arbitrary departure boards and suffixes are merged
    Then the property check holds without errors

  Scenario: Destination color separation always yields valid palette indices preserving fixed slots
    When arbitrary neighbor graphs are colored by the separation solver
    Then the property check holds without errors

  Scenario: Filter sanitization is idempotent and never retains disallowed values
    When arbitrary filter selections are sanitized against allowed options
    Then the property check holds without errors

  Scenario: Runtime response parsers never throw on arbitrary JSON inputs
    When arbitrary JSON values are passed to all client response parsers
    Then the property check holds without errors

  Scenario: App store ride state transitions never produce an illegal ride phase
    When arbitrary sequences of ride transitions are applied to the app store
    Then the property check holds without errors

  Scenario: Live vehicle feed reader deduplicates concurrent in-flight fetches
    When two callers request live vehicles concurrently on a cold cache
    Then only one upstream vehicle feed fetch runs

  Scenario: Nearby stops cache prunes expired and oldest entries under high cardinality
    When more than 256 distinct nearby stop coordinates are queried
    Then the cache remains responsive and prunes evicted coordinates
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^When arbitrary binary payloads are decoded by the live vehicle feed reader$/,
        run: async ({ world }) => {
          await fc.assert(
            fc.asyncProperty(fc.uint8Array({ maxLength: 256 }), async (bytes) => {
              const reader = createLiveVehicleReader({
                fetchImpl: async () => new Response(new Uint8Array(bytes), { status: 200 }),
                now: () => BASE_MS,
              });
              const point = await reader("HSL:1004_20260307_La_1_1000");
              if (point !== null) {
                return Number.isFinite(point.lat) && Number.isFinite(point.lon);
              }
              return true;
            }),
            { numRuns: 100 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When arbitrary departure boards and suffixes are merged$/,
        run: ({ world }) => {
          fc.assert(
            fc.property(
              fc.array(departureArb, { maxLength: 10, minLength: 1 }),
              fc.array(departureArb, { maxLength: 10 }),
              (current, incoming) => {
                const cursor = tailCursor(current);
                if (!cursor) {
                  return false;
                }
                const reparsed = parseBoardCursor(formatBoardCursor(cursor));
                if (!reparsed || reparsed.departureMs !== cursor.departureMs || reparsed.tie !== cursor.tie) {
                  return false;
                }
                const merged = mergeLaterDepartures(current, incoming);
                const mergedTwice = mergeLaterDepartures(merged, incoming);
                if (merged.length !== mergedTwice.length) {
                  return false;
                }
                const added = merged.slice(current.length);
                return added.every((row) => isStrictlyAfter(row, cursor));
              }
            ),
            { numRuns: 100 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When arbitrary neighbor graphs are colored by the separation solver$/,
        run: ({ world }) => {
          fc.assert(
            fc.property(fc.integer({ max: 14, min: 1 }), (nodeCount) => {
              const fixed = Array.from({ length: nodeCount }, (_, idx) => (idx === 0 ? 0 : -1));
              const edges: Array<[number, number]> = [];
              for (let i = 1; i < nodeCount; i += 1) {
                edges.push([i - 1, i]);
              }
              const result = separateNeighbors(fixed, edges);
              if (result.length !== nodeCount || result[0] !== 0) {
                return false;
              }
              return result.every((slot) => Number.isInteger(slot) && slot >= 0 && slot < DESTINATION_COLORS.length);
            }),
            { numRuns: 40 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When arbitrary filter selections are sanitized against allowed options$/,
        run: ({ world }) => {
          const tokenArb = fc.string({ maxLength: 8, minLength: 1 });
          fc.assert(
            fc.property(
              fc.array(tokenArb, { maxLength: 6 }),
              fc.array(tokenArb, { maxLength: 6 }),
              fc.array(tokenArb, { maxLength: 6 }),
              fc.array(tokenArb, { maxLength: 6 }),
              (lines, destinations, allowedLines, allowedDestinations) => {
                const options = {
                  allowedDestinations,
                  allowedLines,
                  availableStopIds: ["HSL:1"],
                  selectedStopId: "HSL:1",
                };
                const once = sanitizeFilterState({ destinations, lines, stopId: "HSL:1" }, options);
                const twice = sanitizeFilterState(once, options);
                const allowedLineSet = new Set(allowedLines);
                const allowedDestSet = new Set(allowedDestinations);
                return (
                  once.lines.every((line) => allowedLineSet.has(line)) &&
                  once.destinations.every((dest) => allowedDestSet.has(dest)) &&
                  once.lines.join("|") === twice.lines.join("|") &&
                  once.destinations.join("|") === twice.destinations.join("|")
                );
              }
            ),
            { numRuns: 100 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When arbitrary JSON values are passed to all client response parsers$/,
        run: ({ world }) => {
          fc.assert(
            fc.property(fc.jsonValue(), (value) => {
              parseDeparturesSuccessResponse(value);
              parseLaterDeparturesResponse(value);
              parseGeocodeSuccessResponse(value);
              parseRideSnapshot(value);
              parseTransfersResponse(value);
              parseSpeechTranscribeSuccessResponse(value);
              parseVehicleSpanEvent(value);
              return true;
            }),
            { numRuns: 150 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When arbitrary sequences of ride transitions are applied to the app store$/,
        run: ({ world }) => {
          const modeArb = fc.constantFrom<Mode>(...MODES);
          const idArb = fc.option(fc.constantFrom("HSL:1", "HSL:2", "   "), { nil: null });
          const actionArb = fc.oneof(
            fc.record({ tripId: fc.constantFrom("HSL:T1", "HSL:T2", ""), type: fc.constant("start") }),
            fc.record({ stopId: idArb, type: fc.constant("exit") }),
            fc.record({ mode: fc.option(modeArb, { nil: null }), tripId: idArb, type: fc.constant("transfer") }),
            fc.record({ type: fc.constant("clear") }),
            fc.record({
              boardedStopId: idArb,
              exitStopId: idArb,
              transferMode: fc.option(modeArb, { nil: null }),
              transferTripId: idArb,
              tripId: idArb,
              type: fc.constant("restore"),
            })
          );

          fc.assert(
            fc.property(fc.array(actionArb, { maxLength: 25 }), (actions) => {
              const store = createAppStore();
              for (const action of actions) {
                if (action.type === "start") {
                  store.startRide({ tripId: action.tripId });
                } else if (action.type === "exit") {
                  store.setRideExitStop(action.stopId);
                } else if (action.type === "transfer") {
                  store.setRideTransfer({ mode: action.mode, tripId: action.tripId });
                } else if (action.type === "clear") {
                  store.clearRide();
                } else {
                  store.restoreRideSelection(action);
                }

                const ride = store.getState().ride;
                const phase = deriveRidePhase(ride);
                if (phase.kind === "inactive") {
                  if (ride.exitStopId !== null || ride.transferTripId !== null || ride.transferMode !== null) {
                    return false;
                  }
                } else if (!ride.exitStopId && (ride.transferTripId !== null || ride.transferMode !== null)) {
                  return false;
                }
              }
              return true;
            }),
            { numRuns: 80 }
          );
          world.passed = true;
        },
      },
      {
        pattern: /^When two callers request live vehicles concurrently on a cold cache$/,
        run: async ({ world }) => {
          let fetchCount = 0;
          let releaseFetch: (() => void) | undefined;
          const gate = new Promise<void>((resolve) => {
            releaseFetch = resolve;
          });
          const reader = createLiveVehicleReader({
            fetchImpl: async () => {
              fetchCount += 1;
              await gate;
              return new Response(new Uint8Array(), { status: 200 });
            },
            now: () => BASE_MS,
          });

          const first = reader("HSL:1004_20260307_La_1_1000");
          const second = reader("HSL:1004_20260307_La_1_1001");
          releaseFetch?.();
          await Promise.all([first, second]);
          world.fetchCount = fetchCount;
        },
      },
      {
        pattern: /^Then only one upstream vehicle feed fetch runs$/,
        run: ({ assert, world }) => {
          assert.equal(world.fetchCount, 1);
        },
      },
      {
        pattern: /^When more than 256 distinct nearby stop coordinates are queried$/,
        run: async ({ world }) => {
          let fetchCount = 0;
          let clockMs = BASE_MS;
          const service = createDigitransitService({
            fetchImpl: async () => {
              fetchCount += 1;
              return new Response(
                JSON.stringify({ data: { stopsByRadius: { edges: [] } } }),
                { headers: { "content-type": "application/json" }, status: 200 }
              );
            },
            getApiKey: () => "test-key",
            now: () => clockMs,
          });

          await service.getNearbyStops({ lat: 60.0, lon: 24.0, radius: 500 });
          clockMs += 31_000;
          for (let index = 1; index <= 260; index += 1) {
            await service.getNearbyStops({
              lat: 60 + index * 0.001,
              lon: 24 + index * 0.001,
              radius: 500,
            });
          }
          const callsBeforeRepeat = fetchCount;
          await service.getNearbyStops({ lat: 60.001, lon: 24.001, radius: 500 });
          world.passed = fetchCount === callsBeforeRepeat + 1;
        },
      },
      {
        pattern: /^Then the cache remains responsive and prunes evicted coordinates$/,
        run: ({ assert, world }) => {
          assert.equal(world.passed, true);
        },
      },
      {
        pattern: /^Then the property check holds without errors$/,
        run: ({ assert, world }) => {
          assert.equal(world.passed, true);
        },
      },
    ],
  }
);

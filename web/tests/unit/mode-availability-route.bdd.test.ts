import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createApp } from "@server/app";
import type { DeparturesSuccessResponse } from "@shared/contracts/departures-contract";
import type { Departure } from "@shared/domain/departure";
import type { Mode } from "@shared/domain/mode";

const FIXTURE_NOW_MS = Date.parse("2026-03-07T10:09:00.000Z");

interface NearbyStopNode {
  distance: number;
  stop: {
    code?: string;
    gtfsId: string;
    lat?: number;
    lon?: number;
    name: string;
    vehicleMode: string;
  };
}

interface DigitransitServiceStub {
  getDeparturesForStopIds(stopIds: string[]): Promise<Map<string, Departure[]>>;
  getNearbyStops(input: { lat: number; lon: number; radius: number }): Promise<NearbyStopNode[]>;
  getStopPoint?(stopId: string): Promise<{ lat: number; lon: number } | null>;
}

interface World {
  payload?: DeparturesSuccessResponse;
  response?: Response;
  service?: DigitransitServiceStub;
}

function makeNearbyNode(input: {
  distance: number;
  gtfsId: string;
  name: string;
  vehicleMode: string;
}): NearbyStopNode {
  return {
    distance: input.distance,
    stop: {
      code: "A1",
      gtfsId: input.gtfsId,
      lat: 60.17,
      lon: 24.94,
      name: input.name,
      vehicleMode: input.vehicleMode,
    },
  };
}

function createServiceForNodes(
  nodes: NearbyStopNode[],
  options: { stopPoint?: { lat: number; lon: number } | null } = {}
): DigitransitServiceStub {
  return {
    async getDeparturesForStopIds(stopIds) {
      const result = new Map<string, Departure[]>();
      for (const stopId of stopIds) {
        result.set(stopId, [
          {
            departureIso: new Date(FIXTURE_NOW_MS + 5 * 60_000).toISOString(),
            destination: "Kamppi",
            line: "550",
            stopCode: "A1",
            stopId,
            stopName: "Kamppi",
          },
        ]);
      }
      return result;
    },
    async getNearbyStops() {
      return nodes;
    },
    async getStopPoint() {
      return options.stopPoint ?? null;
    },
  };
}

defineFeature<World>(
  test,
  `
Feature: Nearby mode availability in departures responses

  Scenario: Departures response reports which modes have nearby stops
    Given nearby stops exist for tram and bus only
    When departures are requested for BUS mode
    Then the response reports available modes TRAM, BUS

  Scenario: Upstream subway stops mark metro as available
    Given nearby stops exist for subway and bus only
    When departures are requested for METRO mode
    Then the response reports available modes METRO, BUS

  Scenario: Requesting an unavailable mode still reports other available modes
    Given nearby stops exist for subway and bus only
    When departures are requested for RAIL mode
    Then the departures message is No nearby train stations
    And the response reports available modes METRO, BUS

  Scenario: No nearby stops of any mode reports empty available modes
    Given no nearby stops exist for any mode
    When departures are requested for BUS mode
    Then the response reports no available modes

  Scenario: Unknown bookmarked stop omits mode availability
    Given a bookmarked stop cannot be located
    When departures are requested for bookmarked stop HSL:MISSING without coordinates
    Then the response omits available modes

  Scenario: Nameless nearby stops do not mark a mode available
    Given a nameless rail stop and a valid bus stop exist nearby
    When departures are requested for BUS mode
    Then the response reports available modes BUS

  Scenario: Unsupported nearby vehicle modes such as ferry are ignored
    Given a ferry stop and a bus stop exist nearby
    When departures are requested for BUS mode
    Then the response reports available modes BUS
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given nearby stops exist for tram and bus only$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([
            makeNearbyNode({ distance: 120, gtfsId: "HSL:TRAM_1", name: "Lasipalatsi", vehicleMode: "TRAM" }),
            makeNearbyNode({ distance: 80, gtfsId: "HSL:BUS_1", name: "Kamppi", vehicleMode: "BUS" }),
          ]);
        },
      },
      {
        pattern: /^Given nearby stops exist for subway and bus only$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([
            makeNearbyNode({ distance: 150, gtfsId: "HSL:METRO_1", name: "Kamppi", vehicleMode: "SUBWAY" }),
            makeNearbyNode({ distance: 80, gtfsId: "HSL:BUS_1", name: "Kamppi", vehicleMode: "BUS" }),
          ]);
        },
      },
      {
        pattern: /^Given no nearby stops exist for any mode$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([]);
        },
      },
      {
        pattern: /^Given a bookmarked stop cannot be located$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([], { stopPoint: null });
        },
      },
      {
        pattern: /^Given a nameless rail stop and a valid bus stop exist nearby$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([
            makeNearbyNode({ distance: 60, gtfsId: "HSL:RAIL_BLANK", name: "   ", vehicleMode: "RAIL" }),
            makeNearbyNode({ distance: 90, gtfsId: "HSL:BUS_1", name: "Kamppi", vehicleMode: "BUS" }),
          ]);
        },
      },
      {
        pattern: /^Given a ferry stop and a bus stop exist nearby$/,
        run: ({ world }) => {
          world.service = createServiceForNodes([
            makeNearbyNode({ distance: 50, gtfsId: "HSL:FERRY_1", name: "Kauppatori", vehicleMode: "FERRY" }),
            makeNearbyNode({ distance: 90, gtfsId: "HSL:BUS_1", name: "Kamppi", vehicleMode: "BUS" }),
          ]);
        },
      },
      {
        pattern: /^When departures are requested for (RAIL|TRAM|METRO|BUS) mode$/,
        run: async ({ args, world }) => {
          if (!world.service) {
            throw new Error("Expected Digitransit service");
          }
          const app = createApp({ digitransitService: world.service, now: () => FIXTURE_NOW_MS });
          world.response = await app.request(
            `http://localhost/api/v1/departures?lat=60.17&lon=24.94&mode=${args[0]}`
          );
          world.payload = (await world.response.json()) as DeparturesSuccessResponse;
        },
      },
      {
        pattern: /^When departures are requested for bookmarked stop (.+) without coordinates$/,
        run: async ({ args, world }) => {
          if (!world.service) {
            throw new Error("Expected Digitransit service");
          }
          const app = createApp({ digitransitService: world.service, now: () => FIXTURE_NOW_MS });
          world.response = await app.request(
            `http://localhost/api/v1/departures?stopId=${encodeURIComponent(args[0])}&mode=BUS`
          );
          world.payload = (await world.response.json()) as DeparturesSuccessResponse;
        },
      },
      {
        pattern: /^Then the departures message is (.+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.payload?.message, args[0]);
        },
      },
      {
        pattern: /^Then the response reports available modes (.+)$/,
        run: ({ args, assert, world }) => {
          const expected = args[0].split(",").map((item) => item.trim()) as Mode[];
          assert.equal(JSON.stringify(world.payload?.availableModes), JSON.stringify(expected));
        },
      },
      {
        pattern: /^Then the response reports no available modes$/,
        run: ({ assert, world }) => {
          assert.equal(JSON.stringify(world.payload?.availableModes), JSON.stringify([]));
        },
      },
      {
        pattern: /^Then the response omits available modes$/,
        run: ({ assert, world }) => {
          assert.equal(world.payload?.availableModes, undefined);
        },
      },
    ],
  }
);

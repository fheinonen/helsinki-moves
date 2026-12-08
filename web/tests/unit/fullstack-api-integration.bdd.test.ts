import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppController } from "@client/app/app-controller";
import { renderAppShell } from "@client/app/app-shell";
import { createAppStore } from "@client/app/app-store";
import { createBrowserDeparturesClient } from "@client/services/departures-client";
import { createBrowserGeocodeClient } from "@client/services/geocode-client";
import { fetchRideSnapshot } from "@client/services/ride-client";
import { fetchTransfers } from "@client/services/transfers-client";
import { fetchWalkRoute } from "@client/services/walk-client";
import { createApp } from "@server/app";
import type { DigitransitService } from "@server/services/digitransit/types";
import type { RideSnapshot } from "@shared/domain/ride";
import type { TransfersResponse } from "@shared/domain/transfer";
import type { WalkRoute } from "@shared/domain/walk-route";

const NOW_MS = Date.parse("2026-03-07T10:00:00.000Z");

function createStubDigitransit(): DigitransitService {
  return {
    async getDeparturesForStopIds(stopIds) {
      return new Map(
        stopIds.map((stopId) => [
          stopId,
          [
            {
              departureIso: "2026-03-07T10:05:00.000Z",
              destination: "Kamppi",
              line: "550",
              stopCode: "A1",
              stopId,
              stopName: "Pasila",
              track: "1",
              tripId: "HSL:TRIP_550",
            },
            {
              departureIso: "2026-03-07T10:15:00.000Z",
              destination: "Itakeskus",
              line: "550",
              stopCode: "A1",
              stopId,
              stopName: "Pasila",
              track: "1",
              tripId: "HSL:TRIP_550_LATER",
            },
          ],
        ])
      );
    },
    async getNearbyStops() {
      return [
        {
          distance: 55,
          stop: {
            code: "A1",
            gtfsId: "HSL:PASILA_BUS",
            lat: 60.198,
            lon: 24.933,
            name: "Pasila",
            vehicleMode: "BUS",
          },
        },
        {
          distance: 90,
          stop: {
            code: "PSL",
            gtfsId: "HSL:PASILA_RAIL",
            lat: 60.1985,
            lon: 24.9335,
            name: "Pasila",
            vehicleMode: "RAIL",
          },
        },
      ];
    },
    async getTripRide(tripId) {
      return {
        destination: "Kamppi",
        line: "550",
        mode: "BUS",
        route: [
          { lat: 60.198, lon: 24.933 },
          { lat: 60.169, lon: 24.932 },
        ],
        stops: [
          {
            arrivalIso: "2026-03-07T10:05:00.000Z",
            code: "A1",
            lat: 60.198,
            lon: 24.933,
            name: "Pasila",
            platform: "1",
            realtime: true,
            stopId: "HSL:PASILA_BUS",
          },
          {
            arrivalIso: "2026-03-07T10:20:00.000Z",
            code: "K1",
            lat: 60.169,
            lon: 24.932,
            name: "Kamppi",
            platform: "2",
            realtime: true,
            stopId: "HSL:KAMPPI_BUS",
          },
        ],
        tripId,
      };
    },
    async getVehicleFix() {
      return { lat: 60.19, lon: 24.9325 };
    },
    async planWalk() {
      return {
        points: [
          { lat: 60.198, lon: 24.933 },
          { lat: 60.1985, lon: 24.9335 },
        ],
        seconds: 120,
      };
    },
  };
}

interface World {
  boardText?: string;
  geocodeLabel?: string;
  rideSnapshot?: RideSnapshot | null;
  transfers?: TransfersResponse | null;
  walk?: WalkRoute | null;
}

defineFeature<World>(
  test,
  `
Feature: Full-stack browser clients wired directly to Hono API routes

  Scenario: Client controller, DOM shell, and HTTP services round-trip through live Hono routes without API mocks
    When the client shell and services execute against the live Hono server
    Then the rendered departure board displays line 550 to Kamppi
    And geocode, ride, transfers, and walk responses pass runtime schema validation
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^When the client shell and services execute against the live Hono server$/,
        run: async ({ world }) => {
          const app = createApp({
            digitransitService: createStubDigitransit(),
            geocodeService: {
              async resolve(input) {
                return {
                  ambiguous: false,
                  choices: [],
                  location: {
                    confidence: 0.96,
                    label: "Pasila, Helsinki",
                    latitude: 60.198,
                    longitude: 24.933,
                  },
                  query: input.query,
                };
              },
            },
            now: () => NOW_MS,
          });

          const appFetch: typeof fetch = (input, init) => {
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const url = rawUrl.startsWith("http") ? rawUrl : `http://localhost${rawUrl}`;
            return Promise.resolve(app.request(url, init));
          };

          const store = createAppStore({ activeMode: "BUS" });
          const controller = createAppController({
            departuresClient: createBrowserDeparturesClient({ fetchImpl: appFetch }),
            geocodeClient: createBrowserGeocodeClient({ fetchImpl: appFetch }),
            locationService: {
              async getCurrentPosition() {
                return { ok: true, value: { lat: 60.198, lon: 24.933 } };
              },
            },
            store,
          });

          const doc = document.implementation.createHTMLDocument("fullstack");
          doc.body.innerHTML = "<div id='app'></div>";
          const root = doc.querySelector<HTMLElement>("#app");
          if (!root) {
            throw new Error("Expected root element");
          }
          const shell = renderAppShell({
            controller,
            documentRef: doc,
            openVehicleSpan: () => () => undefined,
            root,
          });

          await controller.loadInitialDepartures();
          world.boardText = root.textContent || "";
          shell();

          const geocode = await createBrowserGeocodeClient({ fetchImpl: appFetch }).resolve({
            biasLat: 60.198,
            biasLon: 24.933,
            lang: "fi",
            query: "Pasila",
          });
          world.geocodeLabel = geocode.location?.label;

          world.rideSnapshot = await fetchRideSnapshot({
            fetchImpl: appFetch,
            tripId: "HSL:TRIP_550",
          });
          world.transfers = await fetchTransfers({
            arrivalIso: "2026-03-07T10:20:00.000Z",
            fetchImpl: appFetch,
            lat: 60.198,
            lon: 24.933,
            rideMode: "BUS",
          });
          world.walk = await fetchWalkRoute(
            { lat: 60.198, lon: 24.933, stopId: "HSL:PASILA_BUS" },
            appFetch
          );
        },
      },
      {
        pattern: /^Then the rendered departure board displays line 550 to Kamppi$/,
        run: ({ assert, world }) => {
          assert.match(world.boardText ?? "", /550/);
          assert.match(world.boardText ?? "", /Kamppi/);
        },
      },
      {
        pattern: /^Then geocode, ride, transfers, and walk responses pass runtime schema validation$/,
        run: ({ assert, world }) => {
          assert.equal(world.geocodeLabel, "Pasila, Helsinki");
          assert.equal(world.rideSnapshot?.tripId, "HSL:TRIP_550");
          assert.equal(world.transfers?.mode, "RAIL");
          assert.equal(world.walk?.seconds, 120);
        },
      },
    ],
  }
);

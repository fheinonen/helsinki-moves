import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppController, type AppController } from "@client/app/app-controller";
import { createAppStore, type AppStore } from "@client/app/app-store";
import { renderAppShellCore } from "@client/app/app-shell-core";
import * as mapFeatureModule from "@client/app/shell-map-feature";
import * as voiceFeatureModule from "@client/app/shell-voice-feature";
import * as rideFeatureModule from "@client/features/ride/ride-view";
import type { DeparturesClient } from "@client/services/departures-client";
import type { LocationService } from "@client/services/location-service";
import type { DeparturesSuccessResponse } from "@shared/contracts/departures-contract";

interface World {
  cleanup?: () => void;
  controller?: AppController;
  documentRef?: Document;
  mapLoadCount?: number;
  rideLoadCount?: number;
  root?: HTMLElement;
  store?: AppStore;
}

function createBoardResponse(): DeparturesSuccessResponse {
  return {
    filterOptions: {
      destinations: [{ count: 1, value: "Kamppi" }],
      lines: [{ count: 1, value: "550" }],
    },
    mode: "BUS",
    selectedStopId: "HSL:STOP1",
    station: {
      departures: [
        {
          departureIso: "2026-03-07T12:35:00.000Z",
          destination: "Kamppi",
          line: "550",
          stopCode: "A1",
          stopId: "HSL:STOP1",
          tripId: "HSL:TRIP1",
        },
      ],
      distanceMeters: 80,
      stopCode: "A1",
      stopCodes: ["A1"],
      stopName: "Kamppi",
      type: "stop",
    },
    stops: [
      {
        code: "A1",
        distanceMeters: 80,
        id: "HSL:STOP1",
        memberStopIds: ["HSL:STOP1"],
        name: "Kamppi",
        stopCodes: ["A1"],
      },
    ],
  };
}

function createController(store: AppStore): AppController {
  const departuresClient: DeparturesClient = {
    async getDepartures() {
      return createBoardResponse();
    },
    async getLaterDepartures() {
      return { departures: [] };
    },
  };
  const locationService: LocationService = {
    async getCurrentPosition() {
      return { code: "unavailable", ok: false };
    },
  };
  return createAppController({
    departuresClient,
    locationService,
    store,
  });
}

defineFeature<World>(
  test,
  `
Feature: Lazy shell feature loading

  Scenario: Ride and map features stay unloaded on initial Wait render and load on demand
    Given a store populated with a pressable departure
    When the app shell core is rendered with lazy feature loaders
    Then neither ride nor map chunks have loaded yet
    When the user focuses the Ride tab and switches to Ride view
    Then the lazy ride view mounts inside the ride panel
    When the user returns to Wait view and clicks the departure row
    Then the lazy map feature loads and opens the vehicle span map

  Scenario: Visibility changes resume the header clock and voice feature bundle exports are available
    Given a store populated with a pressable departure
    When the app shell core is rendered with lazy feature loaders
    And the document visibility toggles hidden and visible again
    Then the header clock stays populated and lazy voice exports are defined
  `,
  {
    createWorld: () => ({ mapLoadCount: 0, rideLoadCount: 0 }),
    stepDefinitions: [
      {
        pattern: /^Given a store populated with a pressable departure$/,
        run: ({ world }) => {
          const store = createAppStore();
          store.applyDeparturesResponse(createBoardResponse());
          world.store = store;
        },
      },
      {
        pattern: /^When the app shell core is rendered with lazy feature loaders$/,
        run: ({ world }) => {
          if (!world.store) {
            throw new Error("Expected store");
          }
          const documentRef = document.implementation.createHTMLDocument("lazy-shell");
          documentRef.body.innerHTML = "<div id='root'></div>";
          const root = documentRef.querySelector<HTMLElement>("#root");
          if (!root) {
            throw new Error("Expected root");
          }
          const controller = createController(world.store);
          world.controller = controller;
          world.documentRef = documentRef;
          world.root = root;
          world.cleanup = renderAppShellCore({
            controller,
            documentRef,
            features: {
              loadMapFeature: async () => {
                world.mapLoadCount = (world.mapLoadCount ?? 0) + 1;
                return mapFeatureModule;
              },
              loadRideFeature: async () => {
                world.rideLoadCount = (world.rideLoadCount ?? 0) + 1;
                return rideFeatureModule;
              },
            },
            openVehicleSpan: () => () => undefined,
            root,
          });
        },
      },
      {
        pattern: /^Then neither ride nor map chunks have loaded yet$/,
        run: ({ assert, world }) => {
          assert.equal(world.rideLoadCount, 0);
          assert.equal(world.mapLoadCount, 0);
          assert.equal(world.root?.querySelector("#view-panel-ride")?.childElementCount, 0);
        },
      },
      {
        pattern: /^When the user focuses the Ride tab and switches to Ride view$/,
        run: async ({ world }) => {
          const rideTab = world.root?.querySelector<HTMLElement>('[data-view-tab="ride"]');
          rideTab?.dispatchEvent(new Event("focus"));
          world.controller?.setActiveView("ride");
          await new Promise((resolve) => setTimeout(resolve, 0));
        },
      },
      {
        pattern: /^Then the lazy ride view mounts inside the ride panel$/,
        run: ({ assert, world }) => {
          assert.equal(world.rideLoadCount, 1);
          assert.equal((world.root?.querySelector("#view-panel-ride")?.childElementCount ?? 0) > 0, true);
        },
      },
      {
        pattern: /^When the user returns to Wait view and clicks the departure row$/,
        run: async ({ world }) => {
          world.controller?.setActiveView("wait");
          const table = world.root?.querySelector<HTMLElement>("table");
          table?.dispatchEvent(new Event("pointerdown"));
          const button = world.root?.querySelector<HTMLButtonElement>("tr button");
          button?.click();
          await new Promise((resolve) => setTimeout(resolve, 0));
        },
      },
      {
        pattern: /^Then the lazy map feature loads and opens the vehicle span map$/,
        run: ({ assert, world }) => {
          assert.equal(world.mapLoadCount, 1);
          assert.equal(
            world.root?.querySelector("[aria-label='550 to Kamppi']") instanceof HTMLElement,
            true,
          );
          world.cleanup?.();
        },
      },
      {
        pattern: /^When the document visibility toggles hidden and visible again$/,
        run: ({ world }) => {
          const doc = world.documentRef;
          if (!doc) {
            throw new Error("Expected document");
          }
          Object.defineProperty(doc, "hidden", { configurable: true, value: true });
          doc.dispatchEvent(new Event("visibilitychange"));
          Object.defineProperty(doc, "hidden", { configurable: true, value: false });
          doc.dispatchEvent(new Event("visibilitychange"));
        },
      },
      {
        pattern: /^Then the header clock stays populated and lazy voice exports are defined$/,
        run: ({ assert, world }) => {
          const clock = world.root?.querySelector(".app-shell__clock");
          assert.match(clock?.textContent || "", /^\d{2}:\d{2}:\d{2}$/);
          assert.equal(typeof voiceFeatureModule.createBrowserVoiceRecorder, "function");
          assert.equal(typeof voiceFeatureModule.createBrowserGeocodeClient, "function");
          assert.equal(typeof voiceFeatureModule.createBrowserSpeechTranscribeClient, "function");
          assert.equal(typeof voiceFeatureModule.createBrowserVoiceTypedFallbackPrompt, "function");
          world.cleanup?.();
        },
      },
    ],
  },
);

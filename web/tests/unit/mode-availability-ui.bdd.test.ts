import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { createAppController, type AppController } from "@client/app/app-controller";
import { createAppStore, type AppStore } from "@client/app/app-store";
import { renderModeSelector } from "@client/features/mode/mode-view";
import type { DeparturesClient } from "@client/services/departures-client";
import type { LocationService } from "@client/services/location-service";
import type { DeparturesSuccessResponse } from "@shared/contracts/departures-contract";
import { MODES, type Mode } from "@shared/domain/mode";

interface World {
  container?: HTMLElement;
  controller?: AppController;
  nextResponse?: DeparturesSuccessResponse;
  pendingResolvers?: Array<(response: DeparturesSuccessResponse) => void>;
  store?: AppStore;
  unsubscribe?: () => void;
}

function buildResponse(input: {
  availableModes?: Mode[];
  mode: Mode;
  omitAvailableModes?: boolean;
}): DeparturesSuccessResponse {
  const response: DeparturesSuccessResponse = {
    filterOptions: { destinations: [], lines: [] },
    mode: input.mode,
    selectedStopId: null,
    station: null,
    stops: [],
  };
  if (!input.omitAvailableModes && input.availableModes) {
    response.availableModes = input.availableModes;
  }
  return response;
}

function modeButton(world: World, mode: Mode): HTMLButtonElement {
  const button = world.container?.querySelector<HTMLButtonElement>(`[data-mode="${mode}"]`);
  if (!button) {
    throw new Error(`Expected button for mode ${mode}`);
  }
  return button;
}

function parseModeList(raw: string): Mode[] {
  return raw.split(",").map((value) => value.trim()) as Mode[];
}

defineFeature<World>(
  test,
  `
Feature: Dimming unavailable transport modes

  Scenario: Before departures load no transport mode is dimmed
    Given the mode selector is mounted in RAIL mode
    Then no transport mode is dimmed

  Scenario: Modes without nearby stops are dimmed while available modes stay bright
    Given the mode selector is mounted in RAIL mode
    When departures load with available modes TRAM, BUS
    Then modes RAIL, METRO are dimmed
    And modes TRAM, BUS are not dimmed

  Scenario: Dimmed modes stay clickable and keep their dimmed state when selected
    Given the mode selector is mounted in RAIL mode
    And departures load with available modes BUS
    When the user clicks METRO mode
    Then the active mode is METRO
    And modes RAIL, TRAM, METRO are dimmed
    And modes BUS are not dimmed

  Scenario: Switching modes preserves dimmed state while the next mode is loading
    Given the mode selector is mounted in RAIL mode with deferred departures
    And departures load with available modes TRAM, BUS
    When the user clicks TRAM mode before the next response arrives
    Then modes RAIL, METRO are dimmed
    And modes TRAM, BUS are not dimmed

  Scenario: Moving to a new location updates which modes are dimmed
    Given the mode selector is mounted in RAIL mode
    And departures load with available modes BUS
    When departures load with available modes RAIL, METRO
    Then modes TRAM, BUS are dimmed
    And modes RAIL, METRO are not dimmed

  Scenario: Responses without mode availability restore all modes to undimmed
    Given the mode selector is mounted in RAIL mode
    And departures load with available modes BUS
    And modes RAIL, TRAM, METRO are dimmed
    When a departures response arrives without mode availability
    Then no transport mode is dimmed
  `,
  {
    createWorld: () => ({ pendingResolvers: [] }),
    stepDefinitions: [
      {
        pattern: /^Given the mode selector is mounted in (RAIL|TRAM|METRO|BUS) mode$/,
        run: ({ args, world }) => {
          const documentRef = document.implementation.createHTMLDocument("mode-availability");
          documentRef.body.innerHTML = "<div id='root'></div>";
          const container = documentRef.querySelector<HTMLElement>("#root");
          if (!container) {
            throw new Error("Expected root container");
          }
          const store = createAppStore({ activeMode: args[0] as Mode });
          const departuresClient: DeparturesClient = {
            async getDepartures(input) {
              return (
                world.nextResponse ??
                buildResponse({ availableModes: ["BUS"], mode: input.mode })
              );
            },
            async getLaterDepartures() {
              return { departures: [] };
            },
          };
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { ok: true, value: { lat: 60.17, lon: 24.94 } };
            },
          };
          const controller = createAppController({
            departuresClient,
            locationService,
            store,
          });
          world.unsubscribe = renderModeSelector({
            container,
            controller,
            documentRef,
          });
          world.container = container;
          world.controller = controller;
          world.store = store;
        },
      },
      {
        pattern: /^Given the mode selector is mounted in (RAIL|TRAM|METRO|BUS) mode with deferred departures$/,
        run: ({ args, world }) => {
          const documentRef = document.implementation.createHTMLDocument("mode-availability-deferred");
          documentRef.body.innerHTML = "<div id='root'></div>";
          const container = documentRef.querySelector<HTMLElement>("#root");
          if (!container) {
            throw new Error("Expected root container");
          }
          const store = createAppStore({
            activeMode: args[0] as Mode,
            coords: { lat: 60.17, lon: 24.94 },
          });
          const departuresClient: DeparturesClient = {
            getDepartures() {
              return new Promise<DeparturesSuccessResponse>((resolve) => {
                world.pendingResolvers?.push(resolve);
              });
            },
            async getLaterDepartures() {
              return { departures: [] };
            },
          };
          const locationService: LocationService = {
            async getCurrentPosition() {
              return { ok: true, value: { lat: 60.17, lon: 24.94 } };
            },
          };
          const controller = createAppController({
            departuresClient,
            locationService,
            store,
          });
          world.unsubscribe = renderModeSelector({
            container,
            controller,
            documentRef,
          });
          world.container = container;
          world.controller = controller;
          world.store = store;
        },
      },
      {
        pattern: /^(?:Given|When) departures load with available modes (.+)$/,
        run: ({ args, world }) => {
          const availableModes = parseModeList(args[0]);
          world.store?.applyDeparturesResponse(
            buildResponse({
              availableModes,
              mode: world.store.getState().activeMode,
            })
          );
        },
      },
      {
        pattern: /^When a departures response arrives without mode availability$/,
        run: ({ world }) => {
          world.store?.applyDeparturesResponse(
            buildResponse({
              mode: world.store.getState().activeMode,
              omitAvailableModes: true,
            })
          );
        },
      },
      {
        pattern: /^When the user clicks (RAIL|TRAM|METRO|BUS) mode$/,
        run: ({ args, world }) => {
          const button = modeButton(world, args[0] as Mode);
          button.click();
        },
      },
      {
        pattern: /^When the user clicks (RAIL|TRAM|METRO|BUS) mode before the next response arrives$/,
        run: ({ args, world }) => {
          const button = modeButton(world, args[0] as Mode);
          button.click();
        },
      },
      {
        pattern: /^Then the active mode is (RAIL|TRAM|METRO|BUS)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.store?.getState().activeMode, args[0]);
          const button = modeButton(world, args[0] as Mode);
          assert.equal(button.getAttribute("aria-checked"), "true");
          assert.equal(button.disabled, false);
        },
      },
      {
        pattern: /^Then no transport mode is dimmed$/,
        run: ({ assert, world }) => {
          for (const mode of MODES) {
            const button = modeButton(world, mode);
            assert.equal(button.classList.contains("is-unavailable"), false);
            assert.equal(button.dataset.modeUnavailable, undefined);
          }
          world.unsubscribe?.();
        },
      },
      {
        pattern: /^(?:Given|Then) modes (.+) are dimmed$/,
        run: ({ args, assert, world }) => {
          for (const mode of parseModeList(args[0])) {
            const button = modeButton(world, mode);
            assert.equal(button.classList.contains("is-unavailable"), true);
            assert.equal(button.dataset.modeUnavailable, "true");
            assert.equal(button.disabled, false);
          }
        },
      },
      {
        pattern: /^Then modes (.+) are not dimmed$/,
        run: ({ args, assert, world }) => {
          for (const mode of parseModeList(args[0])) {
            const button = modeButton(world, mode);
            assert.equal(button.classList.contains("is-unavailable"), false);
            assert.equal(button.dataset.modeUnavailable, undefined);
          }
          world.unsubscribe?.();
        },
      },
    ],
  }
);

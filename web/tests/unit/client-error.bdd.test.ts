import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { installClientErrorReporter } from "@client/services/client-error-reporter";
import { createApp } from "@server/app";
import type { ClientErrorPayload } from "@shared/contracts/client-error-contract";

interface World {
  loggedPayload?: ClientErrorPayload;
  rawBody?: string;
  reportedBodies?: string[];
  response?: Response;
  serverErrorEntry?: { message: string; method: string; path: string };
}

defineFeature<World>(
  test,
  `
Feature: Client error route

  Scenario: Client error payload redacts secrets and truncates deep context before logging
    Given a client error payload with nested sensitive fields and deep context
    When the client error route handles the request
    Then the response status is 202
    And the logged payload redacts sensitive fields
    And the logged payload truncates deep nested values

  Scenario: Client error route rejects a missing message
    Given a client error payload without a message
    When the client error route handles the request
    Then the response status is 400
    And the response error is invalid payload

  Scenario: Client error route rejects malformed JSON
    Given a malformed client error JSON request
    When the client error route handles the request
    Then the response status is 400
    And the response error is invalid payload

  Scenario: Browser client error reporter forwards runtime errors and rejections to the telemetry endpoint
    When the browser client error reporter receives runtime error and unhandled rejection events
    Then the reporter posts both client error payloads

  Scenario: Unhandled server route errors emit structured error entries and return 500 JSON
    When a server route throws an unhandled error
    Then the response status is 500
    And the response error is Internal server error
    And the structured server error log records the route failure

  Scenario: Browser client error reporter uses sendBeacon, falls back to fetch, and ignores blank errors
    When the browser client error reporter receives beacon, fallback, blank, and string rejection events
    Then sendBeacon handles the first error and fetch receives the fallback rejection

  Scenario: Default error loggers emit structured JSON for client and server failures
    When default client and server error paths are triggered
    Then structured JSON logs include client_error and server_error events
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given a client error payload with nested sensitive fields and deep context$/,
        run: ({ world }) => {
          world.rawBody = JSON.stringify({
            context: {
              authorization: "secret",
              nested: { token: "hidden" },
              level1: { level2: { level3: { level4: "too-deep" } } },
            },
            message: "Boom",
            type: "error",
          });
        },
      },
      {
        pattern: /^Given a client error payload without a message$/,
        run: ({ world }) => {
          world.rawBody = JSON.stringify({ type: "error" });
        },
      },
      {
        pattern: /^Given a malformed client error JSON request$/,
        run: ({ world }) => {
          world.rawBody = '{"type":"error"';
        },
      },
      {
        pattern: /^When the client error route handles the request$/,
        run: async ({ world }) => {
          const app = createApp({
            logClientPayload(payload) {
              world.loggedPayload = payload;
            },
          });
          if (!world.rawBody) {
            throw new Error("Expected client error request body");
          }
          world.response = await app.request("http://localhost/api/v1/client-error", {
            method: "POST",
            body: world.rawBody,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        pattern:
          /^When the browser client error reporter receives runtime error and unhandled rejection events$/,
        run: async ({ world }) => {
          const bodies: string[] = [];
          const listeners = new Map<string, Array<(event: unknown) => void>>();
          const cleanup = installClientErrorReporter({
            fetchImpl: async (_input, init) => {
              bodies.push(String(init?.body ?? ""));
              return new Response(JSON.stringify({ accepted: true }), { status: 202 });
            },
            windowRef: {
              addEventListener(type, listener) {
                const list = listeners.get(type) ?? [];
                list.push(listener as (event: unknown) => void);
                listeners.set(type, list);
              },
              removeEventListener(type, listener) {
                const list = listeners.get(type) ?? [];
                listeners.set(
                  type,
                  list.filter((item) => item !== (listener as (event: unknown) => void))
                );
              },
            },
          });

          for (const listener of listeners.get("error") ?? []) {
            listener({ colno: 4, error: new Error("render boom"), filename: "app.js", lineno: 10, message: "render boom" });
          }
          for (const listener of listeners.get("unhandledrejection") ?? []) {
            listener({ reason: new Error("async boom") });
          }
          cleanup();
          world.reportedBodies = bodies;
        },
      },
      {
        pattern: /^When a server route throws an unhandled error$/,
        run: async ({ world }) => {
          const app = createApp({
            digitransitService: {
              async getDeparturesForStopIds() {
                return new Map();
              },
              async getNearbyStops() {
                throw new Error("upstream boom");
              },
            },
            logServerError(entry) {
              world.serverErrorEntry = entry;
            },
          });
          world.response = await app.request(
            "http://localhost/api/v1/departures?lat=60.17&lon=24.94&mode=BUS"
          );
        },
      },
      {
        pattern:
          /^When the browser client error reporter receives beacon, fallback, blank, and string rejection events$/,
        run: async ({ world }) => {
          const bodies: string[] = [];
          let beaconCalls = 0;
          const listeners = new Map<string, Array<(event: unknown) => void>>();
          const windowRef = {
            addEventListener(type: string, listener: unknown) {
              const list = listeners.get(type) ?? [];
              list.push(listener as (event: unknown) => void);
              listeners.set(type, list);
            },
            removeEventListener(type: string, listener: unknown) {
              const list = listeners.get(type) ?? [];
              listeners.set(
                type,
                list.filter((item) => item !== (listener as (event: unknown) => void))
              );
            },
          };

          const cleanupBeacon = installClientErrorReporter({
            fetchImpl: async (_input, init) => {
              bodies.push(String(init?.body ?? ""));
              return Promise.reject(new Error("network offline"));
            },
            sendBeacon: () => {
              beaconCalls += 1;
              if (beaconCalls === 1) {
                return true;
              }
              throw new Error("beacon blocked");
            },
            windowRef,
          });

          for (const listener of listeners.get("error") ?? []) {
            listener({ message: "   " });
            listener({ message: "beacon boom" });
          }
          for (const listener of listeners.get("unhandledrejection") ?? []) {
            listener({ reason: "string rejection" });
            listener({ reason: "" });
          }
          cleanupBeacon();

          const cleanupNoFetch = installClientErrorReporter({ windowRef });
          for (const listener of listeners.get("unhandledrejection") ?? []) {
            listener({ reason: "dropped without transport" });
          }
          cleanupNoFetch();

          await Promise.resolve();
          world.reportedBodies = [`beacon:${beaconCalls}`, ...bodies];
        },
      },
      {
        pattern: /^When default client and server error paths are triggered$/,
        run: async ({ world }) => {
          const logged: string[] = [];
          const originalConsoleError = console.error;
          console.error = (...args: unknown[]) => {
            logged.push(args.map(String).join(" "));
          };
          try {
            const app = createApp({
              digitransitService: {
                async getDeparturesForStopIds() {
                  return new Map();
                },
                async getNearbyStops() {
                  throw new Error("default-server-failure");
                },
              },
            });
            await app.request("http://localhost/api/v1/client-error", {
              body: JSON.stringify({ message: "client failure", type: "error" }),
              headers: { "content-type": "application/json" },
              method: "POST",
            });
            await app.request("http://localhost/api/v1/departures?lat=60.17&lon=24.94&mode=BUS");
          } finally {
            console.error = originalConsoleError;
          }
          world.reportedBodies = logged;
        },
      },
      {
        pattern: /^Then the response status is (\d+)$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.response?.status, Number(args[0]));
        },
      },
      {
        pattern: /^Then the response error is (.+)$/,
        run: async ({ args, assert, world }) => {
          const payload = (await world.response?.json()) as { error: string };
          assert.equal(payload.error, args[0]);
        },
      },
      {
        pattern: /^Then the logged payload redacts sensitive fields$/,
        run: ({ assert, world }) => {
          assert.equal(world.loggedPayload?.context?.authorization, "[Redacted]");
          assert.equal(
            (world.loggedPayload?.context?.nested as { token?: string } | undefined)?.token,
            "[Redacted]"
          );
        },
      },
      {
        pattern: /^Then the logged payload truncates deep nested values$/,
        run: ({ assert, world }) => {
          const nested = world.loggedPayload?.context?.level1 as
            | { level2?: { level3?: unknown } }
            | undefined;
          const level3 = nested?.level2?.level3 as { level4?: string } | undefined;
          assert.equal(level3?.level4, "[Truncated]");
        },
      },
      {
        pattern: /^Then the reporter posts both client error payloads$/,
        run: ({ assert, world }) => {
          assert.equal(world.reportedBodies?.length, 2);
        },
      },
      {
        pattern: /^Then the structured server error log records the route failure$/,
        run: ({ assert, world }) => {
          assert.equal(world.serverErrorEntry?.message, "upstream boom");
          assert.equal(world.serverErrorEntry?.path, "/api/v1/departures");
        },
      },
      {
        pattern: /^Then sendBeacon handles the first error and fetch receives the fallback rejection$/,
        run: ({ assert, world }) => {
          assert.equal(world.reportedBodies?.[0], "beacon:3");
          assert.equal(world.reportedBodies?.length, 3);
          assert.equal(world.reportedBodies?.[1]?.includes("string rejection"), true);
          assert.equal(world.reportedBodies?.[2]?.includes("Unhandled promise rejection"), true);
        },
      },
      {
        pattern: /^Then structured JSON logs include client_error and server_error events$/,
        run: ({ assert, world }) => {
          const joined = (world.reportedBodies ?? []).join("\n");
          assert.equal(joined.includes('"event":"client_error"'), true);
          assert.equal(joined.includes('"event":"server_error"'), true);
        },
      },
    ],
  }
);

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { createApp } from "@server/app";
import { definePlaywrightFeature } from "@tests/helpers/playwright-bdd-runner";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distDir = path.join(webRoot, "dist");

const MIME_BY_EXT: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function createFullstackApp(nowMs: number) {
  const departureIso = new Date(nowMs + 4 * 60_000).toISOString();
  return createApp({
    digitransitService: {
      async getDeparturesForStopIds(stopIds) {
        return new Map(
          stopIds.map((stopId) => [
            stopId,
            [
              {
                departureIso,
                destination: "Kamppi",
                line: stopId.includes("RAIL") ? "A" : "550",
                stopCode: "A1",
                stopId,
                stopName: "Pasila",
                track: "1",
                tripId: `HSL:TRIP_${stopId}`,
              },
            ],
          ])
        );
      },
      async getNearbyStops() {
        return [
          {
            distance: 45,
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
            distance: 70,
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
    },
    now: () => nowMs,
  });
}

async function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function startFullstackServer(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const app = createFullstackApp(Date.now());
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (reqUrl.pathname.startsWith("/api/")) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === "string") {
          headers.set(key, value);
        } else if (Array.isArray(value)) {
          headers.set(key, value.join(", "));
        }
      }
      const method = req.method || "GET";
      const body = method === "GET" || method === "HEAD" ? undefined : await readRequestBody(req);
      const response = await app.request(reqUrl.toString(), {
        body: body && body.byteLength > 0 ? new Uint8Array(body) : undefined,
        headers,
        method,
      });
      res.statusCode = response.status;
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }

    const relativePath = reqUrl.pathname === "/" ? "index.html" : reqUrl.pathname.replace(/^\/+/, "");
    const resolved = path.resolve(distDir, relativePath);
    const filePath = resolved.startsWith(distDir) && fs.existsSync(resolved)
      ? resolved
      : path.join(distDir, "index.html");
    const ext = path.extname(filePath);
    res.statusCode = 200;
    res.setHeader("content-type", MIME_BY_EXT[ext] || "application/octet-stream");
    res.end(fs.readFileSync(filePath));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected ephemeral TCP port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface World {
  baseUrl?: string;
  closeServer?: () => Promise<void>;
  healthStatus?: number;
  invalidModeStatus?: number;
}

definePlaywrightFeature<World>(
  test,
  `
Feature: Full-stack browser to Hono server integration without route mocks

  Scenario: Browser renders live Hono departures and switches modes without mocking API routes
    Given a live full-stack server serving the built frontend and Hono API
    When the rider opens the full-stack app and switches to BUS mode
    Then the departure board renders line 550 from the real Hono API

  Scenario: Full-stack API validates requests and serves health status end-to-end
    Given a live full-stack server serving the built frontend and Hono API
    When the client queries the live health and invalid departures endpoints
    Then the live server returns 200 for health and 400 for invalid mode
  `,
  {
    createWorld: async () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given a live full-stack server serving the built frontend and Hono API$/,
        run: async ({ world }) => {
          const started = await startFullstackServer();
          world.baseUrl = started.baseUrl;
          world.closeServer = started.close;
        },
      },
      {
        pattern: /^When the rider opens the full-stack app and switches to BUS mode$/,
        run: async ({ fixtures, world }) => {
          const context = fixtures.context as import("@playwright/test").BrowserContext;
          const page = fixtures.page as import("@playwright/test").Page;
          if (!world.baseUrl) {
            throw new Error("Expected full-stack server URL");
          }
          await context.grantPermissions(["geolocation"], { origin: world.baseUrl });
          await context.setGeolocation({ latitude: 60.198, longitude: 24.933 });
          await page.goto(world.baseUrl);
          await page.locator('[data-mode="BUS"]').click();
          await page.locator(".departure-card").first().waitFor({ state: "visible" });
        },
      },
      {
        pattern: /^Then the departure board renders line 550 from the real Hono API$/,
        run: async ({ assert, fixtures, world }) => {
          const page = fixtures.page as import("@playwright/test").Page;
          try {
            const text = (await page.locator("main").textContent()) || "";
            assert.match(text, /550/);
            assert.match(text, /Kamppi/);
          } finally {
            await world.closeServer?.();
          }
        },
      },
      {
        pattern: /^When the client queries the live health and invalid departures endpoints$/,
        run: async ({ fixtures, world }) => {
          const request = fixtures.request as import("@playwright/test").APIRequestContext;
          if (!world.baseUrl) {
            throw new Error("Expected full-stack server URL");
          }
          const healthResponse = await request.get(`${world.baseUrl}/api/health`);
          const invalidResponse = await request.get(
            `${world.baseUrl}/api/v1/departures?lat=60.198&lon=24.933&mode=FERRY`
          );
          world.healthStatus = healthResponse.status();
          world.invalidModeStatus = invalidResponse.status();
        },
      },
      {
        pattern: /^Then the live server returns 200 for health and 400 for invalid mode$/,
        run: async ({ assert, world }) => {
          try {
            assert.equal(world.healthStatus, 200);
            assert.equal(world.invalidModeStatus, 400);
          } finally {
            await world.closeServer?.();
          }
        },
      },
    ],
  }
);

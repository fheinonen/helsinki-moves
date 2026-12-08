import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webRoot, "..");
const cliRoot = path.join(repoRoot, "cli");

const NOW_MS = Date.parse("2026-03-07T10:00:00.000Z");

async function loadCreateApp() {
  const vite = await createViteServer({
    logLevel: "silent",
    root: webRoot,
    server: { middlewareMode: true },
  });
  try {
    const mod = await vite.ssrLoadModule("/src/server/app.ts");
    return { createApp: mod.createApp, vite };
  } catch (error) {
    await vite.close();
    throw error;
  }
}

async function startContractServer(app) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const response = await app.request(url.toString(), { method: req.method });
    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const body = Buffer.from(await response.arrayBuffer());
    res.end(body);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected ephemeral TCP port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function runCli(baseUrl, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("go", ["run", "./cmd/hm", ...args], {
      cwd: cliRoot,
      env: {
        ...process.env,
        HM_API_URL: baseUrl,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stderr, stdout });
    });
  });
}

const { createApp, vite } = await loadCreateApp();
try {
  const app = createApp({
    digitransitService: {
      async getDeparturesForStopIds(stopIds) {
        return new Map(
          stopIds.map((stopId) => [
            stopId,
            [
              {
                departureIso: "2026-03-07T10:03:00.000Z",
                destination: "Kamppi",
                line: "550",
                stopCode: "A1",
                stopId,
                stopName: "Pasila",
                track: "1",
                tripId: "HSL:T1",
              },
              {
                departureIso: "2026-03-07T10:06:00.000Z",
                destination: "Itakeskus",
                line: "551",
                stopCode: "A1",
                stopId,
                stopName: "Pasila",
                track: "2",
                tripId: "HSL:T2",
              },
              {
                departureIso: "2026-03-07T10:09:00.000Z",
                destination: "Westend",
                line: "552",
                stopCode: "A1",
                stopId,
                stopName: "Pasila",
                track: "3",
                tripId: "HSL:T3",
              },
            ],
          ])
        );
      },
      async getNearbyStops() {
        return [
          {
            distance: 40,
            stop: {
              code: "A1",
              gtfsId: "HSL:PASILA_BUS",
              lat: 60.198,
              lon: 24.933,
              name: "Pasila",
              vehicleMode: "BUS",
            },
          },
        ];
      },
    },
    geocodeService: {
      async resolve(input) {
        return {
          ambiguous: false,
          choices: [],
          location: {
            confidence: 0.95,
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

  const server = await startContractServer(app);
  try {
    // 1. Verify --results 2 + --json contract against real Hono server
    const limited = await runCli(server.baseUrl, ["-l", "Pasila", "-m", "bus", "-r", "2", "--json"]);
    assert.equal(limited.status, 0, `CLI exited ${limited.status}: ${limited.stderr}`);
    const rows = JSON.parse(limited.stdout);
    assert.equal(rows.length, 2, `Expected 2 departures for -r 2, got ${rows.length}`);
    assert.equal(rows[0].line, "550");
    assert.equal(rows[1].line, "551");

    // 2. Verify JSON {"error": "..."} from Hono is cleanly extracted by Go CLI (not raw JSON)
    const shortQuery = await runCli(server.baseUrl, ["-l", "ab"]);
    assert.equal(shortQuery.status, 1);
    assert.match(shortQuery.stderr, /API error \(400\): invalid query/);
    assert.equal(shortQuery.stderr.includes('{"error"'), false, "CLI leaked raw JSON error body");
  } finally {
    await server.close();
  }
} finally {
  await vite.close();
}

process.stdout.write("CLI <-> Web API contract checks passed.\n");

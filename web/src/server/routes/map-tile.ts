import type { Hono } from "hono";
import { validateMapTileRequest, type TileCoords } from "../validation/map-tile-schema.js";

const TILE_ENDPOINT = "https://cdn.digitransit.fi/map/v3/hsl-map";
const TILE_TIMEOUT_MS = 7000;

interface MapTileRouteOptions {
  fetchImpl?: typeof fetch;
  getApiKey?: () => string | undefined;
}

function missingTile(): Response {
  return Response.json({ error: "not found" }, { status: 404 });
}

async function fetchStreetTile(input: {
  apiKey: string;
  coords: TileCoords;
  fetchImpl: typeof fetch;
}): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TILE_TIMEOUT_MS);
  try {
    const upstream = await input.fetchImpl(
      `${TILE_ENDPOINT}/${input.coords.z}/${input.coords.x}/${input.coords.y}.png`,
      {
        headers: {
          "digitransit-subscription-key": input.apiKey,
          "user-agent": "HelsinkiMoves/1.0",
        },
        signal: controller.signal,
      },
    );
    const type = upstream.headers.get("content-type") || "";
    if (!upstream.ok || !type.includes("image/")) {
      return Response.json({ error: "not found" }, { status: 502 });
    }
    return new Response(await upstream.arrayBuffer(), {
      headers: {
        "cache-control": "public, max-age=86400",
        "content-type": "image/png",
      },
      status: 200,
    });
  } catch {
    return Response.json({ error: "not found" }, { status: 502 });
  } finally {
    clearTimeout(timeout);
  }
}

export function registerMapTileRoute(app: Hono, options: MapTileRouteOptions = {}): void {
  const fetchImpl = options.fetchImpl || fetch;
  const getApiKey = options.getApiKey || (() => process.env.DIGITRANSIT_API_KEY);

  app.get("/api/v1/map-tile", async (context) => {
    const validation = validateMapTileRequest(new URL(context.req.url).searchParams);
    const apiKey = getApiKey();
    if (!validation.ok || !apiKey) {
      return missingTile();
    }
    return fetchStreetTile({ apiKey, coords: validation.value, fetchImpl });
  });
}

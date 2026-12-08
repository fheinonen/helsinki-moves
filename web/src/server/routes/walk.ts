import type { Hono } from "hono";
import { WALK_UNAVAILABLE } from "../../shared/domain/walk-route.js";
import type { DigitransitService } from "../services/digitransit/types.js";
import { validateWalkRequest } from "../validation/walk-schema.js";

interface RegisterWalkRouteOptions {
  digitransitService: DigitransitService;
}

export function registerWalkRoute(app: Hono, options: RegisterWalkRouteOptions): void {
  app.get("/api/v1/walk", async (context) => {
    const validation = validateWalkRequest(new URL(context.req.url).searchParams);
    if (!validation.ok) {
      return context.json({ error: validation.error }, 400);
    }
    const request = validation.value;
    const route = await options.digitransitService.planWalk?.(
      { lat: request.lat, lon: request.lon },
      request.stopId,
    );
    if (!route) {
      return context.json({ error: WALK_UNAVAILABLE }, 404);
    }
    return context.json(route, 200);
  });
}

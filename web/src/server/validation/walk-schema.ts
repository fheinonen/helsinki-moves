import { WALK_UNAVAILABLE, type WalkRequest } from "../../shared/domain/walk-route.js";
import { error, ok, type Result } from "../../shared/utils/result.js";

function inRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

export function validateWalkRequest(searchParams: URLSearchParams): Result<WalkRequest, string> {
  const stopId = searchParams.get("stopId")?.trim() ?? "";
  const lat = Number(searchParams.get("lat"));
  const lon = Number(searchParams.get("lon"));
  if (!stopId || !inRange(lat, -90, 90) || !inRange(lon, -180, 180)) {
    return error(WALK_UNAVAILABLE);
  }
  return ok({ lat, lon, stopId });
}

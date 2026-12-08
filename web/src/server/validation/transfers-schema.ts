import { isMode, parseMode, type Mode } from "../../shared/domain/mode.js";
import { error, ok, type Result } from "../../shared/utils/result.js";

export interface TransfersQuery {
  readonly arrivalMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly requestedMode: Mode | null;
  readonly rideMode: Mode;
}

function parseFiniteCoordinate(raw: string | null, min: number, max: number): number | null {
  if (!raw?.trim()) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    return null;
  }
  return value;
}

function parseArrivalMs(raw: string | null): number | null {
  if (!raw?.trim()) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function validateTransfersRequest(
  searchParams: URLSearchParams,
): Result<TransfersQuery, string> {
  const lat = parseFiniteCoordinate(searchParams.get("lat"), -90, 90);
  const lon = parseFiniteCoordinate(searchParams.get("lon"), -180, 180);
  const arrivalMs = parseArrivalMs(searchParams.get("arrivalIso"));
  if (lat == null || lon == null || arrivalMs == null) {
    return error("Missing or invalid transfer parameters.");
  }

  const rawRequestedMode = searchParams.get("mode")?.trim().toUpperCase() || "";
  if (rawRequestedMode && !isMode(rawRequestedMode)) {
    return error("Invalid transfer mode.");
  }

  const requestedMode: Mode | null = rawRequestedMode ? parseMode(rawRequestedMode) : null;
  const rideMode = parseMode(searchParams.get("rideMode")?.trim().toUpperCase(), "BUS");
  return ok({
    arrivalMs,
    lat,
    lon,
    requestedMode,
    rideMode,
  });
}

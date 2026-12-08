import { error, ok, type Result } from "../../shared/utils/result.js";
import { isMode, parseMode, type Mode } from "../../shared/domain/mode.js";
import { parseBoardCursor, type BoardCursor } from "../../shared/domain/board-rank.js";
import type {
  DeparturesOrigin,
  DeparturesRequest,
} from "../../shared/contracts/departures-contract.js";

export type DeparturesQuery =
  | { readonly kind: "glance"; readonly request: DeparturesRequest }
  | { readonly kind: "later"; readonly request: DeparturesRequest; readonly after: BoardCursor };

export type DeparturesValidationError =
  | "invalid coordinates"
  | "invalid cursor"
  | "invalid mode"
  | "invalid results";

const MAX_RESULT_LIMIT = 60;
const MIN_RESULT_LIMIT = 1;

function parseCoordinate(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

function coordinatesAreValid(lat: number, lon: number): boolean {
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

function parseMultiValue(value: string | null): string[] {
  if (!value) {
    return [];
  }

  return [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
}

function parseResultLimit(value: string | null): Result<number | null, "invalid results"> {
  if (value === null || value === "") {
    return ok(null);
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_RESULT_LIMIT || parsed > MAX_RESULT_LIMIT) {
    return error("invalid results");
  }
  return ok(parsed);
}

function parseOrigin(searchParams: URLSearchParams): Result<DeparturesOrigin, "invalid coordinates"> {
  const stopId = searchParams.get("stopId")?.trim() || null;
  const hasLat = searchParams.has("lat");
  const hasLon = searchParams.has("lon");
  if (hasLat || hasLon) {
    const lat = parseCoordinate(searchParams.get("lat"));
    const lon = parseCoordinate(searchParams.get("lon"));
    if (lat == null || lon == null || !coordinatesAreValid(lat, lon)) {
      return error("invalid coordinates");
    }
    return ok({ kind: "coords", lat, lon, stopId });
  }
  if (!stopId) {
    return error("invalid coordinates");
  }
  return ok({ kind: "stop", stopId });
}

function classifyDeparturesQuery(
  searchParams: URLSearchParams,
  request: DeparturesRequest
): Result<DeparturesQuery, DeparturesValidationError> {
  if (!searchParams.has("after")) {
    return ok({ kind: "glance", request });
  }
  const after = parseBoardCursor(searchParams.get("after") ?? "");
  if (!after) {
    return error("invalid cursor");
  }
  return ok({ kind: "later", request, after });
}

export function validateDeparturesRequest(
  searchParams: URLSearchParams
): Result<DeparturesQuery, DeparturesValidationError> {
  const originResult = parseOrigin(searchParams);
  if (!originResult.ok) {
    return originResult;
  }

  const rawMode = searchParams.get("mode");
  if (!isMode(rawMode)) {
    return error("invalid mode");
  }

  const resultsLimit = parseResultLimit(searchParams.get("results"));
  if (!resultsLimit.ok) {
    return resultsLimit;
  }

  const mode: Mode = parseMode(rawMode);
  return classifyDeparturesQuery(searchParams, {
    destinations: parseMultiValue(searchParams.get("dest")),
    lines: parseMultiValue(searchParams.get("line")),
    mode,
    origin: originResult.value,
    results: resultsLimit.value,
  });
}

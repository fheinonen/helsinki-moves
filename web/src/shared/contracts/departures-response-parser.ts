import type {
  DeparturesSuccessResponse,
  LaterDeparturesResponse,
  StopStation,
} from "./departures-contract.js";
import type { Departure } from "../domain/departure.js";
import type { FilterOption } from "../domain/filter.js";
import { isMode, type Mode } from "../domain/mode.js";
import type { Stop } from "../domain/stop.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isDeparture(value: unknown): value is Departure {
  return (
    isRecord(value) &&
    typeof value.departureIso === "string" &&
    typeof value.destination === "string" &&
    typeof value.line === "string"
  );
}

function isFilterOption(value: unknown): value is FilterOption {
  return isRecord(value) && typeof value.value === "string" && isFiniteNumber(value.count);
}

function isStop(value: unknown): value is Stop {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    isFiniteNumber(value.distanceMeters) &&
    isStringArray(value.memberStopIds) &&
    isStringArray(value.stopCodes)
  );
}

function isStopStation(value: unknown): value is StopStation {
  return (
    isRecord(value) &&
    value.type === "stop" &&
    typeof value.stopName === "string" &&
    isFiniteNumber(value.distanceMeters) &&
    Array.isArray(value.departures) &&
    value.departures.every(isDeparture)
  );
}

function parseFilterOptions(
  value: unknown,
): { destinations: FilterOption[]; lines: FilterOption[] } | null {
  if (!isRecord(value)) {
    return null;
  }
  const { destinations, lines } = value;
  if (!Array.isArray(destinations) || !destinations.every(isFilterOption)) {
    return null;
  }
  if (!Array.isArray(lines) || !lines.every(isFilterOption)) {
    return null;
  }
  return { destinations, lines };
}

function parseOptionalAvailableModes(value: unknown): Mode[] | undefined {
  return Array.isArray(value) && value.every(isMode) ? (value as Mode[]) : undefined;
}

export function parseDeparturesSuccessResponse(value: unknown): DeparturesSuccessResponse | null {
  if (!isRecord(value) || !isMode(value.mode)) {
    return null;
  }
  const filterOptions = parseFilterOptions(value.filterOptions);
  if (!filterOptions || !Array.isArray(value.stops) || !value.stops.every(isStop)) {
    return null;
  }
  if (value.station !== null && !isStopStation(value.station)) {
    return null;
  }
  if (value.selectedStopId !== null && typeof value.selectedStopId !== "string") {
    return null;
  }
  const availableModes = parseOptionalAvailableModes(value.availableModes);
  return {
    ...(availableModes ? { availableModes } : {}),
    filterOptions,
    ...(typeof value.message === "string" ? { message: value.message } : {}),
    mode: value.mode,
    selectedStopId: value.selectedStopId,
    station: value.station,
    stops: value.stops,
  };
}

export function parseLaterDeparturesResponse(value: unknown): LaterDeparturesResponse | null {
  if (!isRecord(value) || !Array.isArray(value.departures) || !value.departures.every(isDeparture)) {
    return null;
  }
  return { departures: value.departures };
}

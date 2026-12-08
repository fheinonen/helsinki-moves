import type {
  DeparturesSuccessResponse,
  LaterDeparturesResponse,
  StopStation,
} from "./departures-contract.js";
import type { GeocodeLocation, GeocodeSuccessResponse } from "./geocode-contract.js";
import type { SpeechTranscribeSuccessResponse } from "./speech-contract.js";
import type { Departure } from "../domain/departure.js";
import type { FilterOption } from "../domain/filter.js";
import { isMode, type Mode } from "../domain/mode.js";
import type { RideSnapshot, RideStop } from "../domain/ride.js";
import type { Stop } from "../domain/stop.js";
import type { TransferOption, TransfersResponse } from "../domain/transfer.js";
import type { GeoPoint, VehicleSpanEvent, VehicleSpanFrame } from "../domain/vehicle-span.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isGeoPoint(value: unknown): value is GeoPoint {
  return isRecord(value) && isFiniteNumber(value.lat) && isFiniteNumber(value.lon);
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

function isGeocodeLocation(value: unknown): value is GeocodeLocation {
  return (
    isRecord(value) &&
    typeof value.label === "string" &&
    isFiniteNumber(value.latitude) &&
    isFiniteNumber(value.longitude) &&
    (value.confidence === null || value.confidence === undefined || isFiniteNumber(value.confidence))
  );
}

export function parseGeocodeSuccessResponse(value: unknown): GeocodeSuccessResponse | null {
  if (
    !isRecord(value) ||
    typeof value.ambiguous !== "boolean" ||
    typeof value.query !== "string" ||
    !Array.isArray(value.choices) ||
    !value.choices.every(isGeocodeLocation)
  ) {
    return null;
  }
  if (value.location !== null && !isGeocodeLocation(value.location)) {
    return null;
  }
  return {
    ambiguous: value.ambiguous,
    choices: value.choices,
    location: value.location,
    ...(typeof value.message === "string" ? { message: value.message } : {}),
    query: value.query,
  };
}

function isRideStop(value: unknown): value is RideStop {
  return (
    isRecord(value) &&
    typeof value.stopId === "string" &&
    typeof value.name === "string" &&
    typeof value.arrivalIso === "string" &&
    typeof value.realtime === "boolean" &&
    isFiniteNumber(value.lat) &&
    isFiniteNumber(value.lon)
  );
}

export function parseRideSnapshot(value: unknown): RideSnapshot | null {
  if (
    !isRecord(value) ||
    typeof value.tripId !== "string" ||
    typeof value.line !== "string" ||
    typeof value.destination !== "string" ||
    !isMode(value.mode) ||
    !Array.isArray(value.route) ||
    !value.route.every(isGeoPoint) ||
    !Array.isArray(value.stops) ||
    !value.stops.every(isRideStop)
  ) {
    return null;
  }
  if (value.vehicle !== null && !isGeoPoint(value.vehicle)) {
    return null;
  }
  return {
    destination: value.destination,
    line: value.line,
    mode: value.mode,
    route: value.route,
    stops: value.stops,
    tripId: value.tripId,
    vehicle: value.vehicle,
  };
}

function isTransferOption(value: unknown): value is TransferOption {
  return (
    isRecord(value) &&
    typeof value.tripId === "string" &&
    typeof value.stopId === "string" &&
    typeof value.stopName === "string" &&
    typeof value.line === "string" &&
    typeof value.destination === "string" &&
    typeof value.departureIso === "string" &&
    isMode(value.mode) &&
    isFiniteNumber(value.distanceMeters)
  );
}

export function parseTransfersResponse(value: unknown): TransfersResponse | null {
  if (
    !isRecord(value) ||
    !isMode(value.mode) ||
    !Array.isArray(value.availableModes) ||
    !value.availableModes.every(isMode) ||
    !Array.isArray(value.options) ||
    !value.options.every(isTransferOption)
  ) {
    return null;
  }
  return {
    availableModes: value.availableModes,
    mode: value.mode,
    options: value.options,
  };
}

export function parseSpeechTranscribeSuccessResponse(
  value: unknown,
): SpeechTranscribeSuccessResponse | null {
  if (!isRecord(value) || typeof value.transcript !== "string") {
    return null;
  }
  return { transcript: value.transcript };
}

function isVehicleSpanFrame(value: unknown): value is VehicleSpanFrame {
  return (
    isRecord(value) &&
    isFiniteNumber(value.east) &&
    isFiniteNumber(value.north) &&
    isFiniteNumber(value.south) &&
    isFiniteNumber(value.west) &&
    isGeoPoint(value.openedVehicle) &&
    isGeoPoint(value.stop) &&
    Array.isArray(value.route) &&
    value.route.every(isGeoPoint)
  );
}

export function parseVehicleSpanEvent(value: unknown): VehicleSpanEvent | null {
  if (!isRecord(value) || typeof value.type !== "string") {
    return null;
  }
  if (value.type === "span" && isVehicleSpanFrame(value.frame) && isGeoPoint(value.vehicle)) {
    return { frame: value.frame, type: "span", vehicle: value.vehicle };
  }
  if (value.type === "position" && isGeoPoint(value.vehicle)) {
    return { type: "position", vehicle: value.vehicle };
  }
  if (value.type === "place" && isGeoPoint(value.stop)) {
    return { stop: value.stop, type: "place" };
  }
  return null;
}

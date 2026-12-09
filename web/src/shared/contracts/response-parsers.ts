import type { GeocodeLocation, GeocodeSuccessResponse } from "./geocode-contract.js";
import type { SpeechTranscribeSuccessResponse } from "./speech-contract.js";
import { isMode } from "../domain/mode.js";
import type { RideSnapshot, RideStop } from "../domain/ride.js";
import type { TransferOption, TransfersResponse } from "../domain/transfer.js";
import type { GeoPoint, VehicleSpanEvent, VehicleSpanFrame } from "../domain/vehicle-span.js";

export {
  parseDeparturesSuccessResponse,
  parseLaterDeparturesResponse,
} from "./departures-response-parser.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isGeoPoint(value: unknown): value is GeoPoint {
  return isRecord(value) && isFiniteNumber(value.lat) && isFiniteNumber(value.lon);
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

import { readTripRun, type TripRun } from "../../../shared/domain/trip-run.js";
import type { GeoPoint } from "../../../shared/domain/vehicle-span.js";

const FEED_TTL_MS = 2000;
const FEED_TIMEOUT_MS = 7000;
const FEED_URL = "https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl";
const CANCELED = 3;

const UTF8_DECODER = new TextDecoder();
const HELSINKI_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  day: "2-digit",
  month: "2-digit",
  timeZone: "Europe/Helsinki",
  year: "numeric",
});

interface LiveVehicle {
  directionId: number;
  lat: number;
  lon: number;
  routeId: string;
  startDate: string;
  startTime: string;
}

type LiveVehicleIndex = ReadonlyMap<string, readonly LiveVehicle[]>;

interface ParseCursor {
  offset: number;
  value: number;
}

function readVarint(bytes: Uint8Array, offset: number, end: number, out: ParseCursor): boolean {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < end && shift <= 28) {
    const byte = bytes[pos]!;
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      out.offset = pos;
      out.value = value;
      return true;
    }
    shift += 7;
  }
  return false;
}

function skipWireField(
  bytes: Uint8Array,
  offset: number,
  end: number,
  wire: number,
  cursor: ParseCursor,
): number {
  if (wire === 0) {
    return readVarint(bytes, offset, end, cursor) ? cursor.offset : -1;
  }
  if (wire === 1) {
    return offset + 8 <= end ? offset + 8 : -1;
  }
  if (wire === 5) {
    return offset + 4 <= end ? offset + 4 : -1;
  }
  if (wire === 2) {
    if (!readVarint(bytes, offset, end, cursor)) {
      return -1;
    }
    const next = cursor.offset + cursor.value;
    return next <= end ? next : -1;
  }
  return -1;
}

function readLengthDelimited(
  bytes: Uint8Array,
  offset: number,
  end: number,
  cursor: ParseCursor,
): [number, number] | null {
  if (!readVarint(bytes, offset, end, cursor)) {
    return null;
  }
  const start = cursor.offset;
  const finish = start + cursor.value;
  return finish <= end ? [start, finish] : null;
}

function readPosition(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  cursor: ParseCursor,
): GeoPoint | null {
  let offset = start;
  let lat: number | undefined;
  let lon: number | undefined;

  while (offset < end && readVarint(bytes, offset, end, cursor)) {
    const field = cursor.value >> 3;
    const wire = cursor.value & 7;
    offset = cursor.offset;
    if (wire === 5 && offset + 4 <= end) {
      const value = view.getFloat32(offset, true);
      if (field === 1) lat = value;
      else if (field === 2) lon = value;
      offset += 4;
      continue;
    }
    offset = skipWireField(bytes, offset, end, wire, cursor);
    if (offset < 0) break;
  }

  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  return { lat, lon };
}

interface ParsedTripDescriptor {
  canceled: boolean;
  directionId: number | null;
  routeId: string;
  startDate: string;
  startTime: string;
}

function decodeFieldText(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) {
    const code = bytes[i]!;
    if (code >= 0x80) {
      return UTF8_DECODER.decode(bytes.subarray(start, end));
    }
    out += String.fromCharCode(code);
  }
  return out;
}

function applyTripField(
  bytes: Uint8Array,
  field: number,
  wire: number,
  offset: number,
  end: number,
  cursor: ParseCursor,
  trip: ParsedTripDescriptor,
): number {
  if (wire === 2 && (field === 2 || field === 3 || field === 5)) {
    const span = readLengthDelimited(bytes, offset, end, cursor);
    if (!span) return -1;
    const decoded = decodeFieldText(bytes, span[0], span[1]);
    if (field === 2) trip.startTime = decoded;
    else if (field === 3) trip.startDate = decoded;
    else trip.routeId = decoded;
    return span[1];
  }
  if (wire === 0 && (field === 4 || field === 6)) {
    if (!readVarint(bytes, offset, end, cursor)) return -1;
    if (field === 4 && cursor.value === CANCELED) trip.canceled = true;
    else if (field === 6) trip.directionId = cursor.value;
    return cursor.offset;
  }
  return skipWireField(bytes, offset, end, wire, cursor);
}

function readTripDescriptor(
  bytes: Uint8Array,
  start: number,
  end: number,
  cursor: ParseCursor,
): ParsedTripDescriptor {
  const trip: ParsedTripDescriptor = {
    canceled: false,
    directionId: null,
    routeId: "",
    startDate: "",
    startTime: "",
  };
  let offset = start;

  while (offset < end && readVarint(bytes, offset, end, cursor)) {
    offset = applyTripField(
      bytes,
      cursor.value >> 3,
      cursor.value & 7,
      cursor.offset,
      end,
      cursor,
      trip,
    );
    if (offset < 0) break;
  }

  return trip;
}

function isValidTrip(trip: ParsedTripDescriptor): trip is ParsedTripDescriptor & { directionId: number } {
  return Boolean(!trip.canceled && trip.routeId && trip.startTime && trip.startDate && trip.directionId != null);
}

function readVehicle(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  cursor: ParseCursor,
): LiveVehicle | null {
  let offset = start;
  let tripSpan: [number, number] | null = null;
  let posSpan: [number, number] | null = null;

  while (offset < end && readVarint(bytes, offset, end, cursor)) {
    const field = cursor.value >> 3;
    const wire = cursor.value & 7;
    offset = cursor.offset;
    if (wire === 2 && (field === 1 || field === 2)) {
      const span = readLengthDelimited(bytes, offset, end, cursor);
      if (!span) break;
      if (field === 1) tripSpan = span;
      else posSpan = span;
      offset = span[1];
      continue;
    }
    offset = skipWireField(bytes, offset, end, wire, cursor);
    if (offset < 0) break;
  }

  if (!tripSpan || !posSpan) {
    return null;
  }
  const trip = readTripDescriptor(bytes, tripSpan[0], tripSpan[1], cursor);
  if (!isValidTrip(trip)) {
    return null;
  }
  const point = readPosition(bytes, view, posSpan[0], posSpan[1], cursor);
  if (!point) {
    return null;
  }
  return {
    directionId: trip.directionId,
    lat: point.lat,
    lon: point.lon,
    routeId: trip.routeId,
    startDate: trip.startDate,
    startTime: trip.startTime,
  };
}

function readEntityVehicle(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  cursor: ParseCursor,
): LiveVehicle | null {
  let offset = start;
  while (offset < end && readVarint(bytes, offset, end, cursor)) {
    const field = cursor.value >> 3;
    const wire = cursor.value & 7;
    offset = cursor.offset;
    if (wire === 2 && field === 4) {
      const span = readLengthDelimited(bytes, offset, end, cursor);
      return span ? readVehicle(bytes, view, span[0], span[1], cursor) : null;
    }
    offset = skipWireField(bytes, offset, end, wire, cursor);
    if (offset < 0) break;
  }
  return null;
}

function runKey(routeId: string, directionId: number, startTime: string): string {
  return `${routeId}\0${directionId}\0${startTime}`;
}

function readLiveVehicles(bytes: Uint8Array): LiveVehicleIndex {
  const index = new Map<string, LiveVehicle[]>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cursor: ParseCursor = { offset: 0, value: 0 };
  let offset = 0;

  while (offset < bytes.length && readVarint(bytes, offset, bytes.length, cursor)) {
    const field = cursor.value >> 3;
    const wire = cursor.value & 7;
    offset = cursor.offset;
    if (wire === 2 && field === 2) {
      const span = readLengthDelimited(bytes, offset, bytes.length, cursor);
      if (!span) break;
      const vehicle = readEntityVehicle(bytes, view, span[0], span[1], cursor);
      if (vehicle) {
        const key = runKey(vehicle.routeId, vehicle.directionId, vehicle.startTime);
        const bucket = index.get(key);
        if (bucket) {
          bucket.push(vehicle);
        } else {
          index.set(key, [vehicle]);
        }
      }
      offset = span[1];
      continue;
    }
    offset = skipWireField(bytes, offset, bytes.length, wire, cursor);
    if (offset < 0) break;
  }

  return index;
}

const EMPTY_INDEX: LiveVehicleIndex = new Map();

let cachedServiceMinute = -1;
let cachedServiceDay = "";

function serviceDate(nowMs: number): string {
  const minuteBucket = Math.floor(nowMs / 60_000);
  if (minuteBucket === cachedServiceMinute) {
    return cachedServiceDay;
  }
  let year = "";
  let month = "";
  let day = "";
  for (const part of HELSINKI_DATE_FORMATTER.formatToParts(new Date(nowMs))) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  cachedServiceMinute = minuteBucket;
  cachedServiceDay = `${year}${month}${day}`;
  return cachedServiceDay;
}

function findLiveVehicle(index: LiveVehicleIndex, tripId: string, serviceDay: string): GeoPoint | null {
  const run: TripRun | null = readTripRun(tripId);
  if (!run) {
    return null;
  }
  const matches = index.get(runKey(run.routeId, run.directionId, run.startTime));
  if (!matches || matches.length === 0) {
    return null;
  }
  const chosen = matches.find((vehicle) => vehicle.startDate === serviceDay) ?? matches[0];
  return chosen ? { lat: chosen.lat, lon: chosen.lon } : null;
}

async function loadFeed(fetchImpl: typeof fetch): Promise<LiveVehicleIndex | null> {
  try {
    const response = await fetchImpl(FEED_URL, {
      headers: {
        accept: "application/x-protobuf",
        "user-agent": "HelsinkiMoves/1.0",
      },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (!response.ok) {
      return EMPTY_INDEX;
    }
    return readLiveVehicles(new Uint8Array(await response.arrayBuffer()));
  } catch {
    return null;
  }
}

interface LiveFeedCacheEntry {
  at: number;
  inFlight?: Promise<LiveVehicleIndex | null>;
  vehicles?: LiveVehicleIndex;
}

export function createLiveVehicleReader(input: {
  fetchImpl?: typeof fetch;
  now?: () => number;
} = {}): (tripId: string) => Promise<GeoPoint | null> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? Date.now;
  let cache: LiveFeedCacheEntry | null = null;

  return async (tripId) => {
    const stamped = now();
    if (cache?.vehicles && stamped - cache.at < FEED_TTL_MS) {
      return findLiveVehicle(cache.vehicles, tripId, serviceDate(stamped));
    }
    if (cache?.inFlight) {
      const shared = await cache.inFlight;
      return findLiveVehicle(shared ?? EMPTY_INDEX, tripId, serviceDate(now()));
    }

    const inFlight = loadFeed(fetchImpl).then((loaded) => {
      if (loaded) {
        cache = { at: now(), vehicles: loaded };
      } else if (cache?.inFlight === inFlight) {
        cache = null;
      }
      return loaded;
    });
    cache = { at: stamped, inFlight };

    try {
      const loaded = await inFlight;
      return findLiveVehicle(loaded ?? EMPTY_INDEX, tripId, serviceDate(now()));
    } catch {
      if (cache?.inFlight === inFlight) {
        cache = null;
      }
      return null;
    }
  };
}

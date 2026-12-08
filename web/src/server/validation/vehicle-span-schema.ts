import { error, ok, type Result } from "../../shared/utils/result.js";

export interface VehicleSpanQuery {
  readonly stopId: string;
  readonly tripId: string;
}

export function validateVehicleSpanRequest(
  searchParams: URLSearchParams,
): Result<VehicleSpanQuery, string> {
  const stopId = searchParams.get("stopId")?.trim() || "";
  const tripId = searchParams.get("tripId")?.trim() || "";
  if (!stopId || !tripId) {
    return error("Vehicle position is not available.");
  }
  return ok({ stopId, tripId });
}

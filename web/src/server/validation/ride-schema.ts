import { error, ok, type Result } from "../../shared/utils/result.js";

export interface RideQuery {
  readonly tripId: string;
}

export function validateRideRequest(searchParams: URLSearchParams): Result<RideQuery, string> {
  const tripId = searchParams.get("tripId")?.trim() || "";
  if (!tripId) {
    return error("Missing tripId.");
  }
  return ok({ tripId });
}

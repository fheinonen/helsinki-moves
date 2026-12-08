import { error, ok, type Result } from "../../shared/utils/result.js";

export interface TileCoords {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function integerParam(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) {
    return null;
  }
  return Number(value);
}

export function validateMapTileRequest(
  searchParams: URLSearchParams,
): Result<TileCoords, "not found"> {
  const z = integerParam(searchParams.get("z"));
  const x = integerParam(searchParams.get("x"));
  const y = integerParam(searchParams.get("y"));
  if (z == null || x == null || y == null || z > 19) {
    return error("not found");
  }
  const scale = 2 ** z;
  if (x >= scale || y >= scale) {
    return error("not found");
  }
  return ok({ x, y, z });
}

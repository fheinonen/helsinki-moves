import { DESTINATION_COLORS, separateNeighbors } from "@shared/domain/destination-separation";

const FINNISH_LOCALE = "fi-FI";

export interface DestinationColorBook {
  colorsFor(destinations: readonly string[]): readonly string[];
  peekColor(destination: string): string | null;
}

export function createDestinationColorBook(): DestinationColorBook {
  const memory = new Map<string, number>();
  const fallbackColor = DESTINATION_COLORS[0];
  return {
    colorsFor(destinations) {
      const keys = destinations.map(destinationKey);
      const slots = remember(memory, keys);
      return keys.map((key) => {
        const slot = slots.get(key);
        return (slot !== undefined ? DESTINATION_COLORS[slot] : undefined) ?? fallbackColor;
      });
    },
    peekColor(destination) {
      const slot = memory.get(destinationKey(destination));
      return slot === undefined ? null : (DESTINATION_COLORS[slot] ?? null);
    },
  };
}

function remember(memory: Map<string, number>, keys: readonly string[]): Map<string, number> {
  const unique = uniqueKeys(keys);
  const index = new Map(unique.map((key, position) => [key, position]));
  const seenOnBoard = new Set<number>();
  const allowDuplicates = unique.length > DESTINATION_COLORS.length;
  const fixed = unique.map((key) => {
    const remembered = memory.get(key);
    if (remembered === undefined || (!allowDuplicates && seenOnBoard.has(remembered))) {
      return -1;
    }
    seenOnBoard.add(remembered);
    return remembered;
  });
  if (fixed.every((color) => color >= 0)) {
    return memory;
  }
  const assigned = separateNeighbors(fixed, neighborEdges(keys, index), new Set(memory.values()));
  unique.forEach((key, position) => {
    const slot = assigned[position];
    if (slot !== undefined) {
      memory.set(key, slot);
    }
  });
  return memory;
}

function uniqueKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const key of keys) {
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(key);
  }
  return unique;
}

function neighborEdges(keys: readonly string[], index: ReadonlyMap<string, number>): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  for (let cursor = 1; cursor < keys.length; cursor += 1) {
    const prevKey = keys[cursor - 1];
    const currKey = keys[cursor];
    if (prevKey === undefined || currKey === undefined) {
      continue;
    }
    const above = index.get(prevKey);
    const below = index.get(currKey);
    if (above === undefined || below === undefined || above === below) {
      continue;
    }
    edges.push([above, below]);
  }
  return edges;
}

function destinationKey(destination: string): string {
  return destination.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleLowerCase(FINNISH_LOCALE);
}

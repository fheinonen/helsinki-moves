import { createVehicleSpanMap, type VehicleSpanMap } from "@client/features/departures/vehicle-span-view";
import { createWalkSession, type HoldScheduler, type WalkSession } from "@client/features/departures/walk-session";
import { scrollMapIntoView } from "@client/features/map/map-chrome";
import { openVehicleSpanStream } from "@client/services/vehicle-span-client";
import type { Coordinates } from "@shared/domain/coordinates";
import type { VehicleSpanEvent } from "@shared/domain/vehicle-span";
import type { WalkRequest, WalkRoute } from "@shared/domain/walk-route";

export type VehicleSpanOpener = (input: {
  onEvent: (event: VehicleSpanEvent) => void;
  stopId: string;
  tripId: string;
}) => () => void;

export interface MountedMapSessions {
  closeAll(): void;
  pressCard(card: HTMLTableRowElement): void;
}

function restoreDepartureFocus(card: HTMLTableRowElement | null): void {
  if (!card?.isConnected) {
    return;
  }
  card.querySelector<HTMLButtonElement>("button")?.focus();
}

function createVehicleSpanSession(input: {
  canWalk(): boolean;
  documentRef: Document;
  isExpanded(): boolean;
  onExpandedChange(expanded: boolean): void;
  onRide(card: HTMLTableRowElement): void;
  onSwitchToWalk(card: HTMLTableRowElement): void;
  onUserClose(): void;
  openVehicleSpan?: VehicleSpanOpener;
  root: HTMLElement;
}): {
  close(options?: { restoreFocus?: boolean }): void;
  press(card: HTMLTableRowElement, options?: { switched?: boolean }): void;
} {
  let activeCard: HTMLTableRowElement | null = null;
  let map: VehicleSpanMap | null = null;
  let stopStream: (() => void) | null = null;
  const openVehicleSpan = input.openVehicleSpan ?? openVehicleSpanStream;

  const close = (options?: { restoreFocus?: boolean }) => {
    const cardToFocus = options?.restoreFocus ? activeCard : null;
    if (activeCard) {
      delete activeCard.dataset.mapActive;
    }
    activeCard = null;
    stopStream?.();
    stopStream = null;
    map?.close();
    map = null;
    if (cardToFocus) {
      restoreDepartureFocus(cardToFocus);
    }
  };

  return {
    close,
    press(card, pressOptions) {
      const tripId = card.dataset.tripId || "";
      const stopId = card.dataset.stopId || "";
      if (!tripId || !stopId) {
        return;
      }
      if (activeCard === card && map) {
        input.onUserClose();
        close();
        return;
      }
      close();
      const switched = pressOptions?.switched ?? false;
      const nextMap = createVehicleSpanMap({
        destination: card.dataset.destination || "",
        destinationColor: card.style.getPropertyValue("--destination-color") || undefined,
        documentRef: input.documentRef,
        initialExpanded: input.isExpanded(),
        line: card.dataset.line || "",
        onClose: () => {
          input.onUserClose();
          close({ restoreFocus: true });
        },
        onExpandedChange: input.onExpandedChange,
        onRide: () => {
          input.onRide(card);
        },
        onSwitchToWalk: input.canWalk()
          ? () => {
              nextMap.markSwitchBusy();
              input.onSwitchToWalk(card);
            }
          : undefined,
        switched,
      });
      const table = input.root.querySelector(".app-shell__departures-table");
      if (table) {
        table.before(nextMap.element);
      } else {
        input.root.append(nextMap.element);
      }
      card.dataset.mapActive = "true";
      activeCard = card;
      if (!switched) {
        scrollMapIntoView(nextMap.element, input.documentRef);
      }
      map = nextMap;
      stopStream = openVehicleSpan({
        onEvent(event) {
          nextMap.apply(event);
        },
        stopId,
        tripId,
      });
    },
  };
}

export function mountMapSessions(input: {
  boardRideCard(card: HTMLTableRowElement): void;
  documentRef: Document;
  fetchWalk?: (request: WalkRequest) => Promise<WalkRoute | null>;
  hasUsableCoords(): boolean;
  openVehicleSpan?: VehicleSpanOpener;
  readCoords(): Coordinates | null;
  root: HTMLElement;
  scheduleHold?: HoldScheduler;
  table: HTMLTableElement;
}): MountedMapSessions {
  let mapExpanded = false;
  const resetMapExpanded = () => {
    mapExpanded = false;
  };
  const setMapExpanded = (expanded: boolean) => {
    mapExpanded = expanded;
  };
  const isMapExpanded = () => mapExpanded;

  let walk!: WalkSession;
  const vehicleSpan = createVehicleSpanSession({
    canWalk: input.hasUsableCoords,
    documentRef: input.documentRef,
    isExpanded: isMapExpanded,
    onExpandedChange: setMapExpanded,
    onRide: input.boardRideCard,
    onSwitchToWalk: (card) => {
      walk.openForCard(card);
    },
    onUserClose: () => {
      resetMapExpanded();
      walk.close();
    },
    openVehicleSpan: input.openVehicleSpan,
    root: input.root,
  });
  walk = createWalkSession({
    closeVehicle: () => {
      vehicleSpan.close();
    },
    documentRef: input.documentRef,
    fetchWalk: input.fetchWalk,
    isExpanded: isMapExpanded,
    onExpandedChange: setMapExpanded,
    onRide: input.boardRideCard,
    onSwitchToVehicle: (card) => {
      walk.close();
      vehicleSpan.press(card, { switched: true });
    },
    onUserClose: resetMapExpanded,
    readCoords: input.readCoords,
    scheduleHold: input.scheduleHold,
    table: input.table,
  });

  return {
    closeAll() {
      resetMapExpanded();
      walk.close();
      vehicleSpan.close();
    },
    pressCard(card) {
      walk.close();
      vehicleSpan.press(card);
    },
  };
}

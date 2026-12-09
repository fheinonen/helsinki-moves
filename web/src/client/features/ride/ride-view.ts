import "@client/styles/ride.css";
import { scrollMapIntoView } from "@client/features/map/map-chrome";
import { createRideMapView, type RideMapView } from "@client/features/ride/ride-map-view";
import {
  createRideTransfersController,
  type RideTransfersAppController,
} from "@client/features/ride/ride-transfers-view";
import { fetchRideSnapshot, type RideFetcher } from "@client/services/ride-client";
import type { TransfersFetcher } from "@client/services/transfers-client";
import type { Departure } from "@shared/domain/departure";
import type { Mode } from "@shared/domain/mode";
import {
  computeRideProgress,
  type AppView,
  type RideExitSummary,
  type RideProgress,
  type RideProgressStop,
  type RideSnapshot,
} from "@shared/domain/ride";
import type { TransferOption } from "@shared/domain/transfer";
import type { WalkRequest, WalkRoute } from "@shared/domain/walk-route";

export interface RideViewState {
  activeView: AppView;
  ride: {
    boardedStopId: string | null;
    destination: string | null;
    destinationColor: string | null;
    exitStopId: string | null;
    line: string | null;
    transferMode: Mode | null;
    transferTripId: string | null;
    tripId: string | null;
  };
  selectedStopId: string | null;
  station: {
    departures: Departure[];
    stopName: string;
  } | null;
}

export interface RideViewController extends RideTransfersAppController {
  clearRide(): void;
  openWaitAtStop(stopId: string): Promise<void>;
  setActiveView(view: AppView): void;
  setRideExitStop(stopId: string | null): void;
  store: {
    getState(): RideViewState;
  };
}

const RIDE_POLL_MS = 5000;
const MAX_QUICK_PICKS = 6;

export interface RideView {
  cleanup(): void;
  element: HTMLElement;
  sync(state: RideViewState): void;
}

interface CreateRideViewInput {
  controller: RideViewController;
  destinationColorFor(destination: string): string;
  documentRef: Document;
  fetchRide?: RideFetcher;
  fetchTransfers?: TransfersFetcher;
  fetchWalk?: (request: WalkRequest) => Promise<WalkRoute | null>;
}

function formatMinutes(minutes: number): string {
  return minutes <= 0 ? "Now" : `${minutes}m`;
}

function formatStopCount(count: number): string {
  return count === 1 ? "1 stop" : `${count} stops`;
}

function exitEyebrow(urgency: RideExitSummary["urgency"]): string {
  if (urgency === "exit-next") {
    return "Exit next";
  }
  if (urgency === "approaching") {
    return "Approaching exit";
  }
  if (urgency === "arrived") {
    return "Exit passed";
  }
  return "My exit";
}

function departureMinutes(departureIso: string): number {
  return Math.max(0, Math.floor((Date.parse(departureIso) - Date.now()) / 60_000));
}

function buildQuickPickCard(input: {
  color: string;
  departure: Departure;
  documentRef: Document;
  onPick(): void;
}): HTMLButtonElement {
  const { color, departure, documentRef, onPick } = input;
  const button = documentRef.createElement("button");
  button.className = "ride-pick__item";
  button.dataset.ridePick = "true";
  button.type = "button";
  button.style.setProperty("--destination-color", color);

  const line = documentRef.createElement("span");
  line.className = "ride-pick__line";
  line.textContent = departure.line;

  const destination = documentRef.createElement("span");
  destination.className = "ride-pick__destination";
  destination.textContent = departure.destination;
  destination.style.color = color;

  const time = documentRef.createElement("span");
  time.className = "ride-pick__time";
  time.textContent = formatMinutes(departureMinutes(departure.departureIso));

  button.append(line, destination, time);
  button.addEventListener("click", onPick);
  return button;
}

function buildQuickPickPanel(input: {
  controller: RideViewController;
  destinationColorFor(destination: string): string;
  documentRef: Document;
  state: RideViewState;
}): HTMLElement {
  const { controller, destinationColorFor, documentRef, state } = input;
  const section = documentRef.createElement("div");
  section.className = "ride-empty";
  section.dataset.rideQuickPick = "true";

  const heading = documentRef.createElement("h2");
  heading.className = "ride-empty__title";
  heading.textContent = "Board a ride";

  const subtitle = documentRef.createElement("p");
  subtitle.className = "ride-empty__copy";

  const departures = (state.station?.departures ?? [])
    .filter((item) => Boolean(item.tripId))
    .slice(0, MAX_QUICK_PICKS);

  if (departures.length === 0) {
    subtitle.textContent = "Pick a departure on Wait to follow your stops live.";
    const back = documentRef.createElement("button");
    back.className = "ride-action ride-action--primary";
    back.type = "button";
    back.textContent = "Back to Wait";
    back.addEventListener("click", () => {
      controller.setActiveView("wait");
    });
    section.append(heading, subtitle, back);
    return section;
  }

  const stopLabel = state.station?.stopName ? ` from ${state.station.stopName}` : "";
  subtitle.textContent = `Tap an imminent departure${stopLabel} to follow your stops live.`;

  const list = documentRef.createElement("div");
  list.className = "ride-pick__list";
  for (const departure of departures) {
    const color = destinationColorFor(departure.destination);
    list.appendChild(
      buildQuickPickCard({
        color,
        departure,
        documentRef,
        onPick() {
          controller.startRide({
            boardedStopId: departure.stopId || state.selectedStopId,
            destination: departure.destination,
            destinationColor: color,
            line: departure.line,
            tripId: departure.tripId || "",
          });
        },
      }),
    );
  }

  section.append(heading, subtitle, list);
  return section;
}

function buildArrivedPanel(input: {
  controller: RideViewController;
  documentRef: Document;
  line: string;
  onBoardTransfer?(option: TransferOption): void;
  stopId: string | null;
  stopName: string;
  watchedTransfer?: TransferOption | null;
}): HTMLElement {
  const { controller, documentRef, line, onBoardTransfer, stopId, stopName, watchedTransfer } = input;
  const card = documentRef.createElement("div");
  card.className = "ride-arrived";
  card.dataset.rideArrived = "true";

  const eyebrow = documentRef.createElement("p");
  eyebrow.className = "ride-eyebrow";
  eyebrow.textContent = line ? `${line} · Trip complete` : "Trip complete";

  const title = documentRef.createElement("h2");
  title.className = "ride-arrived__title";
  title.textContent = `Arrived at ${stopName}`;

  const actions = documentRef.createElement("div");
  actions.className = "ride-arrived__actions";

  if (watchedTransfer && onBoardTransfer) {
    const boardBtn = documentRef.createElement("button");
    boardBtn.className = "ride-action ride-action--primary";
    boardBtn.dataset.transferBoard = "true";
    boardBtn.type = "button";
    boardBtn.textContent = `Board ${watchedTransfer.line} to ${watchedTransfer.destination}`;
    boardBtn.addEventListener("click", () => {
      onBoardTransfer(watchedTransfer);
    });
    actions.appendChild(boardBtn);
  }

  if (stopId) {
    const waitHere = documentRef.createElement("button");
    waitHere.className = watchedTransfer ? "ride-action" : "ride-action ride-action--primary";
    waitHere.dataset.rideWaitHere = "true";
    waitHere.type = "button";
    waitHere.textContent = "See departures here";
    waitHere.addEventListener("click", () => {
      void controller.openWaitAtStop(stopId);
    });
    actions.appendChild(waitHere);
  }

  const clear = documentRef.createElement("button");
  clear.className = "ride-action";
  clear.dataset.rideClear = "true";
  clear.type = "button";
  clear.textContent = "Clear ride";
  clear.addEventListener("click", () => {
    controller.clearRide();
  });
  actions.appendChild(clear);

  card.append(eyebrow, title, actions);
  return card;
}

function buildIdentityHeader(input: {
  destination: string;
  destinationColor: string;
  documentRef: Document;
  line: string;
  mapOpen: boolean;
  onEnd(): void;
  onToggleMap(): void;
  telemetry: "live" | "timetable";
}): HTMLElement {
  const head = input.documentRef.createElement("div");
  head.className = "ride-head";

  const identity = input.documentRef.createElement("div");
  identity.className = "ride-head__identity";

  const lineBadge = input.documentRef.createElement("span");
  lineBadge.className = "ride-head__line";
  lineBadge.textContent = input.line;

  const destination = input.documentRef.createElement("span");
  destination.className = "ride-head__destination";
  destination.textContent = input.destination;
  destination.style.color = input.destinationColor;

  const telemetry = input.documentRef.createElement("span");
  telemetry.className = "ride-head__telemetry";
  telemetry.dataset.rideTelemetry = input.telemetry;
  telemetry.textContent = input.telemetry === "live" ? "Live" : "Timetable";

  identity.append(lineBadge, destination, telemetry);

  const actions = input.documentRef.createElement("div");
  actions.className = "ride-head__actions";

  const mapToggle = input.documentRef.createElement("button");
  mapToggle.className = "ride-action";
  mapToggle.dataset.rideMapToggle = "true";
  mapToggle.type = "button";
  mapToggle.setAttribute("aria-expanded", String(input.mapOpen));
  mapToggle.classList.toggle("is-active", input.mapOpen);
  mapToggle.textContent = "Map";
  mapToggle.addEventListener("click", input.onToggleMap);

  const endButton = input.documentRef.createElement("button");
  endButton.className = "ride-action";
  endButton.dataset.rideEnd = "true";
  endButton.type = "button";
  endButton.textContent = "End";
  endButton.addEventListener("click", input.onEnd);

  actions.append(mapToggle, endButton);
  head.append(identity, actions);
  return head;
}

function buildNextStopHero(input: {
  documentRef: Document;
  progress: RideProgress;
}): HTMLElement {
  const hero = input.documentRef.createElement("section");
  hero.className = "ride-hero";
  hero.dataset.rideNextStop = "true";

  const eyebrow = input.documentRef.createElement("p");
  eyebrow.className = "ride-eyebrow";
  eyebrow.textContent = "Next stop";

  const row = input.documentRef.createElement("div");
  row.className = "ride-hero__row";

  const stopName = input.documentRef.createElement("h2");
  stopName.className = "ride-hero__stop";
  stopName.textContent = input.progress.nextStop?.name ?? "";

  const eta = input.documentRef.createElement("span");
  eta.className = "ride-hero__eta";
  eta.textContent = formatMinutes(input.progress.nextMinutes ?? 0);

  row.append(stopName, eta);
  hero.append(eyebrow, row);

  const meta = input.progress.nextStop?.platform
    ? `Platform ${input.progress.nextStop.platform}`
    : input.progress.nextStop?.code || "";
  if (meta) {
    const sub = input.documentRef.createElement("p");
    sub.className = "ride-hero__meta";
    sub.textContent = meta;
    hero.appendChild(sub);
  }
  return hero;
}

function buildExitSummaryCard(input: {
  controller: RideViewController;
  documentRef: Document;
  drawer: HTMLElement | null;
  drawerOpen: boolean;
  exit: RideExitSummary;
  onToggleTransfers(): void;
  watchCard: HTMLElement | null;
}): HTMLElement {
  const { controller, documentRef, drawer, drawerOpen, exit, onToggleTransfers, watchCard } = input;
  const card = documentRef.createElement("section");
  card.className = "ride-exit";
  card.dataset.rideExitSummary = "true";
  card.dataset.exitUrgency = exit.urgency;

  const head = documentRef.createElement("div");
  head.className = "ride-exit__head";

  const info = documentRef.createElement("div");
  info.className = "ride-exit__info";

  const eyebrow = documentRef.createElement("p");
  eyebrow.className = "ride-eyebrow";
  eyebrow.textContent = exitEyebrow(exit.urgency);

  const title = documentRef.createElement("p");
  title.className = "ride-exit__stop";
  title.textContent = exit.stop.name;

  const countdown = documentRef.createElement("p");
  countdown.className = "ride-exit__countdown";
  countdown.textContent =
    exit.stopsRemaining === 0
      ? "Passed"
      : `${formatStopCount(exit.stopsRemaining)} · ${formatMinutes(exit.minutesRemaining)}`;

  info.append(eyebrow, title, countdown);

  const actions = documentRef.createElement("div");
  actions.className = "ride-exit__actions";

  const transfersToggle = documentRef.createElement("button");
  transfersToggle.className = "ride-action ride-action--primary";
  transfersToggle.dataset.rideTransfersToggle = "true";
  transfersToggle.type = "button";
  transfersToggle.setAttribute("aria-expanded", String(drawerOpen));
  transfersToggle.classList.toggle("is-active", drawerOpen);
  transfersToggle.textContent = "Transfers";
  transfersToggle.addEventListener("click", onToggleTransfers);

  const unpin = documentRef.createElement("button");
  unpin.className = "ride-action";
  unpin.dataset.rideUnpinExit = "true";
  unpin.type = "button";
  unpin.textContent = "Clear";
  unpin.addEventListener("click", () => {
    controller.setRideExitStop(null);
  });

  actions.append(transfersToggle, unpin);
  head.append(info, actions);
  card.appendChild(head);
  if (watchCard) {
    card.appendChild(watchCard);
  }
  if (drawer) {
    card.appendChild(drawer);
  }
  return card;
}

function buildStopRibbonRow(input: {
  documentRef: Document;
  entry: RideProgressStop;
  onPinExit(stopId: string | null): void;
}): HTMLLIElement {
  const { documentRef, entry, onPinExit } = input;
  const item = documentRef.createElement("li");
  item.className = "ride-ribbon__item";

  const button = documentRef.createElement("button");
  button.className = "ride-ribbon__stop";
  button.dataset.rideStop = entry.stop.stopId;
  button.dataset.stopState = entry.state;
  button.dataset.isExit = String(entry.isExit);
  button.type = "button";
  button.disabled = entry.state === "past";

  const dot = documentRef.createElement("span");
  dot.className = "ride-ribbon__dot";
  dot.setAttribute("aria-hidden", "true");

  const name = documentRef.createElement("span");
  name.className = "ride-ribbon__name";
  name.textContent = entry.stop.name;

  const eta = documentRef.createElement("span");
  eta.className = "ride-ribbon__eta";
  eta.textContent = entry.state === "past" ? "Passed" : formatMinutes(entry.minutesUntil);

  button.append(dot, name);
  if (entry.isExit) {
    const tag = documentRef.createElement("span");
    tag.className = "ride-ribbon__exit-tag";
    tag.textContent = "Exit";
    button.appendChild(tag);
  }
  button.appendChild(eta);

  if (entry.state !== "past") {
    button.addEventListener("click", () => {
      onPinExit(entry.isExit ? null : entry.stop.stopId);
    });
  }

  item.appendChild(button);
  return item;
}

function buildStopRibbon(input: {
  controller: RideViewController;
  documentRef: Document;
  onTogglePast(): void;
  progress: RideProgress;
  showPast: boolean;
}): HTMLElement {
  const { controller, documentRef, onTogglePast, progress, showPast } = input;
  const wrap = documentRef.createElement("section");
  wrap.className = "ride-ribbon";

  if (progress.pastCount > 0) {
    const toggle = documentRef.createElement("button");
    toggle.className = "ride-ribbon__past-toggle";
    toggle.dataset.ridePastToggle = "true";
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(showPast));
    toggle.textContent = showPast
      ? `Hide ${formatStopCount(progress.pastCount)} passed`
      : `${formatStopCount(progress.pastCount)} passed`;
    toggle.addEventListener("click", onTogglePast);
    wrap.appendChild(toggle);
  }

  const list = documentRef.createElement("ol");
  list.className = "ride-ribbon__list";
  for (const entry of progress.stops) {
    if (entry.state === "past" && !showPast) {
      continue;
    }
    list.appendChild(
      buildStopRibbonRow({
        documentRef,
        entry,
        onPinExit(stopId) {
          controller.setRideExitStop(stopId);
        },
      }),
    );
  }
  wrap.appendChild(list);
  return wrap;
}

export function createRideView(input: CreateRideViewInput): RideView {
  const { controller, destinationColorFor, documentRef } = input;
  const fetchRide: RideFetcher =
    input.fetchRide ??
    (({ signal, tripId }) => fetchRideSnapshot({ signal, tripId }));

  const element = documentRef.createElement("div");
  element.className = "ride-view";
  element.dataset.rideView = "true";

  const content = documentRef.createElement("div");
  content.className = "ride-view__content";
  element.appendChild(content);

  let latestState: RideViewState = controller.store.getState();
  let activeTripId: string | null = null;
  let snapshot: RideSnapshot | null = null;
  let loadStatus: "idle" | "loading" | "ready" | "error" = "idle";
  let mapOpen = false;
  let showPast = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlight: AbortController | null = null;
  let requestToken = 0;

  const mapView: RideMapView = createRideMapView({
    documentRef,
    onClose() {
      mapOpen = false;
      render();
    },
  });

  const transfersController = createRideTransfersController({
    controller,
    destinationColorFor,
    documentRef,
    fetchTransfers: input.fetchTransfers,
    fetchWalk: input.fetchWalk,
    onChange() {
      if (latestState.activeView === "ride") {
        render();
      }
    },
  });

  function stopPolling(): void {
    requestToken += 1;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    inFlight?.abort();
    inFlight = null;
  }

  async function pollOnce(tripId: string): Promise<void> {
    inFlight?.abort();
    const abort = new AbortController();
    inFlight = abort;
    const token = ++requestToken;

    try {
      const next = await fetchRide({ signal: abort.signal, tripId });
      if (token !== requestToken || abort.signal.aborted || activeTripId !== tripId) {
        return;
      }
      if (!next) {
        snapshot = null;
        loadStatus = "error";
        render();
        return;
      }
      snapshot = next;
      loadStatus = "ready";
      render();
    } catch {
      if (token !== requestToken || abort.signal.aborted) {
        return;
      }
      if (!snapshot) {
        loadStatus = "error";
        render();
      }
    }
  }

  function startPolling(tripId: string): void {
    stopPolling();
    void pollOnce(tripId);
    pollTimer = setInterval(() => {
      void pollOnce(tripId);
    }, RIDE_POLL_MS);
  }

  function renderLoading(state: RideViewState): void {
    const card = documentRef.createElement("div");
    card.className = "ride-loading";
    card.dataset.rideLoading = "true";
    const label = [state.ride.line, state.ride.destination].filter(Boolean).join(" · ");
    card.textContent = label ? `Loading live stops for ${label}...` : "Loading live stops...";
    content.replaceChildren(card);
  }

  function renderActiveRide(state: RideViewState, activeSnapshot: RideSnapshot): void {
    const progress = computeRideProgress(activeSnapshot, Date.now(), {
      boardedStopId: state.ride.boardedStopId,
      exitStopId: state.ride.exitStopId,
    });
    const color =
      state.ride.destinationColor || destinationColorFor(activeSnapshot.destination);
    element.style.setProperty("--destination-color", color);

    transfersController.sync({
      active: state.activeView === "ride" && progress.status === "active",
      exitStop: progress.exit?.stop ?? null,
      rideMode: activeSnapshot.mode,
      transferMode: state.ride.transferMode,
      transferTripId: state.ride.transferTripId,
    });

    if (progress.status === "arrived") {
      const stop = progress.exit?.stop ?? progress.finalStop;
      content.replaceChildren(
        buildArrivedPanel({
          controller,
          documentRef,
          line: activeSnapshot.line,
          onBoardTransfer(option) {
            transfersController.boardTransfer(option);
          },
          stopId: stop?.stopId ?? null,
          stopName: stop?.name || activeSnapshot.destination,
          watchedTransfer: transfersController.getWatchedOption(),
        }),
      );
      return;
    }

    mapView.setOpen(mapOpen);
    if (mapOpen) {
      mapView.sync({
        destinationColor: color,
        progress,
        snapshot: activeSnapshot,
      });
    }

    const nodes: HTMLElement[] = [
      buildIdentityHeader({
        destination: activeSnapshot.destination,
        destinationColor: color,
        documentRef,
        line: activeSnapshot.line,
        mapOpen,
        onEnd() {
          controller.clearRide();
        },
        onToggleMap() {
          mapOpen = !mapOpen;
          render();
          if (mapOpen) {
            scrollMapIntoView(mapView.element, documentRef);
          }
        },
        telemetry: progress.telemetry,
      }),
      mapView.element,
      buildNextStopHero({ documentRef, progress }),
    ];

    if (progress.exit) {
      const watchCard = transfersController.renderWatchCard({
        arrivalIso: progress.exit.stop.arrivalIso,
        transferTripId: state.ride.transferTripId,
      });
      const drawer = transfersController.renderDrawer({
        arrivalIso: progress.exit.stop.arrivalIso,
        transferTripId: state.ride.transferTripId,
      });
      nodes.push(
        buildExitSummaryCard({
          controller,
          documentRef,
          drawer,
          drawerOpen: transfersController.isDrawerOpen(),
          exit: progress.exit,
          onToggleTransfers() {
            transfersController.toggleDrawer();
          },
          watchCard,
        }),
      );
    }

    nodes.push(
      buildStopRibbon({
        controller,
        documentRef,
        onTogglePast() {
          showPast = !showPast;
          render();
        },
        progress,
        showPast,
      }),
    );

    content.replaceChildren(...nodes);
  }

  function render(): void {
    const state = latestState;
    if (!state.ride.tripId) {
      transfersController.sync({
        active: false,
        exitStop: null,
        rideMode: null,
        transferMode: state.ride.transferMode,
        transferTripId: state.ride.transferTripId,
      });
      mapView.setOpen(false);
      content.replaceChildren(
        buildQuickPickPanel({
          controller,
          destinationColorFor,
          documentRef,
          state,
        }),
      );
      return;
    }

    if (snapshot && snapshot.tripId === state.ride.tripId) {
      renderActiveRide(state, snapshot);
      return;
    }

    transfersController.sync({
      active: false,
      exitStop: null,
      rideMode: null,
      transferMode: state.ride.transferMode,
      transferTripId: state.ride.transferTripId,
    });

    if (loadStatus === "error") {
      content.replaceChildren(
        buildArrivedPanel({
          controller,
          documentRef,
          line: state.ride.line || "",
          onBoardTransfer(option) {
            transfersController.boardTransfer(option);
          },
          stopId: state.ride.exitStopId || state.ride.boardedStopId,
          stopName: state.ride.destination || "your destination",
          watchedTransfer: transfersController.getWatchedOption(),
        }),
      );
      return;
    }

    renderLoading(state);
  }

  return {
    cleanup() {
      stopPolling();
      transfersController.cleanup();
      mapView.destroy();
    },
    element,
    sync(state) {
      latestState = state;
      const tripId = state.ride.tripId;
      const tripChanged = tripId !== activeTripId;

      if (tripChanged) {
        activeTripId = tripId;
        snapshot = null;
        mapOpen = false;
        showPast = false;
        loadStatus = tripId ? "loading" : "idle";
      }

      if (state.activeView === "ride" && tripId) {
        if (tripChanged || !pollTimer) {
          startPolling(tripId);
        }
      } else {
        stopPolling();
        transfersController.sync({
          active: false,
          exitStop: null,
          rideMode: null,
          transferMode: state.ride.transferMode,
          transferTripId: state.ride.transferTripId,
        });
      }

      if (state.activeView === "ride") {
        render();
      }
    },
  };
}

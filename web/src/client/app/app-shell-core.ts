import { formatDigitransitCredit } from "@client/app/digitransit-credit";
import { appendOsmCredit, OSM_ADDRESS_CREDIT } from "@client/features/map/osm-credit";
import { renderDepartureCard } from "@client/features/departures/departure-card-view";
import type { HoldScheduler } from "@client/features/departures/walk-session";
import type { RideView } from "@client/features/ride/ride-view";
import { createLiquidGlassSwitch } from "@client/features/view-switch/liquid-glass-switch";
import type { RideFetcher } from "@client/services/ride-client";
import type { TransfersFetcher } from "@client/services/transfers-client";
import type { MountedMapSessions, VehicleSpanOpener } from "@client/app/shell-map-feature";
import { createFilterControlsView } from "@client/features/filters/filter-controls-view";
import { renderModeSelector } from "@client/features/mode/mode-view";
import { createStopSelectorView } from "@client/features/stops/stop-selector-view";
import { getVoiceActionLabel } from "@client/features/voice/voice-capability";
import type { AppState } from "@client/app/app-store";
import type { AppController } from "@client/app/app-controller";
import { createDestinationColorBook, type DestinationColorBook } from "@shared/domain/destination-color";
import type { Departure } from "@shared/domain/departure";
import type { Mode } from "@shared/domain/mode";
import type { WalkRequest, WalkRoute } from "@shared/domain/walk-route";

const rootCleanupMap = new WeakMap<HTMLElement, () => void>();

type MapFeatureModule = typeof import("@client/app/shell-map-feature");
type RideFeatureModule = typeof import("@client/features/ride/ride-view");

export interface ShellFeatureAdapters {
  loadMapFeature?: () => Promise<MapFeatureModule>;
  loadRideFeature?: () => Promise<RideFeatureModule>;
  mapFeature?: MapFeatureModule;
  rideFeature?: RideFeatureModule;
}

export interface RenderAppShellOptions {
  controller: AppController;
  documentRef: Document;
  fetchRide?: RideFetcher;
  fetchTransfers?: TransfersFetcher;
  fetchWalk?: (request: WalkRequest) => Promise<WalkRoute | null>;
  openVehicleSpan?: VehicleSpanOpener;
  root: HTMLElement;
  scheduleHold?: HoldScheduler;
}

export interface RenderAppShellCoreOptions extends RenderAppShellOptions {
  features: ShellFeatureAdapters;
}

interface FilterPanelControls {
  panel: HTMLDivElement;
  toggle: HTMLButtonElement;
  toggleLabel: HTMLSpanElement;
}

interface VoiceChoicesView {
  element: HTMLDivElement;
  sync(state: AppState): void;
}

interface DeparturesTableView {
  clear(): void;
  element: HTMLTableElement;
  sync(state: AppState): void;
}

let nextFilterPanelId = 0;

function shownStopId(state: AppState): string {
  return state.filters.stopId || state.selectedStopId || "";
}

function createIcon(options: {
  documentRef: Document;
  path: string;
  viewBox?: string;
}): SVGSVGElement {
  const { documentRef, path, viewBox = "0 0 24 24" } = options;
  const namespace = "http://www.w3.org/2000/svg";
  const icon = documentRef.createElementNS(namespace, "svg");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("class", "app-shell__icon");
  icon.setAttribute("fill", "none");
  icon.setAttribute("viewBox", viewBox);

  const shape = documentRef.createElementNS(namespace, "path");
  shape.setAttribute("d", path);
  shape.setAttribute("stroke", "currentColor");
  shape.setAttribute("stroke-linecap", "round");
  shape.setAttribute("stroke-linejoin", "round");
  shape.setAttribute("stroke-width", "1.8");

  icon.appendChild(shape);
  return icon;
}

function createFilterPanelId(): string {
  const id = nextFilterPanelId;
  nextFilterPanelId += 1;
  return `filter-panel-${id}`;
}

function cleanupRoot(root: HTMLElement): void {
  const cleanup = rootCleanupMap.get(root);
  if (!cleanup) {
    return;
  }
  cleanup();
  rootCleanupMap.delete(root);
}

function buildVoiceChoicesSignature(state: AppState): string {
  return state.voice.choices.map((choice) => choice.label).join("\u001f");
}

function departurePaintKey(departure: Departure): string {
  return `${departure.line}:${departure.destination}:${departure.departureIso}:${departure.track || ""}:${departure.stopCode || ""}:${departure.tripId || ""}`;
}

function buildDeparturesSignature(state: AppState): string {
  return (
    state.activeMode +
    "\u001f" +
    (state.station?.departures || []).map((departure) => departurePaintKey(departure)).join("\u001f")
  );
}

function isStrictPaintPrefix(previous: readonly Departure[], next: readonly Departure[]): boolean {
  if (next.length <= previous.length) {
    return false;
  }
  return previous.every((departure, index) => {
    const candidate = next[index];
    return candidate !== undefined && departurePaintKey(departure) === departurePaintKey(candidate);
  });
}

function countActiveFilters(state: AppState): number {
  return state.filters.lines.length + state.filters.destinations.length;
}

function formatClock(now: Date): string {
  const h = String(now.getHours()).padStart(2, "0");
  const m = String(now.getMinutes()).padStart(2, "0");
  const s = String(now.getSeconds()).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function startClock(clockEl: HTMLElement, documentRef: Document): () => void {
  let lastText = "";
  const tick = () => {
    if (documentRef.hidden) {
      return;
    }
    const next = formatClock(new Date(Date.now()));
    if (next !== lastText) {
      lastText = next;
      clockEl.textContent = next;
    }
  };
  const onVisibilityChange = () => {
    if (!documentRef.hidden) {
      tick();
    }
  };
  tick();
  const intervalId = setInterval(tick, 1000);
  documentRef.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    clearInterval(intervalId);
    documentRef.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

function setTextIfChanged(el: HTMLElement, value: string): void {
  if (el.textContent !== value) {
    el.textContent = value;
  }
}

function createActionButton(input: {
  ariaLabel: string;
  className: string;
  dataAttribute: Record<string, string>;
  documentRef: Document;
  iconPath: string;
  onClick(): void;
}): HTMLButtonElement {
  const button = input.documentRef.createElement("button");
  button.className = input.className;
  Object.assign(button.dataset, input.dataAttribute);
  button.type = "button";
  button.setAttribute("aria-label", input.ariaLabel);
  button.appendChild(
    createIcon({
      documentRef: input.documentRef,
      path: input.iconPath,
    })
  );
  button.addEventListener("click", input.onClick);
  return button;
}

function setFilterPanelOpen(controls: FilterPanelControls, isOpen: boolean): void {
  controls.panel.hidden = !isOpen;
  controls.toggle.classList.toggle("is-open", isOpen);
  controls.toggle.setAttribute("aria-expanded", String(isOpen));
}

function createFilterPanelControls(
  controller: AppController,
  documentRef: Document
): FilterPanelControls & {
  controlsView: ReturnType<typeof createFilterControlsView>;
} {
  const panelId = createFilterPanelId();
  const toggle = documentRef.createElement("button");
  toggle.className = "app-shell__filter-toggle";
  toggle.dataset.filterToggle = "true";
  toggle.type = "button";
  toggle.setAttribute("aria-controls", panelId);

  const toggleLabel = documentRef.createElement("span");
  toggleLabel.className = "app-shell__filter-toggle-label";

  const toggleCaret = documentRef.createElement("span");
  toggleCaret.className = "app-shell__filter-toggle-caret";
  toggleCaret.setAttribute("aria-hidden", "true");
  toggleCaret.textContent = "\u2304";

  toggle.append(toggleLabel, toggleCaret);

  const panel = documentRef.createElement("div");
  panel.className = "app-shell__filter-panel";
  panel.dataset.filterPanel = "true";
  panel.id = panelId;

  const controlsView = createFilterControlsView({
    controller,
    documentRef,
  });
  panel.appendChild(controlsView.element);

  setFilterPanelOpen({ panel, toggle, toggleLabel }, false);
  toggle.addEventListener("click", () => {
    setFilterPanelOpen({ panel, toggle, toggleLabel }, Boolean(panel.hidden));
  });

  return {
    controlsView,
    panel,
    toggle,
    toggleLabel,
  };
}

function createVoiceChoicesView(
  controller: AppController,
  documentRef: Document
): VoiceChoicesView {
  const element = documentRef.createElement("div");
  element.className = "app-shell__voice-choices";
  element.dataset.voiceChoices = "true";
  element.setAttribute("aria-live", "polite");
  let previousSignature = "";

  element.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }

    const button = target.closest<HTMLButtonElement>("[data-voice-choice]");
    if (!button) {
      return;
    }

    const voiceChoiceIndex = Number(button.dataset.voiceChoice);
    if (!Number.isInteger(voiceChoiceIndex)) {
      return;
    }

    void controller.chooseVoiceLocation(voiceChoiceIndex);
  });

  return {
    element,
    sync(state) {
      const signature = buildVoiceChoicesSignature(state);
      if (signature === previousSignature) {
        return;
      }
      previousSignature = signature;
      element.replaceChildren();

      if (state.voice.choices.length === 0) {
        return;
      }

      const fragment = documentRef.createDocumentFragment();
      for (let index = 0; index < state.voice.choices.length; index += 1) {
        const choice = state.voice.choices[index];
        if (!choice) {
          continue;
        }
        const button = documentRef.createElement("button");
        button.className = "voice-choice";
        button.dataset.voiceChoice = String(index);
        button.type = "button";
        button.textContent = choice.label;
        fragment.appendChild(button);
      }

      const notice = documentRef.createElement("p");
      notice.className = "voice-choices__odbl";
      appendOsmCredit(notice, documentRef, OSM_ADDRESS_CREDIT);
      fragment.appendChild(notice);
      element.appendChild(fragment);
    },
  };
}

function createDeparturesTableView(
  documentRef: Document,
  onPress: (card: HTMLTableRowElement) => void,
  destinationColors: DestinationColorBook,
): DeparturesTableView {
  const element = documentRef.createElement("table");
  element.className = "app-shell__departures-table";
  element.hidden = true;

  const head = documentRef.createElement("thead");
  const columnHeaders = documentRef.createElement("tr");
  columnHeaders.className = "app-shell__column-headers";

  for (const label of ["Line", "Destination", "Departure"]) {
    const column = documentRef.createElement("th");
    column.scope = "col";
    const text = documentRef.createElement("span");
    text.textContent = label;
    column.appendChild(text);
    columnHeaders.appendChild(column);
  }

  const departuresList = documentRef.createElement("tbody");
  departuresList.className = "app-shell__departures";
  const caption = documentRef.createElement("caption");
  caption.className = "visually-hidden";
  caption.textContent = "Departures";
  head.appendChild(columnHeaders);
  element.append(caption, head, departuresList);
  departuresList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const card = target.closest("tr");
    if (!(card instanceof HTMLTableRowElement) || card.dataset.vehicleSpan !== "true") {
      return;
    }
    onPress(card);
  });
  let previousSignature = "";
  let previousDepartures: readonly Departure[] = [];
  let previousPaintMode: Mode | null = null;

  return {
    clear() {
      if (previousSignature === "") {
        return;
      }
      previousSignature = "";
      previousDepartures = [];
      previousPaintMode = null;
      departuresList.replaceChildren();
    },
    element,
    sync(state) {
      const departures = state.station?.departures ?? [];
      const signature = buildDeparturesSignature(state);
      if (signature === previousSignature) {
        return;
      }
      const prior = previousDepartures;
      const replace = previousPaintMode !== state.activeMode || !isStrictPaintPrefix(prior, departures);
      previousSignature = signature;
      previousPaintMode = state.activeMode;
      previousDepartures = departures;
      if (replace) {
        departuresList.replaceChildren();
      }
      const colors = destinationColors.colorsFor(departures.map((departure) => departure.destination));
      const start = replace ? 0 : prior.length;
      const nowMs = Date.now();
      const fragment = documentRef.createDocumentFragment();
      for (let index = start; index < departures.length; index += 1) {
        const departure = departures[index];
        if (!departure) {
          continue;
        }
        fragment.appendChild(
          renderDepartureCard({
            departure,
            destinationColor: colors[index] ?? "",
            documentRef,
            mode: state.activeMode,
            nowMs,
          })
        );
      }
      departuresList.appendChild(fragment);
    },
  };
}

interface MapRuntime {
  closeAll(): void;
  destroy(): void;
  prefetch(): void;
  pressCard(card: HTMLTableRowElement): void;
}

function createMapRuntime(input: {
  boardRideCard(card: HTMLTableRowElement): void;
  documentRef: Document;
  features: ShellFeatureAdapters;
  fetchWalk?: (request: WalkRequest) => Promise<WalkRoute | null>;
  hasUsableCoords(): boolean;
  openVehicleSpan?: VehicleSpanOpener;
  readCoords(): AppState["coords"];
  root: HTMLElement;
  scheduleHold?: HoldScheduler;
  table: HTMLTableElement;
}): MapRuntime {
  let disposed = false;
  let mounted: MountedMapSessions | null = null;
  let loadingPromise: Promise<void> | null = null;
  let pendingPressCard: HTMLTableRowElement | null = null;

  const mountFeature = (mapFeature: MapFeatureModule) => {
    if (disposed || mounted) {
      return;
    }
    mounted = mapFeature.mountMapSessions({
      boardRideCard: input.boardRideCard,
      documentRef: input.documentRef,
      fetchWalk: input.fetchWalk,
      hasUsableCoords: input.hasUsableCoords,
      openVehicleSpan: input.openVehicleSpan,
      readCoords: input.readCoords,
      root: input.root,
      scheduleHold: input.scheduleHold,
      table: input.table,
    });
  };

  if (input.features.mapFeature) {
    mountFeature(input.features.mapFeature);
  }

  const ensureLoaded = (): Promise<void> => {
    if (mounted || disposed || !input.features.loadMapFeature) {
      return Promise.resolve();
    }
    if (!loadingPromise) {
      loadingPromise = input.features
        .loadMapFeature()
        .then((mod) => {
          mountFeature(mod);
        })
        .finally(() => {
          loadingPromise = null;
        });
    }
    return loadingPromise;
  };

  const onTablePointerDown = () => {
    void ensureLoaded();
  };
  if (!mounted && input.features.loadMapFeature) {
    input.table.addEventListener("pointerdown", onTablePointerDown, { once: true, passive: true });
  }

  return {
    closeAll() {
      pendingPressCard = null;
      mounted?.closeAll();
    },
    destroy() {
      disposed = true;
      pendingPressCard = null;
      input.table.removeEventListener("pointerdown", onTablePointerDown);
      mounted?.closeAll();
    },
    prefetch() {
      void ensureLoaded();
    },
    pressCard(card) {
      if (mounted) {
        mounted.pressCard(card);
        return;
      }
      pendingPressCard = card;
      void ensureLoaded().then(() => {
        if (disposed || pendingPressCard !== card || !card.isConnected || !mounted) {
          return;
        }
        pendingPressCard = null;
        mounted.pressCard(card);
      });
    },
  };
}

interface RideRuntime {
  cleanup(): void;
  prefetch(): void;
  sync(state: AppState): void;
}

function createRideRuntime(input: {
  colorForDestination(destination: string): string;
  controller: AppController;
  documentRef: Document;
  features: ShellFeatureAdapters;
  fetchRide?: RideFetcher;
  fetchTransfers?: TransfersFetcher;
  fetchWalk?: (request: WalkRequest) => Promise<WalkRoute | null>;
  ridePanel: HTMLElement;
}): RideRuntime {
  let rideView: RideView | null = null;
  let disposed = false;
  let loadingPromise: Promise<void> | null = null;
  let latestState: AppState = input.controller.store.getState();

  const mountRide = (rideFeature: RideFeatureModule) => {
    if (disposed || rideView) {
      return;
    }
    rideView = rideFeature.createRideView({
      controller: input.controller,
      destinationColorFor: input.colorForDestination,
      documentRef: input.documentRef,
      fetchRide: input.fetchRide,
      fetchTransfers: input.fetchTransfers,
      fetchWalk: input.fetchWalk,
    });
    input.ridePanel.appendChild(rideView.element);
  };

  if (input.features.rideFeature) {
    mountRide(input.features.rideFeature);
  }

  const ensureLoaded = (): Promise<void> => {
    if (rideView || disposed || !input.features.loadRideFeature) {
      return Promise.resolve();
    }
    if (!loadingPromise) {
      loadingPromise = input.features
        .loadRideFeature()
        .then((mod) => {
          mountRide(mod);
          if (!disposed && rideView && latestState.activeView === "ride") {
            rideView.sync(latestState);
          }
        })
        .finally(() => {
          loadingPromise = null;
        });
    }
    return loadingPromise;
  };

  return {
    cleanup() {
      disposed = true;
      rideView?.cleanup();
    },
    prefetch() {
      void ensureLoaded();
    },
    sync(state) {
      latestState = state;
      if (rideView) {
        rideView.sync(state);
        return;
      }
      if (state.activeView === "ride") {
        void ensureLoaded();
      }
    },
  };
}

const EDITABLE_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return target.isContentEditable || EDITABLE_TAGS.has(target.tagName);
}

function isModifiedSpace(event: KeyboardEvent): boolean {
  return event.key === " " && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
}

function metricsOf(scrolling: Element): { clientHeight: number; scrollHeight: number; scrollTop: number } {
  return {
    clientHeight: scrolling.clientHeight,
    scrollHeight: scrolling.scrollHeight,
    scrollTop: scrolling.scrollTop,
  };
}

function listenForScrollPushes(controller: AppController, documentRef: Document): () => void {
  let lastTouchY: number | null = null;

  const onWheel = (event: WheelEvent) => {
    const scrolling = documentRef.scrollingElement;
    if (!scrolling) {
      return;
    }
    controller.noteScrollPush({ kind: "wheel", deltaY: event.deltaY }, metricsOf(scrolling));
  };

  const onTouchStart = (event: TouchEvent) => {
    lastTouchY = event.touches[0]?.clientY ?? null;
  };

  const onTouchMove = (event: TouchEvent) => {
    const clientY = event.touches[0]?.clientY;
    const previousClientY = lastTouchY;
    const scrolling = documentRef.scrollingElement;
    if (clientY == null || previousClientY == null || !scrolling) {
      return;
    }
    lastTouchY = clientY;
    controller.noteScrollPush({ kind: "touch", previousClientY, clientY }, metricsOf(scrolling));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (isEditableTarget(event.target) || isModifiedSpace(event)) {
      return;
    }
    const scrolling = documentRef.scrollingElement;
    if (!scrolling) {
      return;
    }
    controller.noteScrollPush({ kind: "key", key: event.key }, metricsOf(scrolling));
  };

  documentRef.addEventListener("keydown", onKeyDown);
  documentRef.addEventListener("touchmove", onTouchMove, { passive: true });
  documentRef.addEventListener("touchstart", onTouchStart, { passive: true });
  documentRef.addEventListener("wheel", onWheel, { passive: true });

  return () => {
    documentRef.removeEventListener("keydown", onKeyDown);
    documentRef.removeEventListener("touchmove", onTouchMove);
    documentRef.removeEventListener("touchstart", onTouchStart);
    documentRef.removeEventListener("wheel", onWheel);
  };
}

export function renderAppShellCore(options: RenderAppShellCoreOptions): () => void {
  const { controller, documentRef, features, root } = options;
  const store = controller.store;
  cleanupRoot(root);
  root.innerHTML = "";
  root.className = "app-shell";
  let previousMode = store.getState().activeMode;
  let previousStopId = shownStopId(store.getState());

  const topbar = documentRef.createElement("header");
  topbar.className = "app-shell__topbar";

  const title = documentRef.createElement("h1");
  title.className = "app-shell__title";
  title.textContent = "Helsinki Moves";

  const clock = documentRef.createElement("time");
  clock.className = "app-shell__clock";
  const stopClock = startClock(clock, documentRef);

  topbar.append(title, clock);

  const modeRow = documentRef.createElement("div");
  modeRow.className = "app-shell__mode-row";

  const modeNav = documentRef.createElement("nav");
  modeNav.className = "app-shell__mode";

  const actions = documentRef.createElement("div");
  actions.className = "app-shell__actions";

  const refreshButton = createActionButton({
    ariaLabel: "Refresh location",
    className: "app-shell__refresh",
    dataAttribute: { refresh: "true" },
    documentRef,
    iconPath: "M20 5v6h-6M4 19v-6h6M6.5 8.5A7 7 0 0 1 18 6l2 5M18 15.5A7 7 0 0 1 6 18l-2-5",
    onClick() {
      void controller.refreshNearbyDepartures();
    },
  });

  const voiceButton = createActionButton({
    ariaLabel: "Voice search",
    className: "app-shell__voice",
    dataAttribute: { voiceAction: "true" },
    documentRef,
    iconPath:
      "M12 4.75a2.75 2.75 0 0 1 2.75 2.75v4.25a2.75 2.75 0 1 1-5.5 0V7.5A2.75 2.75 0 0 1 12 4.75ZM7.75 11.75a4.25 4.25 0 0 0 8.5 0M12 16v3.25M9 19.25h6",
    onClick() {
      void controller.startVoiceSearch();
    },
  });

  const voiceLabel = documentRef.createElement("span");
  voiceLabel.className = "app-shell__voice-label";
  voiceLabel.dataset.voiceLabel = "true";
  voiceLabel.hidden = true;
  voiceButton.appendChild(voiceLabel);

  actions.append(refreshButton, voiceButton);
  modeRow.append(modeNav, actions);

  const unsubscribeModeSelector = renderModeSelector({
    container: modeNav,
    controller,
    documentRef,
  });

  const stopSection = documentRef.createElement("div");
  stopSection.className = "app-shell__stop-section";
  stopSection.dataset.controlsPanel = "true";

  const stopSelectorView = createStopSelectorView({
    controller,
    documentRef,
  });

  const filterPanelControls = createFilterPanelControls(controller, documentRef);

  const stopRow = documentRef.createElement("div");
  stopRow.className = "app-shell__stop-row";
  stopRow.append(stopSelectorView.element, filterPanelControls.toggle);

  stopSection.append(stopRow, filterPanelControls.panel);

  const voiceQuery = documentRef.createElement("p");
  voiceQuery.className = "app-shell__voice-query";
  voiceQuery.dataset.voiceQuery = "true";
  voiceQuery.setAttribute("aria-live", "polite");

  const voiceChoicesView = createVoiceChoicesView(controller, documentRef);

  const status = documentRef.createElement("p");
  status.className = "app-shell__status";
  status.dataset.status = "true";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const stationTitle = documentRef.createElement("p");
  stationTitle.dataset.stationTitle = "true";
  stationTitle.hidden = true;

  const destinationColors = createDestinationColorBook();
  const rideDestinationColors = createDestinationColorBook();
  const colorForDestination = (destination: string): string =>
    destinationColors.peekColor(destination) ??
    rideDestinationColors.colorsFor([destination])[0] ??
    "";

  let mapRuntime!: MapRuntime;
  const hasUsableCoords = () => {
    const coords = store.getState().coords;
    return coords != null && Number.isFinite(coords.lat) && Number.isFinite(coords.lon);
  };
  const boardRideCard = (card: HTMLTableRowElement) => {
    const tripId = card.dataset.tripId || "";
    if (!tripId) {
      return;
    }
    const destination = card.dataset.destination || "";
    const color = card.style.getPropertyValue("--destination-color") || colorForDestination(destination);
    mapRuntime.closeAll();
    controller.startRide({
      boardedStopId: card.dataset.stopId || shownStopId(store.getState()) || null,
      destination: destination || null,
      destinationColor: color || null,
      line: card.dataset.line || null,
      tripId,
    });
  };
  const departuresTableView = createDeparturesTableView(
    documentRef,
    (card) => {
      mapRuntime.pressCard(card);
    },
    destinationColors,
  );
  mapRuntime = createMapRuntime({
    boardRideCard,
    documentRef,
    features,
    fetchWalk: options.fetchWalk,
    hasUsableCoords,
    openVehicleSpan: options.openVehicleSpan,
    readCoords: () => store.getState().coords,
    root,
    scheduleHold: options.scheduleHold,
    table: departuresTableView.element,
  });
  departuresTableView.element.setAttribute("aria-live", "polite");
  departuresTableView.element.setAttribute("aria-relevant", "additions removals");

  const waitPanel = documentRef.createElement("section");
  waitPanel.className = "app-shell__view app-shell__view--wait";
  waitPanel.id = "view-panel-wait";
  waitPanel.dataset.viewPanel = "wait";
  waitPanel.setAttribute("role", "tabpanel");
  waitPanel.append(
    modeRow,
    stopSection,
    voiceQuery,
    voiceChoicesView.element,
    status,
    stationTitle,
    departuresTableView.element,
  );

  const ridePanel = documentRef.createElement("section");
  ridePanel.className = "app-shell__view app-shell__view--ride";
  ridePanel.id = "view-panel-ride";
  ridePanel.dataset.viewPanel = "ride";
  ridePanel.setAttribute("role", "tabpanel");
  ridePanel.hidden = true;

  const rideRuntime = createRideRuntime({
    colorForDestination,
    controller,
    documentRef,
    features,
    fetchRide: options.fetchRide,
    fetchTransfers: options.fetchTransfers,
    fetchWalk: options.fetchWalk,
    ridePanel,
  });

  const glassSwitch = createLiquidGlassSwitch({
    documentRef,
    onSelect(nextView) {
      controller.setActiveView(nextView);
    },
  });
  const onRideTabIntent = () => {
    rideRuntime.prefetch();
  };
  const rideTabEl = glassSwitch.element.querySelector<HTMLElement>('[data-view-tab="ride"]');
  rideTabEl?.addEventListener("pointerenter", onRideTabIntent, { once: true, passive: true });
  rideTabEl?.addEventListener("focus", onRideTabIntent, { once: true });

  const attribution = documentRef.createElement("footer");
  attribution.className = "app-shell__footer";

  let previousView = store.getState().activeView;
  let lastAttributionIso: string | null | undefined;
  let prefetchedMaps = false;

  const syncTransitions = (state: AppState) => {
    if (state.activeMode !== previousMode) {
      setFilterPanelOpen(filterPanelControls, false);
      mapRuntime.closeAll();
      previousMode = state.activeMode;
    }
    const stopId = shownStopId(state);
    if (stopId !== previousStopId) {
      mapRuntime.closeAll();
      previousStopId = stopId;
    }
    if (state.activeView !== previousView) {
      if (state.activeView !== "wait") {
        mapRuntime.closeAll();
      }
      previousView = state.activeView;
    }
  };

  const syncHeaderChrome = (state: AppState) => {
    if (root.dataset.activeView !== state.activeView) {
      root.dataset.activeView = state.activeView;
    }
    waitPanel.hidden = state.activeView !== "wait";
    ridePanel.hidden = state.activeView !== "ride";

    setTextIfChanged(stationTitle, state.station?.stopName || "");
    setTextIfChanged(voiceQuery, state.voice.pendingQuery ? `Heard: "${state.voice.pendingQuery}"` : "");
    voiceQuery.classList.toggle("is-live", state.voice.phase === "listening");
    setTextIfChanged(status, state.statusMessage || "");
    if (state.dataReceivedAtIso !== lastAttributionIso) {
      lastAttributionIso = state.dataReceivedAtIso;
      attribution.textContent = state.dataReceivedAtIso ? formatDigitransitCredit(state.dataReceivedAtIso) : "";
    }
    setTextIfChanged(voiceLabel, getVoiceActionLabel(state.voice));
    voiceButton.disabled =
      state.voice.availability === "checking" ||
      state.voice.availability === "unavailable" ||
      state.voice.phase !== "idle";
    voiceButton.classList.toggle("is-listening", state.voice.phase === "listening");

    const activeCount = countActiveFilters(state);
    setTextIfChanged(filterPanelControls.toggleLabel, activeCount > 0 ? `Filters (${activeCount})` : "Filters");
    const hasStops = state.stops.length > 0;
    filterPanelControls.toggle.hidden = !hasStops;
    stopSection.hidden = !hasStops;
  };

  const maybePrefetchMaps = (hasDepartures: boolean) => {
    if (!hasDepartures || prefetchedMaps || !features.loadMapFeature) {
      return;
    }
    prefetchedMaps = true;
    const scheduleIdle = documentRef.defaultView?.requestIdleCallback;
    if (typeof scheduleIdle === "function") {
      scheduleIdle(() => mapRuntime.prefetch());
    }
  };

  const syncView = (state: AppState) => {
    syncTransitions(state);
    syncHeaderChrome(state);

    const hasDepartures = state.loadState === "ready" && (state.station?.departures?.length ?? 0) > 0;
    departuresTableView.element.hidden = !hasDepartures;

    voiceChoicesView.sync(state);
    stopSelectorView.sync(state);
    filterPanelControls.controlsView.sync(state);
    if (state.loadState === "ready") {
      departuresTableView.sync(state);
      maybePrefetchMaps(hasDepartures);
    } else {
      departuresTableView.clear();
    }

    const rideTint =
      state.ride.destinationColor ||
      (state.ride.destination ? colorForDestination(state.ride.destination) : null);
    glassSwitch.sync({
      activeView: state.activeView,
      hasActiveRide: Boolean(state.ride.tripId),
      rideColor: rideTint,
    });
    rideRuntime.sync(state);
  };

  syncView(store.getState());
  const unsubscribeStore = store.subscribe(syncView);
  const stopScrollPushes = listenForScrollPushes(controller, documentRef);
  const cleanup = () => {
    mapRuntime.destroy();
    rideRuntime.cleanup();
    glassSwitch.cleanup();
    rideTabEl?.removeEventListener("pointerenter", onRideTabIntent);
    rideTabEl?.removeEventListener("focus", onRideTabIntent);
    stopScrollPushes();
    unsubscribeModeSelector();
    unsubscribeStore();
    stopSelectorView.cleanup();
    stopClock();
    if (rootCleanupMap.get(root) === cleanup) {
      rootCleanupMap.delete(root);
    }
  };
  rootCleanupMap.set(root, cleanup);

  const board = documentRef.createElement("main");
  board.className = "app-shell__board";
  board.append(waitPanel, ridePanel);
  root.append(topbar, board, attribution, glassSwitch.element);
  return cleanup;
}

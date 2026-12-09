import type { AppStore, ThemeMode } from "@client/app/app-store";
import type { AppController } from "@client/app/app-controller";
import {
  readLineAndDestinationFilters,
  readModeFromSearch,
  readRideFromSearch,
  readStopFromSearch,
  readViewFromSearch,
  syncUrlFromState,
  type HistoryLike,
  type LocationLike,
} from "@client/lib/persistence/query-state";
import {
  renderAppShellCore,
  type ShellFeatureAdapters,
} from "@client/app/app-shell-core";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface BootstrapOptions {
  controller: AppController;
  documentRef: Document;
  features?: ShellFeatureAdapters;
  historyRef?: HistoryLike;
  locationRef?: LocationLike;
  root: HTMLElement;
  storage?: StorageLike;
}

const DEFAULT_LAZY_FEATURES: ShellFeatureAdapters = {
  loadMapFeature: () => import("@client/app/shell-map-feature"),
  loadRideFeature: () => import("@client/features/ride/ride-view"),
};

function resolveTheme(storage?: StorageLike): ThemeMode {
  const savedTheme = storage?.getItem("theme");
  return savedTheme === "light" ? "light" : "dark";
}

export function bootstrapApp(options: BootstrapOptions): AppStore {
  const {
    controller,
    documentRef,
    features = DEFAULT_LAZY_FEATURES,
    historyRef,
    locationRef,
    root,
    storage,
  } = options;
  const store = controller.store;
  const theme = resolveTheme(storage);
  documentRef.documentElement.setAttribute("data-theme", theme);
  store.setTheme(theme);
  if (locationRef) {
    const search = locationRef.search;
    store.setMode(readModeFromSearch(search));
    const selections = readLineAndDestinationFilters(search);
    store.setLineAndDestinationFilters(selections.lines, selections.destinations);
    store.setStopAnchor(readStopFromSearch(search));
    store.restoreRideSelection(readRideFromSearch(search));
    store.setActiveView(readViewFromSearch(search));
  }
  renderAppShellCore({
    controller,
    documentRef,
    features,
    root,
  });
  if (historyRef && locationRef) {
    store.subscribe((state) => {
      syncUrlFromState({
        historyRef,
        locationRef,
        state,
      });
    });
  }
  return store;
}

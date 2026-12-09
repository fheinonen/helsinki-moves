import { renderAppShellCore, type RenderAppShellOptions } from "@client/app/app-shell-core";
import * as mapFeature from "@client/app/shell-map-feature";
import * as rideFeature from "@client/features/ride/ride-view";

export function renderAppShell(options: RenderAppShellOptions): () => void {
  return renderAppShellCore({
    ...options,
    features: {
      mapFeature,
      rideFeature,
    },
  });
}

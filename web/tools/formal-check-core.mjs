export const FORMAL_CHECKS = [
  {
    config: "DeparturesLifecycle.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "DeparturesLifecycle.tla",
  },
  {
    config: "DeparturesLifecycleBrokenVoice.cfg",
    expectedExitCode: 12,
    expectedName: "ConsistentBoardWriter",
    expectedStatus: "invariant",
    spec: "DeparturesLifecycle.tla",
  },
  {
    config: "DeparturesLifecycleBrokenExtend.cfg",
    expectedExitCode: 12,
    expectedName: "ActiveExtendStaysHeld",
    expectedStatus: "invariant",
    spec: "DeparturesLifecycle.tla",
  },
  {
    config: "WalkSession.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "WalkSession.tla",
  },
  {
    config: "WalkSessionBroken.cfg",
    expectedExitCode: 12,
    expectedName: "NoStaleOverwrite",
    expectedStatus: "invariant",
    spec: "WalkSession.tla",
  },
  {
    config: "NearbyStopsCache.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "NearbyStopsCache.tla",
  },
  {
    config: "NearbyStopsCacheBroken.cfg",
    expectedExitCode: 13,
    expectedName: "FailedInFlightEventuallyEvicted",
    expectedStatus: "liveness",
    spec: "NearbyStopsCache.tla",
  },
  {
    config: "RideTransfersPolling.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "RideTransfersPolling.tla",
  },
  {
    config: "RideTransfersPollingBroken.cfg",
    expectedExitCode: 12,
    expectedName: "ResponseMatchesCurrentExit",
    expectedStatus: "invariant",
    spec: "RideTransfersPolling.tla",
  },
  {
    config: "RideTransfersPollingBrokenMode.cfg",
    expectedExitCode: 12,
    expectedName: "ResponseMatchesRequestedMode",
    expectedStatus: "invariant",
    spec: "RideTransfersPolling.tla",
  },
];

export function parseEverystateJson(stdout) {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index].startsWith("{")) {
      continue;
    }
    try {
      return JSON.parse(lines[index]);
    } catch {
      return null;
    }
  }
  return null;
}

export function evaluateFormalCheck(check, actual) {
  if (actual.exitCode !== check.expectedExitCode) {
    return {
      config: check.config,
      message: `expected exit ${check.expectedExitCode}, got ${actual.exitCode}`,
      spec: check.spec,
    };
  }
  if (!actual.parsed || actual.parsed.status !== check.expectedStatus) {
    return {
      config: check.config,
      message: `expected status "${check.expectedStatus}", got "${actual.parsed?.status ?? "unparseable"}"`,
      spec: check.spec,
    };
  }
  if (check.expectedName && actual.parsed.name !== check.expectedName) {
    return {
      config: check.config,
      message: `expected property "${check.expectedName}", got "${actual.parsed.name ?? "none"}"`,
      spec: check.spec,
    };
  }
  return null;
}

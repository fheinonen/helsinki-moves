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
  {
    config: "BrowserVoiceRecorder.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "BrowserVoiceRecorder.tla",
  },
  {
    config: "BrowserVoiceRecorderBroken.cfg",
    expectedExitCode: 12,
    expectedName: "SettledCleansResources",
    expectedStatus: "invariant",
    spec: "BrowserVoiceRecorder.tla",
  },
  {
    config: "VehicleSpanStream.cfg",
    expectedExitCode: 0,
    expectedStatus: "ok",
    spec: "VehicleSpanStream.tla",
  },
  {
    config: "VehicleSpanStreamBroken.cfg",
    expectedExitCode: 12,
    expectedName: "TransientErrorNeverCrashesActiveStream",
    expectedStatus: "invariant",
    spec: "VehicleSpanStream.tla",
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

export function auditFormalSpecs(input) {
  const {
    specFiles,
    cfgFiles,
    conformanceSources,
    checks = FORMAL_CHECKS,
    singleFlightSourcePaths = [],
    specSources = [],
  } = input;
  const violations = [];
  const specSet = new Set(specFiles);
  const cfgSet = new Set(cfgFiles);
  const registeredCfgs = new Set();
  const combinedConformance = conformanceSources.join("\n");
  const combinedSpecs = specSources.join("\n");

  for (const check of checks) {
    registeredCfgs.add(check.config);
    if (!specSet.has(check.spec)) {
      violations.push({
        config: check.config,
        message: `registered spec "${check.spec}" does not exist`,
        spec: check.spec,
      });
    }
    if (!cfgSet.has(check.config)) {
      violations.push({
        config: check.config,
        message: `registered config "${check.config}" does not exist`,
        spec: check.spec,
      });
    }
  }

  for (const cfg of cfgFiles) {
    if (!registeredCfgs.has(cfg)) {
      violations.push({
        config: cfg,
        message: `config "${cfg}" is not registered in FORMAL_CHECKS`,
        spec: cfg,
      });
    }
  }

  for (const spec of specFiles) {
    const specChecks = checks.filter((check) => check.spec === spec);
    const hasPassing = specChecks.some((check) => check.expectedExitCode === 0);
    const hasBrokenMutation = specChecks.some(
      (check) =>
        (check.expectedExitCode === 12 || check.expectedExitCode === 13) && Boolean(check.expectedName)
    );
    if (!hasPassing) {
      violations.push({
        config: spec,
        message: `spec "${spec}" is missing a passing .cfg check in FORMAL_CHECKS`,
        spec,
      });
    }
    if (!hasBrokenMutation) {
      violations.push({
        config: spec,
        message: `spec "${spec}" is missing a broken-mutation .cfg check in FORMAL_CHECKS`,
        spec,
      });
    }
    const specName = spec.replace(/\.tla$/, "");
    const hasConformance =
      combinedConformance.includes(`"${specName}"`) ||
      combinedConformance.includes(`'${specName}'`);
    if (!hasConformance) {
      violations.push({
        config: spec,
        message: `spec "${spec}" has no runtime everystate conform() test in web/tests/unit/`,
        spec,
      });
    }
  }

  for (const sourcePath of singleFlightSourcePaths) {
    if (!combinedSpecs.includes(sourcePath)) {
      violations.push({
        config: sourcePath,
        message: `single-flight cache module "${sourcePath}" is not referenced by any .tla spec in web/specs/`,
        spec: sourcePath,
      });
    }
  }

  return violations;
}


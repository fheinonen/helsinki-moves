import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditFormalSpecs,
  evaluateFormalCheck,
  FORMAL_CHECKS,
  parseEverystateJson,
} from "./formal-check-core.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webRoot, "..");
const specsDir = path.join(webRoot, "specs");
const unitTestsDir = path.join(webRoot, "tests", "unit");
const everystateBin = path.join(webRoot, "node_modules", "everystate", "bin", "everystate.mjs");
const SINGLE_FLIGHT_PROMISE_CACHE_PATTERN = /\binFlight\??:\s*Promise</;

function findSingleFlightCacheFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      found.push(...findSingleFlightCacheFiles(full));
      continue;
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
    const content = fs.readFileSync(full, "utf8");
    if (SINGLE_FLIGHT_PROMISE_CACHE_PATTERN.test(content)) {
      found.push(path.relative(repoRoot, full).split(path.sep).join("/"));
    }
  }
  return found.sort();
}

function readSpecAuditInput() {
  const entries = fs.readdirSync(specsDir).sort();
  const specFiles = entries.filter((name) => name.endsWith(".tla"));
  const cfgFiles = entries.filter((name) => name.endsWith(".cfg"));
  const specSources = specFiles.map((name) => fs.readFileSync(path.join(specsDir, name), "utf8"));
  const conformanceSources = fs
    .readdirSync(unitTestsDir)
    .filter((name) => name.endsWith(".bdd.test.ts"))
    .map((name) => fs.readFileSync(path.join(unitTestsDir, name), "utf8"))
    .filter((content) => content.includes("everystate") && content.includes("conform"));
  const singleFlightSourcePaths = findSingleFlightCacheFiles(path.join(webRoot, "src"));
  return { cfgFiles, conformanceSources, singleFlightSourcePaths, specFiles, specSources };
}

function runSingleCheck(check) {
  const result = spawnSync(
    process.execPath,
    [
      everystateBin,
      "-json",
      "-config",
      path.join(specsDir, check.config),
      path.join(specsDir, check.spec),
    ],
    {
      cwd: webRoot,
      encoding: "utf8",
    }
  );
  const exitCode = result.status ?? -1;
  const parsed = parseEverystateJson(result.stdout);
  const violation = evaluateFormalCheck(check, { exitCode, parsed });
  if (violation) {
    return {
      ...violation,
      stderr: (result.stderr ?? "").trim(),
    };
  }
  return null;
}

const auditFailures = auditFormalSpecs(readSpecAuditInput());
const checkFailures = FORMAL_CHECKS.map(runSingleCheck).filter(Boolean);
const failures = [...auditFailures, ...checkFailures];

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`[formal] ${failure.spec} (${failure.config}): ${failure.message}\n`);
    if (failure.stderr) {
      process.stderr.write(`${failure.stderr}\n`);
    }
  }
  process.exitCode = 1;
}

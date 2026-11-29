import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateFormalCheck,
  FORMAL_CHECKS,
  parseEverystateJson,
} from "./formal-check-core.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const specsDir = path.join(webRoot, "specs");
const everystateBin = path.join(webRoot, "node_modules", "everystate", "bin", "everystate.mjs");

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

const failures = FORMAL_CHECKS.map(runSingleCheck).filter(Boolean);

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`[formal] ${failure.spec} (${failure.config}): ${failure.message}\n`);
    if (failure.stderr) {
      process.stderr.write(`${failure.stderr}\n`);
    }
  }
  process.exitCode = 1;
}

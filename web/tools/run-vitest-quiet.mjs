import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterVitestOutput } from "./filter-vitest-output-core.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vitestBin = path.join(webRoot, "node_modules", "vitest", "vitest.mjs");

const result = spawnSync(process.execPath, [vitestBin, ...process.argv.slice(2)], {
  cwd: webRoot,
  encoding: "utf8",
  env: {
    ...process.env,
    VITE_CONFIG_NATIVE_IGNORE_WARNING: "true",
  },
  maxBuffer: 64 * 1024 * 1024,
});

const combined = `${result.stdout ?? ""}${result.stderr ?? ""}`;
const filtered = filterVitestOutput(combined);
if (filtered) {
  process.stdout.write(filtered);
}

if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}

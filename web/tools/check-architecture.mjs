import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditArchitecture } from "./architecture-core.mjs";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webRoot, "..");

function toRepoPath(absolutePath) {
  return path.relative(repoRoot, absolutePath).split(path.sep).join("/");
}

function readTypeScriptFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...readTypeScriptFiles(entryPath));
      continue;
    }
    if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push({
        content: fs.readFileSync(entryPath, "utf8"),
        path: toRepoPath(entryPath),
      });
    }
  }
  return files;
}

const files = [
  ...readTypeScriptFiles(path.join(webRoot, "src")),
  ...readTypeScriptFiles(path.join(webRoot, "api")),
];

const { violations } = auditArchitecture({ files });

if (violations.length > 0) {
  for (const violation of violations) {
    process.stderr.write(`[${violation.code}] ${violation.file}: ${violation.message}\n`);
  }
  process.exitCode = 1;
}

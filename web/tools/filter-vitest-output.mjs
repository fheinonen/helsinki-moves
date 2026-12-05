import readline from "node:readline";
import { shouldSuppressVitestLine } from "./filter-vitest-output-core.mjs";

const rl = readline.createInterface({
  crlfDelay: Infinity,
  input: process.stdin,
});

rl.on("line", (line) => {
  if (shouldSuppressVitestLine(line)) {
    return;
  }
  process.stdout.write(`${line}\n`);
});

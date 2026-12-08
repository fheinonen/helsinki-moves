const ANSI_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g");

const SUPPRESSED_LINE_PATTERNS = [
  /^\s*$/,
  /^\s*✓\s/,
  /^\s*↓\s/,
  /^\s*RUN\s+/,
  /^\s*PASS\s+/,
  /^\s*Start at\s+/,
  /^\s*Duration\s+/,
  /^\s*Environment\s+/,
  /^\s*create it once per worker with\s+/,
  /^\s*learn more:\s+https:\/\/vitest\.dev\//,
  /^\s*Coverage enabled with\s+/,
  /^\s*HTML report is generated in\s+/,
  /^\s*\(!\) Your Vite config uses features that are unsupported/,
  /^\s*-\s+ESM syntax in a file loaded as CommonJS/,
  /^\s*Set `VITE_CONFIG_NATIVE_IGNORE_WARNING=true`/,
];

const SUMMARY_LINE_PATTERN = /^\s*(?:Test Files|Tests)\s+/;

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_PATTERN, "");
}

export function shouldSuppressVitestLine(rawLine) {
  const plain = stripAnsi(rawLine);
  if (SUPPRESSED_LINE_PATTERNS.some((pattern) => pattern.test(plain))) {
    return true;
  }
  if (SUMMARY_LINE_PATTERN.test(plain) && !/\bfailed\b/i.test(plain)) {
    return true;
  }
  return false;
}

export function filterVitestOutput(rawOutput) {
  const lines = String(rawOutput ?? "").split(/\r?\n/);
  const kept = lines.filter((line) => !shouldSuppressVitestLine(line));
  return kept.length > 0 ? `${kept.join("\n")}\n` : "";
}

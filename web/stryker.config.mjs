export default {
  checkers: [],
  concurrency: 2,
  disableTypeChecks: false,
  ignoreStatic: true,
  mutate: [
    "src/shared/domain/board-rank.ts",
    "src/shared/domain/filter.ts",
    "src/shared/domain/mode.ts",
    "src/shared/domain/transfer.ts",
    "src/server/validation/*.ts",
  ],
  packageManager: "npm",
  reporters: ["clear-text", "progress"],
  testRunner: "vitest",
  thresholds: {
    break: 70,
    high: 85,
    low: 75,
  },
  tsconfigFile: "tsconfig.stryker-none.json",
  vitest: {
    configFile: "vitest.config.ts",
    related: true,
  },
};

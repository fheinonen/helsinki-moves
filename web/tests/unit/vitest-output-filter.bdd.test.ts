import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import { filterVitestOutput } from "../../tools/filter-vitest-output-core.mjs";

interface World {
  filtered: string;
  rawOutput: string;
}

defineFeature<World>(
  test,
  `
Feature: Failure-only Vitest output filtering

  Scenario: Passing ANSI-colored test lines and green summaries are suppressed
    Given Vitest output with ANSI-colored passing lines and a green summary
    When the Vitest output filter runs
    Then the filtered output is empty

  Scenario: Failing test lines, error details, and failed summaries are preserved
    Given Vitest output with both passing and failing ANSI-colored lines
    When the Vitest output filter runs
    Then the filtered output preserves the failure message and failed summary
    And the filtered output excludes the passing test line
  `,
  {
    createWorld: () => ({ filtered: "", rawOutput: "" }),
    stepDefinitions: [
      {
        pattern: /^Given Vitest output with ANSI-colored passing lines and a green summary$/,
        run: ({ world }) => {
          world.rawOutput = [
            " \u001b[1m\u001b[46m RUN \u001b[49m\u001b[22m v5.1.2 /repo/web",
            "  \u001b[32m✓\u001b[39m tests/unit/app-store.bdd.test.ts > Applies state 3ms",
            " \u001b[2m Test Files \u001b[22m \u001b[32m1 passed\u001b[39m (1)",
            " \u001b[2m      Tests \u001b[22m \u001b[32m1 passed\u001b[39m (1)",
            " \u001b[2m   Start at \u001b[22m 12:00:00",
            " \u001b[2m   Duration \u001b[22m 1.2s",
          ].join("\n");
        },
      },
      {
        pattern: /^Given Vitest output with both passing and failing ANSI-colored lines$/,
        run: ({ world }) => {
          world.rawOutput = [
            "  \u001b[32m✓\u001b[39m tests/unit/ok.bdd.test.ts > Passing case 2ms",
            "  \u001b[31m×\u001b[39m tests/unit/bad.bdd.test.ts > Broken case 5ms",
            " \u001b[31m   → Expected 1 to equal 2\u001b[39m",
            " \u001b[2m Test Files \u001b[22m \u001b[31m1 failed\u001b[39m | \u001b[32m1 passed\u001b[39m (2)",
          ].join("\n");
        },
      },
      {
        pattern: /^When the Vitest output filter runs$/,
        run: ({ world }) => {
          world.filtered = filterVitestOutput(world.rawOutput);
        },
      },
      {
        pattern: /^Then the filtered output is empty$/,
        run: ({ assert, world }) => {
          assert.equal(world.filtered, "");
        },
      },
      {
        pattern: /^Then the filtered output preserves the failure message and failed summary$/,
        run: ({ assert, world }) => {
          assert.match(world.filtered, /Broken case/);
          assert.match(world.filtered, /Expected 1 to equal 2/);
          assert.match(world.filtered, /1 failed/);
        },
      },
      {
        pattern: /^Then the filtered output excludes the passing test line$/,
        run: ({ assert, world }) => {
          assert.equal(world.filtered.includes("Passing case"), false);
        },
      },
    ],
  }
);

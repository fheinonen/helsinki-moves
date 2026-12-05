import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import {
  auditFormalSpecs,
  evaluateFormalCheck,
  FORMAL_CHECKS,
  parseEverystateJson,
  type FormalCheckDefinition,
  type FormalCheckViolation,
} from "../../tools/formal-check-core.mjs";

interface World {
  auditViolations?: FormalCheckViolation[];
  check?: FormalCheckDefinition;
  parsed?: ReturnType<typeof parseEverystateJson>;
  violation?: FormalCheckViolation | null;
}

defineFeature<World>(
  test,
  `
Feature: Everystate formal check runner evaluation

  Scenario: Parsing stdout extracts the trailing everystate JSON object
    Given stdout containing preamble notices followed by an everystate JSON result
    When the everystate JSON output is parsed
    Then the parsed status is ok

  Scenario: Passing spec result produces no violation
    Given the formal check definition for DeparturesLifecycle.cfg
    When an everystate run exits 0 with status ok
    Then no formal check violation is reported

  Scenario: Broken mutation failing on the expected invariant produces no violation
    Given the formal check definition for DeparturesLifecycleBrokenVoice.cfg
    When an everystate run exits 12 with status invariant and name ConsistentBoardWriter
    Then no formal check violation is reported

  Scenario: Broken mutation passing unexpectedly is reported as a violation
    Given the formal check definition for DeparturesLifecycleBrokenVoice.cfg
    When an everystate run exits 0 with status ok
    Then a formal check violation is reported matching expected exit 12

  Scenario: Broken mutation failing on the wrong property name is reported as a violation
    Given the formal check definition for DeparturesLifecycleBrokenVoice.cfg
    When an everystate run exits 12 with status invariant and name OtherProperty
    Then a formal check violation is reported matching expected property "ConsistentBoardWriter"

  Scenario: Complete formal spec inventory passes the completeness audit
    When the formal spec audit runs on a complete spec set
    Then the formal spec audit reports 0 violations

  Scenario: Spec missing broken mutation, unregistered cfg, or missing conformance fails the audit
    When the formal spec audit runs on an incomplete spec set
    Then the formal spec audit reports a violation matching broken-mutation
    And the formal spec audit reports a violation matching not registered
    And the formal spec audit reports a violation matching conform\\(\\)

  Scenario: Unmodeled single-flight cache module fails the formal spec audit
    When the formal spec audit runs with an unmodeled single-flight cache module
    Then the formal spec audit reports a violation matching single-flight cache module
  `,
  {
    createWorld: () => ({}),
    stepDefinitions: [
      {
        pattern: /^Given stdout containing preamble notices followed by an everystate JSON result$/,
        run: ({ world }) => {
          world.parsed = parseEverystateJson(
            'npm notice run\n{"status":"ok","generated":10,"distinct":5,"queue":0,"depth":3}\n'
          );
        },
      },
      {
        pattern: /^When the everystate JSON output is parsed$/,
        run: ({ world }) => {
          if (world.parsed === undefined) {
            world.parsed = parseEverystateJson("");
          }
        },
      },
      {
        pattern: /^Then the parsed status is ok$/,
        run: ({ assert, world }) => {
          assert.equal(world.parsed?.status, "ok");
        },
      },
      {
        pattern: /^Given the formal check definition for (.+)$/,
        run: ({ args, world }) => {
          const found = FORMAL_CHECKS.find((item) => item.config === args[0]);
          if (!found) {
            throw new Error(`Missing formal check definition for ${args[0]}`);
          }
          world.check = found;
        },
      },
      {
        pattern: /^When an everystate run exits (\d+) with status (\w+)$/,
        run: ({ args, world }) => {
          if (!world.check) throw new Error("Expected check definition");
          world.violation = evaluateFormalCheck(world.check, {
            exitCode: Number(args[0]),
            parsed: { status: args[1] },
          });
        },
      },
      {
        pattern: /^When an everystate run exits (\d+) with status (\w+) and name (\w+)$/,
        run: ({ args, world }) => {
          if (!world.check) throw new Error("Expected check definition");
          world.violation = evaluateFormalCheck(world.check, {
            exitCode: Number(args[0]),
            parsed: { name: args[2], status: args[1] },
          });
        },
      },
      {
        pattern: /^Then no formal check violation is reported$/,
        run: ({ assert, world }) => {
          assert.equal(world.violation, null);
        },
      },
      {
        pattern: /^Then a formal check violation is reported matching (.+)$/,
        run: ({ args, assert, world }) => {
          assert.match(world.violation?.message ?? "", new RegExp(args[0]));
        },
      },
      {
        pattern: /^When the formal spec audit runs on a complete spec set$/,
        run: ({ world }) => {
          world.auditViolations = auditFormalSpecs({
            cfgFiles: ["Sample.cfg", "SampleBroken.cfg"],
            checks: [
              { config: "Sample.cfg", expectedExitCode: 0, expectedStatus: "ok", spec: "Sample.tla" },
              {
                config: "SampleBroken.cfg",
                expectedExitCode: 12,
                expectedName: "Safety",
                expectedStatus: "invariant",
                spec: "Sample.tla",
              },
            ],
            conformanceSources: ['verifyConformance("Sample", trace)'],
            specFiles: ["Sample.tla"],
          });
        },
      },
      {
        pattern: /^When the formal spec audit runs on an incomplete spec set$/,
        run: ({ world }) => {
          world.auditViolations = auditFormalSpecs({
            cfgFiles: ["Sample.cfg", "Orphan.cfg"],
            checks: [
              { config: "Sample.cfg", expectedExitCode: 0, expectedStatus: "ok", spec: "Sample.tla" },
            ],
            conformanceSources: [],
            specFiles: ["Sample.tla"],
          });
        },
      },
      {
        pattern: /^When the formal spec audit runs with an unmodeled single-flight cache module$/,
        run: ({ world }) => {
          world.auditViolations = auditFormalSpecs({
            cfgFiles: ["Sample.cfg", "SampleBroken.cfg"],
            checks: [
              { config: "Sample.cfg", expectedExitCode: 0, expectedStatus: "ok", spec: "Sample.tla" },
              {
                config: "SampleBroken.cfg",
                expectedExitCode: 12,
                expectedName: "Safety",
                expectedStatus: "invariant",
                spec: "Sample.tla",
              },
            ],
            conformanceSources: ['verifyConformance("Sample", trace)'],
            singleFlightSourcePaths: ["web/src/server/services/unmodeled-cache.ts"],
            specFiles: ["Sample.tla"],
            specSources: ["\\* Production code: web/src/server/services/other.ts"],
          });
        },
      },
      {
        pattern: /^Then the formal spec audit reports (\d+) violations$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.auditViolations?.length, Number(args[0]));
        },
      },
      {
        pattern: /^Then the formal spec audit reports a violation matching (.+)$/,
        run: ({ args, assert, world }) => {
          const matcher = new RegExp(args[0]);
          const found = Boolean(
            world.auditViolations?.some((item) => matcher.test(item.message))
          );
          assert.equal(
            found,
            true,
            `Expected formal audit violation matching ${args[0]}, got ${JSON.stringify(world.auditViolations)}`
          );
        },
      },
    ],
  }
);

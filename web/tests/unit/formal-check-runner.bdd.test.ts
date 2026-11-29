import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import {
  evaluateFormalCheck,
  FORMAL_CHECKS,
  parseEverystateJson,
  type FormalCheckDefinition,
  type FormalCheckViolation,
} from "../../tools/formal-check-core.mjs";

interface World {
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
    ],
  }
);

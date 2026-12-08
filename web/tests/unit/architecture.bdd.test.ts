import { test } from "vitest";
import { defineFeature } from "@tests/helpers/bdd-runner";
import {
  auditArchitecture,
  type ArchitectureAuditResult,
  type SourceFileEntry,
} from "../../tools/architecture-core.mjs";

interface World {
  files: SourceFileEntry[];
  maxComplexity?: number;
  result?: ArchitectureAuditResult;
}

defineFeature<World>(
  test,
  `
Feature: Architecture boundary and complexity enforcement

  Scenario: Clean client, server, and shared layers pass the architecture audit
    Given a clean layered source snapshot
    When the architecture audit runs
    Then the architecture audit reports 0 violations

  Scenario: Cross-layer imports between client, server, and shared fail the audit
    Given a clean layered source snapshot
    And a client module imports from the server layer
    And a server module imports from the client layer
    And a shared domain module imports from the client layer
    When the architecture audit runs
    Then the architecture audit reports code "layer-boundary" for "web/src/client/bad.ts"
    And the architecture audit reports code "layer-boundary" for "web/src/server/bad.ts"
    And the architecture audit reports code "layer-boundary" for "web/src/shared/domain/bad.ts"

  Scenario: Client secret references and Node/Hono imports in client or shared fail the audit
    Given a clean layered source snapshot
    And a client module reads process env and imports node fs
    And a shared domain module imports hono
    When the architecture audit runs
    Then the architecture audit reports code "client-secret-leak" for "web/src/client/secret.ts"
    And the architecture audit reports code "client-server-runtime" for "web/src/client/secret.ts"
    And the architecture audit reports code "shared-runtime-agnostic" for "web/src/shared/domain/http.ts"

  Scenario: Functions exceeding the cyclomatic complexity ceiling fail the audit
    Given a clean layered source snapshot
    And a source function exceeds cyclomatic complexity 4
    When the architecture audit runs with max complexity 4
    Then the architecture audit reports code "cyclomatic-complexity" for "web/src/shared/domain/complex.ts"

  Scenario: Lower client modules importing from app layer fail the audit
    Given a clean layered source snapshot
    And a client service imports from the client app layer
    When the architecture audit runs
    Then the architecture audit reports code "client-layer-direction" for "web/src/client/services/upward.ts"

  Scenario: Circular imports between modules fail the audit
    Given a clean layered source snapshot
    And two shared modules import each other in a cycle
    When the architecture audit runs
    Then the architecture audit reports code "circular-dependency" for "web/src/shared/domain/cycle-a.ts"
  `,
  {
    createWorld: () => ({ files: [] }),
    stepDefinitions: [
      {
        pattern: /^Given a clean layered source snapshot$/,
        run: ({ world }) => {
          world.files = [
            {
              content: 'import type { Mode } from "@shared/domain/mode";\nexport function label(m: Mode) { return m; }\n',
              path: "web/src/client/ok.ts",
            },
            {
              content: 'import { parseMode } from "../shared/domain/mode.js";\nexport function run(v: string) { return parseMode(v); }\n',
              path: "web/src/server/ok.ts",
            },
            {
              content: 'export type Mode = "BUS";\nexport function parseMode(v: string) { return v === "bus" ? "BUS" : null; }\n',
              path: "web/src/shared/domain/mode.ts",
            },
          ];
        },
      },
      {
        pattern: /^Given a client module imports from the server layer$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import { app } from "@server/app";\nexport const leaked = app;\n',
            path: "web/src/client/bad.ts",
          });
        },
      },
      {
        pattern: /^Given a server module imports from the client layer$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import { label } from "../client/ok";\nexport const leaked = label;\n',
            path: "web/src/server/bad.ts",
          });
        },
      },
      {
        pattern: /^Given a shared domain module imports from the client layer$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import { label } from "@client/ok";\nexport const leaked = label;\n',
            path: "web/src/shared/domain/bad.ts",
          });
        },
      },
      {
        pattern: /^Given a client module reads process env and imports node fs$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import fs from "node:fs";\nexport const key = process.env["DIGITRANSIT_API_KEY"] || String(fs);\n',
            path: "web/src/client/secret.ts",
          });
        },
      },
      {
        pattern: /^Given a shared domain module imports hono$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import { Hono } from "hono";\nexport const app = new Hono();\n',
            path: "web/src/shared/domain/http.ts",
          });
        },
      },
      {
        pattern: /^Given a source function exceeds cyclomatic complexity (\d+)$/,
        run: ({ world }) => {
          world.files.push({
            content: `
export function branchy(a: boolean, b: boolean, c: boolean, d: boolean): number {
  if (a && b) return 1;
  if (c || d) return 2;
  return a ? 3 : 4;
}
`,
            path: "web/src/shared/domain/complex.ts",
          });
        },
      },
      {
        pattern: /^Given a client service imports from the client app layer$/,
        run: ({ world }) => {
          world.files.push({
            content: 'import type { AppStore } from "@client/app/app-store";\nexport type S = AppStore;\n',
            path: "web/src/client/services/upward.ts",
          });
        },
      },
      {
        pattern: /^Given two shared modules import each other in a cycle$/,
        run: ({ world }) => {
          world.files.push(
            {
              content: 'import { b } from "./cycle-b.js";\nexport const a = () => b();\n',
              path: "web/src/shared/domain/cycle-a.ts",
            },
            {
              content: 'import { a } from "./cycle-a.js";\nexport const b = () => a();\n',
              path: "web/src/shared/domain/cycle-b.ts",
            }
          );
        },
      },
      {
        pattern: /^When the architecture audit runs$/,
        run: ({ world }) => {
          world.result = auditArchitecture({ files: world.files });
        },
      },
      {
        pattern: /^When the architecture audit runs with max complexity (\d+)$/,
        run: ({ args, world }) => {
          world.result = auditArchitecture({
            files: world.files,
            maxComplexity: Number(args[0]),
          });
        },
      },
      {
        pattern: /^Then the architecture audit reports (\d+) violations$/,
        run: ({ args, assert, world }) => {
          assert.equal(world.result?.violations.length, Number(args[0]));
        },
      },
      {
        pattern: /^Then the architecture audit reports code "([^"]+)" for "([^"]+)"$/,
        run: ({ args, assert, world }) => {
          const [code, file] = args;
          const found = Boolean(
            world.result?.violations.some(
              (violation) => violation.code === code && violation.file === file
            )
          );
          assert.equal(
            found,
            true,
            `Expected ${code} for ${file}, got ${JSON.stringify(world.result?.violations)}`
          );
        },
      },
    ],
  }
);

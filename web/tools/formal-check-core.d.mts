export interface FormalCheckDefinition {
  config: string;
  expectedExitCode: number;
  expectedName?: string;
  expectedStatus: string;
  spec: string;
}

export interface FormalCheckOutcome {
  exitCode: number;
  parsed: {
    distinct?: number;
    generated?: number;
    name?: string;
    status?: string;
  } | null;
}

export interface FormalCheckViolation {
  config: string;
  message: string;
  spec: string;
}

export const FORMAL_CHECKS: readonly FormalCheckDefinition[];
export function parseEverystateJson(stdout: string): FormalCheckOutcome["parsed"];
export function evaluateFormalCheck(
  check: FormalCheckDefinition,
  actual: FormalCheckOutcome
): FormalCheckViolation | null;

export interface FormalSpecAuditInput {
  cfgFiles: readonly string[];
  checks?: readonly FormalCheckDefinition[];
  conformanceSources: readonly string[];
  singleFlightSourcePaths?: readonly string[];
  specFiles: readonly string[];
  specSources?: readonly string[];
}

export function auditFormalSpecs(input: FormalSpecAuditInput): FormalCheckViolation[];


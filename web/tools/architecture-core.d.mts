export interface SourceFileEntry {
  content: string;
  path: string;
}

export interface ArchitectureSnapshot {
  files: SourceFileEntry[];
  maxComplexity?: number;
}

export interface ArchitectureViolation {
  code: string;
  file: string;
  message: string;
}

export interface ArchitectureAuditResult {
  violations: ArchitectureViolation[];
}

export const DEFAULT_MAX_CYCLOMATIC_COMPLEXITY: number;
export function auditArchitecture(snapshot: ArchitectureSnapshot): ArchitectureAuditResult;

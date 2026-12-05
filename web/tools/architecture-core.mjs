import path from "node:path";
import { parse } from "@babel/parser";

export const DEFAULT_MAX_CYCLOMATIC_COMPLEXITY = 15;

const SECRET_NAMES = new Set([
  "DIGITRANSIT_API_KEY",
  "SPEECH_TRANSCRIBE_API_KEY",
  "OPENAI_API_KEY",
]);

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassMethod",
  "ObjectMethod",
]);

const BRANCH_TYPES = new Set([
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "CatchClause",
  "ConditionalExpression",
]);

const LOGICAL_BRANCH_OPS = new Set(["&&", "||", "??"]);

function classifyLayer(repoPath) {
  if (repoPath.startsWith("web/src/client/")) return "client";
  if (repoPath.startsWith("web/src/server/") || repoPath.startsWith("web/api/")) return "server";
  if (repoPath.startsWith("web/src/shared/")) return "shared";
  return null;
}

function resolveImportTargetLayer(filePath, specifier) {
  if (specifier.startsWith("@client/")) return "client";
  if (specifier.startsWith("@server/")) return "server";
  if (specifier.startsWith("@shared/")) return "shared";
  if (!specifier.startsWith(".")) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(filePath), specifier));
  return classifyLayer(resolved);
}

function isServerRuntimeSpecifier(specifier) {
  return specifier.startsWith("node:") || specifier === "hono" || specifier.startsWith("hono/");
}

function walkAst(node, visitor, parent = null) {
  if (!node || typeof node !== "object") return;
  if (visitor(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end") continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item.type === "string") {
          walkAst(item, visitor, node);
        }
      }
    } else if (child && typeof child.type === "string") {
      walkAst(child, visitor, node);
    }
  }
}

function isProcessEnvMember(node) {
  return (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.object?.type === "Identifier" &&
    node.object.name === "process" &&
    node.property?.type === "Identifier" &&
    node.property.name === "env"
  );
}

function computeCyclomaticComplexity(fnNode) {
  let complexity = 1;
  walkAst(fnNode.body, (node) => {
    if (FUNCTION_TYPES.has(node.type)) return false;
    if (BRANCH_TYPES.has(node.type)) {
      complexity += 1;
    } else if (node.type === "SwitchCase" && node.test !== null) {
      complexity += 1;
    } else if (node.type === "LogicalExpression" && LOGICAL_BRANCH_OPS.has(node.operator)) {
      complexity += 1;
    }
    return undefined;
  });
  return complexity;
}

function resolveFunctionName(node, parent) {
  if (node.id?.name) return node.id.name;
  if (node.key?.name) return node.key.name;
  if (parent?.type === "VariableDeclarator" && parent.id?.name) return parent.id.name;
  if (parent?.type === "ObjectProperty" && parent.key?.name) return parent.key.name;
  return `<anonymous@${node.loc?.start.line ?? "?"}>`;
}

function checkImportRule(filePath, layer, specifier, violations) {
  const targetLayer = resolveImportTargetLayer(filePath, specifier);
  if (layer === "client" && targetLayer === "server") {
    violations.push({
      code: "layer-boundary",
      file: filePath,
      message: `client must not import from server (${specifier})`,
    });
  } else if (layer === "server" && targetLayer === "client") {
    violations.push({
      code: "layer-boundary",
      file: filePath,
      message: `server must not import from client (${specifier})`,
    });
  } else if (layer === "shared" && (targetLayer === "client" || targetLayer === "server")) {
    violations.push({
      code: "layer-boundary",
      file: filePath,
      message: `shared must not import from ${targetLayer} (${specifier})`,
    });
  }

  if (layer === "client" && isServerRuntimeSpecifier(specifier)) {
    violations.push({
      code: "client-server-runtime",
      file: filePath,
      message: `client must not import server/Node module (${specifier})`,
    });
  }

  const isSharedRuntimeAgnostic =
    layer === "shared" && !filePath.startsWith("web/src/shared/config/");
  if (isSharedRuntimeAgnostic && isServerRuntimeSpecifier(specifier)) {
    violations.push({
      code: "shared-runtime-agnostic",
      file: filePath,
      message: `shared module must stay runtime-agnostic (${specifier})`,
    });
  }
}

function collectModuleSpecifiers(ast) {
  const specifiers = [];
  walkAst(ast, (node) => {
    if (
      (node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      node.source?.type === "StringLiteral"
    ) {
      specifiers.push(node.source.value);
    } else if (
      node.type === "CallExpression" &&
      node.callee?.type === "Import" &&
      node.arguments?.[0]?.type === "StringLiteral"
    ) {
      specifiers.push(node.arguments[0].value);
    }
  });
  return specifiers;
}

function checkRuntimeLeaks(filePath, layer, ast, violations) {
  const isSharedRuntimeAgnostic =
    layer === "shared" && !filePath.startsWith("web/src/shared/config/");
  if (layer !== "client" && !isSharedRuntimeAgnostic) return;

  let sawProcessEnv = false;
  const seenSecrets = new Set();

  walkAst(ast, (node) => {
    if (!sawProcessEnv && isProcessEnvMember(node)) {
      sawProcessEnv = true;
      violations.push({
        code: layer === "client" ? "client-secret-leak" : "shared-runtime-agnostic",
        file: filePath,
        message:
          layer === "client"
            ? "client must not access process.env"
            : "shared module must not access process.env",
      });
    }
    if (layer === "client" && node.type === "StringLiteral" && SECRET_NAMES.has(node.value)) {
      if (!seenSecrets.has(node.value)) {
        seenSecrets.add(node.value);
        violations.push({
          code: "client-secret-leak",
          file: filePath,
          message: `client must not reference server secret "${node.value}"`,
        });
      }
    }
  });
}

function checkComplexity(filePath, ast, maxComplexity, violations) {
  if (!filePath.startsWith("web/src/")) return;
  walkAst(ast, (node, parent) => {
    if (!FUNCTION_TYPES.has(node.type)) return;
    const complexity = computeCyclomaticComplexity(node);
    if (complexity > maxComplexity) {
      violations.push({
        code: "cyclomatic-complexity",
        file: filePath,
        message: `function "${resolveFunctionName(node, parent)}" has cyclomatic complexity ${complexity} (max ${maxComplexity})`,
      });
    }
  });
}

export function auditArchitecture(snapshot) {
  const maxComplexity = snapshot.maxComplexity ?? DEFAULT_MAX_CYCLOMATIC_COMPLEXITY;
  const violations = [];

  for (const file of snapshot.files) {
    const layer = classifyLayer(file.path);
    if (!layer) continue;

    const ast = parse(file.content, {
      plugins: ["typescript"],
      sourceType: "module",
    });

    for (const specifier of collectModuleSpecifiers(ast)) {
      checkImportRule(file.path, layer, specifier, violations);
    }
    checkRuntimeLeaks(file.path, layer, ast, violations);
    checkComplexity(file.path, ast, maxComplexity, violations);
  }

  return { violations };
}

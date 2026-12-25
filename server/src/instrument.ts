import path from "node:path";
import * as babel from "@babel/core";
import traverse from "@babel/traverse";
import type { NodePath, Visitor } from "@babel/traverse";
import * as t from "@babel/types";
import presetTypescript from "@babel/preset-typescript";
import presetReact from "@babel/preset-react";
import transformExportNamespaceFrom from "@babel/plugin-transform-export-namespace-from";
import transformModulesCommonjs from "@babel/plugin-transform-modules-commonjs";

const CONSOLE_CALL_METHODS = new Set([
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "dir",
  "table",
  "trace",
]);

export interface TransformOptions {
  showValues?: boolean;
}

export interface TransformResult {
  code: string;
}

interface FileKind {
  ext: string;
  isTs: boolean;
  isTsx: boolean;
  isJsx: boolean;
  isScript: boolean;
}

type ProbeNode = t.Node & { __easylogProbe?: boolean };

function errorField<T>(error: unknown, key: string): T | undefined {
  if (!error || typeof error !== "object" || !(key in error)) return undefined;
  return (error as Record<string, unknown>)[key] as T;
}

function rawErrorMessage(error: unknown): string {
  const message = errorField<string>(error, "message");
  return message !== undefined ? String(message) : String(error);
}

export class EasyLogSyntaxError extends Error {
  line: number;
  column: number;
  codeFrame: string;
  originalMessage: string;

  constructor(error: unknown, filename?: string) {
    const rawMessage = rawErrorMessage(error);
    const lines = rawMessage.split("\n");
    let firstLine = lines[0] || "Unexpected token";
    const codeFrame = lines.slice(1).join("\n").trim();

    if (filename) {
      const prefix = `${filename}: `;
      if (firstLine.startsWith(prefix)) firstLine = firstLine.slice(prefix.length);
    }
    // Babel appends the location to the first line: "Unexpected token (2:15)".
    firstLine = firstLine.replace(/\s*\(\d+:\d+\)\s*$/, "").trim();
    if (!/^SyntaxError\b/.test(firstLine)) firstLine = `SyntaxError: ${firstLine}`;

    super(firstLine);
    this.name = "SyntaxError";
    const loc = errorField<{ line?: number; column?: number }>(error, "loc");
    this.line = loc ? Math.max(0, (loc.line || 1) - 1) : 0;
    this.column = loc ? Math.max(0, loc.column || 0) : 0;
    this.codeFrame = codeFrame;
    this.originalMessage = rawMessage;
  }
}

export function fileKind(filename: string): FileKind {
  const ext = path.extname(filename).toLowerCase();
  const isTs = ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts";
  const isTsx = ext === ".tsx";
  const isJsx = !isTs || isTsx;
  const isScript = ext === ".cjs";
  return { ext, isTs, isTsx, isJsx, isScript };
}

export function mainSourceType(filename: string): "script" | "module" {
  return fileKind(filename).isScript ? "script" : "module";
}

function parserPlugins(filename: string): any[] {
  const { isTs, isTsx } = fileKind(filename);
  const plugins: any[] = [];
  if (isTs || isTsx) plugins.push(["typescript", { isTSX: isTsx }]);
  if (isTsx || !isTs) plugins.push("jsx");
  return plugins;
}

function parse(code: string, filename: string, sourceType: "script" | "module"): babel.ParseResult {
  try {
    const ast = babel.parseSync(code, {
      filename,
      sourceType,
      babelrc: false,
      configFile: false,
      parserOpts: {
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowUndeclaredExports: true,
        errorRecovery: false,
        plugins: parserPlugins(filename),
      },
    });
    if (!ast) throw new SyntaxError("Unexpected token");
    return ast;
  } catch (error) {
    const code = errorField<string>(error, "code");
    if (error instanceof SyntaxError || code === "BABEL_PARSE_ERROR") {
      throw new EasyLogSyntaxError(error, filename);
    }
    throw error;
  }
}

function collectBindingNames(pattern: t.Node | null | undefined, names: Set<string>): void {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      names.add(pattern.name);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          collectBindingNames(property.argument, names);
        } else if (property.type === "ObjectProperty") {
          collectBindingNames(property.value, names);
        }
      }
      break;
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element) collectBindingNames(element, names);
      }
      break;
    case "AssignmentPattern":
      collectBindingNames(pattern.left, names);
      break;
    case "RestElement":
      collectBindingNames(pattern.argument, names);
      break;
    case "TSParameterProperty":
      collectBindingNames(pattern.parameter, names);
      break;
    default:
      break;
  }
}

function isStatementContainer(path: NodePath | null | undefined): boolean {
  return Boolean(path && (path.isProgram() || path.isBlockStatement() || path.isSwitchCase()));
}

function markProbe<T extends t.Node>(node: T): T {
  (node as ProbeNode).__easylogProbe = true;
  return node;
}

function importMetaUrlExpression(): t.Expression {
  const pathToFileURL = t.memberExpression(
    t.callExpression(t.identifier("require"), [t.stringLiteral("node:url")]),
    t.identifier("pathToFileURL"),
  );
  return t.memberExpression(
    t.callExpression(pathToFileURL, [t.identifier("__filename")]),
    t.identifier("href"),
  );
}

// Local modules run as CommonJS wrappers with __filename/__dirname, so replace
// `import.meta` (often used by generated code such as Prisma clients).
const easylogImportMetaPlugin: babel.PluginObj = {
  name: "easylog-import-meta",
  visitor: {
    MetaProperty(metaPath: NodePath<t.MetaProperty>) {
      const { node } = metaPath;
      if (node.meta.name !== "import" || node.property.name !== "meta") return;
      metaPath.replaceWith(
        t.objectExpression([
          t.objectProperty(t.identifier("url"), importMetaUrlExpression()),
          t.objectProperty(t.identifier("dirname"), t.identifier("__dirname")),
          t.objectProperty(t.identifier("filename"), t.identifier("__filename")),
        ]),
      );
    },
  },
};

// Route `import(...)` through the runner so it can resolve tsconfig aliases,
// transpile local TypeScript modules, and load packages from the right project.
const easylogDynamicImportPlugin: babel.PluginObj = {
  name: "easylog-dynamic-import",
  visitor: {
    CallExpression(callPath: NodePath<t.CallExpression>) {
      if (!t.isImport(callPath.node.callee)) return;
      callPath.node.callee = t.identifier("__easylog_import");
    },
  },
};

const TIMER_CALLS = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "clearImmediate",
]);

function isIgnoredValueExpression(expr: t.Expression): boolean {
  // Calling these for their side effect returns opaque timer handles or
  // undefined; showing them inline is just noise.
  return t.isCallExpression(expr) && t.isIdentifier(expr.callee) && TIMER_CALLS.has(expr.callee.name);
}

function isConsoleCall(expr: t.Expression): string | null {
  if (!t.isCallExpression(expr) || expr.optional) return null;
  const callee = expr.callee;
  if (
    t.isMemberExpression(callee) &&
    !callee.computed &&
    t.isIdentifier(callee.object, { name: "console" }) &&
    t.isIdentifier(callee.property) &&
    CONSOLE_CALL_METHODS.has(callee.property.name)
  ) {
    return callee.property.name;
  }
  return null;
}

/**
 * First Babel pass: rewrite console calls and add value probes to the original
 * (still TypeScript/JSX) AST. Keeping this separate from the TypeScript/JSX/module
 * transforms makes the instrumentation predictable and preserves line numbers.
 */
function instrumentAst(code: string, filename: string): string {
  const sourceType = mainSourceType(filename);
  const ast = parse(code, filename, sourceType);

  const visitor: Visitor = {
    ExpressionStatement(path: NodePath<t.ExpressionStatement>) {
      const statement = path.node;
      const expr = statement.expression;
      if (!expr || (expr as ProbeNode).__easylogProbe) return;

      const start =
        (expr.loc && expr.loc.start) || (statement.loc && statement.loc.start);
      if (!start) return;
      const line = Math.max(0, start.line - 1);
      const column = Math.max(0, start.column);

      const method = isConsoleCall(expr);
      if (method && t.isCallExpression(expr)) {
        const helper = markProbe(
          t.callExpression(t.identifier("__easylog_log"), [
            t.stringLiteral(method),
            t.numericLiteral(line),
            t.numericLiteral(column),
            ...expr.arguments,
          ]),
        );
        path.replaceWith(t.expressionStatement(helper));
        path.skip();
        return;
      }

      // `super(...)` must stay a direct call in a derived constructor.
      if (t.isCallExpression(expr) && t.isSuper(expr.callee)) return;
      if (t.isCallExpression(expr) && isIgnoredValueExpression(expr)) return;

      const helper = markProbe(
        t.callExpression(t.identifier("__easylog_value"), [
          t.numericLiteral(line),
          t.numericLiteral(column),
          t.stringLiteral(""),
          expr,
        ]),
      );
      path.replaceWith(t.expressionStatement(helper));
      path.skip();
    },

    VariableDeclaration(path: NodePath<t.VariableDeclaration>) {
      const declaration = path.node;
      if (declaration.declare) return;

      const parent = path.parentPath;
      let insertAfterPath: NodePath | null = null;
      if (isStatementContainer(parent)) {
        insertAfterPath = path;
      } else if (
        parent &&
        parent.isExportNamedDeclaration() &&
        isStatementContainer(parent.parentPath)
      ) {
        insertAfterPath = parent;
      } else {
        // `for (let i = 0; ...)` heads and single-statement bodies are left alone.
        return;
      }

      const names = new Set<string>();
      for (const declarator of declaration.declarations) {
        collectBindingNames(declarator.id, names);
      }
      if (names.size === 0) return;

      const start = declaration.loc && declaration.loc.start;
      if (!start) return;
      const line = Math.max(0, start.line - 1);
      const column = Math.max(0, start.column);

      const probes: t.Statement[] = [];
      for (const name of names) {
        const call = markProbe(
          t.callExpression(t.identifier("__easylog_value"), [
            t.numericLiteral(line),
            t.numericLiteral(column),
            t.stringLiteral(name),
            t.identifier(name),
          ]),
        );
        probes.push(t.expressionStatement(call));
      }

      if (probes.length > 0 && insertAfterPath) {
        insertAfterPath.insertAfter(probes);
      }
    },
  };

  traverse(ast, visitor);

  const generated = babel.transformFromAstSync(ast, code, {
    filename,
    sourceType,
    babelrc: false,
    configFile: false,
    code: true,
    ast: false,
    cloneInputAst: false,
    comments: true,
    compact: true,
    retainLines: true,
    generatorOpts: {
      retainLines: true,
      compact: true,
      comments: true,
    },
  });

  return generated && generated.code ? generated.code : code;
}

/**
 * Second Babel pass: strip TypeScript, transform JSX and convert ES modules to
 * CommonJS so the result can run inside an async function in a Node VM.
 */
function finishTransform(code: string, filename: string): string {
  const { isTs, isTsx, isJsx } = fileKind(filename);
  const presets: any[] = [];

  if (isTs) {
    presets.push([
      presetTypescript,
      {
        isTSX: isTsx,
        allExtensions: true,
        allowDeclareFields: true,
        onlyRemoveTypeImports: false,
      },
    ]);
  }
  if (isJsx) {
    presets.push([
      presetReact,
      {
        runtime: "automatic",
        development: false,
      },
    ]);
  }

  try {
    const result = babel.transformSync(code, {
      filename,
      sourceType: mainSourceType(filename),
      babelrc: false,
      configFile: false,
      presets,
      plugins: [
        easylogImportMetaPlugin,
        easylogDynamicImportPlugin,
        transformExportNamespaceFrom,
        [
          transformModulesCommonjs,
          {
            // Use Babel/ESM interop so default imports resolve `.default` on
            // our transformed local modules instead of expecting module.exports.
            importInterop: "babel",
            allowTopLevelThis: true,
          },
        ],
      ],
      parserOpts: {
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowUndeclaredExports: true,
      },
      generatorOpts: {
        retainLines: true,
        compact: true,
        comments: true,
      },
      code: true,
      ast: false,
      comments: true,
      compact: true,
      retainLines: true,
    });
    return result && result.code ? result.code : code;
  } catch (error) {
    const errorCode = errorField<string>(error, "code");
    if (error instanceof SyntaxError || errorCode === "BABEL_PARSE_ERROR") {
      throw new EasyLogSyntaxError(error, filename);
    }
    throw error;
  }
}

/**
 * Transform the active document for execution in the runner.
 *
 * @param code source text
 * @param filename absolute path (or a virtual path for untitled buffers)
 * @param options default is console-only: value probes are added only when
 *   `showValues` is explicitly true
 */
export function transformMain(
  code: string,
  filename: string,
  options: TransformOptions = {},
): TransformResult {
  const showValues = options.showValues === true;

  let working = code;
  if (working.startsWith("#!")) {
    working = working.replace(/^#![^\n]*/, "");
  }

  if (showValues) {
    working = instrumentAst(working, filename);
  }
  working = finishTransform(working, filename);
  return { code: working };
}

/**
 * Transform a local module imported from the active document. Values are not
 * probed in dependencies, but TypeScript/JSX/ESM are still supported.
 */
export function transformModule(code: string, filename: string): TransformResult {
  let working = code;
  if (working.startsWith("#!")) {
    working = working.replace(/^#![^\n]*/, "");
  }
  return { code: finishTransform(working, filename) };
}

"use strict";

const path = require("node:path");
const babel = require("@babel/core");
const traverse = require("@babel/traverse").default;
const t = require("@babel/types");
const presetTypescript = require("@babel/preset-typescript");
const presetReact = require("@babel/preset-react");
const transformModulesCommonjs = require("@babel/plugin-transform-modules-commonjs");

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

class EasyLogSyntaxError extends Error {
  constructor(error, filename) {
    const rawMessage = error && error.message ? String(error.message) : String(error);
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
    this.line = error && error.loc ? Math.max(0, error.loc.line - 1) : 0;
    this.column = error && error.loc ? Math.max(0, error.loc.column) : 0;
    this.codeFrame = codeFrame;
    this.originalMessage = rawMessage;
  }
}

function fileKind(filename) {
  const ext = path.extname(filename).toLowerCase();
  const isTs = ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts";
  const isTsx = ext === ".tsx";
  const isJsx = !isTs || isTsx;
  const isScript = ext === ".cjs";
  return { ext, isTs, isTsx, isJsx, isScript };
}

function mainSourceType(filename) {
  return fileKind(filename).isScript ? "script" : "module";
}

function parserPlugins(filename) {
  const { isTs, isTsx } = fileKind(filename);
  const plugins = [];
  if (isTs || isTsx) plugins.push(["typescript", { isTSX: isTsx }]);
  if (isTsx || !isTs) plugins.push("jsx");
  return plugins;
}

function parse(code, filename, sourceType) {
  try {
    return babel.parseSync(code, {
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
  } catch (error) {
    if (error && (error.code === "BABEL_PARSE_ERROR" || error instanceof SyntaxError)) {
      throw new EasyLogSyntaxError(error, filename);
    }
    throw error;
  }
}

function collectBindingNames(pattern, names) {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      names.add(pattern.name);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") {
          collectBindingNames(property.argument, names);
        } else {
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

function isStatementContainer(path) {
  return path.isProgram() || path.isBlockStatement() || path.isSwitchCase();
}

function markProbe(node) {
  node.__easylogProbe = true;
  return node;
}

const TIMER_CALLS = new Set(["setTimeout", "setInterval", "setImmediate", "clearTimeout", "clearInterval", "clearImmediate"]);

function isIgnoredValueExpression(expr) {
  // Calling these for their side effect returns opaque timer handles or
  // undefined; showing them inline is just noise.
  return t.isCallExpression(expr) && t.isIdentifier(expr.callee) && TIMER_CALLS.has(expr.callee.name);
}

function isConsoleCall(expr) {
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
function instrumentAst(code, filename) {
  const sourceType = mainSourceType(filename);
  const ast = parse(code, filename, sourceType);

  const visitor = {
    ExpressionStatement(path) {
      const statement = path.node;
      const expr = statement.expression;
      if (!expr || expr.__easylogProbe) return;

      const start = expr.loc && expr.loc.start ? expr.loc.start : statement.loc && statement.loc.start;
      if (!start) return;
      const line = Math.max(0, start.line - 1);
      const column = Math.max(0, start.column);

      const method = isConsoleCall(expr);
      if (method) {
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
      if (isIgnoredValueExpression(expr)) return;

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

    VariableDeclaration(path) {
      const declaration = path.node;
      if (declaration.declare) return;

      const parent = path.parentPath;
      let insertAfterPath = null;
      if (isStatementContainer(parent)) {
        insertAfterPath = path;
      } else if (
        parent.isExportNamedDeclaration() &&
        isStatementContainer(parent.parentPath)
      ) {
        insertAfterPath = parent;
      } else {
        // `for (let i = 0; ...)` heads and single-statement bodies are left alone.
        return;
      }

      const names = new Set();
      for (const declarator of declaration.declarations) {
        collectBindingNames(declarator.id, names);
      }
      if (names.size === 0) return;

      const start = declaration.loc && declaration.loc.start;
      if (!start) return;
      const line = Math.max(0, start.line - 1);
      const column = Math.max(0, start.column);

      const probes = [];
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

      if (probes.length > 0) {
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
function finishTransform(code, filename) {
  const { isTs, isTsx, isJsx } = fileKind(filename);
  const presets = [];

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
        [
          transformModulesCommonjs,
          {
            importInterop: "node",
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
    if (error && (error.code === "BABEL_PARSE_ERROR" || error instanceof SyntaxError)) {
      throw new EasyLogSyntaxError(error, filename);
    }
    throw error;
  }
}

/**
 * Transform the active document for execution in the runner.
 *
 * @param {string} code
 * @param {string} filename absolute path (or a virtual path for untitled buffers)
 * @param {{showValues?: boolean}} [options] default is console-only: value
 *   probes are added only when `showValues` is explicitly true
 * @returns {{code: string}}
 */
function transformMain(code, filename, options = {}) {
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
function transformModule(code, filename) {
  let working = code;
  if (working.startsWith("#!")) {
    working = working.replace(/^#![^\n]*/, "");
  }
  return { code: finishTransform(working, filename) };
}

module.exports = {
  EasyLogSyntaxError,
  fileKind,
  mainSourceType,
  transformMain,
  transformModule,
};

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const util = require("node:util");
const Module = require("node:module");

const { EasyLogSyntaxError, transformMain, transformModule } = require("./instrument");
const {
  capText,
  formatConsoleArgs,
  formatDuration,
  formatValue,
  singleLine,
} = require("./format");

const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const nativeSetInterval = globalThis.setInterval;
const nativeClearInterval = globalThis.clearInterval;
const nativeSetImmediate = globalThis.setImmediate;
const nativeClearImmediate = globalThis.clearImmediate;
const nativeQueueMicrotask = globalThis.queueMicrotask;
const nativeFetch = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null;

const DEFAULT_ASYNC_TIMEOUT_MS = 5000;
const SETTLE_QUIET_MS = 40;
const FLUSH_INTERVAL_MS = 25;
const MAX_EVENTS_PER_LINE = 40;
const MAX_EVENTS_PER_RUN = 5000;
const MAX_PREVIEW_LENGTH = 240;

let activeRun = null;
const moduleTransformCache = new Map();

function send(message) {
  if (typeof process.send !== "function" || !process.connected) return;
  try {
    process.send(message);
  } catch (error) {
    // The parent may have gone away while this process was finishing a run.
  }
}

function isSamePath(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a === b) return true;
  try {
    return path.resolve(a) === path.resolve(b);
  } catch (error) {
    return false;
  }
}

function parseStackLocation(line) {
  if (typeof line !== "string") return null;
  const match = /:(\d+):(\d+)\)?\s*$/.exec(line);
  if (!match) return null;
  const prefix = line.slice(0, match.index);
  let file;
  const openParen = prefix.lastIndexOf("(");
  if (openParen !== -1) {
    file = prefix.slice(openParen + 1);
  } else {
    file = prefix.replace(/^\s*at\s+(?:async\s+)?/, "");
  }
  file = file.trim();
  if (!file) return null;
  return { file, line: Number(match[1]), column: Number(match[2]) };
}

function callsiteLocation(run) {
  const stack = new Error().stack;
  if (!stack) return { line: 0, column: 0 };
  for (const line of stack.split("\n").slice(1)) {
    const location = parseStackLocation(line);
    if (location && isSamePath(location.file, run.filename)) {
      return {
        line: Math.max(0, location.line - 1),
        column: Math.max(0, location.column - 1),
      };
    }
  }
  return { line: 0, column: 0 };
}

function locateError(run, stack) {
  if (!stack) return null;
  const lines = String(stack).split("\n");
  for (let index = 1; index < lines.length; index += 1) {
    const location = parseStackLocation(lines[index]);
    if (location && isSamePath(location.file, run.filename)) {
      let column = Math.max(0, location.column - 1);
      // The wrapper prefix only affects the first line.
      if (location.line === 1) {
        column = Math.max(0, column - "(async()=>{".length);
      }
      return {
        line: Math.max(0, location.line - 1),
        column,
      };
    }
  }
  return null;
}

function cleanStack(run, stack) {
  const lines = String(stack || "").split("\n");
  const header = lines[0] || "Error";
  const frames = [];
  for (let index = 1; index < lines.length; index += 1) {
    const raw = lines[index];
    const location = parseStackLocation(raw);
    if (!location) continue;
    if (isSamePath(location.file, run.filename) || run.localFiles.has(location.file)) {
      frames.push(raw.trim());
    }
  }
  return frames.length > 0 ? [header, ...frames].join("\n") : header;
}

function normalizeError(error) {
  // Errors thrown inside the VM come from another realm, so `instanceof Error`
  // is not reliable here. Duck-type instead.
  const isErrorLike =
    error !== null &&
    typeof error === "object" &&
    typeof error.message === "string" &&
    typeof error.name === "string";
  if (isErrorLike) {
    const name = error.name || "Error";
    const message = error.message || "";
    const title = message ? `${name}: ${message}` : name;
    const stack = typeof error.stack === "string" && error.stack ? error.stack : title;
    return { title, stack };
  }
  let inspected;
  try {
    inspected = typeof error === "string" ? JSON.stringify(error) : util.inspect(error, { depth: 3 });
  } catch (inspectedError) {
    inspected = String(error);
  }
  return { title: `Uncaught ${inspected}`, stack: `Uncaught ${inspected}` };
}

function capPreview(text) {
  const oneLine = singleLine(text, MAX_PREVIEW_LENGTH);
  return oneLine.length > 0 ? oneLine : "(empty)";
}

function queueEvent(run, event) {
  if (!run || run.cancelled || run.finished) return;

  const line = Number.isFinite(event.line) ? Math.max(0, Math.trunc(event.line)) : 0;
  const column = Number.isFinite(event.column) ? Math.max(0, Math.trunc(event.column)) : 0;

  if (event.kind !== "info") {
    if (run.totalEvents >= MAX_EVENTS_PER_RUN) {
      if (!run.totalOverflowNotice) {
        run.totalOverflowNotice = true;
        queueEvent(run, {
          kind: "info",
          line: 0,
          column: 0,
          preview: "EasyLog: too much output — remaining output was suppressed",
          text: `EasyLog stopped recording output after ${MAX_EVENTS_PER_RUN} entries to keep the editor responsive. Remaining output was suppressed.`,
        });
      }
      return;
    }

    const lineCount = run.lineCounts.get(line) || 0;
    if (lineCount >= MAX_EVENTS_PER_LINE) {
      if (!run.lineOverflow.has(line)) {
        run.lineOverflow.add(line);
        run.totalEvents += 1;
        run.pendingEvents.push({
          kind: "info",
          line,
          column,
          preview: "… more output on this line was suppressed",
          text: `Only the first ${MAX_EVENTS_PER_LINE} outputs on a line are shown. Remaining output on this line was suppressed.`,
        });
        scheduleFlush(run);
      }
      return;
    }
    run.lineCounts.set(line, lineCount + 1);
    run.totalEvents += 1;
  }

  const normalized = {
    ...event,
    line,
    column,
    preview: capPreview(event.preview || ""),
    text: capText(event.text || "", 6000),
  };
  run.pendingEvents.push(normalized);
  scheduleFlush(run);
}

function scheduleFlush(run) {
  if (run.flushTimer || run.cancelled || run.finished) return;
  run.flushTimer = nativeSetTimeout(() => {
    run.flushTimer = null;
    flushEvents(run);
  }, FLUSH_INTERVAL_MS);
}

function flushEvents(run) {
  if (run.flushTimer) {
    nativeClearTimeout(run.flushTimer);
    run.flushTimer = null;
  }
  if (run.pendingEvents.length === 0) return;
  const events = run.pendingEvents;
  run.pendingEvents = [];
  send({ type: "events", id: run.id, events });
}

function reportSyntaxError(run, error) {
  const title = `SyntaxError: ${error.message}`;
  const text = error.codeFrame ? `${title}\n\n${error.codeFrame}` : title;
  queueEvent(run, {
    kind: "error",
    line: error.line,
    column: error.column,
    endLine: error.line,
    endColumn: error.column + 1,
    preview: title,
    text,
  });
}

function reportError(run, error) {
  if (!run || run.cancelled || run.finished) return;
  const normalized = normalizeError(error);
  const location = locateError(run, normalized.stack);
  const line = location ? location.line : 0;
  const column = location ? location.column : 0;
  queueEvent(run, {
    kind: "error",
    line,
    column,
    endLine: line,
    endColumn: column + 1,
    preview: normalized.title,
    text: cleanStack(run, normalized.stack),
  });
}

function prefixForMethod(method, kind) {
  if (kind !== "log") return "";
  if (method === "warn") return "[warn] ";
  if (method === "error") return "[error] ";
  if (method === "assert") return "[assert] ";
  if (method === "trace") return "[trace] ";
  return "";
}

function emitLog(run, method, line, column, args, options = {}) {
  if (!run || run.cancelled || run.finished) return;
  // Output emitted while evaluating an imported module (e.g. its top-level
  // console.log calls) is not attributed to lines in the active document.
  if (run.moduleDepth > 0) return;

  let raw;
  try {
    if (options.formattedText !== undefined) {
      raw = options.formattedText;
    } else if (method === "dir") {
      raw = args.length > 0 ? formatValue(args[0]) : "undefined";
    } else {
      raw = formatConsoleArgs(args);
    }
  } catch (error) {
    raw = `[Could not format output: ${error && error.message ? error.message : String(error)}]`;
  }

  let display = raw === "" ? "(empty log)" : raw;
  if (method === "trace") {
    const stack = cleanStack(run, new Error().stack || `Trace: ${display}`);
    const header = stack.split("\n")[0];
    display = raw ? `${raw}\n${stack.slice(header.length).trimStart()}` : stack;
  }

  const prefix = prefixForMethod(method, "log");
  queueEvent(run, {
    kind: "log",
    line,
    column,
    method,
    preview: prefix + display,
    text: display,
  });
}

function emitValue(run, line, column, name, value) {
  if (!run || run.cancelled || run.finished) return;
  if (run.moduleDepth > 0) return;
  if (!name && value === undefined) return;

  const formatted = formatValue(value);
  const preview = name ? `${name} = ${formatted}` : formatted;
  queueEvent(run, {
    kind: "value",
    line,
    column,
    name,
    preview,
    text: formatted,
  });
}

function createConsole(run) {
  const consoleObject = {};
  const timeLabels = new Map();
  const counts = new Map();

  for (const method of ["log", "info", "warn", "error", "debug"]) {
    consoleObject[method] = (...args) => {
      const location = callsiteLocation(run);
      emitLog(run, method, location.line, location.column, args);
    };
  }

  consoleObject.dir = (value) => {
    const location = callsiteLocation(run);
    emitLog(run, "dir", location.line, location.column, [value]);
  };

  consoleObject.table = (...args) => {
    const location = callsiteLocation(run);
    emitLog(run, "table", location.line, location.column, args);
  };

  consoleObject.trace = (...args) => {
    const location = callsiteLocation(run);
    emitLog(run, "trace", location.line, location.column, args);
  };

  consoleObject.assert = (condition, ...args) => {
    if (condition) return;
    const location = callsiteLocation(run);
    const message = args.length > 0 ? formatConsoleArgs(args) : "Assertion failed";
    emitLog(run, "assert", location.line, location.column, args, {
      formattedText: args.length > 0 ? message : "Assertion failed",
    });
  };

  consoleObject.time = (label = "default") => {
    timeLabels.set(String(label), process.hrtime.bigint());
  };

  consoleObject.timeLog = (label = "default", ...args) => {
    const key = String(label);
    const start = timeLabels.get(key);
    const location = callsiteLocation(run);
    if (start === undefined) {
      emitLog(run, "timeLog", location.line, location.column, [], {
        formattedText: `Timer '${key}' does not exist`,
      });
      return;
    }
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    const suffix = args.length > 0 ? ` ${formatConsoleArgs(args)}` : "";
    emitLog(run, "timeLog", location.line, location.column, [], {
      formattedText: `${key}: ${elapsed.toFixed(3)}ms${suffix}`,
    });
  };

  consoleObject.timeEnd = (label = "default") => {
    const key = String(label);
    const start = timeLabels.get(key);
    const location = callsiteLocation(run);
    if (start === undefined) {
      emitLog(run, "timeEnd", location.line, location.column, [], {
        formattedText: `Timer '${key}' does not exist`,
      });
      return;
    }
    timeLabels.delete(key);
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    emitLog(run, "timeEnd", location.line, location.column, [], {
      formattedText: `${key}: ${elapsed.toFixed(3)}ms`,
    });
  };

  consoleObject.count = (label = "default") => {
    const key = String(label);
    const next = (counts.get(key) || 0) + 1;
    counts.set(key, next);
    const location = callsiteLocation(run);
    emitLog(run, "count", location.line, location.column, [], {
      formattedText: `${key}: ${next}`,
    });
  };

  consoleObject.countReset = (label = "default") => {
    counts.delete(String(label));
  };

  // Less common console methods are accepted as no-ops so scratchpads that
  // reference them do not crash.
  for (const method of ["group", "groupCollapsed", "groupEnd", "clear", "profile", "profileEnd", "timeStamp"]) {
    if (!(method in consoleObject)) consoleObject[method] = () => {};
  }

  return consoleObject;
}

function createProcessProxy(run) {
  const makeStream = (streamName) =>
    new Proxy(process[streamName], {
      get(target, property) {
        if (property === "write") {
          return (chunk, encoding, callback) => {
            let actualEncoding = encoding;
            let actualCallback = callback;
            if (typeof actualEncoding === "function") {
              actualCallback = actualEncoding;
              actualEncoding = undefined;
            }
            const text = Buffer.isBuffer(chunk)
              ? chunk.toString(typeof actualEncoding === "string" ? actualEncoding : "utf8")
              : String(chunk);
            const location = callsiteLocation(run);
            emitLog(run, streamName, location.line, location.column, [], {
              formattedText: text,
            });
            if (typeof actualCallback === "function") {
              nativeQueueMicrotask(() => actualCallback());
            }
            return true;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  const stdout = makeStream("stdout");
  const stderr = makeStream("stderr");

  return new Proxy(process, {
    get(target, property) {
      if (property === "cwd") return () => process.cwd();
      if (property === "argv") return [process.execPath, run.filename];
      if (property === "stdout") return stdout;
      if (property === "stderr") return stderr;
      if (property === "exit" || property === "reallyExit" || property === "abort") {
        return () => {
          throw new Error(`process.${String(property)}() is disabled in EasyLog.`);
        };
      }
      if (property === "chdir") {
        return () => {
          throw new Error("process.chdir() is disabled in EasyLog.");
        };
      }
      if (property === "mainModule") return run.mainModule;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      target[property] = value;
      return true;
    },
  });
}

function removeTimer(run, handle, clearNative = true) {
  const entry = run.timers.get(handle);
  if (!entry) return false;
  run.timers.delete(handle);
  if (clearNative) {
    if (entry.kind === "interval") nativeClearInterval(handle);
    else if (entry.kind === "immediate") nativeClearImmediate(handle);
    else nativeClearTimeout(handle);
  }
  run.pending = Math.max(0, run.pending - 1);
  return true;
}

function makeTimer(run, kind) {
  return function easylogTimer(callback, delay, ...args) {
    if (typeof callback !== "function") {
      throw new TypeError(`The "callback" argument must be of type function. Received ${typeof callback}`);
    }
    if (run.cancelled || run.finished) {
      // Return an inert handle shaped like a Node timer.
      return kind === "immediate" ? nativeSetImmediate(() => {}) : nativeSetTimeout(() => {}, 0);
    }

    const numericDelay = Number(delay);
    const wait =
      kind === "immediate"
        ? undefined
        : Number.isFinite(numericDelay)
          ? Math.min(2147483647, Math.max(0, Math.trunc(numericDelay)))
          : 0;

    const entry = { kind, interval: kind === "interval" ? wait : undefined };
    let handle;
    const invoke = () => {
      if (run.cancelled || run.finished) return;

      if (kind !== "interval" && run.timers.get(handle) === entry) {
        run.timers.delete(handle);
        run.pending = Math.max(0, run.pending - 1);
      }

      try {
        const result = callback(...args);
        if (result && typeof result.then === "function") {
          Promise.resolve(result).catch((error) => reportError(run, error));
        }
      } catch (error) {
        reportError(run, error);
      }

      if (kind !== "interval") maybeSettle(run);
    };

    if (kind === "interval") {
      handle = nativeSetInterval(invoke, wait);
    } else if (kind === "immediate") {
      handle = nativeSetImmediate(invoke);
    } else {
      handle = nativeSetTimeout(invoke, wait);
    }

    if (run.cancelled || run.finished) {
      if (kind === "interval") nativeClearInterval(handle);
      else if (kind === "immediate") nativeClearImmediate(handle);
      else nativeClearTimeout(handle);
      return handle;
    }

    run.timers.set(handle, entry);
    run.pending += 1;
    return handle;
  };
}

function clearTimer(run, handle, kind) {
  if (handle === undefined || handle === null) return;
  const entry = run.timers.get(handle);
  if (entry) {
    removeTimer(run, handle, true);
    maybeSettle(run);
    return;
  }
  if (kind === "immediate") nativeClearImmediate(handle);
  else nativeClearTimeout(handle);
}

function makeFetch(run) {
  return function easylogFetch(input, init) {
    if (!nativeFetch) {
      return Promise.reject(new Error("fetch() is not available in this Node runtime"));
    }
    if (run.cancelled || run.finished) {
      return Promise.reject(new Error("EasyLog run is no longer active"));
    }

    const controller = new AbortController();
    const item = { controller, cleanup: null };
    run.fetches.add(item);
    run.pending += 1;

    const finalInit = { ...(init || {}), signal: controller.signal };
    const userSignal = init && init.signal;
    if (userSignal) {
      if (userSignal.aborted) {
        controller.abort(userSignal.reason);
      } else {
        const onAbort = () => controller.abort(userSignal.reason);
        userSignal.addEventListener("abort", onAbort, { once: true });
        item.cleanup = () => userSignal.removeEventListener("abort", onAbort);
      }
    }

    const finish = () => {
      if (!run.fetches.delete(item)) return;
      if (item.cleanup) item.cleanup();
      run.pending = Math.max(0, run.pending - 1);
      maybeSettle(run);
    };

    let promise;
    try {
      promise = nativeFetch(input, finalInit);
    } catch (error) {
      finish();
      return Promise.reject(error);
    }
    promise.then(finish, finish);
    return promise;
  };
}

function executeLocalModule(run, resolvedPath) {
  const extension = path.extname(resolvedPath).toLowerCase();
  if (extension === ".json") {
    const raw = fs.readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  }
  if (extension === ".node") {
    return createRequireFor(resolvedPath)(resolvedPath);
  }

  const source = fs.readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, "");
  const stats = fs.statSync(resolvedPath);
  let cached = moduleTransformCache.get(resolvedPath);
  let transformed;
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    transformed = cached.code;
  } else {
    transformed = transformModule(source, resolvedPath).code;
    moduleTransformCache.set(resolvedPath, {
      mtimeMs: stats.mtimeMs,
      size: stats.size,
      code: transformed,
    });
  }

  const moduleObject = {
    id: resolvedPath,
    filename: resolvedPath,
    exports: {},
    loaded: false,
    paths: Module._nodeModulePaths(path.dirname(resolvedPath)),
  };
  run.moduleCache.set(resolvedPath, moduleObject);
  run.localFiles.add(resolvedPath);

  try {
    const wrapper = `(function (exports, require, module, __filename, __dirname) {${transformed}\n})`;
    const compiled = vm.runInContext(wrapper, run.context, { filename: resolvedPath });
    const moduleRequire = makeRequire(run, resolvedPath);
    run.moduleDepth += 1;
    try {
      compiled.call(
        moduleObject.exports,
        moduleObject.exports,
        moduleRequire,
        moduleObject,
        resolvedPath,
        path.dirname(resolvedPath),
      );
    } finally {
      run.moduleDepth = Math.max(0, run.moduleDepth - 1);
    }
    moduleObject.loaded = true;
    return moduleObject.exports;
  } catch (error) {
    run.moduleCache.delete(resolvedPath);
    throw error;
  }
}

function createRequireFor(filename) {
  try {
    return Module.createRequire(filename);
  } catch (error) {
    return Module.createRequire(path.join(process.cwd(), "__easylog_entry__.js"));
  }
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch (error) {
    return false;
  }
}

function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch (error) {
    return false;
  }
}

const LOCAL_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function resolveLocalFile(request, fromFile) {
  const base = path.resolve(path.dirname(fromFile), request);
  const candidates = [];

  const add = (candidate) => {
    if (!candidates.includes(candidate)) candidates.push(candidate);
  };

  add(base);
  // TypeScript's NodeNext resolution uses `./foo.js` for a real `foo.ts`.
  if (/\.(?:js|mjs|cjs)$/i.test(base)) {
    const stem = base.replace(/\.(?:js|mjs|cjs)$/i, "");
    add(`${stem}.ts`);
    add(`${stem}.tsx`);
    add(`${stem}.mts`);
    add(`${stem}.cts`);
  }
  for (const extension of LOCAL_EXTENSIONS) add(`${base}${extension}`);

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }

  if (isDirectory(base)) {
    try {
      const packageJsonPath = path.join(base, "package.json");
      if (isFile(packageJsonPath)) {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
        for (const field of ["module", "main"]) {
          if (typeof packageJson[field] === "string" && packageJson[field].length > 0) {
            const entry = path.resolve(base, packageJson[field]);
            const entryCandidates = [entry];
            for (const extension of LOCAL_EXTENSIONS) entryCandidates.push(`${entry}${extension}`);
            for (const suffix of LOCAL_EXTENSIONS) entryCandidates.push(path.join(entry, `index${suffix}`));
            for (const candidate of entryCandidates) {
              if (isFile(candidate)) return candidate;
            }
          }
        }
      }
    } catch (error) {
      // Fall through to index resolution.
    }
    for (const extension of LOCAL_EXTENSIONS) {
      const indexFile = path.join(base, `index${extension}`);
      if (isFile(indexFile)) return indexFile;
    }
  }

  return null;
}

function makeRequire(run, fromFile) {
  const hostRequire = createRequireFor(fromFile);

  const easylogRequire = (request) => {
    if (typeof request !== "string") {
      throw new TypeError("The \"id\" argument must be of type string.");
    }
    if (Module.isBuiltin(request) || request.startsWith("node:")) {
      return hostRequire(request);
    }

    const isPathRequest = request.startsWith(".") || path.isAbsolute(request);
    if (!isPathRequest) {
      return hostRequire(request);
    }

    const resolved = resolveLocalFile(request, fromFile);
    if (!resolved) {
      const error = new Error(`Cannot find module '${request}' imported from ${fromFile}`);
      error.code = "MODULE_NOT_FOUND";
      throw error;
    }

    const cached = run.moduleCache.get(resolved);
    if (cached) return cached.exports;

    if (resolved.endsWith(".json") || resolved.endsWith(".node")) {
      const moduleObject = {
        id: resolved,
        filename: resolved,
        exports: executeLocalModule(run, resolved),
        loaded: true,
      };
      run.moduleCache.set(resolved, moduleObject);
      return moduleObject.exports;
    }

    return executeLocalModule(run, resolved);
  };

  easylogRequire.resolve = (request, options) => {
    if (typeof request === "string" && (request.startsWith(".") || path.isAbsolute(request))) {
      const resolved = resolveLocalFile(request, fromFile);
      if (resolved) return resolved;
    }
    return hostRequire.resolve(request, options);
  };
  easylogRequire.cache = run.moduleCache;
  easylogRequire.main = run.mainModule;
  easylogRequire.extensions = hostRequire.extensions;
  return easylogRequire;
}

function createSandbox(run) {
  const sandbox = {};
  const mainModule = {
    id: ".",
    filename: run.filename,
    exports: {},
    loaded: false,
    paths: [],
  };
  run.mainModule = mainModule;

  sandbox.__easylog_log = (method, line, column, ...args) => {
    emitLog(run, String(method), Number(line), Number(column), args);
  };
  sandbox.__easylog_value = (line, column, name, value) => {
    emitValue(run, Number(line), Number(column), String(name || ""), value);
  };

  sandbox.console = createConsole(run);
  sandbox.process = createProcessProxy(run);
  sandbox.require = makeRequire(run, run.filename);
  sandbox.module = mainModule;
  sandbox.exports = mainModule.exports;
  sandbox.__filename = run.filename;
  sandbox.__dirname = path.dirname(run.filename);

  sandbox.Buffer = Buffer;
  sandbox.URL = URL;
  sandbox.URLSearchParams = URLSearchParams;
  sandbox.TextEncoder = TextEncoder;
  sandbox.TextDecoder = TextDecoder;
  sandbox.AbortController = AbortController;
  sandbox.AbortSignal = AbortSignal;
  sandbox.structuredClone = structuredClone;
  sandbox.atob = atob;
  sandbox.btoa = btoa;
  sandbox.performance = performance;
  if (globalThis.crypto) sandbox.crypto = globalThis.crypto;
  if (typeof globalThis.WebSocket === "function") sandbox.WebSocket = globalThis.WebSocket;
  if (typeof globalThis.Headers === "function") {
    sandbox.Headers = globalThis.Headers;
    sandbox.Request = globalThis.Request;
    sandbox.Response = globalThis.Response;
    sandbox.FormData = globalThis.FormData;
    sandbox.Blob = globalThis.Blob;
  }

  const setTimeoutWrapper = makeTimer(run, "timeout");
  const setIntervalWrapper = makeTimer(run, "interval");
  const setImmediateWrapper = makeTimer(run, "immediate");
  sandbox.setTimeout = setTimeoutWrapper;
  sandbox.setInterval = setIntervalWrapper;
  sandbox.setImmediate = setImmediateWrapper;
  sandbox.clearTimeout = (handle) => clearTimer(run, handle, "timeout");
  sandbox.clearInterval = (handle) => clearTimer(run, handle, "interval");
  sandbox.clearImmediate = (handle) => clearTimer(run, handle, "immediate");
  sandbox.queueMicrotask = (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("The \"callback\" argument must be of type function.");
    }
    nativeQueueMicrotask(() => {
      if (run.cancelled || run.finished) return;
      try {
        callback();
      } catch (error) {
        reportError(run, error);
      }
    });
  };
  sandbox.fetch = makeFetch(run);

  sandbox.global = sandbox;
  sandbox.self = sandbox;
  return vm.createContext(sandbox, { name: `easylog:${path.basename(run.filename)}` });
}

function clearRunResources(run) {
  for (const handle of Array.from(run.timers.keys())) {
    removeTimer(run, handle, true);
  }
  run.timers.clear();

  for (const item of Array.from(run.fetches)) {
    try {
      item.controller.abort(new Error("EasyLog run finished"));
    } catch (error) {
      // Ignore abort errors.
    }
    if (item.cleanup) item.cleanup();
  }
  run.fetches.clear();
  run.pending = 0;
}

function clearRunInternalTimers(run) {
  if (run.settleTimer) {
    nativeClearTimeout(run.settleTimer);
    run.settleTimer = null;
  }
  if (run.asyncDeadline) {
    nativeClearTimeout(run.asyncDeadline);
    run.asyncDeadline = null;
  }
  if (run.topLevelDeadline) {
    nativeClearTimeout(run.topLevelDeadline);
    run.topLevelDeadline = null;
  }
  if (run.flushTimer) {
    nativeClearTimeout(run.flushTimer);
    run.flushTimer = null;
  }
}

function startTopLevelDeadline(run) {
  if (run.topLevelDeadline || run.cancelled || run.finished) return;
  const timeout = Number.isFinite(run.asyncTimeoutMs)
    ? Math.max(50, run.asyncTimeoutMs)
    : DEFAULT_ASYNC_TIMEOUT_MS;
  run.topLevelDeadline = nativeSetTimeout(() => {
    run.topLevelDeadline = null;
    if (run.cancelled || run.finished || run.topLevelDone) return;
    const duration = formatDuration(timeout);
    queueEvent(run, {
      kind: "error",
      line: 0,
      column: 0,
      endLine: 0,
      endColumn: 1,
      preview: `Execution timed out after ${duration} — top-level code did not finish`,
      text:
        `EasyLog stopped this run after ${duration} because top-level code (including any top-level await) did not finish. ` +
        `Pending timers and requests were cancelled. Raise the limit with the "timeoutMs" setting if your code needs longer.`,
    });
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
  }, timeout);
}

function cancelActiveRun() {
  const run = activeRun;
  if (!run) return;
  activeRun = null;
  run.cancelled = true;
  run.finished = true;
  clearRunInternalTimers(run);
  clearRunResources(run);
  run.pendingEvents = [];
}

function startAsyncDeadline(run) {
  if (run.asyncDeadline || run.cancelled || run.finished) return;
  const timeout = Number.isFinite(run.asyncTimeoutMs)
    ? Math.max(50, run.asyncTimeoutMs)
    : DEFAULT_ASYNC_TIMEOUT_MS;
  run.asyncDeadline = nativeSetTimeout(() => {
    run.asyncDeadline = null;
    if (run.cancelled || run.finished || activeRun !== run) return;
    const duration = formatDuration(timeout);
    queueEvent(run, {
      kind: "info",
      line: 0,
      column: 0,
      preview: `EasyLog stopped waiting after ${duration} — background tasks were still running`,
      text: `EasyLog stopped waiting after ${duration}. Background timers and requests started by this file were cancelled.`,
    });
    finishRun(run);
  }, timeout);
}

function scheduleSettle(run) {
  if (run.settleTimer || run.cancelled || run.finished) return;
  run.settleTimer = nativeSetTimeout(() => {
    run.settleTimer = null;
    if (run.cancelled || run.finished || !run.topLevelDone) return;
    if (run.pending > 0) {
      startAsyncDeadline(run);
      return;
    }
    finishRun(run);
  }, SETTLE_QUIET_MS);
}

function maybeSettle(run) {
  if (!run || run.cancelled || run.finished || !run.topLevelDone) return;
  if (run.pending > 0) {
    if (!run.asyncDeadline) startAsyncDeadline(run);
    return;
  }
  if (run.asyncDeadline) {
    nativeClearTimeout(run.asyncDeadline);
    run.asyncDeadline = null;
  }
  scheduleSettle(run);
}

function finishRun(run) {
  if (!run || run.finished) return;
  run.finished = true;
  clearRunInternalTimers(run);
  clearRunResources(run);
  flushEvents(run);
  send({ type: "settled", id: run.id });
  if (activeRun === run) activeRun = null;
}

function finishTopLevel(run) {
  if (run.cancelled || run.finished || run.topLevelDone) return;
  run.topLevelDone = true;
  if (run.topLevelDeadline) {
    nativeClearTimeout(run.topLevelDeadline);
    run.topLevelDeadline = null;
  }
  flushEvents(run);
  send({ type: "topLevelSettled", id: run.id });
  maybeSettle(run);
}

function runMain(run, source) {
  let compiled;
  try {
    compiled = transformMain(source, run.filename, { showValues: run.showValues });
  } catch (error) {
    if (error instanceof EasyLogSyntaxError) reportSyntaxError(run, error);
    else reportError(run, error);
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
    return;
  }

  run.context = createSandbox(run);
  const wrapper = `(async()=>{${compiled.code}\n})()`;

  let result;
  try {
    result = vm.runInContext(wrapper, run.context, {
      filename: run.filename,
      displayErrors: true,
    });
  } catch (error) {
    reportError(run, error);
    finishTopLevel(run);
    return;
  }

  Promise.resolve(result).then(
    () => finishTopLevel(run),
    (error) => {
      reportError(run, error);
      finishTopLevel(run);
    },
  );
}

function startRun(message) {
  cancelActiveRun();

  const run = {
    id: message.id,
    filename: typeof message.filename === "string" && message.filename.length > 0
      ? message.filename
      : path.join(process.cwd(), "__easylog_scratch__.js"),
    showValues: message.showValues === true,
    asyncTimeoutMs: Number.isFinite(Number(message.asyncTimeoutMs))
      ? Math.max(50, Number(message.asyncTimeoutMs))
      : DEFAULT_ASYNC_TIMEOUT_MS,
    cancelled: false,
    finished: false,
    topLevelDone: false,
    events: [],
    pendingEvents: [],
    timers: new Map(),
    fetches: new Set(),
    pending: 0,
    lineCounts: new Map(),
    lineOverflow: new Set(),
    totalEvents: 0,
    totalOverflowNotice: false,
    moduleCache: new Map(),
    localFiles: new Set(),
    moduleDepth: 0,
    settleTimer: null,
    asyncDeadline: null,
    topLevelDeadline: null,
    flushTimer: null,
    context: null,
    mainModule: null,
  };
  activeRun = run;
  startTopLevelDeadline(run);

  const source = typeof message.code === "string" ? message.code : "";
  try {
    runMain(run, source);
  } catch (error) {
    reportError(run, error);
    run.topLevelDone = true;
    flushEvents(run);
    send({ type: "topLevelSettled", id: run.id });
    finishRun(run);
  }
}

process.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "run") {
    startRun(message);
  } else if (message.type === "cancel") {
    if (activeRun && (message.id === undefined || activeRun.id === message.id)) {
      cancelActiveRun();
    }
  } else if (message.type === "shutdown") {
    cancelActiveRun();
    process.exit(0);
  }
});

process.on("disconnect", () => {
  cancelActiveRun();
  process.exit(0);
});

process.on("unhandledRejection", (reason) => {
  if (activeRun) reportError(activeRun, reason);
});

process.on("uncaughtException", (error) => {
  if (activeRun) {
    reportError(activeRun, error);
    if (!activeRun.finished) {
      if (!activeRun.topLevelDone) finishTopLevel(activeRun);
      else maybeSettle(activeRun);
    }
    return;
  }
  try {
    process.stderr.write(`[easylog-runner] uncaught exception: ${error && error.stack ? error.stack : String(error)}\n`);
  } catch (writeError) {
    // Nothing else we can do here.
  }
});

// Tell the parent that modules are loaded and the IPC channel is ready.
send({ type: "ready" });

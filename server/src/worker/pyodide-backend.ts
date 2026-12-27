/**
 * Pyodide runtime for Python: runs the embedded Python runner inside a warm
 * Pyodide instance. Top-level await works through Pyodide's asyncio loop, and
 * `timeoutMs` is enforced inside Python by `_wasm_run_coroutine_main`.
 *
 * Host directories (the document folder and the workspace cwd) are mounted
 * read-write into Pyodide's virtual filesystem with NODEFS so local module
 * imports and relative file reads behave like they do on a native interpreter.
 */

import fs from "node:fs";
import path from "node:path";

import { PYTHON_RUNNER_SCRIPT } from "../python-runner-script";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

interface MountedRoot {
  host: string;
  virtual: string;
}

interface PyodideState {
  py: any;
  initialized: boolean;
  mounted: MountedRoot[];
}

let state: PyodideState | null = null;
let loading: Promise<PyodideState> | null = null;
// Pyodide's `__easylog_send` callback is installed once, so it routes through
// whichever run is currently active instead of capturing the first run's ctx.
let activeContext: WorkerContext | null = null;

function emitLine(ctx: WorkerContext, line: unknown): void {
  try {
    const message = JSON.parse(String(line));
    if (message && typeof message === "object" && !Array.isArray(message)) ctx.emit(message);
  } catch {
    // Ignore malformed runner output.
  }
}

/** Map a host path to the POSIX path used inside Pyodide's virtual filesystem. */
function toPyodidePath(hostPath: string): string {
  const resolved = path.resolve(hostPath);
  if (process.platform !== "win32") return resolved.replace(/\\/g, "/");
  if (resolved.startsWith("\\\\")) {
    return "/easylog-host/unc/" + resolved.slice(2).replace(/\\/g, "/");
  }
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(resolved);
  if (drive) {
    return `/easylog-host/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, "/")}`;
  }
  return "/easylog-host" + resolved.replace(/\\/g, "/");
}

function isCoveredByMount(hostRoot: string, mounted: MountedRoot[]): boolean {
  for (const entry of mounted) {
    const relative = path.relative(entry.host, hostRoot);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      return true;
    }
  }
  return false;
}

/** Mount a host directory into Pyodide if it is not already visible. */
function mountHostDirectory(py: any, hostRoot: string, mounted: MountedRoot[]): void {
  const resolved = path.resolve(hostRoot);
  if (isCoveredByMount(resolved, mounted)) return;
  try {
    if (!fs.statSync(resolved).isDirectory()) return;
  } catch {
    return;
  }
  const virtualRoot = toPyodidePath(resolved);
  py.FS.mkdirTree(virtualRoot);
  py.FS.mount(py.FS.filesystems.NODEFS, { root: resolved }, virtualRoot);
  mounted.push({ host: resolved, virtual: virtualRoot });
}

/** Mount the cwd and the document folder, ancestors first, without overlap. */
function mountRunRoots(py: any, filename: string, mounted: MountedRoot[]): string {
  const cwdRoot = path.resolve(process.cwd());
  const documentFile = path.resolve(filename);
  const documentRoot = path.dirname(documentFile);
  const roots = [cwdRoot, documentRoot].sort((a, b) => a.length - b.length);
  for (const root of roots) mountHostDirectory(py, root, mounted);
  return toPyodidePath(documentFile);
}

async function createPyodide(ctx: WorkerContext): Promise<PyodideState> {
  const target = await ensureWorkerRuntime("pyodide", ctx);
  const packageDir = path.join(target, "node_modules", "pyodide");
  const module = await importFromFile(path.join(packageDir, "pyodide.mjs"));
  const py = await module.loadPyodide({ indexURL: packageDir + path.sep });
  return { py, initialized: false, mounted: [] };
}

async function loadPyodide(ctx: WorkerContext): Promise<PyodideState> {
  if (state) return state;
  if (!loading) {
    loading = createPyodide(ctx).then(
      (loaded) => {
        state = loaded;
        return loaded;
      },
      (error) => {
        loading = null;
        throw error;
      },
    );
  }
  return loading;
}

export async function runPyodide(message: WorkerRunMessage, ctx: WorkerContext): Promise<void> {
  const loaded = await loadPyodide(ctx);
  const { py, mounted } = loaded;
  activeContext = ctx;
  try {
    const rawFilename =
      typeof message.filename === "string" && message.filename
        ? message.filename
        : path.join(process.cwd(), "__easylog_scratch__.py");
    const pythonFilename = mountRunRoots(py, rawFilename, mounted);
    if (!loaded.initialized) {
      const cwdRoot = path.resolve(process.cwd());
      mountHostDirectory(py, cwdRoot, mounted);
      py.FS.chdir(toPyodidePath(cwdRoot));
      py.globals.set("__name__", "easylog_python_runner");
      py.globals.set("__easylog_send", (line: string) => {
        if (activeContext) emitLine(activeContext, line);
      });
      py.runPython(PYTHON_RUNNER_SCRIPT);
      py.runPython("_wasm_install(__easylog_send)");
      loaded.initialized = true;
    }
    py.globals.set(
      "__easylog_message",
      JSON.stringify({ ...message, filename: pythonFilename, type: "run" }),
    );
    ctx.status("running");
    await py.runPythonAsync("await _wasm_handle(__easylog_message)");
  } finally {
    activeContext = null;
  }
}

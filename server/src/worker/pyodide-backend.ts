/**
 * Pyodide fallback for Python: runs the embedded Python runner inside a warm
 * Pyodide instance. Top-level await works through Pyodide's asyncio loop, and
 * `timeoutMs` is enforced inside Python by `_wasm_run_coroutine_main`.
 */

import path from "node:path";

import { PYTHON_RUNNER_SCRIPT } from "../python-runner-script";
import { ensureWorkerRuntime, importFromFile } from "./context";
import type { WorkerContext, WorkerRunMessage } from "./context";

interface PyodideState {
  py: any;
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

async function createPyodide(ctx: WorkerContext): Promise<PyodideState> {
  const target = await ensureWorkerRuntime("pyodide", ctx);
  const packageDir = path.join(target, "node_modules", "pyodide");
  const module = await importFromFile(path.join(packageDir, "pyodide.mjs"));
  const py = await module.loadPyodide({ indexURL: packageDir + path.sep });
  py.globals.set("__name__", "easylog_python_runner");
  py.globals.set("__easylog_send", (line: string) => {
    if (activeContext) emitLine(activeContext, line);
  });
  py.runPython(PYTHON_RUNNER_SCRIPT);
  py.runPython("_wasm_install(__easylog_send)");
  return { py };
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
  const { py } = await loadPyodide(ctx);
  activeContext = ctx;
  try {
    py.globals.set("__easylog_message", JSON.stringify({ ...message, type: "run" }));
    ctx.status("running");
    await py.runPythonAsync("await _wasm_handle(__easylog_message)");
  } finally {
    activeContext = null;
  }
}

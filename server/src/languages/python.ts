import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import {
  PythonProcessTransport,
  StartFailureTransport,
  WorkerTransport,
  resolvePythonInterpreter,
} from "../runner-transport";
import { PYTHON_RUNNER_SCRIPT } from "../python-runner-script";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Normalize separators so ignore rules work for Windows paths too. */
function normalizedPath(filename: string): string {
  return filename.replace(/\\/g, "/").toLowerCase();
}

/**
 * Pick the Python runtime: the system `python3` when available, otherwise the
 * Pyodide fallback in the worker process. An explicit EASYLOG_PYTHON override
 * that is broken must fail loudly instead of silently using another runtime.
 */
function createPythonTransport(): RunnerTransport {
  const resolution = resolvePythonInterpreter();
  if (resolution.ok) return new PythonProcessTransport(PYTHON_RUNNER_SCRIPT);
  if (resolution.configured) return new StartFailureTransport(resolution.error);
  return new WorkerTransport("pyodide");
}

/** Python runtime family backed by python3, or Pyodide when Python is missing. */
export class PythonLanguageAdapter implements LanguageAdapter {
  readonly id = "python";
  readonly displayName = "Python";
  readonly languageIds = ["python"] as const;
  readonly extensions = [".py", ".pyw"] as const;

  skipReason(doc: LanguageDocumentInfo): string | null {
    const lower = normalizedPath(doc.filename);
    if (lower.endsWith(".pyi")) return "stub files are not evaluated";
    if (lower.includes("/__pycache__/")) return "files inside __pycache__ are not evaluated";
    if (lower.includes("/site-packages/") || lower.includes("/dist-packages/")) {
      return "files inside installed packages are not evaluated";
    }
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createPythonTransport);
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    return {
      id: request.id,
      code: request.code,
      filename: request.filename,
      showValues: request.showValues,
      asyncTimeoutMs: request.timeoutMs,
    };
  }
}

export function createPythonLanguageAdapter(): LanguageAdapter {
  return new PythonLanguageAdapter();
}

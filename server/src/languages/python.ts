import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import { PythonProcessTransport } from "../runner-transport";
import { PYTHON_RUNNER_SCRIPT } from "../python-runner-script";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Normalize separators so ignore rules work for Windows paths too. */
function normalizedPath(filename: string): string {
  return filename.replace(/\\/g, "/").toLowerCase();
}

/** Python runtime family backed by a persistent python3 process. */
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
    return new RunnerClient(host, doc, () => new PythonProcessTransport(PYTHON_RUNNER_SCRIPT));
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

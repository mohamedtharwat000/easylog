import fs from "node:fs";
import path from "node:path";

import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import { NodeForkTransport } from "../runner-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

// In the bundled extension `easylog-runner.cjs` sits next to the server
// bundle; when running from source it is `runner.ts`.
export const RUNNER_PATH = fs.existsSync(path.join(__dirname, "easylog-runner.cjs"))
  ? path.join(__dirname, "easylog-runner.cjs")
  : path.join(__dirname, "runner.ts");

/** JavaScript / TypeScript runtime family backed by the Node VM runner. */
export class JavaScriptLanguageAdapter implements LanguageAdapter {
  readonly id = "javascript";
  readonly displayName = "JavaScript / TypeScript";
  readonly languageIds = ["javascript", "javascriptreact", "typescript", "typescriptreact"] as const;
  readonly extensions = [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"] as const;

  skipReason(doc: LanguageDocumentInfo): string | null {
    const lower = doc.filename.toLowerCase();
    if (/\.d\.[cm]?ts$/.test(lower)) return "declaration files are not evaluated";
    if (
      lower.includes("/node_modules/") ||
      lower.includes("\\node_modules\\") ||
      lower.endsWith("/node_modules")
    ) {
      return "files inside node_modules are not evaluated";
    }
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, () => new NodeForkTransport(RUNNER_PATH));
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

export function createJavaScriptLanguageAdapter(): LanguageAdapter {
  return new JavaScriptLanguageAdapter();
}

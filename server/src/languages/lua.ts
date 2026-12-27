import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import { instrumentLua } from "../lua-instrument";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Lua runs in the pinned wasmoon package inside the runtime worker. */
function createLuaTransport(): RunnerTransport {
  return new WorkerTransport("wasmoon");
}

/** Lua runtime family backed by the pinned wasmoon package. */
export class LuaLanguageAdapter implements LanguageAdapter {
  readonly id = "lua";
  readonly displayName = "Lua";
  readonly languageIds = ["lua"] as const;
  readonly extensions = [".lua"] as const;

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    return new RunnerClient(host, doc, createLuaTransport);
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    return {
      id: request.id,
      code: instrumentLua(request.code, request.showValues),
      filename: request.filename,
      showValues: request.showValues,
      timeoutMs: request.timeoutMs,
      asyncTimeoutMs: request.timeoutMs,
    };
  }
}

export function createLuaLanguageAdapter(): LanguageAdapter {
  return new LuaLanguageAdapter();
}

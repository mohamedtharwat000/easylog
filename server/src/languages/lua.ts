import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { StartFailureTransport, WorkerTransport } from "../runner-transport";
import { instrumentLua } from "../lua-instrument";
import { LuaNativeTransport, resolveLuaInterpreter } from "../lua-transport";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/**
 * Pick the Lua runtime: the system `lua` interpreter when available, otherwise
 * the wasmoon fallback in the worker process. An explicit EASYLOG_LUA
 * override that is broken fails loudly instead of silently using the fallback.
 */
function createLuaTransport(): RunnerTransport {
  const resolution = resolveLuaInterpreter();
  if (resolution.ok) return new LuaNativeTransport(resolution.command);
  if (resolution.configured) return new StartFailureTransport(resolution.error);
  return new WorkerTransport("wasmoon");
}

/** Lua runtime family backed by a system `lua` interpreter, or wasmoon when missing. */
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

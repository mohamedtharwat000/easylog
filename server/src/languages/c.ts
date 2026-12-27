import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { StartFailureTransport, WorkerTransport } from "../runner-transport";
import { instrumentC } from "../c-instrument";
import { CProcessTransport, resolveCCompiler } from "../c-transport";
import type { CLanguage } from "../c-runtime-script";
import type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

interface CLanguageInfo {
  id: string;
  displayName: string;
  languageIds: readonly string[];
  extensions: readonly string[];
}

const C_INFO: CLanguageInfo = {
  id: "c",
  displayName: "C",
  languageIds: ["c"],
  extensions: [".c", ".h"],
};

const CPP_INFO: CLanguageInfo = {
  id: "cpp",
  displayName: "C++",
  languageIds: ["cpp"],
  extensions: [".cpp", ".cc", ".cxx", ".c++", ".hpp", ".hh", ".hxx", ".h++", ".ipp", ".tpp"],
};

/**
 * Pick the C/C++ runtime: the local compiler `resolveCCompiler` found when
 * available, otherwise the Clang WASM fallback in the worker process. An
 * explicit broken EASYLOG_CC / EASYLOG_CXX override fails loudly.
 */
function createCTransport(language: CLanguage): RunnerTransport {
  const resolution = resolveCCompiler(language);
  if (resolution.ok) return new CProcessTransport(language, resolution.command);
  if (resolution.configured) return new StartFailureTransport(resolution.error);
  return new WorkerTransport("clang");
}

/** Runtime family for C or C++: system compiler first, Clang WASM fallback. */
export class CLanguageAdapter implements LanguageAdapter {
  readonly language: CLanguage;
  readonly id: string;
  readonly displayName: string;
  readonly languageIds: readonly string[];
  readonly extensions: readonly string[];

  constructor(language: CLanguage) {
    this.language = language;
    const info = language === "cpp" ? CPP_INFO : C_INFO;
    this.id = info.id;
    this.displayName = info.displayName;
    this.languageIds = info.languageIds;
    this.extensions = info.extensions;
  }

  skipReason(_doc: LanguageDocumentInfo): string | null {
    return null;
  }

  createRunner(host: RunnerHost, doc: RunnerDocument): RunnerClient {
    const language = this.language;
    return new RunnerClient(host, doc, () => createCTransport(language));
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    return {
      id: request.id,
      code: instrumentC(request.code, this.language, request.showValues),
      filename: request.filename,
      showValues: request.showValues,
      timeoutMs: request.timeoutMs,
      asyncTimeoutMs: request.timeoutMs,
    };
  }
}

export function createCLanguageAdapter(): LanguageAdapter {
  return new CLanguageAdapter("c");
}

export function createCppLanguageAdapter(): LanguageAdapter {
  return new CLanguageAdapter("cpp");
}

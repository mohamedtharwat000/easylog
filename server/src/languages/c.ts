import { RunnerClient } from "../runner-client";
import type { RunnerDocument, RunnerHost } from "../runner-client";
import type { RunnerTransport } from "../runner-transport";
import { WorkerTransport } from "../runner-transport";
import { instrumentC } from "../c-instrument";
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

/** C/C++ compiles and runs in the pinned Clang WASM package inside the worker. */
function createCTransport(): RunnerTransport {
  return new WorkerTransport("clang");
}

/** C/C++ runtime family backed by the pinned Clang WASM package. */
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
    return new RunnerClient(host, doc, createCTransport);
  }

  createRunMessage(request: LanguageRunRequest): Record<string, unknown> {
    return {
      id: request.id,
      language: this.language,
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

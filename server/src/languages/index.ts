import { CLanguageAdapter } from "./c";
import { JavaScriptLanguageAdapter } from "./javascript";
import { LuaLanguageAdapter } from "./lua";
import { PythonLanguageAdapter } from "./python";
import { LanguageRegistry } from "./registry";

export { CLanguageAdapter } from "./c";
export { JavaScriptLanguageAdapter } from "./javascript";
export { LuaLanguageAdapter } from "./lua";
export { PythonLanguageAdapter } from "./python";
export { LanguageRegistry } from "./registry";
export type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Composition root for the server's built-in language adapters. */
export function createDefaultLanguageRegistry(): LanguageRegistry {
  return new LanguageRegistry([
    new JavaScriptLanguageAdapter(),
    new PythonLanguageAdapter(),
    new LuaLanguageAdapter(),
    new CLanguageAdapter("c"),
    new CLanguageAdapter("cpp"),
  ]);
}

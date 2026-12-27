import { CLanguageAdapter } from "./c";
import { GoLanguageAdapter } from "./go";
import { JavaLanguageAdapter } from "./java";
import { JavaScriptLanguageAdapter } from "./javascript";
import { LuaLanguageAdapter } from "./lua";
import { PythonLanguageAdapter } from "./python";
import { LanguageRegistry } from "./registry";
import { RustLanguageAdapter } from "./rust";
import { SwiftLanguageAdapter } from "./swift";

export { CLanguageAdapter } from "./c";
export { GoLanguageAdapter } from "./go";
export { JavaLanguageAdapter } from "./java";
export { JavaScriptLanguageAdapter } from "./javascript";
export { LuaLanguageAdapter } from "./lua";
export { PythonLanguageAdapter } from "./python";
export { LanguageRegistry } from "./registry";
export { RustLanguageAdapter } from "./rust";
export { SwiftLanguageAdapter } from "./swift";
export type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Composition root for the server's built-in language adapters. */
export function createDefaultLanguageRegistry(): LanguageRegistry {
  return new LanguageRegistry([
    new JavaScriptLanguageAdapter(),
    new PythonLanguageAdapter(),
    new LuaLanguageAdapter(),
    new CLanguageAdapter("c"),
    new CLanguageAdapter("cpp"),
    new JavaLanguageAdapter(),
    new GoLanguageAdapter(),
    new SwiftLanguageAdapter(),
    new RustLanguageAdapter(),
  ]);
}

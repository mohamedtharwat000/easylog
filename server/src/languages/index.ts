import { BashLanguageAdapter } from "./bash";
import { CLanguageAdapter } from "./c";
import { GoLanguageAdapter } from "./go";
import { JavaLanguageAdapter } from "./java";
import { JavaScriptLanguageAdapter } from "./javascript";
import { KotlinLanguageAdapter } from "./kotlin";
import { LuaLanguageAdapter } from "./lua";
import { PhpLanguageAdapter } from "./php";
import { PythonLanguageAdapter } from "./python";
import { LanguageRegistry } from "./registry";
import { RustLanguageAdapter } from "./rust";
import { SwiftLanguageAdapter } from "./swift";

export { BashLanguageAdapter } from "./bash";
export { CLanguageAdapter } from "./c";
export { GoLanguageAdapter } from "./go";
export { JavaLanguageAdapter } from "./java";
export { JavaScriptLanguageAdapter } from "./javascript";
export { KotlinLanguageAdapter } from "./kotlin";
export { LuaLanguageAdapter } from "./lua";
export { PhpLanguageAdapter } from "./php";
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
    new BashLanguageAdapter(),
    new PhpLanguageAdapter(),
    new CLanguageAdapter("c"),
    new CLanguageAdapter("cpp"),
    new JavaLanguageAdapter(),
    new KotlinLanguageAdapter(),
    new GoLanguageAdapter(),
    new SwiftLanguageAdapter(),
    new RustLanguageAdapter(),
  ]);
}

import { JavaScriptLanguageAdapter } from "./javascript";
import { PythonLanguageAdapter } from "./python";
import { LanguageRegistry } from "./registry";

export { JavaScriptLanguageAdapter } from "./javascript";
export { PythonLanguageAdapter } from "./python";
export { LanguageRegistry } from "./registry";
export type { LanguageAdapter, LanguageDocumentInfo, LanguageRunRequest } from "./types";

/** Composition root for the server's built-in language adapters. */
export function createDefaultLanguageRegistry(): LanguageRegistry {
  return new LanguageRegistry([new JavaScriptLanguageAdapter(), new PythonLanguageAdapter()]);
}

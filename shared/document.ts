import path from "node:path";
import { fileURLToPath } from "node:url";

import { extensionForLanguageId } from "./languages";

export function languageExtension(languageId: unknown): string {
  return extensionForLanguageId(languageId);
}

/** Filesystem path used for real files and a stable virtual path otherwise. */
export function resolveDocumentPath(
  uri: unknown,
  languageId: unknown,
  workspaceRoot?: string,
): string {
  if (typeof uri === "string" && uri.startsWith("file:")) {
    try {
      return fileURLToPath(uri);
    } catch (error) {
      // Fall through to the virtual path below.
    }
  }
  const safeName = `untitled-${Buffer.from(String(uri || "scratch")).toString("hex").slice(-12)}`;
  return path.join(workspaceRoot || process.cwd(), `${safeName}${languageExtension(languageId)}`);
}

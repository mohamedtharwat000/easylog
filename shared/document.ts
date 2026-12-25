import path from "node:path";
import { fileURLToPath } from "node:url";

export function languageExtension(languageId: unknown): string {
  switch (String(languageId || "").toLowerCase()) {
    case "typescript":
      return ".ts";
    case "typescriptreact":
    case "tsx":
      return ".tsx";
    case "javascriptreact":
    case "jsx":
      return ".jsx";
    case "javascript":
    default:
      return ".js";
  }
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

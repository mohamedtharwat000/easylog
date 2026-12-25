"use strict";

const path = require("node:path");
const { fileURLToPath } = require("node:url");

function languageExtension(languageId) {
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
function resolveDocumentPath(uri, languageId, workspaceRoot) {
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

module.exports = { languageExtension, resolveDocumentPath };

import fs from "node:fs";
import util from "node:util";

const DEBUG_LOG_FILE = process.env.EASYLOG_DEBUG_LOG || "";

// stderr only: stdout carries the LSP wire protocol.
export function log(...args: unknown[]): void {
  try {
    process.stderr.write(`[easylog] ${util.format(...args)}\n`);
  } catch {
    // Ignore logging failures.
  }
}

// Optional file log for troubleshooting inside Zed, enabled by setting
// `EASYLOG_DEBUG_LOG` to a writable path (e.g. via `lsp.easylog.binary.env`).
export function debugLog(...args: unknown[]): void {
  if (!DEBUG_LOG_FILE) return;
  try {
    fs.appendFileSync(DEBUG_LOG_FILE, `${new Date().toISOString()} ${util.format(...args)}\n`);
  } catch {
    // Ignore logging failures.
  }
}

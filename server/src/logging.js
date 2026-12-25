"use strict";

const fs = require("node:fs");
const util = require("node:util");

const DEBUG_LOG_FILE = process.env.EASYLOG_DEBUG_LOG || "";

// stderr only: stdout carries the LSP wire protocol.
function log(...args) {
  try {
    process.stderr.write(`[easylog] ${util.format(...args)}\n`);
  } catch (error) {
    // Ignore logging failures.
  }
}

// Optional file log for troubleshooting inside Zed, enabled by setting
// `EASYLOG_DEBUG_LOG` to a writable path (e.g. via `lsp.easylog.binary.env`).
function debugLog(...args) {
  if (!DEBUG_LOG_FILE) return;
  try {
    fs.appendFileSync(DEBUG_LOG_FILE, `${new Date().toISOString()} ${util.format(...args)}\n`);
  } catch (error) {
    // Ignore logging failures.
  }
}

module.exports = { debugLog, log };

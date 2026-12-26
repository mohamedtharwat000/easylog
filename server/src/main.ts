/**
 * EasyLog language server process entry point.
 *
 * The composition root lives here: it wires the LSP transport to the server,
 * which receives the default language registry (JavaScript/TypeScript and
 * Python). Tests can import EasyLogServer directly and inject a different
 * registry without starting a process.
 */

import { EasyLogServer, LspConnection, errorStack } from "./server";
import { RUNNER_PATH } from "./languages/javascript";
import { debugLog, log } from "./logging";

const connection = new LspConnection(process.stdin, process.stdout);
const server = new EasyLogServer(connection);

function shutdown(): void {
  server.disposeAll();
}

process.on("uncaughtException", (error) => {
  log("uncaught exception:", errorStack(error));
});

process.on("unhandledRejection", (reason) => {
  log("unhandled rejection:", errorStack(reason));
});

process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});

process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});

process.stdin.on("end", () => {
  shutdown();
  // Give any final stdout writes a chance to flush.
  setTimeout(() => process.exit(0), 10);
});

process.on("exit", () => {
  shutdown();
});

log(`server starting (node ${process.version}, runner ${RUNNER_PATH})`);
debugLog(`server starting pid ${process.pid} (node ${process.version}, runner ${RUNNER_PATH})`);

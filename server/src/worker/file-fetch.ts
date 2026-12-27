/**
 * Local-file `fetch` shim for browser-oriented worker IIFEs (Java and Swift)
 * that load their toolchain assets with `fetch(new URL(..., baseUrl))`.
 * Requests for `file:` URLs or absolute filesystem paths are served from disk
 * with a `content-length` header so progress reporting works; everything else
 * falls through to Node's real `fetch`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function installLocalFetch(): void {
  const realFetch = globalThis.fetch;
  if (typeof realFetch !== "function") return;
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as { url?: string } | null)?.url;
    if (
      typeof url === "string" &&
      (url.startsWith("file:") || (path.isAbsolute(url) && !url.startsWith("//")))
    ) {
      try {
        const file = url.startsWith("file:") ? fileURLToPath(url) : url;
        const data = fs.readFileSync(file);
        return new Response(data, {
          status: 200,
          headers: { "content-length": String(data.length) },
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }
    return (realFetch as (input: unknown, init?: unknown) => Promise<Response>)(input, init);
  }) as typeof fetch;
}

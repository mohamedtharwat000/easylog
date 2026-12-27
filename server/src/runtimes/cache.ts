/**
 * Lazy, checksum-verified runtime cache shared by Zed and VS Code.
 *
 * Package runtimes are never embedded in the extension. On first use their
 * pinned npm tarballs are downloaded to `~/.easylog/runtimes/<id>/<version>/`
 * (override with EASYLOG_RUNTIME_DIR), verified against the pinned SHA-512
 * integrity, unpacked into a node_modules-shaped tree, and marked complete.
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { runtimeDefinition, type RuntimeDefinition, type RuntimeId } from "./catalog";

const CACHE_DIR_ENV = "EASYLOG_RUNTIME_DIR";
const MARKER_FILE = "runtime.json";
// Large toolchains (Swift is ~74 MB, Rust ~59 MB) need more than a couple of
// minutes on slow connections, so each download gets a generous 10 minutes.
const DOWNLOAD_TIMEOUT_MS = 600_000;
const inflight = new Map<string, Promise<string>>();

export interface EnsureRuntimeOptions {
  root?: string;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

/** Root directory that holds every package runtime version. */
function runtimeRoot(): string {
  const override = String(process.env[CACHE_DIR_ENV] || "").trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".easylog", "runtimes");
}

/** Directory holding the extracted runtime tree and its completion marker. */
export function runtimeDirectory(definition: RuntimeDefinition, root = runtimeRoot()): string {
  return path.join(root, definition.id, definition.version);
}

function markerContents(definition: RuntimeDefinition): string {
  return JSON.stringify({
    id: definition.id,
    version: definition.version,
    packages: definition.packages.map(({ name, version, integrity }) => ({
      name,
      version,
      integrity,
    })),
  });
}

function isComplete(directory: string, marker: string): boolean {
  try {
    return fs.readFileSync(path.join(directory, MARKER_FILE), "utf8") === marker;
  } catch {
    return false;
  }
}

/** "6.2 MB" */
function formatDownloadSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "unknown size";
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * Ensure a runtime is unpacked in the cache. Concurrent callers for the same
 * runtime share one download; successful caches are reused across editors,
 * processes, and runs.
 */
export function ensureRuntime(
  definition: RuntimeDefinition,
  options: EnsureRuntimeOptions = {},
): Promise<string> {
  const root = options.root ?? runtimeRoot();
  const target = runtimeDirectory(definition, root);
  const marker = markerContents(definition);
  if (isComplete(target, marker)) return Promise.resolve(target);

  const key = `${root}\0${definition.id}\0${definition.version}`;
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = installRuntime(definition, root, target, marker, options).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

export function ensureRuntimeById(id: RuntimeId, options?: EnsureRuntimeOptions): Promise<string> {
  return ensureRuntime(runtimeDefinition(id), options);
}

async function installRuntime(
  definition: RuntimeDefinition,
  root: string,
  target: string,
  marker: string,
  options: EnsureRuntimeOptions,
): Promise<string> {
  const log = options.log ?? (() => {});
  fs.mkdirSync(root, { recursive: true });
  const temp = path.join(
    root,
    `.tmp-${definition.id}-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  fs.mkdirSync(temp, { recursive: true });
  try {
    log(
      `Downloading ${definition.label} ${definition.version} runtime ` +
        `(${formatDownloadSize(definition.downloadBytes)})…`,
    );
    for (const entry of definition.packages) {
      const tarball = await downloadPackage(entry, options.fetchImpl);
      verifyIntegrity(entry.name, tarball, entry.integrity);
      const destination = path.join(temp, "node_modules", ...entry.name.split("/"));
      fs.mkdirSync(destination, { recursive: true });
      extractPackage(tarball, destination);
    }
    fs.writeFileSync(path.join(temp, MARKER_FILE), marker, "utf8");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.renameSync(temp, target);
    } catch (error) {
      // Another process may have completed the same runtime first.
      if (!isComplete(target, marker)) throw error;
      fs.rmSync(temp, { recursive: true, force: true });
      log(`${definition.label} ${definition.version} runtime is ready.`);
      return target;
    }
    log(`${definition.label} ${definition.version} runtime is ready.`);
    return target;
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to prepare the ${definition.label} ${definition.version} runtime: ${reason}`,
    );
  }
}

async function downloadPackage(
  entry: RuntimeDefinition["packages"][number],
  fetchImpl: typeof fetch | undefined,
): Promise<Buffer> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") {
    throw new Error("this Node.js runtime has no built-in fetch() to download it");
  }
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetcher(entry.tarball, { signal });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`download of ${entry.name}@${entry.version} failed: ${reason}`);
  }
  if (!response.ok) {
    throw new Error(
      `download of ${entry.name}@${entry.version} failed: HTTP ${response.status} ${response.statusText}`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

function integrityDigest(integrity: string): { algorithm: string; digest: Buffer } {
  const match = /^sha(256|384|512)-([A-Za-z0-9+/=]+)$/.exec(integrity.trim());
  if (!match) throw new Error(`unsupported integrity value: ${integrity}`);
  return { algorithm: `sha${match[1]}`, digest: Buffer.from(match[2], "base64") };
}

function verifyIntegrity(name: string, data: Buffer, integrity: string): void {
  const { algorithm, digest } = integrityDigest(integrity);
  const actual = createHash(algorithm).update(data).digest();
  if (actual.length !== digest.length || !actual.equals(digest)) {
    throw new Error(`checksum mismatch for ${name}; refusing to use the download`);
  }
}

// ---------------------------------------------------------------------------
// Minimal tar.gz extraction
// ---------------------------------------------------------------------------

interface TarEntry {
  name: string;
  data: Buffer;
}

interface PaxOverrides {
  path?: string;
  size?: number;
}

function readString(buffer: Buffer, start: number, length: number): string {
  const slice = buffer.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

function readOctal(buffer: Buffer, start: number, length: number): number {
  const raw = buffer.subarray(start, start + length);
  if (raw[0] === 0x80) {
    // GNU base-256 extension for very large values.
    let value = 0;
    for (let index = 1; index < raw.length; index += 1) value = value * 256 + raw[index];
    return value;
  }
  const text = readString(buffer, start, length).trim() || "0";
  return parseInt(text, 8) || 0;
}

function parsePax(data: Buffer, target: PaxOverrides): void {
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) {
      const key = record.slice(0, equals);
      const value = record.slice(equals + 1);
      if (key === "path") target.path = value;
      else if (key === "size") target.size = Number(value);
    }
    offset += length;
  }
}

function readTarGz(tarball: Buffer, destination: string): void {
  const tar = zlib.gunzipSync(tarball);
  const destinationRoot = path.resolve(destination);
  let offset = 0;
  let pax: PaxOverrides = {};
  let pendingName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;

    const type = String.fromCharCode(header[156] || 0x30);
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const size = pax.size ?? readOctal(header, 124, 12);
    const data = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (type === "x") {
      parsePax(data, pax);
      continue;
    }
    if (type === "g") {
      // Global PAX headers are not used by npm tarballs; ignore their fields.
      continue;
    }
    if (type === "L") {
      pendingName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }

    const fullName = (pendingName ?? pax.path ?? (prefix ? `${prefix}/${name}` : name)).replace(
      /^\.\//,
      "",
    );
    pax = {};
    pendingName = null;
    if (type !== "0" && type !== "\0") continue;

    // npm tarballs wrap everything in a leading "package/" directory.
    const segments = fullName.split("/").filter((segment) => segment && segment !== ".");
    if (segments.length < 2) continue;
    const relative = segments.slice(1);
    if (relative.some((segment) => segment === ".." || segment.includes("\\") || segment.includes("\0"))) {
      throw new Error(`unsafe path in package archive: ${fullName}`);
    }
    const filePath = path.resolve(destinationRoot, ...relative);
    if (filePath !== destinationRoot && !filePath.startsWith(destinationRoot + path.sep)) {
      throw new Error(`unsafe path in package archive: ${fullName}`);
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, data);
  }
}

function extractPackage(tarball: Buffer, destination: string): void {
  readTarGz(tarball, destination);
}

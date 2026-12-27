/**
 * Language catalog shared by the editor adapters and the language server.
 *
 * Each entry describes one runtime family (for example the Node VM family
 * covering JavaScript and TypeScript, the Python family, or C). The server
 * pairs these descriptors with concrete adapters at its composition root.
 */
export interface LanguageDescriptor {
  /** Runtime family id, used by the server registry. */
  id: string;
  /** Human-readable names for the language ids in this family. */
  displayName: string;
  /** LSP language id -> file extension for untitled documents. */
  languageIds: Readonly<Record<string, string>>;
  /** File extensions handled by this runtime family. */
  extensions: readonly string[];
  /** Human-readable language names for warnings and documentation. */
  languageNames: readonly string[];
}

const JAVASCRIPT_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "javascript",
  displayName: "JavaScript / TypeScript",
  languageIds: Object.freeze({
    javascript: ".js",
    javascriptreact: ".jsx",
    typescript: ".ts",
    typescriptreact: ".tsx",
  }),
  extensions: Object.freeze([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"]),
  languageNames: Object.freeze(["JavaScript", "TypeScript"]),
});

const PYTHON_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "python",
  displayName: "Python",
  languageIds: Object.freeze({ python: ".py" }),
  extensions: Object.freeze([".py", ".pyw"]),
  languageNames: Object.freeze(["Python"]),
});

const LUA_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "lua",
  displayName: "Lua",
  languageIds: Object.freeze({ lua: ".lua" }),
  extensions: Object.freeze([".lua"]),
  languageNames: Object.freeze(["Lua"]),
});

const BASH_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "bash",
  displayName: "Bash",
  languageIds: Object.freeze({ shellscript: ".sh" }),
  extensions: Object.freeze([".sh", ".bash"]),
  languageNames: Object.freeze(["Bash"]),
});

const PHP_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "php",
  displayName: "PHP",
  languageIds: Object.freeze({ php: ".php" }),
  extensions: Object.freeze([".php"]),
  languageNames: Object.freeze(["PHP"]),
});

const C_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "c",
  displayName: "C",
  languageIds: Object.freeze({ c: ".c" }),
  extensions: Object.freeze([".c", ".h"]),
  languageNames: Object.freeze(["C"]),
});

const CPP_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "cpp",
  displayName: "C++",
  languageIds: Object.freeze({ cpp: ".cpp" }),
  extensions: Object.freeze([".cpp", ".cc", ".cxx", ".c++", ".hpp", ".hh", ".hxx", ".h++", ".ipp", ".tpp"]),
  languageNames: Object.freeze(["C++"]),
});

const JAVA_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "java",
  displayName: "Java",
  languageIds: Object.freeze({ java: ".java" }),
  extensions: Object.freeze([".java"]),
  languageNames: Object.freeze(["Java"]),
});

const KOTLIN_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "kotlin",
  displayName: "Kotlin",
  languageIds: Object.freeze({ kotlin: ".kt" }),
  extensions: Object.freeze([".kt"]),
  languageNames: Object.freeze(["Kotlin"]),
});

const GO_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "go",
  displayName: "Go",
  languageIds: Object.freeze({ go: ".go" }),
  extensions: Object.freeze([".go"]),
  languageNames: Object.freeze(["Go"]),
});

const SWIFT_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "swift",
  displayName: "Swift",
  languageIds: Object.freeze({ swift: ".swift" }),
  extensions: Object.freeze([".swift"]),
  languageNames: Object.freeze(["Swift"]),
});

const RUST_LANGUAGE: LanguageDescriptor = Object.freeze({
  id: "rust",
  displayName: "Rust",
  languageIds: Object.freeze({ rust: ".rs" }),
  extensions: Object.freeze([".rs"]),
  languageNames: Object.freeze(["Rust"]),
});

export const LANGUAGE_CATALOG: readonly LanguageDescriptor[] = Object.freeze([
  JAVASCRIPT_LANGUAGE,
  PYTHON_LANGUAGE,
  LUA_LANGUAGE,
  BASH_LANGUAGE,
  PHP_LANGUAGE,
  C_LANGUAGE,
  CPP_LANGUAGE,
  JAVA_LANGUAGE,
  KOTLIN_LANGUAGE,
  GO_LANGUAGE,
  SWIFT_LANGUAGE,
  RUST_LANGUAGE,
]);

function matchesExtension(filename: string, extensions: readonly string[]): boolean {
  const lower = filename.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension));
}

export function getLanguageDescriptor(id: string): LanguageDescriptor {
  const descriptor = LANGUAGE_CATALOG.find((entry) => entry.id === id);
  if (!descriptor) throw new Error(`Unknown language descriptor: ${id}`);
  return descriptor;
}

export function descriptorForLanguageId(languageId: unknown): LanguageDescriptor | null {
  const id = String(languageId || "");
  for (const descriptor of LANGUAGE_CATALOG) {
    if (Object.prototype.hasOwnProperty.call(descriptor.languageIds, id)) return descriptor;
  }
  return null;
}

export function descriptorForFilename(filename: unknown): LanguageDescriptor | null {
  const value = String(filename || "");
  for (const descriptor of LANGUAGE_CATALOG) {
    if (matchesExtension(value, descriptor.extensions)) return descriptor;
  }
  return null;
}

export function extensionForLanguageId(languageId: unknown): string {
  const id = String(languageId || "");
  const descriptor = descriptorForLanguageId(id);
  if (descriptor) return descriptor.languageIds[id];
  return JAVASCRIPT_LANGUAGE.languageIds.javascript;
}

export function supportedLanguageIds(): string[] {
  const ids: string[] = [];
  for (const descriptor of LANGUAGE_CATALOG) {
    for (const languageId of Object.keys(descriptor.languageIds)) ids.push(languageId);
  }
  return ids;
}

export function isSupportedLanguageId(languageId: unknown): boolean {
  return descriptorForLanguageId(languageId) !== null;
}

export function supportedLanguageDisplayNames(): string[] {
  const names: string[] = [];
  for (const descriptor of LANGUAGE_CATALOG) {
    for (const name of descriptor.languageNames) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** "JavaScript, TypeScript, Python, Lua, Bash, PHP, C, C++, Java, Kotlin, Go, Swift, or Rust" */
export function supportedLanguageDisplayList(): string {
  const names = supportedLanguageDisplayNames();
  if (names.length <= 1) return names.join("");
  if (names.length === 2) return `${names[0]} or ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
}

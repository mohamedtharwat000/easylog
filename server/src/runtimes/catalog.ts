/**
 * Pinned package runtimes, downloaded on first use and cached outside the
 * editor extension. Each language has one JS/WASM runtime package; its
 * runtime dependencies are pinned here as well so the cache is reproducible.
 */

export type RuntimeId =
  | "pyodide"
  | "wasmoon"
  | "bash"
  | "php"
  | "clang"
  | "java"
  | "kotlin"
  | "go"
  | "swift"
  | "rust";

export interface RuntimePackage {
  name: string;
  version: string;
  tarball: string;
  /** npm integrity string (SRI, SHA-512). */
  integrity: string;
}

export interface RuntimeDefinition {
  id: RuntimeId;
  version: string;
  /** Human-readable name used in download messages and errors. */
  label: string;
  /** Approximate compressed download size in bytes. */
  downloadBytes: number;
  packages: readonly RuntimePackage[];
}

const PYODIDE: RuntimeDefinition = {
  id: "pyodide",
  version: "314.0.8",
  label: "Pyodide",
  downloadBytes: 6_524_113,
  packages: [
    {
      name: "pyodide",
      version: "314.0.8",
      tarball: "https://registry.npmjs.org/pyodide/-/pyodide-314.0.8.tgz",
      integrity: "sha512-74Wq1kXOC+CCEzAfxuRAO701nAcCMLjf8NrwvWpu8S41dVMXwXmLQ05dYB+F4e46AdnGo0oq7YHSVUpHsoarLQ==",
    },
    {
      name: "ws",
      version: "8.23.4",
      tarball: "https://registry.npmjs.org/ws/-/ws-8.23.4.tgz",
      integrity: "sha512-fCvBW950sCPQdxt9hnxMvBNfEuoVX+yoX47AfFV1lrNkH2UVa51ek9M44MbNYqJ8yL6akB3JNdzSYGjeDv3DMw==",
    },
  ],
};

const WASMOON: RuntimeDefinition = {
  id: "wasmoon",
  version: "1.16.0",
  label: "Lua WASM",
  downloadBytes: 160_431,
  packages: [
    {
      name: "wasmoon",
      version: "1.16.0",
      tarball: "https://registry.npmjs.org/wasmoon/-/wasmoon-1.16.0.tgz",
      integrity: "sha512-FlRLb15WwAOz1A9OQDbf6oOKKSiefi5VK0ZRF2wgH9xk3o5SnU11tNPaOnQuAh1Ucr66cwwvVXaeVRaFdRBt5g==",
    },
  ],
};

const BASH: RuntimeDefinition = {
  id: "bash",
  version: "0.25.0",
  label: "Bash WASM",
  downloadBytes: 8_665_009,
  packages: [
    {
      name: "@everruns/bashkit-wasm",
      version: "0.25.0",
      tarball: "https://registry.npmjs.org/@everruns/bashkit-wasm/-/bashkit-wasm-0.25.0.tgz",
      integrity: "sha512-u/V/6FXaxB8Re27f0F8OS+XEE43b57OHT+O0QK2V3yb0qWSvNlBJEmx58j4/Ie2hK7Seu8a5vdl9xNt4ht+ghA==",
    },
  ],
};

const PHP: RuntimeDefinition = {
  id: "php",
  version: "0.2.0",
  label: "PHP WASM",
  downloadBytes: 23_048_354,
  packages: [
    {
      name: "php-wasm",
      version: "0.2.0",
      tarball: "https://registry.npmjs.org/php-wasm/-/php-wasm-0.2.0.tgz",
      integrity: "sha512-wID1a+RuyIlgk414FoBKM5z9UZ0sD4gl8Lu4fqy3K7d6kdZhfiC9u1/s3xJo5Is8ebj3VLiCVyp9INyZcgLuoA==",
    },
  ],
};

const CLANG: RuntimeDefinition = {
  id: "clang",
  version: "0.3.0",
  label: "Clang WASM",
  downloadBytes: 30_044_872,
  packages: [
    {
      name: "@live-codes/clang-wasm",
      version: "0.3.0",
      tarball: "https://registry.npmjs.org/@live-codes/clang-wasm/-/clang-wasm-0.3.0.tgz",
      integrity: "sha512-huXYRvmE1hwZfykw71W9/5N0Yz0yFhOPreg5cZaWGp29IY+v4w04vXUpXPPJxUftnNF41DzPG4LgoWGFeSxV9g==",
    },
    {
      name: "@wasm-idle/llvm-core",
      version: "1.8.0",
      tarball: "https://registry.npmjs.org/@wasm-idle/llvm-core/-/llvm-core-1.8.0.tgz",
      integrity: "sha512-oACBjYAdCETZWYkWbelqTgYVyVK+F/feJq0LkGPOlVS2psGRI4t1NVo8wIgcWj+5EbZBRQl65Xl7ogP9PQp5JA==",
    },
    {
      name: "@wasm-idle/core",
      version: "1.8.0",
      tarball: "https://registry.npmjs.org/@wasm-idle/core/-/core-1.8.0.tgz",
      integrity: "sha512-h58/RD0p2raWvGLv+w4VIrU9PieWL0zjYVsnp6+sNkmpvQYf8vUwMQFmB28gLlpqJpKOWaLZwOfilFnPOXsEkQ==",
    },
    {
      name: "@bjorn3/browser_wasi_shim",
      version: "0.4.2",
      tarball: "https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz",
      integrity: "sha512-/iHkCVUG3VbcbmEHn5iIUpIrh7a7WPiwZ3sHy4HZKZzBdSadwdddYDZAII2zBvQYV0Lfi8naZngPCN7WPHI/hA==",
    },
    {
      name: "fflate",
      version: "0.8.3",
      tarball: "https://registry.npmjs.org/fflate/-/fflate-0.8.3.tgz",
      integrity: "sha512-tbZNuJrLwGUp3zshBtdy4W+ORxZuIh8a5ilyIEQDC5rY1f3U20JMry0Ll3WBzU58EZKsEuJFXhb5gwv8CsPvgA==",
    },
  ],
};

const JAVA: RuntimeDefinition = {
  id: "java",
  version: "0.1.0",
  label: "Java WASM",
  downloadBytes: 4_463_264,
  packages: [
    {
      name: "@live-codes/java-wasm",
      version: "0.1.0",
      tarball: "https://registry.npmjs.org/@live-codes/java-wasm/-/java-wasm-0.1.0.tgz",
      integrity: "sha512-9eTN3tTKz368xMgHSeT7PcaXxw8APmi3yLq2QYdAI8QDdc2dK0a8gkk9F6bMK7Cv+T/hNmJnrcp5Hi362/iPqw==",
    },
  ],
};

const KOTLIN: RuntimeDefinition = {
  id: "kotlin",
  version: "0.4.1",
  label: "Kotlin WASM",
  downloadBytes: 70_312_701,
  packages: [
    {
      name: "@live-codes/kotlin-wasm",
      version: "0.4.1",
      tarball: "https://registry.npmjs.org/@live-codes/kotlin-wasm/-/kotlin-wasm-0.4.1.tgz",
      integrity: "sha512-k8RR+9ftjj+H0AtxnOPiNp52LeFs1ppQp4zj0wabs2GbEl7skWzHS4hv2ndHT+uomxDLp3KNvZWj3RfR34d7kw==",
    },
  ],
};

const GO: RuntimeDefinition = {
  id: "go",
  version: "0.1.0",
  label: "Go WASM (Yaegi)",
  downloadBytes: 8_561_570,
  packages: [
    {
      name: "@browserrun/go",
      version: "0.1.0",
      tarball: "https://registry.npmjs.org/@browserrun/go/-/go-0.1.0.tgz",
      integrity: "sha512-+YdzItICNriSBC6ujThUoGrjvZrxBJ/guBF16frB9cycTAEhwo2bWdhAiuJ69NRAJHLff3g0zEVhzrQPBj4eaA==",
    },
    {
      name: "@bjorn3/browser_wasi_shim",
      version: "0.4.2",
      tarball: "https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz",
      integrity: "sha512-/iHkCVUG3VbcbmEHn5iIUpIrh7a7WPiwZ3sHy4HZKZzBdSadwdddYDZAII2zBvQYV0Lfi8naZngPCN7WPHI/hA==",
    },
  ],
};

const SWIFT: RuntimeDefinition = {
  id: "swift",
  version: "0.1.0",
  label: "Swift WASM",
  downloadBytes: 73_582_969,
  packages: [
    {
      name: "@live-codes/swift-wasm",
      version: "0.1.0",
      tarball: "https://registry.npmjs.org/@live-codes/swift-wasm/-/swift-wasm-0.1.0.tgz",
      integrity: "sha512-Ht7flunnTPc1TdXVt8h+XQ+oOx2EE8b1J+p3zBtZa/CZIeDvFww9WCDZo2MkVlLURvSzNSeQT0fhHrvmM/Lh1A==",
    },
  ],
};

const RUST: RuntimeDefinition = {
  id: "rust",
  version: "0.2.0",
  label: "Rust Miri",
  downloadBytes: 59_078_327,
  packages: [
    {
      name: "@live-codes/wasm-rustc",
      version: "0.2.0",
      tarball: "https://registry.npmjs.org/@live-codes/wasm-rustc/-/wasm-rustc-0.2.0.tgz",
      integrity: "sha512-mVvjU13shoPX8kb/9TaGz85uO1StrAUXZnbsxs9UJ4Zv3rYdQzuaVmPyrQSJtv0xeRUELGx0KthHp0lLbfFcRA==",
    },
    {
      name: "@bjorn3/browser_wasi_shim",
      version: "0.4.2",
      tarball: "https://registry.npmjs.org/@bjorn3/browser_wasi_shim/-/browser_wasi_shim-0.4.2.tgz",
      integrity: "sha512-/iHkCVUG3VbcbmEHn5iIUpIrh7a7WPiwZ3sHy4HZKZzBdSadwdddYDZAII2zBvQYV0Lfi8naZngPCN7WPHI/hA==",
    },
  ],
};

const RUNTIMES: Readonly<Record<RuntimeId, RuntimeDefinition>> = {
  pyodide: PYODIDE,
  wasmoon: WASMOON,
  bash: BASH,
  php: PHP,
  clang: CLANG,
  java: JAVA,
  kotlin: KOTLIN,
  go: GO,
  swift: SWIFT,
  rust: RUST,
};

export function runtimeDefinition(id: RuntimeId): RuntimeDefinition {
  return RUNTIMES[id];
}

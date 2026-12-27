import { build } from "esbuild";
import path from "node:path";

const serverRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(serverRoot, "..");

const common = {
  bundle: true,
  platform: "node" as const,
  format: "cjs" as const,
  target: "node20",
  sourcemap: false,
  legalComments: "none" as const,
  logLevel: "info" as const,
  minify: false,
};

async function main(): Promise<void> {
  await build({
    ...common,
    entryPoints: [path.join(serverRoot, "src/main.ts")],
    outfile: path.join(serverRoot, "dist/easylog-server.cjs"),
  });

  await build({
    ...common,
    entryPoints: [path.join(serverRoot, "src/runner.ts")],
    outfile: path.join(serverRoot, "dist/easylog-runner.cjs"),
  });

  await build({
    ...common,
    entryPoints: [path.join(serverRoot, "src/worker.ts")],
    outfile: path.join(serverRoot, "dist/easylog-worker.cjs"),
  });

  await build({
    ...common,
    entryPoints: [path.join(repoRoot, "vscode/extension.ts")],
    outfile: path.join(repoRoot, "dist/extension.js"),
    external: ["vscode"],
  });

  await build({
    ...common,
    entryPoints: [path.join(repoRoot, "vscode/test/runTest.ts")],
    outfile: path.join(repoRoot, "dist/test/runTest.js"),
  });

  await build({
    ...common,
    entryPoints: [path.join(repoRoot, "vscode/test/suite.ts")],
    outfile: path.join(repoRoot, "dist/test/suite.js"),
    external: ["vscode"],
  });

  console.log("Built server, runner, worker, VS Code extension, and VS Code test bundles");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

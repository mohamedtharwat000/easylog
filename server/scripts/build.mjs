import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
};

await build({
  ...common,
  entryPoints: [path.join(root, "src/server.js")],
  outfile: path.join(root, "dist/server.cjs"),
  minify: false,
});

await build({
  ...common,
  entryPoints: [path.join(root, "src/runner.js")],
  outfile: path.join(root, "dist/runner.cjs"),
  minify: false,
});

console.log("Built dist/server.cjs and dist/runner.cjs");

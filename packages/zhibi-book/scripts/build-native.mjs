import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(packageRoot, "native", "rename-swap.c");
const outDir = path.join(packageRoot, "dist", "native");
const outPath = path.join(outDir, "rename-swap");

if (process.platform !== "darwin") {
  console.log("Skipping rename-swap helper build (Darwin only)");
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
const compiler = process.env.CC ?? "cc";
const result = spawnSync(
  compiler,
  ["-O2", "-Wall", "-Wextra", "-o", outPath, sourcePath],
  { stdio: "inherit" },
);
if (result.error) {
  console.error(`rename-swap helper build failed to start: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
fs.chmodSync(outPath, 0o755);
console.log("Built native/rename-swap");

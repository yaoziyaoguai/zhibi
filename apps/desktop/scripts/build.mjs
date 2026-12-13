import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..");
const distRoot = path.join(desktopRoot, "dist");

fs.rmSync(distRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(distRoot, "renderer"), { recursive: true });

const esmNodeBanner = {
  js: 'import { createRequire as __zhibiCreateRequire } from "node:module"; const require = __zhibiCreateRequire(import.meta.url);',
};

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/main/index.ts")],
    outfile: path.join(distRoot, "main/index.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    external: ["electron"],
    banner: esmNodeBanner,
  }),
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/utility/engine-entry.ts")],
    outfile: path.join(distRoot, "utility/engine-entry.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    banner: esmNodeBanner,
  }),
  esbuild.build({
    entryPoints: [path.resolve(desktopRoot, "../../packages/zhibi-book/dist/search-worker.js")],
    outfile: path.join(distRoot, "utility/search-worker.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    banner: esmNodeBanner,
  }),
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/preload/index.ts")],
    outfile: path.join(distRoot, "preload/index.cjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    sourcemap: true,
    external: ["electron"],
  }),
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/preload/profile.ts")],
    outfile: path.join(distRoot, "preload/profile.cjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    sourcemap: true,
    external: ["electron"],
  }),
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/profile/index.ts")],
    outfile: path.join(distRoot, "profile/app.js"),
    bundle: true,
    platform: "browser",
    target: "chrome132",
    format: "iife",
    sourcemap: true,
  }),
  esbuild.build({
    entryPoints: [path.join(desktopRoot, "src/renderer/main.tsx")],
    outfile: path.join(distRoot, "renderer/app.js"),
    bundle: true,
    platform: "browser",
    target: "chrome132",
    format: "iife",
    jsx: "automatic",
    sourcemap: true,
    define: {
      "process.env.NODE_ENV": "\"production\"",
    },
  }),
]);

fs.copyFileSync(
  path.join(desktopRoot, "src/renderer/index.html"),
  path.join(distRoot, "renderer/index.html"),
);

fs.copyFileSync(
  path.join(desktopRoot, "src/profile/index.html"),
  path.join(distRoot, "profile/index.html"),
);

if (process.platform === "darwin") {
  const helperSource = path.resolve(
    desktopRoot,
    "../../packages/zhibi-book/dist/native/rename-swap",
  );
  if (!fs.existsSync(helperSource)) {
    throw new Error(`缺少原子交换 helper，请先构建 @zhibi/book：${helperSource}`);
  }
  const nativeDir = path.join(distRoot, "native");
  fs.mkdirSync(nativeDir, { recursive: true });
  const helperTarget = path.join(nativeDir, "rename-swap");
  fs.copyFileSync(helperSource, helperTarget);
  fs.chmodSync(helperTarget, 0o755);
} else {
  console.warn("Non-Darwin: rename-swap helper not bundled; saves will report swap-unavailable");
}

console.log("Built @zhibi/desktop -> dist/{main,preload,utility,renderer,native}");

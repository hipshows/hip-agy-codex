import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

fs.mkdirSync(distDir, { recursive: true });

// 1. 打包单文件后端 MCP Server（Node ESM，无运行时 node_modules 依赖）
await esbuild.build({
  entryPoints: [path.join(rootDir, "src/server.ts")],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  outfile: path.join(distDir, "server.mjs"),
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  sourcemap: false,
  minify: false,
});

// 2. 打包单文件可视化设置面板 HTML（内联全部 JS 与 CSS，满足 Antigravity MCP App CSP）
const uiResult = await esbuild.build({
  entryPoints: [path.join(rootDir, "src/ui/settings.ts")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  write: false,
  minify: true,
});

const bundledJs = uiResult.outputFiles[0]?.text ?? "";
const htmlTemplate = fs.readFileSync(path.join(rootDir, "src/ui/index.html"), "utf8");
const finalHtml = htmlTemplate.replace("<!--__INLINE_SCRIPT__-->", () => `<script>${bundledJs}</script>`);
fs.writeFileSync(path.join(distDir, "settings-app.html"), finalHtml, "utf8");

const serverSize = (fs.statSync(path.join(distDir, "server.mjs")).size / 1024).toFixed(1);
const htmlSize = (fs.statSync(path.join(distDir, "settings-app.html")).size / 1024).toFixed(1);
console.log(`Built dist/server.mjs (${serverSize} KB) & dist/settings-app.html (${htmlSize} KB)`);

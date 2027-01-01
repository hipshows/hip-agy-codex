import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

fs.mkdirSync(distDir, { recursive: true });

// 1. 打包单文件后端 MCP Server（Node ESM，无运行时 node_modules 依赖，开启压缩减半体积）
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
  minify: true,
  keepNames: true,
});

// 2. 打包单文件可视化设置面板 HTML（剥离 zod 未用多语言包 + 压缩内联 CSS，大幅降低体积与加载开销）
const stripUnusedZodLocales = {
  name: "strip-unused-zod-locales",
  setup(build) {
    build.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/][^\\/]+\.js$/ }, (args) => {
      if (/[\\/](en|index)\.js$/.test(args.path)) return null;
      return {
        contents: "export default function () { return { localeError: () => 'Invalid input' }; }",
        loader: "js",
      };
    });
  },
};

const uiResult = await esbuild.build({
  entryPoints: [path.join(rootDir, "src/ui/settings.ts")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  write: false,
  minify: true,
  plugins: [stripUnusedZodLocales],
});

const bundledJs = uiResult.outputFiles[0]?.text ?? "";
const htmlTemplate = fs.readFileSync(path.join(rootDir, "src/ui/index.html"), "utf8");
const styleMatch = htmlTemplate.match(/<style>([\s\S]*?)<\/style>/);
let optimizedHtml = htmlTemplate;
if (styleMatch) {
  const minCss = (await esbuild.transform(styleMatch[1], { loader: "css", minify: true })).code.trim();
  optimizedHtml = htmlTemplate.replace(styleMatch[0], () => `<style>${minCss}</style>`);
}
const finalHtml = optimizedHtml.replace("<!--__INLINE_SCRIPT__-->", () => `<script>${bundledJs}</script>`);
fs.writeFileSync(path.join(distDir, "settings-app.html"), finalHtml, "utf8");

const serverSize = (fs.statSync(path.join(distDir, "server.mjs")).size / 1024).toFixed(1);
const htmlSize = (fs.statSync(path.join(distDir, "settings-app.html")).size / 1024).toFixed(1);
console.log(`Built dist/server.mjs (${serverSize} KB) & dist/settings-app.html (${htmlSize} KB)`);

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "hip-agy-codex");

/**
 * 剥离 GitHub 专用图片/徽章标签，避免 Antigravity 本地插件详情页出现裂图。
 */
export function buildPluginReadme(rawMd) {
  const cleaned = rawMd
    .replace(/<!--\s*screenshots-start\s*-->[\s\S]*?<!--\s*screenshots-end\s*-->/gi, "")
    .replace(/<p\s+align="center">[\s\S]*?<\/p>/gi, "")
    .replace(/<h1\s+align="center">[\s\S]*?<\/h1>/gi, "")
    .replace(/<table>[\s\S]*?<\/table>/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/^---\s*$/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `# hip-agy-codex\n\n${cleaned}\n`;
}

// 触发文件（mcp_config.json / plugin.json）压轴复制，避免宿主提前触发半更新重载
const files = [
  "README.md",
  "assets/logo.svg",
  "skills/hip-agy-codex/SKILL.md",
  "dist/settings-app.html",
  "dist/server.mjs",
  "mcp_config.json",
  "plugin.json",
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const rel of files) {
    const src = path.join(rootDir, rel);
    if (!fs.existsSync(src)) {
      throw new Error(`缺少文件 ${rel}，请先运行 npm run build`);
    }
    const dest = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (rel === "README.md") {
      fs.writeFileSync(dest, buildPluginReadme(fs.readFileSync(src, "utf8")), "utf8");
    } else {
      fs.copyFileSync(src, dest);
    }
  }
  console.log(`Installed hip-agy-codex plugin (${files.length} files) to: ${targetDir}`);
}

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const nextVersion = (process.argv[2] || "").trim().replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error("用法: npm run bump -- <semver>，例如: npm run bump -- 0.1.1");
  process.exit(1);
}

function updateJsonVersion(relPath, extra) {
  const filePath = path.join(rootDir, relPath);
  if (!fs.existsSync(filePath)) return;
  const obj = JSON.parse(fs.readFileSync(filePath, "utf8"));
  obj.version = nextVersion;
  if (extra) extra(obj);
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function replaceInFile(relPath, pattern, replacement) {
  const filePath = path.join(rootDir, relPath);
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  const next = content.replace(pattern, replacement);
  if (next !== content) {
    fs.writeFileSync(filePath, next, "utf8");
  }
}

updateJsonVersion("plugin.json");
updateJsonVersion("package.json");
updateJsonVersion("package-lock.json", (lock) => {
  if (lock.packages && lock.packages[""]) {
    lock.packages[""].version = nextVersion;
  }
});
replaceInFile("src/update.ts", /export const DEFAULT_PLUGIN_VERSION = "[^"]+";/, `export const DEFAULT_PLUGIN_VERSION = "${nextVersion}";`);
replaceInFile("src/app-server.ts", /(title:\s*"hip-agy-codex",\s*\r?\n\s*version:\s*")[^"]+(")/, `$1${nextVersion}$2`);
replaceInFile("src/ui/index.html", /(<span id="pluginVer" class="ver-tag">)[^<]+(<\/span>)/, `$1${nextVersion}$2`);
replaceInFile("src/ui/index.html", /(<span id="paneVer" class="ver-tag">)[^<]+(<\/span>)/, `$1${nextVersion}$2`);
replaceInFile("src/ui/index.html", /(<div id="updateStatusText" class="desc update-status">(?:插件版本 )?v)[^<]+(<\/div>)/, `$1${nextVersion}$2`);
replaceInFile("src/ui/settings.ts", /(const pluginVer = state\.pluginVersion \|\| ")[^"]+(")/, `$1${nextVersion}$2`);
replaceInFile("src/ui/settings.ts", /(new App\(\{\s*name:\s*"hip-agy-codex",\s*version:\s*")[^"]+(")/, `$1${nextVersion}$2`);

console.log(`已同步版本号至 ${nextVersion} (plugin.json / package.json / package-lock.json / src/*)`);
console.log(`下一步发布命令:`);
console.log(`  git add -A && git commit -m "chore: release v${nextVersion}"`);
console.log(`  git tag v${nextVersion} && git push origin main --tags`);

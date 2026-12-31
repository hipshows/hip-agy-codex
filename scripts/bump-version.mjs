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

updateJsonVersion("plugin.json");
updateJsonVersion("package.json");
updateJsonVersion("package-lock.json", (lock) => {
  if (lock.packages && lock.packages[""]) {
    lock.packages[""].version = nextVersion;
  }
});

console.log(`已同步版本号至 ${nextVersion} (plugin.json / package.json / package-lock.json)`);
console.log(`下一步发布命令:`);
console.log(`  git add -A && git commit -m "chore: release v${nextVersion}"`);
console.log(`  git tag v${nextVersion} && git push origin main --tags`);

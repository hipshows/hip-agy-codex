import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function parseArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : "";
}

function parseRepoSlug(raw) {
  const txt = typeof raw === "string" ? raw : raw?.url || "";
  const m = txt.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i);
  return m ? m[1] : "hipshows/hip-agy-codex";
}

function runGit(args) {
  try {
    return execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function extractChangelogSection(content, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const headingRe = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s|\\(|$)`, "i");
  const startIdx = lines.findIndex((line) => headingRe.test(line.trim()));
  if (startIdx < 0) return "";

  const collected = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    collected.push(lines[i]);
  }
  return collected.join("\n").trim();
}

function resolvePreviousTag(currentTag) {
  const tagExists = Boolean(runGit(["rev-parse", "--verify", "--quiet", `refs/tags/${currentTag}`]));
  if (tagExists) {
    const prev = runGit(["describe", "--tags", "--abbrev=0", "--match", "v*", `${currentTag}^`]);
    if (prev && prev !== currentTag) return prev;
  }
  const latest = runGit(["describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD"]);
  if (latest && latest !== currentTag) return latest;
  const all = runGit(["tag", "--list", "v*", "--sort=-v:refname"])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && s !== currentTag);
  return all[0] || "";
}

const pluginJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));
const repoSlug = parseRepoSlug(pluginJson.repository);
const rawTag = parseArg("--tag=") || `v${String(pluginJson.version || "").trim()}`;
const tag = rawTag.startsWith("v") ? rawTag : `v${rawTag}`;
const version = tag.replace(/^v/i, "");
const outPath = parseArg("--out=");

const changelogPath = path.join(rootDir, "CHANGELOG.md");
let body = fs.existsSync(changelogPath) ? extractChangelogSection(fs.readFileSync(changelogPath, "utf8"), version) : "";
const prevTag = resolvePreviousTag(tag);

if (!body) {
  const targetRef = runGit(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]) ? tag : "HEAD";
  const range = prevTag ? `${prevTag}..${targetRef}` : targetRef;
  const commits = runGit(["log", range, "--no-merges", "--pretty=format:- %s (%h)", "-n", "30"]);
  body = commits ? `### 变更记录\n${commits}` : `发布版本 ${tag}。`;
}

if (prevTag) {
  body += `\n\n**完整变更对比**：https://github.com/${repoSlug}/compare/${prevTag}...${tag}`;
}
body += "\n";

if (outPath) {
  const absOut = path.resolve(rootDir, outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, body, "utf8");
  console.log(`Generated release notes (${Buffer.byteLength(body, "utf8")} bytes) -> ${outPath}`);
} else {
  process.stdout.write(body);
}

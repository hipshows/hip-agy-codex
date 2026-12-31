import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const DEFAULT_REPO = "hipshows/hip-agy-codex";
const BUNDLE_ASSET_NAME = "hip-agy-codex.bundle.json.gz";
const MANIFEST_ASSET_NAME = "release-manifest.json";
const ALLOWED_FILES = [
  "README.md",
  "assets/logo.svg",
  "skills/hip-agy-codex/SKILL.md",
  "dist/settings-app.html",
  "dist/server.mjs",
  "mcp_config.json",
  "plugin.json",
];
const REQUIRED_FILES = ["plugin.json", "mcp_config.json", "dist/server.mjs", "dist/settings-app.html"];
const ALLOWED_SET = new Set(ALLOWED_FILES);

function argVal(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    /* 忽略 */
  }
}

function comparePrerelease(a, b) {
  const pa = a.split(".");
  const pb = b.split(".");
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const sa = pa[i];
    const sb = pb[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    if (sa === sb) continue;
    const na = /^\d+$/.test(sa);
    const nb = /^\d+$/.test(sb);
    if (na && nb) return Number(sa) > Number(sb) ? 1 : -1;
    if (na) return -1;
    if (nb) return 1;
    return sa > sb ? 1 : -1;
  }
  return 0;
}

function compareSemver(a, b) {
  const parse = (v) => {
    const m = String(v || "").trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
    return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || "" } : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  return pa.pre === pb.pre ? 0 : comparePrerelease(pa.pre, pb.pre);
}

function writeAtomic(destPath, content) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.upd`;
  fs.writeFileSync(tmpPath, content);
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EACCES") {
        sleepSync(25 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try {
    fs.unlinkSync(tmpPath);
  } catch {
    /* 忽略 */
  }
  throw lastErr;
}

const checkOnly = process.argv.includes("--check");
const force = process.argv.includes("--force");
const targetDir = path.resolve(
  argVal("--target") || path.join(os.homedir(), ".gemini", "config", "plugins", "hip-agy-codex")
);

function readInstalledMeta() {
  const manifest = path.join(targetDir, "plugin.json");
  if (!fs.existsSync(manifest)) return { exists: false, version: "0.0.0", repo: DEFAULT_REPO };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
    const rawRepo = typeof parsed.repository === "string" ? parsed.repository : parsed.repository?.url || "";
    const m = rawRepo.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i);
    return {
      exists: true,
      version: String(parsed.version || "0.0.0"),
      repo: m ? m[1] : DEFAULT_REPO,
    };
  } catch {
    return { exists: true, version: "0.0.0", repo: DEFAULT_REPO };
  }
}

const installed = readInstalledMeta();
const repo = argVal("--repo") || process.env.HIP_AGY_CODEX_UPDATE_REPO || installed.repo;
const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();

const headers = {
  Accept: "application/json",
  "User-Agent": `hip-agy-codex-updater/${installed.version}`,
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
};

let latestVersion = "";
let bundleUrl = "";
let expectedBundleSha = "";

const manifestRes = await fetch(`https://github.com/${repo}/releases/latest/download/${MANIFEST_ASSET_NAME}`, {
  headers,
  signal: AbortSignal.timeout(10_000),
}).catch(() => null);

if (manifestRes && manifestRes.ok) {
  const m = await manifestRes.json();
  latestVersion = String(m.version || "").replace(/^v/i, "");
  const bundleFile = m.bundleFile || BUNDLE_ASSET_NAME;
  bundleUrl = `https://github.com/${repo}/releases/download/v${latestVersion}/${bundleFile}`;
  expectedBundleSha = String(m.bundleSha256 || "");
} else {
  const relRes = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { ...headers, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (relRes.status === 404) {
    console.log(`仓库 ${repo} 尚未发布正式 Release。`);
    process.exit(0);
  }
  if (!relRes.ok) {
    console.error(`检查更新失败: GitHub HTTP ${relRes.status}`);
    process.exit(1);
  }
  const rel = await relRes.json();
  latestVersion = String(rel.tag_name || "").replace(/^v/i, "");
  const asset = (rel.assets || []).find((a) => a.name === BUNDLE_ASSET_NAME);
  bundleUrl = asset?.browser_download_url || "";
  const sumsAsset = (rel.assets || []).find((a) => a.name === "SHA256SUMS.txt");
  if (sumsAsset?.browser_download_url) {
    const sumsRes = await fetch(sumsAsset.browser_download_url, { headers, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (sumsRes && sumsRes.ok) {
      const sumsText = await sumsRes.text();
      for (const line of sumsText.split(/\r?\n/)) {
        const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
        if (m && m[2].trim() === BUNDLE_ASSET_NAME) {
          expectedBundleSha = m[1].toLowerCase();
          break;
        }
      }
    }
  }
}

console.log(`当前版本: v${installed.version} | 最新版本: v${latestVersion} (${repo})`);
if (checkOnly) process.exit(0);

if (installed.exists && !force && compareSemver(latestVersion, installed.version) <= 0) {
  console.log(`已是最新或更高版本 (v${installed.version})，无需更新（传 --force 可强制覆盖）。`);
  process.exit(0);
}

if (!bundleUrl) {
  console.error(`最新 Release 缺少 ${BUNDLE_ASSET_NAME}`);
  process.exit(1);
}
if (!/^[a-f0-9]{64}$/i.test(expectedBundleSha)) {
  console.error("Release 缺少独立的整包 SHA-256 摘要，已中止更新");
  process.exit(1);
}

const dlRes = await fetch(bundleUrl, {
  headers: { ...headers, Accept: "application/octet-stream" },
  signal: AbortSignal.timeout(30_000),
});
if (!dlRes.ok) {
  console.error(`下载更新包失败: HTTP ${dlRes.status}`);
  process.exit(1);
}

const gzBuf = Buffer.from(await dlRes.arrayBuffer());
if (expectedBundleSha) {
  const actualOuter = crypto.createHash("sha256").update(gzBuf).digest("hex");
  if (actualOuter.toLowerCase() !== expectedBundleSha.toLowerCase()) {
    throw new Error("整包 SHA-256 校验失败");
  }
}

const bundle = JSON.parse(zlib.gunzipSync(gzBuf, { maxOutputLength: 20 * 1024 * 1024 }).toString("utf8"));
if (bundle.schemaVersion !== 1 || !bundle.version || !bundle.files || !bundle.sha256) {
  throw new Error("更新包结构无效");
}
if (installed.exists && !force && compareSemver(bundle.version, installed.version) <= 0) {
  throw new Error(`更新包版本 v${bundle.version} 不高于当前版本 v${installed.version}，已阻止降级`);
}

// 先校验全部文件与完整性，再按序原子落盘并支持失败回滚
const decoded = new Map();
for (const [relPath, b64] of Object.entries(bundle.files)) {
  const norm = relPath.replace(/\\/g, "/");
  if (!ALLOWED_SET.has(norm)) throw new Error(`拒绝未授权路径: ${relPath}`);
  const buf = Buffer.from(b64, "base64");
  const actual = crypto.createHash("sha256").update(buf).digest("hex");
  if (actual.toLowerCase() !== String(bundle.sha256[relPath] || "").toLowerCase()) {
    throw new Error(`SHA-256 校验失败: ${relPath}`);
  }
  decoded.set(norm, buf);
}
for (const req of REQUIRED_FILES) {
  if (!decoded.has(req)) throw new Error(`更新包缺少必要文件: ${req}`);
}

const backups = new Map();
const writeList = ALLOWED_FILES.filter((f) => decoded.has(f));
for (const relPath of writeList) {
  const dest = path.resolve(targetDir, relPath);
  backups.set(dest, fs.existsSync(dest) ? fs.readFileSync(dest) : null);
}

const written = [];
try {
  for (const relPath of writeList) {
    const dest = path.resolve(targetDir, relPath);
    writeAtomic(dest, decoded.get(relPath));
    written.push(dest);
  }
} catch (err) {
  const rollbackErrors = [];
  for (const dest of written.reverse()) {
    const prev = backups.get(dest);
    try {
      if (prev === null || prev === undefined) fs.unlinkSync(dest);
      else writeAtomic(dest, prev);
    } catch (rbErr) {
      rollbackErrors.push(`${path.basename(dest)}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
    }
  }
  if (rollbackErrors.length > 0) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}（且回滚失败: ${rollbackErrors.join("; ")}）`);
  }
  throw err;
}

console.log(`已更新 hip-agy-codex v${bundle.version} 到: ${targetDir}`);

try {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387";
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || "";
  const r = await fetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(csrf ? { "x-codeium-csrf-token": csrf } : {}),
    },
    body: JSON.stringify({ serverName: "hip-agy-codex_mcp" }),
    signal: AbortSignal.timeout(3000),
  });
  if (r.ok) console.log("已触发 Antigravity 热重载 hip-agy-codex_mcp。");
} catch {
  // 忽略离线或未运行场景
}

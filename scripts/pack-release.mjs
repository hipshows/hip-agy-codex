import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { buildPluginReadme } from "./install-local.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDirArg = process.argv.find((a) => a.startsWith("--out-dir="));
const releaseDir = outDirArg ? path.resolve(outDirArg.slice("--out-dir=".length)) : path.join(rootDir, "release");

const RUNTIME_FILES = [
  "README.md",
  "assets/logo.svg",
  "skills/hip-agy-codex/SKILL.md",
  "dist/settings-app.html",
  "dist/server.mjs",
  "mcp_config.json",
  "plugin.json",
];

// ---------------------------------------------------------------------------
// 零依赖跨平台 ZIP 生成器（DEFLATE + 标准 CRC32 + DOS 时间戳 + Unix 权限位）
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
  const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(2026, 0, 1);
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, mtime } of entries) {
    const nameBuf = Buffer.from(name.replace(/\\/g, "/"), "utf8");
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const compData = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const { dosTime, dosDate } = toDosTimeDate(mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compData.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compData.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compData.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function parseRepoSlug(raw) {
  const txt = typeof raw === "string" ? raw : raw?.url || "";
  const m = txt.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i);
  return m ? m[1] : "hipshows/hip-agy-codex";
}

// 1. 校验 plugin.json 与 package.json 版本一致
const pluginJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));
const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const version = String(pluginJson.version || "").trim();

if (!version) {
  throw new Error("plugin.json 缺少 version 字段");
}
if (version !== String(packageJson.version || "").trim()) {
  throw new Error(`版本不一致：plugin.json=${version}, package.json=${packageJson.version}`);
}

const expectTagArg = process.argv.find((a) => a.startsWith("--expect-tag="));
if (expectTagArg) {
  const tagVer = expectTagArg.slice("--expect-tag=".length).trim().replace(/^v/i, "");
  if (tagVer && tagVer !== version) {
    throw new Error(`Git tag (${tagVer}) 与 plugin.json (${version}) 版本不一致，请先同步版本号`);
  }
}

// 2. 收集全部运行时文件
const filesMap = {};
const sha256Map = {};
const zipEntries = [];

for (const rel of RUNTIME_FILES) {
  const abs = path.join(rootDir, rel);
  if (!fs.existsSync(abs)) {
    throw new Error(`缺少发布文件 ${rel}，请先运行 npm run build`);
  }
  const rawBuf = fs.readFileSync(abs);
  const buf = rel === "README.md" ? Buffer.from(buildPluginReadme(rawBuf.toString("utf8")), "utf8") : rawBuf;
  const st = fs.statSync(abs);
  filesMap[rel] = buf.toString("base64");
  sha256Map[rel] = sha256Hex(buf);
  zipEntries.push({ name: rel, data: buf, mtime: st.mtime });
}

fs.mkdirSync(releaseDir, { recursive: true });
const nowIso = new Date().toISOString();
const repoSlug = parseRepoSlug(pluginJson.repository);

// 3. 写入自校验 gzip 更新包
const bundlePayload = {
  schemaVersion: 1,
  name: pluginJson.name || "hip-agy-codex",
  displayName: pluginJson.displayName || "hip-agy-codex",
  version,
  createdAt: nowIso,
  files: filesMap,
  sha256: sha256Map,
};
const bundleGz = zlib.gzipSync(Buffer.from(JSON.stringify(bundlePayload), "utf8"), { level: 9 });
const bundleName = "hip-agy-codex.bundle.json.gz";
const bundleSha = sha256Hex(bundleGz);
fs.writeFileSync(path.join(releaseDir, bundleName), bundleGz);

// 4. 写入标准 ZIP 包
const zipBuf = buildZip(zipEntries);
const zipName = "hip-agy-codex.zip";
const zipSha = sha256Hex(zipBuf);
fs.writeFileSync(path.join(releaseDir, zipName), zipBuf);

// 5. 写入静态版本清单 release-manifest.json（供客户端直连检测，不受 GitHub API 限流）
const manifest = {
  schemaVersion: 1,
  name: pluginJson.name || "hip-agy-codex",
  version,
  publishedAt: nowIso,
  releaseUrl: `https://github.com/${repoSlug}/releases/tag/v${version}`,
  bundleFile: bundleName,
  bundleSha256: bundleSha,
  zipFile: zipName,
  zipSha256: zipSha,
};
const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(releaseDir, "release-manifest.json"), manifestBuf);

// 6. 写入 SHA256SUMS.txt
const sumsText = [
  `${bundleSha}  ${bundleName}`,
  `${zipSha}  ${zipName}`,
  `${sha256Hex(manifestBuf)}  release-manifest.json`,
  "",
].join("\n");
fs.writeFileSync(path.join(releaseDir, "SHA256SUMS.txt"), sumsText, "utf8");

console.log(
  `Packed v${version}: ${bundleName} (${(bundleGz.length / 1024).toFixed(1)} KB), ${zipName} (${(zipBuf.length / 1024).toFixed(1)} KB), release-manifest.json`
);

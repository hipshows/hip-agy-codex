import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const DEFAULT_PLUGIN_VERSION = "0.1.9";
export const DEFAULT_GITHUB_REPO = "hipshows/hip-agy-codex";
export const BUNDLE_ASSET_NAME = "hip-agy-codex.bundle.json.gz";
export const MANIFEST_ASSET_NAME = "release-manifest.json";
export const MCP_SERVER_ID = "hip-agy-codex_mcp";

// 严格按写入顺序排列：普通运行时文件优先落盘，Antigravity 监听的触发文件（mcp_config.json / plugin.json）压轴写入
export const ALLOWED_BUNDLE_FILES = [
  "README.md",
  "assets/logo.svg",
  "skills/hip-agy-codex/SKILL.md",
  "dist/settings-app.html",
  "dist/server.mjs",
  "mcp_config.json",
  "plugin.json",
] as const;

const DEFERRED_TRIGGER_FILES = new Set<string>(["mcp_config.json", "plugin.json"]);

const REQUIRED_BUNDLE_FILES: ReadonlyArray<string> = [
  "plugin.json",
  "mcp_config.json",
  "dist/server.mjs",
  "dist/settings-app.html",
];

const ALLOWED_SET = new Set<string>(ALLOWED_BUNDLE_FILES);
const MAX_DECOMPRESSED_BYTES = 20 * 1024 * 1024;
const CACHE_OK_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时缓存
const CACHE_ERR_TTL_MS = 5 * 60 * 1000; // 失败冷却 5 分钟
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export interface PluginMeta {
  pluginRoot: string;
  name: string;
  displayName: string;
  version: string;
  repo: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  repo: string;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  noRelease?: boolean;
  fromCache?: boolean;
  releaseUrl: string | null;
  publishedAt: string | null;
  notes: string | null;
  assetUrl: string | null;
  bundleSha256?: string | null;
  error?: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  skipped?: boolean;
  repo: string;
  previousVersion: string;
  updatedVersion: string | null;
  updatedFiles: string[];
  pluginRoot: string;
  reloadScheduled: boolean;
  error?: string;
}

export interface ReleaseBundlePayload {
  schemaVersion: number;
  name?: string;
  displayName?: string;
  version: string;
  createdAt?: string;
  files: Record<string, string>;
  sha256: Record<string, string>;
}

interface UpdateCacheFile {
  checkedAt: number;
  repo: string;
  result: UpdateCheckResult;
  lastAutoAttemptVersion?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function sleepSync(ms: number): void {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    // 非 SharedArrayBuffer 环境忽略
  }
}

export function resolvePluginRoot(overrideRoot?: string): string {
  const envRoot = overrideRoot || process.env.HIP_AGY_CODEX_PLUGIN_ROOT;
  if (envRoot && envRoot.trim()) return path.resolve(envRoot.trim());

  const parent = path.resolve(__dirname, "..");
  if (fs.existsSync(path.join(parent, "plugin.json"))) return parent;
  if (fs.existsSync(path.join(__dirname, "plugin.json"))) return __dirname;
  return parent;
}

export function isDevCheckout(pluginRoot: string): boolean {
  return fs.existsSync(path.join(pluginRoot, ".git")) && fs.existsSync(path.join(pluginRoot, "src"));
}

export function parseGitHubRepoSlug(raw: unknown): string | null {
  let text = "";
  if (typeof raw === "string") {
    text = raw.trim();
  } else if (raw && typeof raw === "object" && typeof (raw as { url?: unknown }).url === "string") {
    text = (raw as { url: string }).url.trim();
  }
  if (!text) return null;

  const direct = text.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (direct) return `${direct[1]}/${direct[2].replace(/\.git$/i, "")}`;

  const httpsMatch = text.match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i);
  if (httpsMatch) return `${httpsMatch[1]}/${httpsMatch[2]}`;

  return null;
}

export function readPluginMeta(overrideRoot?: string): PluginMeta {
  const pluginRoot = resolvePluginRoot(overrideRoot);
  const manifestPath = path.join(pluginRoot, "plugin.json");
  let name = "hip-agy-codex";
  let displayName = "hip-agy-codex";
  let version = DEFAULT_PLUGIN_VERSION;
  let repo = DEFAULT_GITHUB_REPO;

  try {
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      if (typeof parsed.name === "string" && parsed.name.trim()) name = parsed.name.trim();
      if (typeof parsed.displayName === "string" && parsed.displayName.trim()) displayName = parsed.displayName.trim();
      if (typeof parsed.version === "string" && parsed.version.trim()) version = parsed.version.trim();
      const parsedRepo = parseGitHubRepoSlug(parsed.repository) ?? parseGitHubRepoSlug(parsed.homepage);
      if (parsedRepo) repo = parsedRepo;
    }
  } catch {
    // 忽略损坏 manifest
  }

  const envRepo = parseGitHubRepoSlug(process.env.HIP_AGY_CODEX_UPDATE_REPO);
  if (envRepo) repo = envRepo;

  return { pluginRoot, name, displayName, version, repo };
}

function parseSemver(ver: string): { major: number; minor: number; patch: number; pre: string } | null {
  const clean = ver.trim().replace(/^v/i, "");
  const m = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] || "",
  };
}

function comparePrerelease(a: string, b: string): number {
  const partsA = a.split(".");
  const partsB = b.split(".");
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const segA = partsA[i];
    const segB = partsB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;
    const numA = /^\d+$/.test(segA);
    const numB = /^\d+$/.test(segB);
    if (numA && numB) return Number(segA) > Number(segB) ? 1 : -1;
    if (numA) return -1;
    if (numB) return 1;
    return segA > segB ? 1 : -1;
  }
  return 0;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return comparePrerelease(pa.pre, pb.pre);
}

export function isAllowedDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return (
      host === "github.com" ||
      host.endsWith(".github.com") ||
      host === "githubusercontent.com" ||
      host.endsWith(".githubusercontent.com")
    );
  } catch {
    return false;
  }
}

function buildGitHubHeaders(currentVersion: string, accept = "application/json"): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": `hip-agy-codex/${currentVersion}`,
  };
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function readUpdateCache(dataDir?: string): UpdateCacheFile | null {
  if (!dataDir) return null;
  const cachePath = path.join(dataDir, "update-cache.json");
  try {
    if (!fs.existsSync(cachePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as UpdateCacheFile;
    if (parsed && typeof parsed.checkedAt === "number" && parsed.result) return parsed;
  } catch {
    /* 忽略损坏缓存 */
  }
  return null;
}

function writeUpdateCache(dataDir: string | undefined, patch: Partial<UpdateCacheFile>): void {
  if (!dataDir) return;
  const cachePath = path.join(dataDir, "update-cache.json");
  try {
    const prev = readUpdateCache(dataDir);
    const merged = { ...(prev ?? {}), ...patch };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(merged, null, 2) + "\n", "utf8");
  } catch {
    /* 缓存写失败不影响主流程 */
  }
}

async function fetchSha256FromSumsUrl(
  sumsUrl: string,
  assetName: string,
  currentVersion: string,
  timeoutMs: number
): Promise<string | null> {
  if (!isAllowedDownloadUrl(sumsUrl)) return null;
  try {
    const res = await fetch(sumsUrl, {
      headers: buildGitHubHeaders(currentVersion, "text/plain"),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    for (const line of text.split(/\r?\n/)) {
      const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      if (m && m[2].trim() === assetName) return m[1].toLowerCase();
    }
  } catch {
    /* 交由调用方按缺摘要处理 */
  }
  return null;
}

async function fetchReleaseViaManifest(
  repo: string,
  currentVersion: string,
  timeoutMs: number
): Promise<UpdateCheckResult | null> {
  const url = `https://github.com/${repo}/releases/latest/download/${MANIFEST_ASSET_NAME}`;
  const res = await fetch(url, {
    headers: buildGitHubHeaders(currentVersion, "application/json"),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 404) return null; // 可能是仓库暂无 Release 或旧版本不含 manifest，交给 API 回退确认
  if (!res.ok) return null;

  const data = (await res.json()) as {
    version?: string;
    publishedAt?: string;
    releaseUrl?: string;
    bundleFile?: string;
    bundleSha256?: string;
  };
  const latestVersion = typeof data.version === "string" ? data.version.trim().replace(/^v/i, "") : "";
  if (!latestVersion) return null;

  const bundleFile = typeof data.bundleFile === "string" && data.bundleFile.trim() ? data.bundleFile.trim() : BUNDLE_ASSET_NAME;
  const tag = `v${latestVersion}`;
  return {
    ok: true,
    repo,
    currentVersion,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl: data.releaseUrl || `https://github.com/${repo}/releases/tag/${tag}`,
    publishedAt: data.publishedAt || null,
    notes: null,
    assetUrl: `https://github.com/${repo}/releases/download/${tag}/${bundleFile}`,
    bundleSha256: typeof data.bundleSha256 === "string" ? data.bundleSha256 : null,
  };
}

export async function checkForUpdate(opts?: {
  pluginRoot?: string;
  repo?: string;
  dataDir?: string;
  force?: boolean;
  timeoutMs?: number;
}): Promise<UpdateCheckResult> {
  const meta = readPluginMeta(opts?.pluginRoot);
  const repo = parseGitHubRepoSlug(opts?.repo) || meta.repo;
  const timeoutMs = opts?.timeoutMs ?? 8000;

  if (!opts?.force && opts?.dataDir) {
    const cached = readUpdateCache(opts.dataDir);
    if (cached && cached.repo === repo) {
      const ttl = cached.result.ok ? CACHE_OK_TTL_MS : CACHE_ERR_TTL_MS;
      if (Date.now() - cached.checkedAt < ttl) {
        const latest = cached.result.latestVersion;
        return {
          ...cached.result,
          currentVersion: meta.version,
          hasUpdate: Boolean(latest && compareSemver(latest, meta.version) > 0),
          fromCache: true,
        };
      }
    }
  }

  let result: UpdateCheckResult;
  try {
    // 1. 优先拉取静态 release-manifest.json（直连 GitHub Release CDN，不受 API 60 次/小时限流）
    const viaManifest = await fetchReleaseViaManifest(repo, meta.version, timeoutMs).catch(() => null);
    if (viaManifest) {
      result = viaManifest;
    } else {
      // 2. 回退 GitHub Releases API（兼容无 manifest 的旧 Release 或精确识别 404 未发版）
      const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
      const res = await fetch(apiUrl, {
        headers: buildGitHubHeaders(meta.version, "application/vnd.github+json"),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 404) {
        result = {
          ok: true,
          repo,
          currentVersion: meta.version,
          latestVersion: null,
          hasUpdate: false,
          noRelease: true,
          releaseUrl: `https://github.com/${repo}/releases`,
          publishedAt: null,
          notes: null,
          assetUrl: null,
        };
      } else if (!res.ok) {
        const hint = res.status === 403 ? "GitHub API 限流，请稍后再试" : `GitHub 返回 HTTP ${res.status}`;
        result = {
          ok: false,
          repo,
          currentVersion: meta.version,
          latestVersion: null,
          hasUpdate: false,
          releaseUrl: `https://github.com/${repo}/releases`,
          publishedAt: null,
          notes: null,
          assetUrl: null,
          error: hint,
        };
      } else {
        const data = (await res.json()) as {
          tag_name?: string;
          html_url?: string;
          published_at?: string;
          body?: string;
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        };
        const latestVersion = (data.tag_name || "").trim().replace(/^v/i, "") || null;
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const bundleAsset = assets.find((a) => a?.name === BUNDLE_ASSET_NAME && typeof a.browser_download_url === "string");
        const sumsAsset = assets.find((a) => a?.name === "SHA256SUMS.txt" && typeof a.browser_download_url === "string");
        const bundleSha256 =
          bundleAsset && sumsAsset?.browser_download_url
            ? await fetchSha256FromSumsUrl(sumsAsset.browser_download_url, BUNDLE_ASSET_NAME, meta.version, timeoutMs)
            : null;
        result = {
          ok: true,
          repo,
          currentVersion: meta.version,
          latestVersion,
          hasUpdate: Boolean(latestVersion && compareSemver(latestVersion, meta.version) > 0),
          releaseUrl: data.html_url || `https://github.com/${repo}/releases`,
          publishedAt: data.published_at || null,
          notes: typeof data.body === "string" && data.body.trim() ? data.body.trim().slice(0, 600) : null,
          assetUrl: bundleAsset?.browser_download_url || null,
          bundleSha256,
        };
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    result = {
      ok: false,
      repo,
      currentVersion: meta.version,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: `https://github.com/${repo}/releases`,
      publishedAt: null,
      notes: null,
      assetUrl: null,
      error: `检查更新失败：${msg}`,
    };
  }

  writeUpdateCache(opts?.dataDir, { checkedAt: Date.now(), repo, result });
  return result;
}

export function validateAndDecodeBundle(gzipBuffer: Buffer): {
  version: string;
  decodedFiles: Map<string, Buffer>;
} {
  const raw = zlib.gunzipSync(gzipBuffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
  const parsed = JSON.parse(raw.toString("utf8")) as Partial<ReleaseBundlePayload>;

  if (parsed.schemaVersion !== 1) {
    throw new Error(`不支持的更新包格式版本: ${String(parsed.schemaVersion)}`);
  }
  if (typeof parsed.version !== "string" || !parsed.version.trim()) {
    throw new Error("更新包缺少有效 version 字段");
  }
  if (!parsed.files || typeof parsed.files !== "object" || !parsed.sha256 || typeof parsed.sha256 !== "object") {
    throw new Error("更新包缺少 files 或 sha256 校验表");
  }

  const fileEntries = Object.entries(parsed.files);
  if (fileEntries.length === 0) {
    throw new Error("更新包为空");
  }

  const decodedFiles = new Map<string, Buffer>();
  for (const [relPath, b64] of fileEntries) {
    const normalized = relPath.replace(/\\/g, "/");
    if (!ALLOWED_SET.has(normalized)) {
      throw new Error(`更新包包含未授权路径，已拒绝写入: ${relPath}`);
    }
    if (typeof b64 !== "string") {
      throw new Error(`更新包文件内容格式非法: ${relPath}`);
    }
    const expectedHash = parsed.sha256[relPath] ?? parsed.sha256[normalized];
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
      throw new Error(`更新包缺少合法 SHA-256 校验值: ${relPath}`);
    }
    const buf = Buffer.from(b64, "base64");
    const actualHash = crypto.createHash("sha256").update(buf).digest("hex");
    if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new Error(`文件 SHA-256 校验不匹配: ${relPath}`);
    }
    decodedFiles.set(normalized, buf);
  }

  for (const reqFile of REQUIRED_BUNDLE_FILES) {
    if (!decodedFiles.has(reqFile)) {
      throw new Error(`更新包缺少必要文件: ${reqFile}`);
    }
  }

  return { version: parsed.version.trim(), decodedFiles };
}

function writeFileAtomicWithRetry(destPath: string, content: Buffer): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.upd`;
  fs.writeFileSync(tmpPath, content);

  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
        sleepSync(25 * (attempt + 1));
        continue;
      }
      break;
    }
  }

  // 严禁降级为非原子直接覆写目标文件，清理临时文件后交由上层统一回滚
  try {
    fs.unlinkSync(tmpPath);
  } catch {
    /* 忽略 */
  }
  throw lastErr instanceof Error ? lastErr : new Error(`原子替换文件失败: ${destPath}`);
}

export async function triggerAntigravityMcpRefresh(): Promise<boolean> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387";
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || "";
  try {
    const res = await fetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(csrf ? { "x-codeium-csrf-token": csrf } : {}),
      },
      body: JSON.stringify({ serverName: MCP_SERVER_ID }),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let inFlightUpdate: { promise: Promise<UpdateApplyResult>; isAuto: boolean } | null = null;

export async function applyUpdate(opts?: {
  pluginRoot?: string;
  repo?: string;
  dataDir?: string;
  bundleBuffer?: Buffer;
  force?: boolean;
  isAuto?: boolean;
  scheduleReload?: boolean;
  canApplyNow?: () => boolean;
}): Promise<UpdateApplyResult> {
  while (inFlightUpdate) {
    const cur = inFlightUpdate;
    if (opts?.isAuto || !cur.isAuto) {
      return cur.promise;
    }
    // 手动/强制更新遇到进行中的静默自动更新：等待其结束，若已成功应用直接复用，否则重新检查循环避免双手动重入
    const prevRes = await cur.promise;
    if (prevRes.ok && !prevRes.skipped) {
      return prevRes;
    }
  }
  const entry: { promise: Promise<UpdateApplyResult>; isAuto: boolean } = {
    isAuto: Boolean(opts?.isAuto),
    promise: Promise.resolve({} as UpdateApplyResult),
  };
  entry.promise = applyUpdateImpl(opts).finally(() => {
    if (inFlightUpdate === entry) inFlightUpdate = null;
  });
  inFlightUpdate = entry;
  return entry.promise;
}

async function applyUpdateImpl(opts?: {
  pluginRoot?: string;
  repo?: string;
  dataDir?: string;
  bundleBuffer?: Buffer;
  force?: boolean;
  isAuto?: boolean;
  scheduleReload?: boolean;
  canApplyNow?: () => boolean;
}): Promise<UpdateApplyResult> {
  const meta = readPluginMeta(opts?.pluginRoot);
  const repo = parseGitHubRepoSlug(opts?.repo) || meta.repo;

  // 静默自动更新严禁覆盖本地源码开发仓库
  if (opts?.isAuto && isDevCheckout(meta.pluginRoot)) {
    return {
      ok: true,
      skipped: true,
      repo,
      previousVersion: meta.version,
      updatedVersion: null,
      updatedFiles: [],
      pluginRoot: meta.pluginRoot,
      reloadScheduled: false,
    };
  }

  try {
    let gzipBuf = opts?.bundleBuffer;
    let expectedOuterSha256: string | null = null;

    if (!gzipBuf) {
      const check = await checkForUpdate({
        pluginRoot: meta.pluginRoot,
        repo,
        dataDir: opts?.dataDir,
        force: !opts?.isAuto,
      });
      if (!check.ok) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion: null,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: check.error || "无法获取最新版本信息",
        };
      }
      if (opts?.isAuto && check.latestVersion) {
        const cached = readUpdateCache(opts.dataDir);
        if (cached?.lastAutoAttemptVersion === check.latestVersion) {
          return {
            ok: true,
            skipped: true,
            repo,
            previousVersion: meta.version,
            updatedVersion: null,
            updatedFiles: [],
            pluginRoot: meta.pluginRoot,
            reloadScheduled: false,
          };
        }
      }
      if (!check.assetUrl) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion: check.latestVersion,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: `最新 Release 未包含 ${BUNDLE_ASSET_NAME} 更新包`,
        };
      }
      if (!isAllowedDownloadUrl(check.assetUrl)) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion: check.latestVersion,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: "更新包下载地址不在受信任的 GitHub 域名范围内",
        };
      }

      expectedOuterSha256 =
        typeof check.bundleSha256 === "string" && /^[a-f0-9]{64}$/i.test(check.bundleSha256)
          ? check.bundleSha256
          : null;
      if (!expectedOuterSha256) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion: check.latestVersion,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: "Release 缺少独立的整包 SHA-256 摘要，已中止更新",
        };
      }

      const res = await fetch(check.assetUrl, {
        headers: buildGitHubHeaders(meta.version, "application/octet-stream"),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion: check.latestVersion,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: `下载更新包失败 (HTTP ${res.status})`,
        };
      }
      gzipBuf = Buffer.from(await res.arrayBuffer());
    }

    if (expectedOuterSha256) {
      const actualOuter = crypto.createHash("sha256").update(gzipBuf).digest("hex");
      if (actualOuter.toLowerCase() !== expectedOuterSha256.toLowerCase()) {
        throw new Error("整包 SHA-256 校验不匹配，已中止更新");
      }
    }

    const { version: updatedVersion, decodedFiles } = validateAndDecodeBundle(gzipBuf);

    // 防降级 SemVer 门禁（显式 force 时允许覆盖同版本/重装）
    if (!opts?.force && fs.existsSync(path.join(meta.pluginRoot, "plugin.json"))) {
      if (compareSemver(updatedVersion, meta.version) <= 0) {
        return {
          ok: false,
          repo,
          previousVersion: meta.version,
          updatedVersion,
          updatedFiles: [],
          pluginRoot: meta.pluginRoot,
          reloadScheduled: false,
          error: `目标版本 v${updatedVersion} 不高于当前版本 v${meta.version}，已阻止降级`,
        };
      }
    }

    // 落盘前再次确认无运行中或待审批任务（防止下载期间新启动的任务被重载中断）
    if (opts?.canApplyNow && !opts.canApplyNow()) {
      return opts.isAuto
        ? {
            ok: true,
            skipped: true,
            repo,
            previousVersion: meta.version,
            updatedVersion: null,
            updatedFiles: [],
            pluginRoot: meta.pluginRoot,
            reloadScheduled: false,
          }
        : {
            ok: false,
            repo,
            previousVersion: meta.version,
            updatedVersion,
            updatedFiles: [],
            pluginRoot: meta.pluginRoot,
            reloadScheduled: false,
            error: "下载期间检测到新的运行中或待审批 Codex 任务，已中止本次更新落盘",
          };
    }

    // 若用户在面板保存过自定义 SKILL.md，升级时保留本地自定义文件（仍完整校验更新包整包与逐文件 SHA-256）
    const preserveCustomSkill = (() => {
      if (!opts?.dataDir) return false;
      const skillTarget = path.resolve(meta.pluginRoot, "skills/hip-agy-codex/SKILL.md");
      if (!fs.existsSync(skillTarget)) return false;
      try {
        const cfgPath = path.join(opts.dataDir, "config.json");
        if (!fs.existsSync(cfgPath)) return false;
        const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as { skillCustomized?: unknown };
        return parsed.skillCustomized === true;
      } catch {
        return false;
      }
    })();

    // 排序写入：普通文件优先，宿主监听的 mcp_config.json / plugin.json 压轴落盘
    const orderedKeys = Array.from(decodedFiles.keys())
      .filter((k) => !(preserveCustomSkill && k === "skills/hip-agy-codex/SKILL.md"))
      .sort((a, b) => {
        const rank = (k: string) => (k === "plugin.json" ? 2 : DEFERRED_TRIGGER_FILES.has(k) ? 1 : 0);
        return rank(a) - rank(b);
      });

    // 写入前备份旧文件，若中途失败自动回滚
    const backups = new Map<string, Buffer | null>();
    for (const relPath of orderedKeys) {
      const targetPath = path.resolve(meta.pluginRoot, relPath);
      const relativeBack = path.relative(meta.pluginRoot, targetPath);
      if (relativeBack.startsWith("..") || path.isAbsolute(relativeBack)) {
        throw new Error(`路径越界检测失败: ${relPath}`);
      }
      backups.set(targetPath, fs.existsSync(targetPath) ? fs.readFileSync(targetPath) : null);
    }

    const writtenPaths: string[] = [];
    const updatedFiles: string[] = [];
    try {
      for (const relPath of orderedKeys) {
        const targetPath = path.resolve(meta.pluginRoot, relPath);
        writeFileAtomicWithRetry(targetPath, decodedFiles.get(relPath)!);
        writtenPaths.push(targetPath);
        updatedFiles.push(relPath);
      }
    } catch (writeErr) {
      // 反向回滚已写入文件，若回滚本身失败则明确透出明细
      const rollbackErrors: string[] = [];
      for (const targetPath of writtenPaths.reverse()) {
        const prev = backups.get(targetPath);
        try {
          if (prev === null || prev === undefined) fs.unlinkSync(targetPath);
          else writeFileAtomicWithRetry(targetPath, prev);
        } catch (rbErr) {
          rollbackErrors.push(`${path.basename(targetPath)}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
        }
      }
      const baseMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
      if (rollbackErrors.length > 0) {
        throw new Error(`${baseMsg}（且部分文件回滚失败: ${rollbackErrors.join("; ")}）`);
      }
      throw writeErr;
    }

    // 仅在安装成功后再写入缓存与 lastAutoAttemptVersion，避免临时网络故障锁死静默重试
    writeUpdateCache(opts?.dataDir, {
      checkedAt: Date.now(),
      repo,
      lastAutoAttemptVersion: updatedVersion,
      result: {
        ok: true,
        repo,
        currentVersion: updatedVersion,
        latestVersion: updatedVersion,
        hasUpdate: false,
        releaseUrl: `https://github.com/${repo}/releases/tag/v${updatedVersion}`,
        publishedAt: null,
        notes: null,
        assetUrl: null,
      },
    });

    const reloadScheduled = opts?.scheduleReload !== false;
    if (reloadScheduled) {
      const timer = setTimeout(() => {
        if (opts?.canApplyNow && !opts.canApplyNow()) return;
        void triggerAntigravityMcpRefresh();
      }, 450);
      timer.unref();
    }

    return {
      ok: true,
      repo,
      previousVersion: meta.version,
      updatedVersion,
      updatedFiles,
      pluginRoot: meta.pluginRoot,
      reloadScheduled,
    };
  } catch (err) {
    return {
      ok: false,
      repo,
      previousVersion: meta.version,
      updatedVersion: null,
      updatedFiles: [],
      pluginRoot: meta.pluginRoot,
      reloadScheduled: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

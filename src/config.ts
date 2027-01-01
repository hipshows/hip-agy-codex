import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type ApprovalPolicy = "on-request" | "never" | "untrusted";
export type ApprovalsReviewer = "auto_review" | "user";
export type ServiceTier = "default" | "priority";
export type OutputVerbosity = "low" | "medium" | "high";
export type QuotaGuardMode = "warn" | "block";

export interface CodexControlConfig {
  model: string;
  effort: string;
  verbosity: OutputVerbosity;
  serviceTier: ServiceTier;
  sandbox: SandboxMode;
  approvalPolicy: ApprovalPolicy;
  approvalsReviewer: ApprovalsReviewer;
  guardrailsEnabled: boolean;
  guardrailsText: string;
  quotaGuardEnabled: boolean;
  quotaGuardMode: QuotaGuardMode;
  quota5hMinRemainingPercent: number;
  quotaWeeklyMinRemainingPercent: number;
  defaultWaitSeconds: number;
  autoUpdate: boolean;
  codexBin: string;
  updatedAt: string;
}

export const DEFAULT_GUARDRAILS = [
  "Override default habits where they conflict with the rules below:",
  "1. Trace first, challenge bad premises: inspect the full call path and data flow before editing. If a local fix conflicts with the overall architecture or a premise is wrong, stop and report the root cause instead of patching symptoms.",
  "2. Delete and reshape before adding: if performance or clarity can be improved by deleting code, simplifying control flow, or fixing data layout, never add cache layers, state-machine patches, wrapper layers, or speculative abstractions.",
  "3. No unrequested defense or compat: trust existing invariants and caller contracts. Unless explicitly asked, do not add legacy-data compatibility, fallback/retry/concurrency guards, or defensive checks for impossible states.",
  "4. No overfitting, no \"keep going\" extras: fix the general mechanism, not a single special case. Deliver strictly what was asked—do not expand scope or add unsolicited work.",
  "5. Fact-only handoff: report only commands actually run, files changed, and any unverified assumptions.",
].join("\n");

export function defaultConfig(): CodexControlConfig {
  return {
    model: "",
    effort: "",
    verbosity: "medium",
    serviceTier: "default",
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    guardrailsEnabled: false,
    guardrailsText: DEFAULT_GUARDRAILS,
    quotaGuardEnabled: false,
    quotaGuardMode: "warn",
    quota5hMinRemainingPercent: 10,
    quotaWeeklyMinRemainingPercent: 10,
    defaultWaitSeconds: 120,
    autoUpdate: false,
    codexBin: "",
    updatedAt: new Date(0).toISOString(),
  };
}

function isUsablePath(val?: string): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  return trimmed.length > 0 && !trimmed.includes("${");
}

export function resolveDataDir(argv: string[] = process.argv.slice(2)): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length);
      if (isUsablePath(val)) return path.resolve(val);
    } else if (arg === "--data-dir" && isUsablePath(argv[i + 1])) {
      return path.resolve(argv[i + 1]);
    }
  }
  if (isUsablePath(process.env.PLUGIN_DATA)) return path.resolve(process.env.PLUGIN_DATA);
  if (isUsablePath(process.env.HIP_AGY_CODEX_DATA_DIR)) return path.resolve(process.env.HIP_AGY_CODEX_DATA_DIR);
  return path.join(os.homedir(), ".codex", "hip-agy-codex");
}

export function clampWaitSeconds(v: unknown, fallback: number): number {
  const n = v === null || v === undefined || v === "" ? NaN : typeof v === "number" ? v : Number(v);
  return Math.max(0, Math.min(150, Number.isFinite(n) ? n : fallback));
}

function clampPercent(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(99, Math.round(n)));
}

function normalizeConfig(raw: (Partial<CodexControlConfig> & { autoStopMinRemainingPercent?: number }) | null | undefined): CodexControlConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object") return base;

  const sandbox: SandboxMode =
    raw.sandbox === "read-only" || raw.sandbox === "workspace-write" || raw.sandbox === "danger-full-access"
      ? raw.sandbox
      : base.sandbox;

  const approvalPolicy: ApprovalPolicy =
    raw.approvalPolicy === "on-request" || raw.approvalPolicy === "never" || raw.approvalPolicy === "untrusted"
      ? raw.approvalPolicy
      : base.approvalPolicy;

  const approvalsReviewer: ApprovalsReviewer =
    raw.approvalsReviewer === "auto_review" || raw.approvalsReviewer === "user"
      ? raw.approvalsReviewer
      : base.approvalsReviewer;

  const serviceTier: ServiceTier = raw.serviceTier === "priority" ? "priority" : "default";
  const verbosity: OutputVerbosity =
    raw.verbosity === "low" || raw.verbosity === "high" ? raw.verbosity : "medium";
  const quotaGuardMode: QuotaGuardMode = raw.quotaGuardMode === "block" ? "block" : "warn";

  // 兼容旧版单一阈值字段迁移
  const legacyStop = typeof raw.autoStopMinRemainingPercent === "number" ? clampPercent(raw.autoStopMinRemainingPercent, 0) : 0;
  const quotaGuardEnabled =
    typeof raw.quotaGuardEnabled === "boolean" ? raw.quotaGuardEnabled : legacyStop > 0;
  const quota5hMinRemainingPercent =
    raw.quota5hMinRemainingPercent !== undefined
      ? clampPercent(raw.quota5hMinRemainingPercent, base.quota5hMinRemainingPercent)
      : legacyStop > 0
        ? legacyStop
        : base.quota5hMinRemainingPercent;
  const quotaWeeklyMinRemainingPercent =
    raw.quotaWeeklyMinRemainingPercent !== undefined
      ? clampPercent(raw.quotaWeeklyMinRemainingPercent, base.quotaWeeklyMinRemainingPercent)
      : legacyStop > 0
        ? legacyStop
        : base.quotaWeeklyMinRemainingPercent;

  return {
    model: typeof raw.model === "string" ? raw.model.trim() : base.model,
    effort: typeof raw.effort === "string" ? raw.effort.trim() : base.effort,
    verbosity,
    serviceTier,
    sandbox,
    approvalPolicy,
    approvalsReviewer,
    guardrailsEnabled: typeof raw.guardrailsEnabled === "boolean" ? raw.guardrailsEnabled : base.guardrailsEnabled,
    guardrailsText: typeof raw.guardrailsText === "string" ? raw.guardrailsText : base.guardrailsText,
    quotaGuardEnabled,
    quotaGuardMode,
    quota5hMinRemainingPercent,
    quotaWeeklyMinRemainingPercent,
    defaultWaitSeconds: Math.round(clampWaitSeconds(raw.defaultWaitSeconds, base.defaultWaitSeconds)),
    autoUpdate: typeof raw.autoUpdate === "boolean" ? raw.autoUpdate : base.autoUpdate,
    codexBin: typeof raw.codexBin === "string" ? raw.codexBin.trim() : base.codexBin,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : base.updatedAt,
  };
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms: number): void {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    /* 降级忽略 */
  }
}

export class ConfigStore {
  readonly dataDir: string;
  readonly configPath: string;
  private cached: { statKey: string; config: CodexControlConfig } | null = null;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ? path.resolve(dataDir) : resolveDataDir();
    this.configPath = path.join(this.dataDir, "config.json");
  }

  /**
   * 实时热读取配置（按文件 mtime:size 校验外部变更，单次刷新免去重复解析，零重启即时生效）。
   */
  load(): CodexControlConfig {
    try {
      const st = fs.statSync(this.configPath);
      const statKey = `${st.mtimeMs}:${st.size}`;
      if (this.cached && this.cached.statKey === statKey) {
        return { ...this.cached.config };
      }
      const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8")) as Partial<CodexControlConfig>;
      const normalized = normalizeConfig(raw);
      this.cached = { statKey, config: normalized };
      return { ...normalized };
    } catch {
      this.cached = null;
      return defaultConfig();
    }
  }

  save(patch: Partial<CodexControlConfig>): CodexControlConfig {
    const current = this.load();
    const merged = normalizeConfig({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    fs.mkdirSync(this.dataDir, { recursive: true });
    const payload = JSON.stringify(merged, null, 2) + "\n";
    const tmpPath = `${this.configPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmpPath, payload, "utf8");
      let lastRenameErr: unknown;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          fs.renameSync(tmpPath, this.configPath);
          // 清空缓存让下次 load 重新 stat+读盘，避免多窗口同刻落盘时把别窗 statKey 绑定到本窗 merged
          this.cached = null;
          return { ...merged };
        } catch (err) {
          lastRenameErr = err;
          const code = (err as NodeJS.ErrnoException)?.code;
          if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
            sleepMs(20 * (attempt + 1));
            continue;
          }
          break;
        }
      }
      throw lastRenameErr;
    } catch (err) {
      // 严禁直接覆写正式配置文件，防止磁盘满等异常截断已有配置
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        /* 忽略 */
      }
      throw err;
    }
  }

  resetGuardrails(): CodexControlConfig {
    return this.save({
      guardrailsText: DEFAULT_GUARDRAILS,
    });
  }
}

export function buildEffectiveDeveloperInstructions(
  config: CodexControlConfig,
  override?: { developerInstructions?: string | null; disableGuardrails?: boolean }
): { text: string | null; hash: string } {
  const parts: string[] = [];
  if (!override?.disableGuardrails && config.guardrailsEnabled && config.guardrailsText.trim()) {
    parts.push(config.guardrailsText.trim());
  }
  if (override?.developerInstructions && override.developerInstructions.trim()) {
    parts.push(override.developerInstructions.trim());
  }
  const text = parts.length > 0 ? parts.join("\n\n") : null;
  const hash = crypto
    .createHash("sha256")
    .update(text ?? "")
    .digest("hex")
    .slice(0, 16);
  return { text, hash };
}

export function toSandboxPolicy(mode: SandboxMode, cwd: string): Record<string, unknown> {
  if (mode === "read-only") {
    return { type: "readOnly", networkAccess: false };
  }
  if (mode === "danger-full-access") {
    return { type: "dangerFullAccess" };
  }
  return {
    type: "workspaceWrite",
    writableRoots: [cwd],
    networkAccess: false,
  };
}

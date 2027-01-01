import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePluginRoot } from "./update.js";

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type ApprovalPolicy = "on-request" | "never" | "untrusted";
export type ApprovalsReviewer = "auto_review" | "user";
export type ServiceTier = "default" | "priority";
export type OutputVerbosity = "low" | "medium" | "high";
export type QuotaGuardMode = "warn" | "block";
export type CloseThreadAction = "keep" | "archive" | "delete";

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
  closeThreadAction: CloseThreadAction;
  skillCustomized: boolean;
  autoUpdate: boolean;
  codexBin: string;
  updatedAt: string;
}

const LEGACY_DEFAULT_GUARDRAILS_SET = new Set<string>([
  [
    "Override default habits where they conflict with the rules below:",
    "1. Trace first, challenge bad premises: inspect the full call path and data flow before editing. If a local fix conflicts with the overall architecture or a premise is wrong, stop and report the root cause instead of patching symptoms.",
    "2. Delete and reshape before adding: if performance or clarity can be improved by deleting code, simplifying control flow, or fixing data layout, never add cache layers, state-machine patches, wrapper layers, or speculative abstractions.",
    "3. No unrequested defense or compat: trust existing invariants and caller contracts. Unless explicitly asked, do not add legacy-data compatibility, fallback/retry/concurrency guards, or defensive checks for impossible states.",
    "4. No overfitting, no \"keep going\" extras: fix the general mechanism, not a single special case. Deliver strictly what was asked—do not expand scope or add unsolicited work.",
    "5. Fact-only handoff: report only commands actually run, files changed, and any unverified assumptions.",
  ].join("\n"),
  [
    "以下规则与默认习惯冲突时，优先遵循以下规则：",
    "1. 先查调用链，敢于叫停：改代码前先理清完整调用链与数据流；若局部修补与整体架构冲突或前提有误，直接停止并报告根因，不打表面补丁。",
    "2. 先删改化简，再考虑新增：能通过删除代码、简化控制流或调整数据结构解决的问题，不叠加缓存层、状态机补丁、包装层或提前抽象。",
    "3. 不加未要求的防御与兼容：信任现有不变量与调用方契约；除非明确要求，不补充旧数据兼容、兜底重试、并发保护或不可能状态的校验。",
    "4. 不针对单点过拟合，不私自扩范围：修通用机制而非单点特例；严格按要求交付，不顺手扩展需求或添加未要求的工作。",
    "5. 交接只报事实：仅汇报实际执行过的命令、实际改动的文件以及尚未验证的假设。",
  ].join("\n"),
  [
    "1. 先看清上下文与调用链再改动；前提有误或方案冲突时直接指出，不硬打补丁。",
    "2. 优先简化和根治问题，只做要求范围内的事，不加未请求的兼容、防御或过度抽象。",
    "3. 汇报只写事实：改过的文件、实际跑过的命令，以及未验证项。",
  ].join("\n"),
  [
    "以下规则优先于默认习惯：",
    "1. 先查链路：改前理清调用链与数据流；前提有误或与架构冲突时直接叫停报根因，不治标打补丁。",
    "2. 先删改再新增：能删代码、化简控制流或改数据结构解决的，不加缓存层、状态机补丁、包装层或提前抽象。",
    "3. 不加冗余防御：信任现有不变量与调用契约；未经要求不加旧数据兼容、兜底/重试/并发保护或不可能状态校验。",
    "4. 不过拟合、不扩范围：修通用机制而非单点特例；严格按要求交付，不顺手加未要求的工作。",
    "5. 事实交接：只报实际跑过的命令、改过的文件和未验证假设。",
  ].join("\n"),
]);

export const DEFAULT_GUARDRAILS = [
  "1. 看全局、治根因：先结合上下文与调用链理解问题本质，避免局部视野打表面补丁；按通用机制解决，不为单点特例过拟合。",
  "2. 保持简洁，避免过度防御：只做当前任务真正需要的实现与边界校验，不添加无意义的兜底默认值、静默吞错、提前抽象或未要求的兼容代码。",
].join("\n");

export const DEFAULT_SKILL_MD = [
  "---",
  "name: hip-agy-codex",
  "description: 通过本机 MCP 调用 Codex/GPT（Codex、ChatGPT、GPT、Astra、Sol、Terra、Luna）。",
  "---",
  "",
  "# hip-agy-codex",
  "",
  "直接调 `hip-agy-codex_mcp`（勿用终端 `codex exec`）：",
  "- `info`：`models|quota|account|threads|read|config`",
  "- `chat`：新建 / `threadId` 续聊 / `forkFrom` 分叉",
  "- `review`：只读评审（`uncommitted|baseBranch|commit|custom`）",
  "- `control`：`status|wait|steer|interrupt|compact|revert|close|archive|delete|config_set|reset_guardrails`",
  "- `respond`：审批（须传 `decision`）或回复反问",
  "- `settings`：打开面板",
  "",
  "说明：",
  "1. 模型/深度/审批/沙盒/等待等默认继承面板与本机配置，无需重复传参；需按轮指定或切换模型/深度时，先调 `info(models)` 确认有效 ID 与 `efforts` 后传入。",
  "2. 返回 `inProgress` 表示后台仍在运行，可继续 `control(wait)` 等待；若长时间无进展或卡住，用 `control(steer/interrupt)` 干预或中断。",
  "3. 对话不再使用时调用 `control(close)` 释放收尾。",
  "",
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
    quotaGuardEnabled: true,
    quotaGuardMode: "warn",
    quota5hMinRemainingPercent: 5,
    quotaWeeklyMinRemainingPercent: 5,
    defaultWaitSeconds: 120,
    closeThreadAction: "keep",
    skillCustomized: false,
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
  const closeThreadAction: CloseThreadAction =
    raw.closeThreadAction === "archive" || raw.closeThreadAction === "delete" ? raw.closeThreadAction : "keep";

  // 兼容旧版单一阈值字段迁移
  const hasLegacyStop = typeof raw.autoStopMinRemainingPercent === "number";
  const legacyStop = hasLegacyStop ? clampPercent(raw.autoStopMinRemainingPercent, 0) : 0;
  const quotaGuardEnabled =
    typeof raw.quotaGuardEnabled === "boolean"
      ? raw.quotaGuardEnabled
      : hasLegacyStop
        ? legacyStop > 0
        : base.quotaGuardEnabled;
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

  // 若旧配置保存的是未改动的旧版默认护栏，自动迁移为当前精简中文模板；用户自定义内容原样保留
  const normalizedGuardrails =
    typeof raw.guardrailsText === "string" ? raw.guardrailsText.replace(/\r\n/g, "\n") : null;
  const guardrailsText =
    normalizedGuardrails !== null
      ? LEGACY_DEFAULT_GUARDRAILS_SET.has(normalizedGuardrails)
        ? DEFAULT_GUARDRAILS
        : raw.guardrailsText!
      : base.guardrailsText;

  return {
    model: typeof raw.model === "string" ? raw.model.trim() : base.model,
    effort: typeof raw.effort === "string" ? raw.effort.trim() : base.effort,
    verbosity,
    serviceTier,
    sandbox,
    approvalPolicy,
    approvalsReviewer,
    guardrailsEnabled: typeof raw.guardrailsEnabled === "boolean" ? raw.guardrailsEnabled : base.guardrailsEnabled,
    guardrailsText,
    quotaGuardEnabled,
    quotaGuardMode,
    quota5hMinRemainingPercent,
    quotaWeeklyMinRemainingPercent,
    defaultWaitSeconds: Math.round(clampWaitSeconds(raw.defaultWaitSeconds, base.defaultWaitSeconds)),
    closeThreadAction,
    skillCustomized: typeof raw.skillCustomized === "boolean" ? raw.skillCustomized : base.skillCustomized,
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

function atomicWriteUtf8(targetPath: string, content: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    let lastRenameErr: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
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
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* 忽略 */
    }
    throw err;
  }
}

export function resolveSkillFilePath(overridePluginRoot?: string): string {
  return path.join(resolvePluginRoot(overridePluginRoot), "skills", "hip-agy-codex", "SKILL.md");
}

export function readSkillMarkdown(overridePluginRoot?: string): { text: string; path: string } {
  const skillPath = resolveSkillFilePath(overridePluginRoot);
  try {
    const raw = fs.readFileSync(skillPath, "utf8").replace(/\r\n/g, "\n");
    return { text: raw, path: skillPath };
  } catch {
    return { text: DEFAULT_SKILL_MD, path: skillPath };
  }
}

export function saveSkillMarkdown(content: string, overridePluginRoot?: string): { text: string; path: string } {
  const skillPath = resolveSkillFilePath(overridePluginRoot);
  const normalized = content.replace(/\r\n/g, "\n");
  atomicWriteUtf8(skillPath, normalized);
  return { text: normalized, path: skillPath };
}

export function resetSkillMarkdown(overridePluginRoot?: string): { text: string; path: string } {
  return saveSkillMarkdown(DEFAULT_SKILL_MD, overridePluginRoot);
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
    const payload = JSON.stringify(merged, null, 2) + "\n";
    atomicWriteUtf8(this.configPath, payload);
    // 清空缓存让下次 load 重新 stat+读盘，避免多窗口同刻落盘时把别窗 statKey 绑定到本窗 merged
    this.cached = null;
    return { ...merged };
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

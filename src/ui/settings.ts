import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { MonitorSequence } from "./monitor-sequence.js";

interface CompactModelInfo {
  id: string;
  displayName: string;
  isDefault: boolean;
  defaultEffort: string;
  efforts: string[];
  tiers: string[];
  description?: string;
}

interface CodexLiveConfig {
  model: string | null;
  effort: string | null;
  serviceTier: string | null;
  approvalPolicy: string | null;
  approvalsReviewer: string | null;
  sandbox: string | null;
}

interface QuotaWindowInfo {
  key: string;
  label: string;
  windowMins: number | null;
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: string;
  resetsIn?: string;
}

interface QuotaSnapshot {
  planType?: string;
  ordinaryUsageAllowed?: boolean | null;
  limitReached?: string | null;
  windows: QuotaWindowInfo[];
  todayTokens?: number | null;
  lifetimeTokens?: number | null;
  sessionTokens?: { input: number; cached: number; output: number; total: number };
  quotaGuard?: {
    threshold5h: number;
    thresholdWeekly: number;
  };
  quotaAlert?: {
    triggered: boolean;
    mode: "warn";
    message: string;
  };
}

interface CodexControlConfig {
  model: string;
  effort: string;
  verbosity: "low" | "medium" | "high";
  serviceTier: "default" | "priority";
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  approvalPolicy: "on-request" | "never" | "untrusted";
  approvalsReviewer: "auto_review" | "user";
  guardrailsEnabled: boolean;
  guardrailsText: string;
  quota5hMinRemainingPercent: number;
  quotaWeeklyMinRemainingPercent: number;
  defaultWaitSeconds: number;
  closeThreadAction: "keep" | "archive" | "delete";
  autoUpdate: boolean;
  codexBin: string;
  updatedAt: string;
}

interface EnvironmentCheckItem {
  key: string;
  label: string;
  ok: boolean;
  value: string;
  hint?: string;
  tooltip?: string;
}

interface TurnMetricRecord {
  ts: number;
  threadId: string;
  turnId: string;
  cwd: string;
  project: string;
  model: string;
  effort?: string;
  serviceTier?: string;
  status: string;
  durationMs: number;
  ttftMs: number | null;
  genMs: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheRate: number | null;
  tokPerSec: number | null;
}

interface ModelUsageStat {
  model: string;
  effort?: string;
  turns: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgTtftMs: number | null;
  cacheRate: number | null;
  avgTokPerSec: number | null;
}

interface ThreadUsageStat {
  threadId: string;
  cwd: string;
  project: string;
  model: string;
  effort?: string;
  turns: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgTtftMs: number | null;
  cacheRate: number | null;
  avgTokPerSec: number | null;
  lastTs: number;
}

interface MonitorThreadItem {
  threadId: string;
  title: string;
  project: string;
  cwd: string;
  model: string;
  effort?: string;
  loaded: boolean;
  active: boolean;
  status: string;
  turns: number;
  totalTokens: number;
  totalDurationMs?: number;
  avgTtftMs: number | null;
  cacheRate: number | null;
  avgTokPerSec: number | null;
  updatedAt: number;
}

interface ProjectOption {
  key: string;
  label: string;
  cwd?: string;
}

interface MonitorState {
  currentCwd?: string | null;
  projectOptions?: ProjectOption[];
  currentProject?: string;
  activeProject?: string | null;
  projectScopeSource?: "roots" | "recent" | "cwd" | "ledger" | "none";
  projects?: string[];
  connected?: boolean;
  pluginOnly?: boolean;
  quota?: QuotaSnapshot | null;
  usage: {
    totals: {
      turns: number;
      threadCount: number;
      inputTokens: number;
      cachedTokens: number;
      outputTokens: number;
      totalTokens: number;
      avgTtftMs: number | null;
      cacheRate: number | null;
      avgTokPerSec: number | null;
    };
    byModel: ModelUsageStat[];
    byThread: ThreadUsageStat[];
    recent: TurnMetricRecord[];
    projects: string[];
  };
  loadedCount: number;
  activeCount: number;
  threads: MonitorThreadItem[];
}

interface PanelState {
  pluginVersion?: string;
  platform?: string;
  config: CodexControlConfig;
  codexLiveConfig: CodexLiveConfig | null;
  configPath: string;
  defaultGuardrails: string;
  skillText?: string;
  skillPath?: string;
  defaultSkillText?: string;
  version: { available: boolean; version: string | null; binary: string; resolvedPath?: string };
  environment?: EnvironmentCheckItem[];
  account: {
    loggedIn?: boolean;
    email?: string;
    planType?: string;
    codexVersion?: string;
    quota?: QuotaSnapshot;
  } | null;
  models: CompactModelInfo[];
  monitor?: MonitorState | null;
  hydrating?: boolean;
  error: string | null;
}

interface DropdownOption {
  value: string;
  label: string;
  tag?: string;
}

const EYE_OPEN_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a21.8 21.8 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

class FlexokiDropdown {
  private root: HTMLElement;
  private trigger: HTMLButtonElement;
  private textEl: HTMLSpanElement;
  private menu: HTMLDivElement;
  private options: DropdownOption[] = [];
  private optionButtons: Array<{ value: string; btn: HTMLButtonElement }> = [];
  private value = "";
  private onChange: (val: string) => void;

  static instances = new Set<FlexokiDropdown>();

  constructor(root: HTMLElement, onChange: (val: string) => void) {
    this.root = root;
    this.onChange = onChange;

    this.root.innerHTML = "";
    this.trigger = document.createElement("button");
    this.trigger.type = "button";
    this.trigger.className = "dd-trigger";
    this.trigger.setAttribute("aria-haspopup", "listbox");
    this.trigger.setAttribute("aria-expanded", "false");

    this.textEl = document.createElement("span");
    this.textEl.className = "dd-text";
    const caret = document.createElement("span");
    caret.className = "dd-caret";
    this.trigger.appendChild(this.textEl);
    this.trigger.appendChild(caret);

    this.menu = document.createElement("div");
    this.menu.className = "dd-menu";
    this.menu.setAttribute("role", "listbox");

    this.root.appendChild(this.trigger);
    this.root.appendChild(this.menu);

    this.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggle();
    });

    FlexokiDropdown.instances.add(this);
  }

  setOptions(options: DropdownOption[], value: string) {
    this.options = options;
    this.renderMenu();
    this.setValue(value, false);
  }

  getValue(): string {
    return this.value;
  }

  setValue(value: string, triggerChange = false) {
    this.value = value;
    const match = this.options.find((o) => o.value === value) ?? this.options[0];
    this.textEl.textContent = match ? (match.value === "" && match.tag ? `${match.label} · ${match.tag}` : match.label) : value;
    this.syncSelection();
    if (triggerChange) this.onChange(this.value);
  }

  private syncSelection() {
    for (const item of this.optionButtons) {
      const active = item.value === this.value;
      item.btn.classList.toggle("selected", active);
      item.btn.setAttribute("aria-selected", String(active));
    }
  }

  private renderMenu() {
    this.menu.innerHTML = "";
    this.optionButtons = [];
    for (const opt of this.options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `dd-opt${opt.value === this.value ? " selected" : ""}`;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(opt.value === this.value));

      const left = document.createElement("span");
      left.className = "dd-opt-label";
      left.textContent = opt.label;
      btn.appendChild(left);

      if (opt.tag) {
        const tag = document.createElement("span");
        tag.className = "dd-opt-tag";
        tag.textContent = opt.tag;
        btn.appendChild(tag);
      }

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const changed = opt.value !== this.value;
        this.value = opt.value;
        this.textEl.textContent = opt.value === "" && opt.tag ? `${opt.label} · ${opt.tag}` : opt.label;
        this.close();
        this.syncSelection();
        if (changed) this.onChange(this.value);
      });
      this.menu.appendChild(btn);
      this.optionButtons.push({ value: opt.value, btn });
    }
  }

  toggle() {
    if (this.root.classList.contains("open")) {
      this.close();
      return;
    }
    FlexokiDropdown.closeAll();
    window.focus();
    const rect = this.trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    this.root.classList.toggle("up", spaceBelow < 220 && rect.top > 220);
    this.root.classList.add("open");
    this.trigger.setAttribute("aria-expanded", "true");
  }

  close() {
    this.root.classList.remove("open", "up");
    this.trigger.setAttribute("aria-expanded", "false");
  }

  static closeAll() {
    for (const inst of FlexokiDropdown.instances) {
      inst.close();
    }
  }
}

document.addEventListener("click", () => FlexokiDropdown.closeAll());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") FlexokiDropdown.closeAll();
});
window.addEventListener("blur", () => FlexokiDropdown.closeAll());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) FlexokiDropdown.closeAll();
});

const EFFORT_LABELS: Record<string, string> = {
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "极高 (xhigh)",
  max: "最大 (max)",
  ultra: "超强 (ultra)",
  persistent: "24h 长循环 (persistent)",
};

const PLAN_LABELS: Record<string, string> = {
  pro: "Pro",
  prolite: "Pro",
  promax: "Pro Max",
  plus: "Plus",
  team: "Team",
  free: "Free",
  enterprise: "Enterprise",
};

const WAIT_PRESETS: DropdownOption[] = [
  { value: "0", label: "立即后台运行", tag: "不阻塞" },
  { value: "30", label: "每 30 秒回报进度", tag: "30s" },
  { value: "60", label: "每 1 分钟回报进度", tag: "60s" },
  { value: "120", label: "每 2 分钟回报进度", tag: "默认" },
  { value: "150", label: "每 2 分 30 秒回报进度", tag: "150s" },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const elBootOverlay = $<HTMLDivElement>("bootOverlay");
const elBootHint = $<HTMLDivElement>("bootHint");
const elPluginVer = $<HTMLSpanElement>("pluginVer");
const elConnDot = $<HTMLSpanElement>("connDot");
const elConnText = $<HTMLSpanElement>("connText");
const elErrBanner = $<HTMLDivElement>("errBanner");
const elMainPageTitle = $<HTMLHeadingElement>("mainPageTitle");
const elRailPlanMeta = $<HTMLSpanElement>("railPlanMeta");
const elRailEmailMeta = $<HTMLDivElement>("railEmailMeta");
const btnToggleEmail = $<HTMLButtonElement>("btnToggleEmail");
const elRailEnvLine = $<HTMLDivElement>("railEnvLine");
const elRailCliMeta = $<HTMLSpanElement>("railCliMeta");
const elQuotaList = $<HTMLDivElement>("quotaList");
const elQuotaFoot = $<HTMLDivElement>("quotaFoot");
const elPersistentWarn = $<HTMLDivElement>("persistentWarn");
const elDeleteCloseWarn = $<HTMLDivElement>("deleteCloseWarn");
const elRowQuota5h = $<HTMLDivElement>("rowQuota5h");
const elQuota5hInput = $<HTMLInputElement>("quota5hInput");
const elRowQuotaWeekly = $<HTMLDivElement>("rowQuotaWeekly");
const elQuotaWeeklyInput = $<HTMLInputElement>("quotaWeeklyInput");
const elSkillText = $<HTMLTextAreaElement>("skillText");
const elGuardrailsEnabled = $<HTMLInputElement>("guardrailsEnabled");
const elGuardrailsText = $<HTMLTextAreaElement>("guardrailsText");
const elAutoUpdateEnabled = $<HTMLInputElement>("autoUpdateEnabled");
const elEnvList = $<HTMLDivElement>("envList");
const elTabUpdateDot = $<HTMLSpanElement>("tabUpdateDot");
const elUpdateStatusText = $<HTMLSpanElement>("updateStatusText");
const btnCheckUpdate = $<HTMLButtonElement>("btnCheckUpdate");
const btnApplyUpdate = $<HTMLButtonElement>("btnApplyUpdate");
const elToast = $<HTMLSpanElement>("toast");
const elSaveKbd = $<HTMLSpanElement>("saveKbd");
const btnRefresh = $<HTMLButtonElement>("btnRefresh");
const btnSave = $<HTMLButtonElement>("btnSave");
const btnResetSkill = $<HTMLButtonElement>("btnResetSkill");
const btnResetGuardrails = $<HTMLButtonElement>("btnResetGuardrails");

// 表面 1：聊天框右侧栏元素
const elPaneVer = $<HTMLSpanElement>("paneVer");
const elPaneDot = $<HTMLSpanElement>("paneDot");
const elPaneStatusText = $<HTMLSpanElement>("paneStatusText");
const elPaneQuotaBars = $<HTMLDivElement>("paneQuotaBars");
const elPaneFlash = $<HTMLSpanElement>("paneFlash");
const btnPaneRefresh = $<HTMLButtonElement>("btnPaneRefresh");
const elPaneErrBanner = $<HTMLDivElement>("paneErrBanner");
const elPaneMain = $<HTMLDivElement>("panepanel-main");
const elPaneThreadsSection = $<HTMLElement>("paneThreadsSection");
const elPaneSplitter = $<HTMLDivElement>("paneSplitter");
const btnPaneScope = $<HTMLButtonElement>("btnPaneScope");
const elPaneScopeMenu = $<HTMLDivElement>("paneScopeMenu");
const btnPaneClearFilter = $<HTMLButtonElement>("btnPaneClearFilter");
const elPaneThreadsScroll = $<HTMLDivElement>("paneThreadsScroll");
const elPaneDetailsLabel = $<HTMLSpanElement>("paneDetailsLabel");
const elPaneTurnsSummary = $<HTMLSpanElement>("paneTurnsSummary");
const elPaneTurnsScroll = $<HTMLDivElement>("paneTurnsScroll");

// 表面 2：左侧系统边栏「用量统计」Tab 元素
const elUsageFlash = $<HTMLSpanElement>("usageFlash");
const elUsageTotalLine = $<HTMLDivElement>("usageTotalLine");
const elUsageModelsWrap = $<HTMLDivElement>("usageModelsWrap");
const elUsageThreadsList = $<HTMLDivElement>("usageThreadsList");
const btnClearUsage = $<HTMLButtonElement>("btnClearUsage");
const elBtnClearUsageText = $<HTMLSpanElement>("btnClearUsageText");
const usageRangeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-urange]"));

// 全局会话右键菜单与调用详情浮卡
const elCtxMenu = $<HTMLDivElement>("threadCtxMenu");
const btnCtxCopyId = $<HTMLButtonElement>("ctxCopyId");
const btnCtxClose = $<HTMLButtonElement>("ctxClose");
const btnCtxArchive = $<HTMLButtonElement>("ctxArchive");
const btnCtxDelete = $<HTMLButtonElement>("ctxDelete");
const elTurnPopover = $<HTMLDivElement>("turnPopover");

const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab-btn"));
const tabPanels = Array.from(document.querySelectorAll<HTMLDivElement>(".tab-panel"));
const paneTabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".pane-tab-btn"));
const paneTabPanels = Array.from(document.querySelectorAll<HTMLDivElement>(".pane-tab-panel"));
const verbosityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-verbosity]"));
const quickVerbosityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-qverb]"));
const tierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tier]"));
const quickTierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-qtier]"));
const reviewerButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-reviewer]"));
const closeActionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-closeaction]"));
const steppers = Array.from(document.querySelectorAll<HTMLDivElement>(".stepper"));
const presetGroups = Array.from(document.querySelectorAll<HTMLDivElement>(".preset-group"));

if (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
  elSaveKbd.textContent = "⌘S";
}

let currentModels: CompactModelInfo[] = [];
let currentConfig: CodexControlConfig | null = null;
let currentSkillText = "";
let liveCodexCfg: CodexLiveConfig | null = null;
let lastQuota: QuotaSnapshot | null = null;
let lastMonitor: MonitorState | null = null;
let selectedPaneThreadId: string | null = null;
let expandedTurnKey: string | null = null;
let turnHoverTimer: ReturnType<typeof setTimeout> | null = null;
let popoverAnchorEl: HTMLElement | null = null;
let pendingPopoverAnchor: HTMLElement | null = null;
let popoverPointerX = 0;
let paneProjectFilter: ProjectOption | "__all__" | null = null;
let paneScopeSeq = 0;
let activeUsageRange: "today" | "7d" | "30d" | "all" = "today";
let usageRangeSeq = 0;
const monitorSequence = new MonitorSequence();
let clearUsageArmed = false;
let clearUsageTimer: ReturnType<typeof setTimeout> | null = null;
let ctxTargetThread: MonitorThreadItem | null = null;
let ctxTargetRowEl: HTMLElement | null = null;
let ctxDeleteArmed = false;
let surfaceMode: "global" | "pane" = "global";
let surfaceInitialized = false;
let pendingInitialState: PanelState | null = null;
let activeMainTab = "general";
let activePaneTab: "main" | "quick" = "main";
let activeVerbosity: "low" | "medium" | "high" = "medium";
let activeTier: "default" | "priority" = "default";
let activeReviewer: "auto_review" | "user" = "auto_review";
let activeCloseThreadAction: "keep" | "archive" | "delete" = "keep";
let rawPlan = "";
let rawPlanKey = "";
let rawEmail = "";
let rawVersion = "";
let rawPlatform = "";
let showEmail = true; // 默认显示账号邮箱，可手动切换隐藏
let autoCheckStarted = false;
let hydrateTriggered = false;
let hasHydratedOnce = false;
let configMutationSeq = 0;
let formEditedSeq = 0;
let refreshSeq = 0;
let inFlightRefresh: Promise<void> | null = null;
let inFlightPanePoll: Promise<void> | null = null;
let paneAutoTimer: ReturnType<typeof setTimeout> | null = null;
let lastPanePollAt = 0;
let lastFullQuotaSyncAt = Date.now();
let lastPaneThreadsSig = "";
let lastPaneTurnsSig = "";
let lastPaneQuotaSig = "";
let quickSaveSeq = 0;
let threadTurnsSeq = 0;
const PANE_POLL_ACTIVE_MS = 3_000;
const PANE_POLL_IDLE_MS = 10_000;
const PANE_QUOTA_SYNC_MS = 60_000;
const threadRecentOverrides = new Map<string, { turns: number; updatedAt: number; records: TurnMetricRecord[] }>();
const flashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function showFlash(el: HTMLElement, msg: string, isErr = false, fullTitle?: string) {
  el.textContent = msg;
  el.title = fullTitle ?? (isErr ? msg : "");
  el.className = `flash-tip show${isErr ? " err" : ""}`;
  const prev = flashTimers.get(el);
  if (prev) clearTimeout(prev);
  flashTimers.set(
    el,
    setTimeout(() => {
      el.classList.remove("show");
    }, isErr ? 4200 : 1600)
  );
}

function setToast(msg: string, kind: "ok" | "warn" | "err" | "" = "") {
  elToast.textContent = msg;
  elToast.className = `toast${kind ? ` ${kind}` : ""}`;
}

function collectFormPayload() {
  return {
    model: ddModel.getValue().trim(),
    effort: ddEffort.getValue().trim(),
    verbosity: activeVerbosity,
    serviceTier: activeTier,
    approvalsReviewer: activeReviewer,
    approvalPolicy: ddPolicy.getValue() as CodexControlConfig["approvalPolicy"],
    sandbox: ddSandbox.getValue() as CodexControlConfig["sandbox"],
    quota5hMinRemainingPercent: readNum(elQuota5hInput),
    quotaWeeklyMinRemainingPercent: readNum(elQuotaWeeklyInput),
    guardrailsEnabled: elGuardrailsEnabled.checked,
    guardrailsText: elGuardrailsText.value,
    skillText: elSkillText.value,
    defaultWaitSeconds: Math.max(0, Math.min(150, Math.round(Number(ddWait.getValue()) || 0))),
    closeThreadAction: activeCloseThreadAction,
    autoUpdate: elAutoUpdateEnabled.checked,
  };
}

function isFormDirty(): boolean {
  if (!currentConfig) return false;
  const f = collectFormPayload();
  const curCloseAction =
    currentConfig.closeThreadAction === "archive" || currentConfig.closeThreadAction === "delete"
      ? currentConfig.closeThreadAction
      : "keep";
  return (
    f.model !== (currentConfig.model || "") ||
    f.effort !== (currentConfig.effort || "") ||
    f.verbosity !== (currentConfig.verbosity === "low" || currentConfig.verbosity === "high" ? currentConfig.verbosity : "medium") ||
    f.serviceTier !== (currentConfig.serviceTier === "priority" ? "priority" : "default") ||
    f.approvalsReviewer !== (currentConfig.approvalsReviewer === "user" ? "user" : "auto_review") ||
    f.approvalPolicy !== (currentConfig.approvalPolicy || "on-request") ||
    f.sandbox !== (currentConfig.sandbox || "workspace-write") ||
    f.quota5hMinRemainingPercent !== (currentConfig.quota5hMinRemainingPercent ?? 5) ||
    f.quotaWeeklyMinRemainingPercent !== (currentConfig.quotaWeeklyMinRemainingPercent ?? 5) ||
    f.guardrailsEnabled !== Boolean(currentConfig.guardrailsEnabled) ||
    f.guardrailsText !== (currentConfig.guardrailsText ?? "") ||
    f.skillText.replace(/\r\n/g, "\n") !== currentSkillText.replace(/\r\n/g, "\n") ||
    f.defaultWaitSeconds !== (currentConfig.defaultWaitSeconds ?? 120) ||
    f.closeThreadAction !== curCloseAction ||
    f.autoUpdate !== Boolean(currentConfig.autoUpdate)
  );
}

function updateDeleteCloseWarning() {
  elDeleteCloseWarn.classList.toggle("show", activeCloseThreadAction === "delete");
}

function syncDirtyState() {
  formEditedSeq += 1;
  const dirty = isFormDirty();
  btnSave.classList.toggle("dirty", dirty);
  if (dirty) {
    setToast("有未保存修改", "warn");
  } else {
    setToast("已同步", "");
  }
}

function renderAccountMeta() {
  elRailPlanMeta.textContent = rawPlan ? `· ${rawPlan}` : "";
  if (rawEmail) {
    elRailEmailMeta.textContent = showEmail ? rawEmail : "已隐藏账号";
    btnToggleEmail.style.display = "inline-flex";
    btnToggleEmail.innerHTML = showEmail ? EYE_OPEN_SVG : EYE_OFF_SVG;
    btnToggleEmail.title = showEmail ? "隐藏账号" : "显示账号";
  } else {
    elRailEmailMeta.textContent = "";
    btnToggleEmail.style.display = "none";
  }
  elRailCliMeta.textContent = rawVersion ? ` · ${rawVersion}` : "";
  elRailEnvLine.title = [rawVersion, rawPlatform].filter(Boolean).join(" · ");
}

btnToggleEmail.addEventListener("click", () => {
  showEmail = !showEmail;
  renderAccountMeta();
});

const ddModel = new FlexokiDropdown($("ddModel"), (val) => {
  ddQuickModel.setValue(val, false);
  rebuildEffortOptions(val, ddEffort.getValue());
  syncDirtyState();
});

const ddQuickModel = new FlexokiDropdown($("ddQuickModel"), (val) => {
  ddModel.setValue(val, false);
  rebuildEffortOptions(val, ddEffort.getValue());
  void saveQuickPatch({ model: val.trim(), effort: ddEffort.getValue().trim() });
});

const ddEffort = new FlexokiDropdown($("ddEffort"), (val) => {
  ddQuickEffort.setValue(val, false);
  updatePersistentWarning();
  syncDirtyState();
});

const ddQuickEffort = new FlexokiDropdown($("ddQuickEffort"), (val) => {
  ddEffort.setValue(val, false);
  updatePersistentWarning();
  void saveQuickPatch({ effort: val.trim() });
});

const ddPolicy = new FlexokiDropdown($("ddPolicy"), () => syncDirtyState());
const ddSandbox = new FlexokiDropdown($("ddSandbox"), () => syncDirtyState());
const ddWait = new FlexokiDropdown($("ddWait"), () => syncDirtyState());

ddPolicy.setOptions(
  [
    { value: "on-request", label: "按需询问", tag: "推荐" },
    { value: "never", label: "从不询问" },
    { value: "untrusted", label: "未信任命令均询问" },
  ],
  "on-request"
);

ddSandbox.setOptions(
  [
    { value: "workspace-write", label: "工作区可写", tag: "推荐" },
    { value: "read-only", label: "只读模式" },
    { value: "danger-full-access", label: "完全放开" },
  ],
  "workspace-write"
);

ddWait.setOptions(WAIT_PRESETS, "120");

let bootDismissed = false;
const bootSafetyTimer = setTimeout(() => dismissBootOverlay(), 5000);

function setBootHint(msg: string) {
  if (!bootDismissed) elBootHint.textContent = msg;
}

function dismissBootOverlay() {
  if (bootDismissed) return;
  bootDismissed = true;
  clearTimeout(bootSafetyTimer);
  // 防止握手异常或超时兜底时仍停留在 surface-boot 隐藏态
  if (document.body.classList.contains("surface-boot")) {
    applySurfaceMode(surfaceMode);
  }
  elBootOverlay.classList.add("fade-out");
  setTimeout(() => {
    elBootOverlay.classList.add("gone");
  }, 190);
}

function applySurfaceMode(mode: "global" | "pane") {
  surfaceMode = mode;
  FlexokiDropdown.closeAll();
  closeScopeMenu();
  document.body.classList.remove("surface-boot");
  document.body.classList.toggle("surface-pane", mode === "pane");
  document.body.classList.toggle("surface-global", mode === "global");
  if (mode === "global") {
    stopPaneAutoRefresh();
    syncMainTabPanels();
  } else {
    schedulePaneAutoRefresh();
  }
  if (lastMonitor) {
    renderMonitor(lastMonitor);
  }
}

const TAB_TITLES: Record<string, string> = {
  usage: "用量统计",
  general: "常规",
  safety: "权限与保护",
  prompt: "提示词",
};

function syncMainTabPanels() {
  for (const b of tabButtons) b.classList.toggle("active", b.dataset.tab === activeMainTab);
  for (const p of tabPanels) p.classList.toggle("active", p.id === `panel-${activeMainTab}`);
  elMainPageTitle.textContent = TAB_TITLES[activeMainTab] || "常规";
  // 「用量统计」为只读统计页，隐藏右上角保存按钮组
  document.body.classList.toggle("hide-save", activeMainTab === "usage");
}

function switchPaneTab(tab: "main" | "quick") {
  activePaneTab = tab;
  FlexokiDropdown.closeAll();
  closeThreadCtxMenu();
  closeScopeMenu();
  hideTurnPopover();
  if (expandedTurnKey !== null) {
    expandedTurnKey = null;
    if (lastMonitor) renderPaneTurns(normalizePaneMonitorScope(lastMonitor));
  }
  for (const b of paneTabButtons) b.classList.toggle("active", b.dataset.panetab === tab);
  for (const p of paneTabPanels) p.classList.toggle("active", p.id === `panepanel-${tab}`);
  if (tab === "main") {
    schedulePaneAutoRefresh();
    if (Date.now() - lastPanePollAt > 3000) {
      void pollPaneMonitorSilent();
    }
  } else {
    stopPaneAutoRefresh();
  }
}

for (const btn of paneTabButtons) {
  btn.addEventListener("click", () => {
    const t = btn.dataset.panetab;
    if (t === "main" || t === "quick") {
      switchPaneTab(t);
    }
  });
}

btnPaneClearFilter.addEventListener("click", () => {
  selectedPaneThreadId = null;
  expandedTurnKey = null;
  syncPaneThreadSelectionUI();
  if (lastMonitor) {
    const norm = normalizePaneMonitorScope(lastMonitor);
    renderPaneTurns(norm);
  }
});

// 侧栏「对话 / 调用详情」可拖动分割条（按内容区百分比保存，换屏缩放不越界，双击恢复默认）
const PANE_SPLIT_KEY = "hip-agy-codex:pane-split-ratio";
const PANE_MIN_TOP_PX = 76;
const PANE_MIN_BOTTOM_PX = 110;
let paneSplitRatio: number | null = null;

function getPaneSplitMetrics() {
  const mainStyle = window.getComputedStyle(elPaneMain);
  const padY = (parseFloat(mainStyle.paddingTop) || 0) + (parseFloat(mainStyle.paddingBottom) || 0);
  const innerHeight = Math.max(1, elPaneMain.clientHeight - padY);
  const spStyle = window.getComputedStyle(elPaneSplitter);
  const splitterTotal =
    elPaneSplitter.offsetHeight +
    (parseFloat(spStyle.marginTop) || 0) +
    (parseFloat(spStyle.marginBottom) || 0);
  const maxTop = Math.max(PANE_MIN_TOP_PX, innerHeight - splitterTotal - PANE_MIN_BOTTOM_PX);
  return { innerHeight, maxTop };
}

function readSavedSplitRatio(): number | null {
  try {
    const raw = window.localStorage.getItem(PANE_SPLIT_KEY);
    if (!raw) return null;
    const val = Number(raw);
    return Number.isFinite(val) && val >= 0.06 && val <= 0.9 ? val : null;
  } catch {
    return null;
  }
}

function writeSavedSplitRatio(ratio: number | null) {
  try {
    if (ratio === null) window.localStorage.removeItem(PANE_SPLIT_KEY);
    else window.localStorage.setItem(PANE_SPLIT_KEY, ratio.toFixed(4));
  } catch {
    /* 沙盒 iframe 可能禁用 localStorage，忽略即可 */
  }
}

function applyPaneSplitRatio(ratio: number | null) {
  paneSplitRatio = ratio;
  if (ratio === null) {
    elPaneThreadsSection.classList.remove("custom-size");
    elPaneThreadsSection.style.removeProperty("--pane-threads-pct");
    elPaneSplitter.removeAttribute("aria-valuenow");
    return;
  }
  const clamped = Math.max(0.06, Math.min(0.9, ratio));
  paneSplitRatio = clamped;
  elPaneThreadsSection.style.setProperty("--pane-threads-pct", `${(clamped * 100).toFixed(2)}%`);
  elPaneThreadsSection.classList.add("custom-size");
  elPaneSplitter.setAttribute("aria-valuenow", String(Math.round(clamped * 100)));
}

applyPaneSplitRatio(readSavedSplitRatio());

let splitDragState: { pointerId: number; startY: number; startHeight: number; innerHeight: number; maxTop: number } | null = null;

elPaneSplitter.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  FlexokiDropdown.closeAll();
  closeThreadCtxMenu();
  const { innerHeight, maxTop } = getPaneSplitMetrics();
  splitDragState = {
    pointerId: e.pointerId,
    startY: e.clientY,
    startHeight: elPaneThreadsSection.getBoundingClientRect().height,
    innerHeight,
    maxTop,
  };
  elPaneSplitter.setPointerCapture(e.pointerId);
  elPaneSplitter.classList.add("dragging");
  document.body.classList.add("pane-resizing");
});

elPaneSplitter.addEventListener("pointermove", (e) => {
  if (!splitDragState || e.pointerId !== splitDragState.pointerId) return;
  const nextHeight = Math.max(
    PANE_MIN_TOP_PX,
    Math.min(splitDragState.maxTop, splitDragState.startHeight + (e.clientY - splitDragState.startY))
  );
  applyPaneSplitRatio(nextHeight / splitDragState.innerHeight);
});

function endPaneSplitDrag(e: PointerEvent) {
  if (!splitDragState || e.pointerId !== splitDragState.pointerId) return;
  if (elPaneSplitter.hasPointerCapture(e.pointerId)) {
    elPaneSplitter.releasePointerCapture(e.pointerId);
  }
  splitDragState = null;
  elPaneSplitter.classList.remove("dragging");
  document.body.classList.remove("pane-resizing");
  if (paneSplitRatio !== null) writeSavedSplitRatio(paneSplitRatio);
}

elPaneSplitter.addEventListener("pointerup", endPaneSplitDrag);
elPaneSplitter.addEventListener("pointercancel", endPaneSplitDrag);

elPaneSplitter.addEventListener("dblclick", () => {
  applyPaneSplitRatio(null);
  writeSavedSplitRatio(null);
});

elPaneSplitter.addEventListener("keydown", (e) => {
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    const { innerHeight, maxTop } = getPaneSplitMetrics();
    const curHeight = elPaneThreadsSection.getBoundingClientRect().height;
    const step = Math.max(20, Math.round(innerHeight * 0.04));
    const nextHeight = Math.max(PANE_MIN_TOP_PX, Math.min(maxTop, curHeight + (e.key === "ArrowDown" ? step : -step)));
    const nextRatio = nextHeight / innerHeight;
    applyPaneSplitRatio(nextRatio);
    writeSavedSplitRatio(nextRatio);
  } else if (e.key === "Enter" || e.key === "Home") {
    e.preventDefault();
    applyPaneSplitRatio(null);
    writeSavedSplitRatio(null);
  }
});

for (const btn of tabButtons) {
  btn.addEventListener("click", () => {
    FlexokiDropdown.closeAll();
    resetClearUsageArm();
    activeMainTab = btn.dataset.tab || "general";
    syncMainTabPanels();
    if (activeMainTab === "usage") {
      void refreshMonitorOnly();
    }
  });
}

function getUsageSinceTs(): number | undefined {
  if (activeUsageRange === "today") {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (activeUsageRange === "7d") return Date.now() - 7 * 86_400_000;
  if (activeUsageRange === "30d") return Date.now() - 30 * 86_400_000;
  return undefined;
}

function getGlobalMonitorArgs() {
  const sinceTs = getUsageSinceTs();
  return {
    pluginOnly: true,
    ...(sinceTs ? { sinceTs } : {}),
  };
}

function resetClearUsageArm() {
  clearUsageArmed = false;
  if (clearUsageTimer !== null) {
    clearTimeout(clearUsageTimer);
    clearUsageTimer = null;
  }
  elBtnClearUsageText.textContent = "清空记录";
  btnClearUsage.classList.remove("confirm");
}

for (const btn of usageRangeButtons) {
  btn.addEventListener("click", () => {
    const r = btn.dataset.urange;
    if (r !== "today" && r !== "7d" && r !== "30d" && r !== "all") return;
    resetClearUsageArm();
    if (r === activeUsageRange) return;
    const prevRange = activeUsageRange;
    activeUsageRange = r;
    const mySeq = ++usageRangeSeq;
    setSegmented(usageRangeButtons, "urange", activeUsageRange);
    void refreshMonitorOnly().then((ok) => {
      if (!ok && usageRangeSeq === mySeq) {
        activeUsageRange = prevRange;
        setSegmented(usageRangeButtons, "urange", activeUsageRange);
      }
    });
  });
}

btnClearUsage.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!clearUsageArmed) {
    clearUsageArmed = true;
    elBtnClearUsageText.textContent = "确认清空？";
    btnClearUsage.classList.add("confirm");
    if (clearUsageTimer !== null) clearTimeout(clearUsageTimer);
    clearUsageTimer = setTimeout(resetClearUsageArm, 4000);
    return;
  }
  resetClearUsageArm();
  void clearUsageLedger();
});

async function clearUsageLedger() {
  btnClearUsage.disabled = true;
  const reqUsageSeq = ++usageRangeSeq;
  const monSeq = monitorSequence.next();
  try {
    const res = await app.callServerTool({
      name: "app_clear_usage",
      arguments: getGlobalMonitorArgs(),
    });
    const sc = res.structuredContent as { ok?: boolean; cleared?: number; monitor?: MonitorState } | undefined;
    if (res.isError || !sc?.ok) {
      showFlash(elUsageFlash, "清空失败", true);
      return;
    }
    threadRecentOverrides.clear();
    threadTurnsSeq += 1;
    if (reqUsageSeq === usageRangeSeq && sc.monitor && monitorSequence.accept(monSeq)) {
      renderMonitor(sc.monitor);
    } else if (reqUsageSeq === usageRangeSeq) {
      await refreshMonitorOnly();
    }
    const n = typeof sc.cleared === "number" ? sc.cleared : 0;
    showFlash(elUsageFlash, n > 0 ? `已清空 ${n} 条记录` : "暂无可清空记录");
  } catch {
    showFlash(elUsageFlash, "清空失败", true);
  } finally {
    btnClearUsage.disabled = false;
  }
}

function formatTokens(n?: number | null): string {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function setSegmented(buttons: HTMLButtonElement[], attr: string, value: string) {
  for (const btn of buttons) {
    btn.classList.toggle("active", btn.dataset[attr] === value);
  }
}

function closeScopeMenu() {
  elPaneScopeMenu.classList.remove("open");
}

function getPaneScopeArgs() {
  if (paneProjectFilter === "__all__") return { project: "__all__", pluginOnly: true };
  if (paneProjectFilter) {
    return paneProjectFilter.cwd
      ? { cwd: paneProjectFilter.cwd, pluginOnly: true }
      : { project: paneProjectFilter.key, pluginOnly: true };
  }
  return { currentOnly: true, pluginOnly: true };
}

function normPathForCompare(p?: string | null): string {
  const c = (p || "").trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  return rawPlatform === "Windows" ? c.toLowerCase() : c;
}

function sameCwd(a?: string | null, b?: string | null): boolean {
  const na = normPathForCompare(a);
  const nb = normPathForCompare(b);
  return Boolean(na && nb && na === nb);
}

function sameProjectOption(a?: ProjectOption | null, b?: ProjectOption | null): boolean {
  if (!a || !b) return false;
  if (a.cwd && b.cwd) return sameCwd(a.cwd, b.cwd);
  return a.key === b.key;
}

function getMonitorProjectOptions(mon: MonitorState | null | undefined): ProjectOption[] {
  const base: ProjectOption[] =
    mon?.projectOptions && mon.projectOptions.length > 0
      ? [...mon.projectOptions]
      : (mon?.projects ?? []).map((p) => ({ key: p, label: p }));
  const fallbackName = (mon?.activeProject || mon?.currentProject || "").trim();
  if (fallbackName) {
    const exists = base.some((p) =>
      mon?.currentCwd && p.cwd ? sameCwd(p.cwd, mon.currentCwd) : p.label === fallbackName || p.key === fallbackName
    );
    if (!exists) {
      base.unshift({ key: fallbackName, label: fallbackName, ...(mon?.currentCwd ? { cwd: mon.currentCwd } : {}) });
    }
  }
  return base;
}

function resolveInitialProjectOption(mon: MonitorState | null | undefined): ProjectOption | null {
  if (!mon) return null;
  const options = getMonitorProjectOptions(mon);
  if (mon.currentCwd) {
    const byCwd = options.find((p) => sameCwd(p.cwd, mon.currentCwd));
    if (byCwd) return byCwd;
  }
  const name = (mon.activeProject || mon.currentProject || "").trim();
  if (!name) return null;
  return (
    options.find((p) => p.label === name || p.key === name) || {
      key: name,
      label: name,
      ...(mon.currentCwd ? { cwd: mon.currentCwd } : {}),
    }
  );
}

function openScopeMenu() {
  closeThreadCtxMenu();
  hideTurnPopover();
  FlexokiDropdown.closeAll();
  if (elPaneScopeMenu.classList.contains("open")) {
    closeScopeMenu();
    return;
  }
  const mon = lastMonitor;
  const projects = getMonitorProjectOptions(mon);
  const currentActiveOpt =
    paneProjectFilter === "__all__" ? null : paneProjectFilter || resolveInitialProjectOption(mon);
  elPaneScopeMenu.innerHTML = "";

  const addItem = (label: string, val: typeof paneProjectFilter, active: boolean, title?: string) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ctx-item${active ? " active-scope" : ""}`;
    btn.setAttribute("role", "menuitem");
    btn.textContent = label;
    if (title) btn.title = title;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeScopeMenu();
      if (!active) {
        paneScopeSeq++;
        paneProjectFilter = val;
        selectedPaneThreadId = null;
        expandedTurnKey = null;
        threadRecentOverrides.clear();
        void refreshMonitorOnly();
      }
    });
    elPaneScopeMenu.appendChild(btn);
  };

  for (const p of projects) {
    const isActive = sameProjectOption(currentActiveOpt, p);
    addItem(p.label, p, isActive, p.cwd || p.label);
  }
  if (projects.length > 0) {
    const sep = document.createElement("div");
    sep.className = "ctx-sep";
    elPaneScopeMenu.appendChild(sep);
  }
  addItem("全部项目", "__all__", paneProjectFilter === "__all__");

  elPaneScopeMenu.classList.add("open");
  const btnRect = btnPaneScope.getBoundingClientRect();
  const menuRect = elPaneScopeMenu.getBoundingClientRect();
  const x = Math.max(8, Math.min(btnRect.right - menuRect.width, window.innerWidth - menuRect.width - 8));
  const y = Math.max(8, Math.min(btnRect.bottom + 4, window.innerHeight - menuRect.height - 8));
  elPaneScopeMenu.style.left = `${x}px`;
  elPaneScopeMenu.style.top = `${y}px`;
}

btnPaneScope.addEventListener("click", (e) => {
  e.stopPropagation();
  openScopeMenu();
});

function closeThreadCtxMenu() {
  elCtxMenu.classList.remove("open");
  if (ctxTargetRowEl) {
    ctxTargetRowEl.classList.remove("ctx-active");
    ctxTargetRowEl = null;
  }
  ctxTargetThread = null;
  ctxDeleteArmed = false;
  btnCtxDelete.textContent = "删除会话";
  btnCtxDelete.classList.remove("confirm");
}

function openThreadCtxMenu(t: MonitorThreadItem, clientX: number, clientY: number, rowEl?: HTMLElement) {
  closeThreadCtxMenu();
  hideTurnPopover();
  FlexokiDropdown.closeAll();
  window.focus();
  ctxTargetThread = t;
  ctxTargetRowEl = rowEl ?? null;
  if (ctxTargetRowEl) ctxTargetRowEl.classList.add("ctx-active");

  btnCtxClose.style.display = t.loaded ? "flex" : "none";
  btnCtxClose.disabled = t.active;
  btnCtxClose.title = t.active ? "任务运行中，不可释放" : "";
  btnCtxArchive.disabled = t.active;
  btnCtxDelete.disabled = t.active;

  elCtxMenu.classList.add("open");
  const rect = elCtxMenu.getBoundingClientRect();
  const x = Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8));
  const y = Math.max(8, Math.min(clientY, window.innerHeight - rect.height - 8));
  elCtxMenu.style.left = `${x}px`;
  elCtxMenu.style.top = `${y}px`;
}

document.addEventListener("pointerdown", (e) => {
  const target = e.target as Node;
  if (!elCtxMenu.contains(target)) closeThreadCtxMenu();
  if (!elPaneScopeMenu.contains(target) && !btnPaneScope.contains(target)) closeScopeMenu();
  if (clearUsageArmed && !btnClearUsage.contains(target)) resetClearUsageArm();
});
document.addEventListener("contextmenu", (e) => {
  const target = e.target as HTMLElement | null;
  if (!elCtxMenu.contains(target) && !target?.closest?.(".thread-item")) {
    closeThreadCtxMenu();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeThreadCtxMenu();
    closeScopeMenu();
    hideTurnPopover();
    resetClearUsageArm();
  }
});
window.addEventListener("blur", () => {
  closeThreadCtxMenu();
  closeScopeMenu();
  hideTurnPopover();
  resetClearUsageArm();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    closeThreadCtxMenu();
    closeScopeMenu();
    hideTurnPopover();
    stopPaneAutoRefresh();
  } else if (surfaceMode === "pane" && activePaneTab === "main") {
    schedulePaneAutoRefresh();
    if (Date.now() - lastPanePollAt > 3000) {
      void pollPaneMonitorSilent();
    }
  }
});
elPaneThreadsScroll.addEventListener("scroll", () => {
  closeThreadCtxMenu();
  hideTurnPopover();
});
elPaneTurnsScroll.addEventListener("scroll", () => {
  closeThreadCtxMenu();
  hideTurnPopover();
});
window.addEventListener("scroll", () => {
  closeThreadCtxMenu();
  hideTurnPopover();
}, true);

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 沙盒 iframe 禁用 Clipboard API 时回退 execCommand */
  }
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta?.remove();
  }
}

async function copyThreadIdWithFeedback(threadId: string, btn?: HTMLElement) {
  const ok = await copyTextToClipboard(threadId);
  const flashEl = surfaceMode === "pane" ? elPaneFlash : elUsageFlash;
  if (!ok) {
    showFlash(flashEl, "复制失败", true);
    return;
  }
  showFlash(flashEl, "已复制 ID");
  if (btn?.classList.contains("td-copy-btn")) {
    btn.classList.add("copied");
    btn.textContent = "已复制";
    setTimeout(() => {
      btn.classList.remove("copied");
      btn.textContent = "复制 ID";
    }, 1200);
  }
}

btnCtxCopyId.addEventListener("click", (e) => {
  e.stopPropagation();
  const t = ctxTargetThread;
  closeThreadCtxMenu();
  if (t) void copyThreadIdWithFeedback(t.threadId);
});

btnCtxClose.addEventListener("click", (e) => {
  e.stopPropagation();
  const t = ctxTargetThread;
  closeThreadCtxMenu();
  if (t) void runThreadAction("close", t.threadId);
});

btnCtxArchive.addEventListener("click", (e) => {
  e.stopPropagation();
  const t = ctxTargetThread;
  closeThreadCtxMenu();
  if (t) void runThreadAction("archive", t.threadId);
});

btnCtxDelete.addEventListener("click", (e) => {
  e.stopPropagation();
  const t = ctxTargetThread;
  if (!t) return;
  if (!ctxDeleteArmed) {
    ctxDeleteArmed = true;
    btnCtxDelete.textContent = "确认永久删除";
    btnCtxDelete.classList.add("confirm");
    return;
  }
  closeThreadCtxMenu();
  void runThreadAction("delete", t.threadId);
});

function renderPaneQuotaBars(
  quota: QuotaSnapshot | null,
  guardPreview?: { threshold5h: number; thresholdWeekly: number }
) {
  elPaneQuotaBars.innerHTML = "";
  if (!quota || quota.windows.length === 0) {
    elPaneQuotaBars.classList.add("empty");
    elPaneQuotaBars.classList.remove("two-col");
    return;
  }
  elPaneQuotaBars.classList.remove("empty");
  elPaneQuotaBars.classList.toggle("two-col", quota.windows.length >= 2);

  const guard = guardPreview ?? quota.quotaGuard ?? { threshold5h: 0, thresholdWeekly: 0 };

  for (const w of quota.windows) {
    const th =
      w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720)
        ? guard.threshold5h
        : guard.thresholdWeekly;
    const health =
      w.remainingPercent <= Math.max(10, th)
        ? "err"
        : w.remainingPercent <= 25
          ? "warn"
          : "";

    const item = document.createElement("div");
    item.className = "pq-item";
    item.title = `${w.label} · 剩余 ${w.remainingPercent}%（已用 ${w.usedPercent}%）${w.resetsIn ? ` · ${w.resetsIn}重置` : ""}`;

    const top = document.createElement("div");
    top.className = "pq-top";
    const lbl = document.createElement("span");
    lbl.className = "pq-label";
    lbl.textContent = w.key === "5h" ? "5 小时" : w.key === "weekly" ? "周额度" : w.label;
    const val = document.createElement("span");
    val.className = `pq-val${health ? ` ${health}` : ""}`;
    val.textContent = `剩 ${w.remainingPercent}%`;
    top.append(lbl, val);

    const bar = document.createElement("div");
    bar.className = "pq-bar";
    const fill = document.createElement("div");
    fill.className = `pq-fill${health ? ` ${health}` : ""}`;
    fill.style.width = `${Math.max(0, Math.min(100, w.remainingPercent))}%`;
    bar.appendChild(fill);

    item.append(top, bar);
    elPaneQuotaBars.appendChild(item);
  }
}

function formatClockTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatRelTime(ts: number): string {
  if (!ts) return "";
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return "刚刚";
  if (sec < 3600) return `${Math.floor(sec / 60)}分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}小时前`;
  return `${Math.floor(sec / 86400)}天前`;
}

function formatSec(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatDuration(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = ms / 1000;
  if (totalSec < 10) return `${totalSec.toFixed(1)}s`;
  const sec = Math.round(totalSec);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h${remMin}m` : `${hrs}h`;
}

function formatShortEffort(effort?: string | null): string {
  if (!effort) return "";
  if (effort === "medium") return "med";
  if (effort === "persistent") return "24h";
  return effort;
}

function buildThreadRow(
  t: MonitorThreadItem,
  opts: { index?: number; inPane: boolean; selectable?: boolean; selected?: boolean; onSelect?: () => void }
): HTMLDivElement {
  const item = document.createElement("div");
  item.className = `thread-item${opts.selectable ? " pane-thread-row" : ""}${opts.selected ? " selected" : ""}`;
  item.dataset.threadId = t.threadId;
  if (opts.selectable && opts.onSelect) {
    item.addEventListener("click", opts.onSelect);
  }
  item.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openThreadCtxMenu(t, e.clientX, e.clientY, item);
  });

  if (typeof opts.index === "number" && opts.index > 0) {
    const idxEl = document.createElement("span");
    idxEl.className = "thread-idx";
    idxEl.textContent = String(opts.index).padStart(2, "0");
    item.appendChild(idxEl);
  }

  const main = document.createElement("div");
  main.className = "thread-main";

  const top = document.createElement("div");
  top.className = "thread-top";
  const title = document.createElement("span");
  title.className = "thread-title";
  title.textContent = t.title || t.project || t.threadId.slice(0, 12);
  top.appendChild(title);

  if (t.active) {
    const badge = document.createElement("span");
    badge.className = "thread-badge run";
    badge.textContent = "运行中";
    top.appendChild(badge);
  } else if (t.loaded) {
    const badge = document.createElement("span");
    badge.className = "thread-badge lock";
    badge.textContent = "已加载";
    badge.title = "插件的 Codex 进程已加载该会话，未检测到运行中的任务";
    top.appendChild(badge);
  }

  const sub = document.createElement("div");
  sub.className = "thread-sub";
  const appendSeg = (cls: string, text: string) => {
    const sp = document.createElement("span");
    sp.className = `ts-seg ${cls}`;
    sp.textContent = text;
    sub.appendChild(sp);
  };
  if (!opts.inPane && t.project && t.title && t.title !== t.project) {
    appendSeg("ts-proj", t.project);
  }
  const effShort = formatShortEffort(t.effort);
  if (t.model || effShort) {
    const mSeg = document.createElement("span");
    mSeg.className = "ts-seg ts-model";
    if (t.model) {
      const mName = document.createElement("span");
      mName.className = "ts-model-name";
      mName.textContent = t.model;
      mSeg.appendChild(mName);
    }
    if (effShort) {
      const mEff = document.createElement("span");
      mEff.className = "ts-eff";
      mEff.textContent = effShort;
      mSeg.appendChild(mEff);
    }
    sub.appendChild(mSeg);
  }
  if (t.turns > 0) appendSeg("ts-turns", `${t.turns}轮`);
  const tokStr = formatTokens(t.totalTokens);
  if (tokStr) appendSeg("ts-tok", tokStr);
  if (t.cacheRate !== null) appendSeg("ts-cache", `缓 ${t.cacheRate}%`);
  const rel = formatRelTime(t.updatedAt);
  if (rel) appendSeg("ts-time", rel);
  if (sub.childElementCount === 0) {
    appendSeg("ts-id", t.threadId.slice(0, 14));
  }

  main.append(top, sub);

  attachHoverPopover(
    main,
    () => !elCtxMenu.classList.contains("open"),
    () => populateThreadPopover(elTurnPopover, t)
  );

  item.appendChild(main);
  return item;
}

function turnRecordKey(r: TurnMetricRecord): string {
  return `${r.threadId}|${r.turnId}|${r.ts}`;
}

function hideTurnPopover() {
  if (turnHoverTimer !== null) {
    clearTimeout(turnHoverTimer);
    turnHoverTimer = null;
  }
  popoverAnchorEl = null;
  pendingPopoverAnchor = null;
  elTurnPopover.classList.remove("open");
  elTurnPopover.setAttribute("aria-hidden", "true");
}

function hidePopoverIfInside(container: HTMLElement) {
  if (
    (popoverAnchorEl && (!popoverAnchorEl.isConnected || container.contains(popoverAnchorEl))) ||
    (pendingPopoverAnchor && (!pendingPopoverAnchor.isConnected || container.contains(pendingPopoverAnchor)))
  ) {
    hideTurnPopover();
  }
}

function positionPopoverNearCursor(anchor: HTMLElement, clientX: number) {
  const rect = anchor.getBoundingClientRect();
  const popRect = elTurnPopover.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x = clientX + 14;
  if (x + popRect.width > vw - 8) {
    const leftSide = clientX - popRect.width - 14;
    x = leftSide >= 8 ? leftSide : clientX - popRect.width / 2;
  }
  x = Math.max(8, Math.min(x, vw - popRect.width - 8));

  const preferTop = rect.top - popRect.height - 8;
  const preferBottom = rect.bottom + 8;
  const inUpperHalf = rect.top < vh * 0.45;
  const y = inUpperHalf
    ? preferBottom + popRect.height <= vh - 8
      ? preferBottom
      : Math.max(8, preferTop)
    : preferTop >= 8
      ? preferTop
      : Math.min(preferBottom, Math.max(8, vh - popRect.height - 8));
  elTurnPopover.style.left = `${Math.round(x)}px`;
  elTurnPopover.style.top = `${Math.round(y)}px`;
}

function openPopoverForAnchor(anchor: HTMLElement, clientX: number, renderContent: () => void) {
  renderContent();
  popoverAnchorEl = anchor;
  popoverPointerX = clientX;
  elTurnPopover.classList.add("open");
  elTurnPopover.setAttribute("aria-hidden", "false");
  positionPopoverNearCursor(anchor, clientX);
}

function attachHoverPopover(anchor: HTMLElement, canShow: () => boolean, renderContent: () => void) {
  anchor.addEventListener("mouseenter", (e) => {
    if (!canShow()) return;
    popoverPointerX = e.clientX;
    if (turnHoverTimer !== null) {
      clearTimeout(turnHoverTimer);
      turnHoverTimer = null;
    }
    if (elTurnPopover.classList.contains("open")) {
      pendingPopoverAnchor = null;
      openPopoverForAnchor(anchor, popoverPointerX, renderContent);
      return;
    }
    pendingPopoverAnchor = anchor;
    turnHoverTimer = setTimeout(() => {
      turnHoverTimer = null;
      pendingPopoverAnchor = null;
      if (anchor.isConnected && canShow()) openPopoverForAnchor(anchor, popoverPointerX, renderContent);
    }, 160);
  });
  anchor.addEventListener("mousemove", (e) => {
    popoverPointerX = e.clientX;
    if (popoverAnchorEl === anchor && elTurnPopover.classList.contains("open")) {
      positionPopoverNearCursor(anchor, e.clientX);
    }
  });
  anchor.addEventListener("mouseleave", () => {
    if (popoverAnchorEl === anchor || pendingPopoverAnchor === anchor) {
      hideTurnPopover();
    }
  });
}

function populateThreadPopover(container: HTMLElement, t: MonitorThreadItem) {
  container.innerHTML = "";
  const head = document.createElement("div");
  head.className = "td-head";
  const title = document.createElement("div");
  title.className = "td-title-wrap";
  title.textContent = t.title || t.project || t.threadId;
  head.appendChild(title);
  if (t.active || t.loaded) {
    const badge = document.createElement("span");
    badge.className = `thread-badge ${t.active ? "run" : "lock"}`;
    badge.textContent = t.active ? "运行中" : "已加载";
    head.appendChild(badge);
  }
  container.appendChild(head);

  const grid = document.createElement("div");
  grid.className = "td-grid cols-4";
  const addCell = (k: string, v: string, cls = "") => {
    const cell = document.createElement("div");
    cell.className = "td-cell";
    const ke = document.createElement("span");
    ke.className = "td-k";
    ke.textContent = k;
    const ve = document.createElement("span");
    ve.className = `td-v${cls ? ` ${cls}` : ""}`;
    ve.textContent = v;
    cell.append(ke, ve);
    grid.appendChild(cell);
  };

  const cacheCls = t.cacheRate !== null ? (t.cacheRate >= 80 ? "ok" : t.cacheRate >= 40 ? "warn" : "muted") : "empty";
  const effShort = formatShortEffort(t.effort);
  const modelLabel = t.model ? (effShort ? `${t.model} ${effShort}` : t.model) : "";
  addCell("轮次", t.turns > 0 ? `${t.turns}轮` : "-", t.turns > 0 ? "" : "empty");
  addCell("消耗", formatTokens(t.totalTokens) || "0", t.totalTokens > 0 ? "" : "empty");
  addCell("缓存", t.cacheRate !== null ? `${t.cacheRate}%` : "-", cacheCls);
  addCell("耗时", t.totalDurationMs ? formatDuration(t.totalDurationMs) : "-", t.totalDurationMs ? "muted" : "empty");
  container.appendChild(grid);

  const meta = document.createElement("div");
  meta.className = "td-meta-list";
  const addMeta = (k: string, v: string) => {
    if (!v) return;
    const row = document.createElement("div");
    row.className = "td-meta-row";
    const ke = document.createElement("span");
    ke.className = "td-meta-k";
    ke.textContent = k;
    const ve = document.createElement("span");
    ve.className = "td-meta-v";
    ve.textContent = v;
    row.append(ke, ve);
    meta.appendChild(row);
  };
  addMeta("模型", modelLabel);
  addMeta("目录", t.cwd || t.project);
  addMeta("ID", t.threadId);
  container.appendChild(meta);
}

function populateModelPopover(container: HTMLElement, m: ModelUsageStat) {
  container.innerHTML = "";
  const head = document.createElement("div");
  head.className = "td-head";
  const title = document.createElement("div");
  title.className = "td-title";
  const mSpan = document.createElement("span");
  mSpan.className = "td-title-model";
  mSpan.textContent = m.model;
  title.appendChild(mSpan);
  const effShort = formatShortEffort(m.effort);
  if (effShort) {
    const eSpan = document.createElement("span");
    eSpan.className = "effort-tag";
    eSpan.textContent = effShort;
    title.appendChild(eSpan);
  }
  const turnsEl = document.createElement("span");
  turnsEl.className = "td-time";
  turnsEl.textContent = `${m.turns}轮`;
  head.append(title, turnsEl);
  container.appendChild(head);

  const grid = document.createElement("div");
  grid.className = "td-grid";
  const addCell = (k: string, v: string, cls = "", kExtra?: { text: string; cls?: string }) => {
    const cell = document.createElement("div");
    cell.className = "td-cell";
    const ke = document.createElement("span");
    ke.className = "td-k";
    ke.textContent = k;
    if (kExtra) {
      const sp = document.createElement("span");
      sp.className = `td-k-pct${kExtra.cls ? ` ${kExtra.cls}` : ""}`;
      sp.textContent = kExtra.text;
      ke.appendChild(sp);
    }
    const ve = document.createElement("span");
    ve.className = `td-v${cls ? ` ${cls}` : ""}`;
    ve.textContent = v;
    cell.append(ke, ve);
    grid.appendChild(cell);
  };
  const cacheCls = m.cacheRate !== null ? (m.cacheRate >= 80 ? "ok" : m.cacheRate >= 40 ? "warn" : "muted") : "empty";
  addCell("输入", formatTokens(m.inputTokens) || "0", m.inputTokens > 0 ? "" : "empty");
  addCell("缓存", formatTokens(m.cachedTokens) || "0", m.cachedTokens > 0 ? cacheCls : "empty", m.cacheRate !== null ? { text: `${m.cacheRate}%`, cls: cacheCls } : undefined);
  addCell("输出", formatTokens(m.outputTokens) || "0", m.outputTokens > 0 ? "" : "empty");
  addCell("总消耗", formatTokens(m.totalTokens) || "0", m.totalTokens > 0 ? "" : "empty");
  addCell("均首字", formatSec(m.avgTtftMs), m.avgTtftMs !== null ? "muted" : "empty");
  addCell("均速", m.avgTokPerSec !== null ? `${m.avgTokPerSec} tok/s` : "-", m.avgTokPerSec !== null ? "" : "empty");
  container.appendChild(grid);
}

function populateTurnDetailContainer(
  container: HTMLElement,
  r: TurnMetricRecord,
  opts: { interactive?: boolean; hint?: string }
) {
  container.innerHTML = "";
  const head = document.createElement("div");
  head.className = "td-head";

  const title = document.createElement("div");
  title.className = "td-title";
  const mSpan = document.createElement("span");
  mSpan.className = "td-title-model";
  mSpan.textContent = r.model;
  title.appendChild(mSpan);
  const effShort = formatShortEffort(r.effort);
  if (effShort) {
    const eSpan = document.createElement("span");
    eSpan.className = "effort-tag";
    eSpan.textContent = effShort;
    title.appendChild(eSpan);
  }

  const headRight = document.createElement("div");
  headRight.className = "td-head-right";
  const timeEl = document.createElement("span");
  timeEl.className = "td-time";
  timeEl.textContent = formatClockTime(r.ts);
  headRight.appendChild(timeEl);

  if (opts.interactive && r.threadId) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "td-copy-btn";
    copyBtn.textContent = "复制 ID";
    copyBtn.title = r.threadId;
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void copyThreadIdWithFeedback(r.threadId, copyBtn);
    });
    headRight.appendChild(copyBtn);
  }

  head.append(title, headRight);

  const grid = document.createElement("div");
  grid.className = "td-grid";
  const addCell = (k: string, v: string, cls = "", kExtra?: { text: string; cls?: string }) => {
    const cell = document.createElement("div");
    cell.className = "td-cell";
    const ke = document.createElement("span");
    ke.className = "td-k";
    ke.textContent = k;
    if (kExtra) {
      const sp = document.createElement("span");
      sp.className = `td-k-pct${kExtra.cls ? ` ${kExtra.cls}` : ""}`;
      sp.textContent = kExtra.text;
      ke.appendChild(sp);
    }
    const ve = document.createElement("span");
    ve.className = `td-v${cls ? ` ${cls}` : ""}`;
    ve.textContent = v;
    cell.append(ke, ve);
    grid.appendChild(cell);
  };

  const cacheCls = r.cacheRate !== null ? (r.cacheRate >= 80 ? "ok" : r.cacheRate >= 40 ? "warn" : "muted") : "empty";
  addCell("输入", formatTokens(r.inputTokens) || "0", r.inputTokens > 0 ? "" : "empty");
  addCell(
    "缓存",
    formatTokens(r.cachedTokens) || "0",
    r.cachedTokens > 0 ? cacheCls : "empty",
    r.cacheRate !== null ? { text: `${r.cacheRate}%`, cls: cacheCls } : undefined
  );
  addCell("输出", formatTokens(r.outputTokens) || "0", r.outputTokens > 0 ? "" : "empty");
  addCell("耗时", formatDuration(r.durationMs), r.durationMs > 0 ? "" : "empty");
  addCell("首字", formatSec(r.ttftMs), r.ttftMs !== null ? "muted" : "empty");
  addCell("速度", r.tokPerSec !== null ? `${r.tokPerSec} tok/s` : "-", r.tokPerSec !== null ? "" : "empty");

  container.append(head, grid);

  if (opts.hint) {
    const hintEl = document.createElement("div");
    hintEl.className = "td-hint";
    hintEl.textContent = opts.hint;
    container.appendChild(hintEl);
  }
}

function syncPaneThreadSelectionUI() {
  for (const el of Array.from(elPaneThreadsScroll.children)) {
    if (el instanceof HTMLElement) {
      el.classList.toggle("selected", Boolean(selectedPaneThreadId && el.dataset.threadId === selectedPaneThreadId));
    }
  }
}

function renderPaneTurns(mon: MonitorState) {
  const visibleThreadIds = new Set(mon.threads.map((t) => t.threadId));
  const focusedThread = selectedPaneThreadId ? mon.threads.find((t) => t.threadId === selectedPaneThreadId) : null;
  let overrideRecords: TurnMetricRecord[] | null = null;
  if (selectedPaneThreadId) {
    const cached = threadRecentOverrides.get(selectedPaneThreadId);
    if (!focusedThread || focusedThread.turns <= 0) {
      if (cached) threadRecentOverrides.delete(selectedPaneThreadId);
      threadTurnsSeq += 1;
    } else if (cached && cached.turns === focusedThread.turns && cached.updatedAt === focusedThread.updatedAt) {
      overrideRecords = cached.records;
    } else if (cached) {
      threadRecentOverrides.delete(selectedPaneThreadId);
    }
  }
  const visibleTurns = selectedPaneThreadId
    ? (overrideRecords ?? (focusedThread && focusedThread.turns > 0 ? mon.usage.recent.filter((r) => r.threadId === selectedPaneThreadId) : []))
    : mon.usage.recent.filter((r) => visibleThreadIds.has(r.threadId));

  const turnsSig = JSON.stringify([
    paneScopeSeq,
    selectedPaneThreadId,
    expandedTurnKey,
    selectedPaneThreadId
      ? focusedThread
        ? [focusedThread.threadId, focusedThread.turns, focusedThread.totalTokens, focusedThread.totalDurationMs, focusedThread.cacheRate]
        : null
      : mon.threads.map((t) => [t.threadId, t.turns, t.totalTokens]),
    visibleTurns.length,
    visibleTurns[0],
    visibleTurns.length > 0 ? visibleTurns[visibleTurns.length - 1]?.ts : 0,
  ]);
  if (turnsSig === lastPaneTurnsSig) return;
  lastPaneTurnsSig = turnsSig;
  hidePopoverIfInside(elPaneTurnsScroll);

  elPaneDetailsLabel.textContent = "调用详情";
  btnPaneClearFilter.style.display = focusedThread ? "inline-flex" : "none";

  const sumParts: string[] = [];
  if (focusedThread) {
    const fTok = formatTokens(focusedThread.totalTokens);
    if (fTok) sumParts.push(fTok);
    if (focusedThread.cacheRate !== null) sumParts.push(`缓 ${focusedThread.cacheRate}%`);
    const fDurMs =
      focusedThread.totalDurationMs && focusedThread.totalDurationMs > 0
        ? focusedThread.totalDurationMs
        : visibleTurns.reduce((acc, r) => acc + Math.max(0, r.durationMs), 0);
    if (fDurMs > 0) {
      const durStr = formatDuration(fDurMs);
      sumParts.push(focusedThread.turns > 1 ? `共 ${durStr}` : durStr);
    }
  } else if (visibleTurns.length > 0) {
    let tokSum = 0;
    let inSum = 0;
    let cacheSum = 0;
    let durSum = 0;
    for (const r of visibleTurns) {
      tokSum += r.totalTokens;
      inSum += r.inputTokens;
      cacheSum += r.cachedTokens;
      if (r.durationMs > 0) durSum += r.durationMs;
    }
    const totStr = formatTokens(tokSum);
    if (totStr) sumParts.push(totStr);
    if (inSum > 0) sumParts.push(`缓 ${Math.round((cacheSum / inSum) * 1000) / 10}%`);
    if (durSum > 0) {
      const durStr = formatDuration(durSum);
      sumParts.push(visibleTurns.length > 1 ? `共 ${durStr}` : durStr);
    }
  }
  elPaneTurnsSummary.textContent = sumParts.join(" · ");

  const prevTurnsScroll = elPaneTurnsScroll.scrollTop;
  elPaneTurnsScroll.innerHTML = "";
  if (visibleTurns.length === 0) {
    elPaneTurnsScroll.innerHTML = `<div class="m-empty">${focusedThread ? "暂无调用记录" : "发起对话后显示"}</div>`;
  } else {
    const tbl = document.createElement("table");
    tbl.className = "m-table";
    tbl.innerHTML = `<thead><tr><th class="col-idx">#</th><th>时间</th><th>模型</th><th class="num col-p4">首字</th><th class="num col-p2">耗时</th><th class="num">缓存</th><th class="num col-p3">速度</th><th class="num">消耗</th></tr></thead>`;
    const tbody = document.createElement("tbody");
    for (let idx = 0; idx < visibleTurns.length; idx++) {
      const r = visibleTurns[idx];
      const rKey = turnRecordKey(r);
      const isExpanded = expandedTurnKey === rKey;
      const tr = document.createElement("tr");
      tr.className = `turn-row${isExpanded ? " expanded" : ""}`;
      attachHoverPopover(
        tr,
        () => expandedTurnKey !== rKey,
        () => populateTurnDetailContainer(elTurnPopover, r, { interactive: false, hint: "左键固定详情" })
      );
      tr.addEventListener("click", () => {
        hideTurnPopover();
        expandedTurnKey = expandedTurnKey === rKey ? null : rKey;
        if (lastMonitor) renderPaneTurns(normalizePaneMonitorScope(lastMonitor));
      });

      const tdIdx = document.createElement("td");
      tdIdx.className = "col-idx";
      tdIdx.textContent = String(idx + 1);

      const fullTime = formatClockTime(r.ts);
      const tdTime = document.createElement("td");
      tdTime.className = "col-time muted";
      const spFull = document.createElement("span");
      spFull.className = "time-full";
      spFull.textContent = fullTime;
      const spShort = document.createElement("span");
      spShort.className = "time-short";
      spShort.textContent = fullTime.slice(0, 5);
      tdTime.append(spFull, spShort);

      const tdModel = document.createElement("td");
      tdModel.className = "model-cell";
      const mWrap = document.createElement("span");
      mWrap.className = "model-wrap";
      const mName = document.createElement("span");
      mName.className = "model-name";
      mName.textContent = r.model;
      mWrap.appendChild(mName);
      const effShort = formatShortEffort(r.effort);
      if (effShort) {
        const mEff = document.createElement("span");
        mEff.className = "effort-tag";
        mEff.textContent = effShort;
        mWrap.appendChild(mEff);
      }
      tdModel.appendChild(mWrap);

      const ttftText = formatSec(r.ttftMs);
      const tdTtft = document.createElement("td");
      tdTtft.className = `num ${ttftText === "-" ? "empty-val" : "muted"} col-p4`;
      tdTtft.textContent = ttftText;

      const durText = formatDuration(r.durationMs);
      const tdDur = document.createElement("td");
      tdDur.className = `num ${durText === "-" ? "empty-val" : "muted"} col-p2`;
      tdDur.textContent = durText;

      const tdCache = document.createElement("td");
      tdCache.className = `num${r.cacheRate !== null ? (r.cacheRate >= 80 ? " cache-hi" : r.cacheRate >= 40 ? " cache-mid" : " muted") : " empty-val"}`;
      tdCache.textContent = r.cacheRate !== null ? `${r.cacheRate}%` : "-";

      const tdSpeed = document.createElement("td");
      tdSpeed.className = `num ${r.tokPerSec !== null ? "muted" : "empty-val"} col-p3`;
      tdSpeed.textContent = r.tokPerSec !== null ? `${r.tokPerSec} tok/s` : "-";

      const tokText = formatTokens(r.totalTokens) || "0";
      const tdTok = document.createElement("td");
      tdTok.className = `num ${r.totalTokens > 0 ? "val-primary" : "empty-val"}`;
      tdTok.textContent = tokText;

      tr.append(tdIdx, tdTime, tdModel, tdTtft, tdDur, tdCache, tdSpeed, tdTok);
      tbody.appendChild(tr);

      if (isExpanded) {
        const dTr = document.createElement("tr");
        dTr.className = "turn-detail-row";
        const dTd = document.createElement("td");
        dTd.colSpan = 8;
        const card = document.createElement("div");
        card.className = "turn-detail-card";
        populateTurnDetailContainer(card, r, { interactive: true });
        dTd.appendChild(card);
        dTr.appendChild(dTd);
        tbody.appendChild(dTr);
      }
    }
    tbl.appendChild(tbody);
    elPaneTurnsScroll.appendChild(tbl);
    elPaneTurnsScroll.scrollTop = prevTurnsScroll;
  }
}

function normalizePaneMonitorScope(mon: MonitorState): MonitorState {
  const baseThreads = mon.pluginOnly ? mon.threads : mon.threads.filter((t) => t.turns > 0 || t.active);
  // 首次快开快照未带服务端过滤时，先按当前项目在客户端对齐，避免首帧闪现其他项目或 Codex 原生会话
  if (paneProjectFilter === null && mon.activeProject == null) {
    const target = (mon.currentProject || "").trim();
    if (!target) {
      // 尚未识别到当前项目且仍在首次水合时，不把全局对话闪到侧栏，等正式过滤结果返回
      if (!hasHydratedOnce) {
        return { ...mon, threads: [], usage: { ...mon.usage, recent: [] } };
      }
      return { ...mon, threads: baseThreads };
    }
    const key = (s: string) => (rawPlatform === "Windows" ? s.toLowerCase() : s);
    const matches = (item: { cwd: string; project: string }) =>
      mon.currentCwd && item.cwd ? sameCwd(item.cwd, mon.currentCwd) : key(item.project) === key(target);
    const filteredThreads = baseThreads.filter(matches);
    const filteredRecent = mon.usage.recent.filter(matches);
    return {
      ...mon,
      activeProject: target,
      threads: filteredThreads,
      usage: { ...mon.usage, recent: filteredRecent },
    };
  }
  return baseThreads === mon.threads ? mon : { ...mon, threads: baseThreads };
}

function renderPaneScopeButton(mon: MonitorState) {
  const options = getMonitorProjectOptions(mon);
  const active = mon.activeProject || mon.currentProject || "";
  const showSwitcher = Boolean(active || options.length > 0 || paneProjectFilter !== null);
  if (!showSwitcher) {
    btnPaneScope.style.display = "none";
    return;
  }
  const curOpt = mon.currentCwd ? options.find((p) => sameCwd(p.cwd, mon.currentCwd)) : undefined;
  const label =
    paneProjectFilter === "__all__"
      ? "全部项目"
      : paneProjectFilter?.label || curOpt?.label || mon.activeProject || mon.currentProject || "全部项目";
  btnPaneScope.innerHTML = "";
  const sp = document.createElement("span");
  sp.className = "scope-btn-label";
  sp.textContent = label;
  const caret = document.createElement("span");
  caret.className = "scope-caret";
  caret.textContent = "▾";
  btnPaneScope.append(sp, caret);
  btnPaneScope.style.display = "inline-flex";
}

function renderPaneMonitor(rawMon: MonitorState) {
  const mon = normalizePaneMonitorScope(rawMon);
  // 首次完整水合完成后锁定初始项目，避免多项目并行时后台其他项目的 Codex 调用导致侧栏自动跳切
  if (hasHydratedOnce && paneProjectFilter === null) {
    const initOpt = resolveInitialProjectOption(mon);
    if (initOpt) paneProjectFilter = initOpt;
  }
  if (selectedPaneThreadId && !mon.threads.some((t) => t.threadId === selectedPaneThreadId)) {
    selectedPaneThreadId = null;
    expandedTurnKey = null;
  }

  const threadsSig = JSON.stringify([
    paneScopeSeq, mon.currentCwd, mon.currentProject, mon.activeProject, mon.projectOptions, selectedPaneThreadId, hasHydratedOnce,
    mon.threads.map((t) => ({ ...t, updatedAt: formatRelTime(t.updatedAt) })),
  ]);
  if (threadsSig !== lastPaneThreadsSig) {
    renderPaneThreads(mon);
    lastPaneThreadsSig = threadsSig;
  }
  renderPaneTurns(mon);
  maybeFetchSelectedThreadTurns(mon);
  schedulePaneAutoRefresh();
}

function renderPaneThreads(mon: MonitorState) {
  renderPaneScopeButton(mon);
  hidePopoverIfInside(elPaneThreadsScroll);
  const prevThreadScroll = elPaneThreadsScroll.scrollTop;
  elPaneThreadsScroll.innerHTML = "";
  if (mon.threads.length > 0) {
    elPaneThreadsSection.classList.remove("empty-threads");
    for (let idx = 0; idx < mon.threads.length; idx++) {
      const t = mon.threads[idx];
      elPaneThreadsScroll.appendChild(
        buildThreadRow(t, {
          index: idx + 1,
          inPane: true,
          selectable: true,
          selected: selectedPaneThreadId === t.threadId,
          onSelect: () => {
            if (selectedPaneThreadId === t.threadId) return;
            selectedPaneThreadId = t.threadId;
            expandedTurnKey = null;
            syncPaneThreadSelectionUI();
            const latest = normalizePaneMonitorScope(lastMonitor!);
            renderPaneTurns(latest);
            maybeFetchSelectedThreadTurns(latest);
          },
        })
      );
    }
    elPaneThreadsScroll.scrollTop = prevThreadScroll;
  } else {
    elPaneThreadsSection.classList.add("empty-threads");
    const emptyMsg = !hasHydratedOnce ? "同步中..." : "暂无活跃对话";
    elPaneThreadsScroll.innerHTML = `<div class="pane-threads-empty">${emptyMsg}</div>`;
  }
}

function renderGlobalUsage(mon: MonitorState) {
  const totals = mon.usage.totals;
  elUsageTotalLine.innerHTML = "";
  const addKpi = (label: string, val: string, cls = "") => {
    const box = document.createElement("div");
    box.className = "kpi-item";
    const lb = document.createElement("span");
    lb.className = "kpi-label";
    lb.textContent = label;
    const vl = document.createElement("span");
    vl.className = `kpi-val${cls ? ` ${cls}` : ""}`;
    vl.textContent = val;
    box.append(lb, vl);
    elUsageTotalLine.appendChild(box);
  };
  addKpi("调用次数", String(totals.turns));
  addKpi("涉及对话", String(totals.threadCount));
  addKpi("累计消耗", formatTokens(totals.totalTokens) || "0");
  addKpi("平均缓存", totals.cacheRate !== null ? `${totals.cacheRate}%` : "-", totals.cacheRate !== null && totals.cacheRate >= 80 ? "ok" : "");

  hidePopoverIfInside(elUsageModelsWrap);
  elUsageModelsWrap.innerHTML = "";
  if (mon.usage.byModel.length === 0) {
    elUsageModelsWrap.innerHTML = `<div class="m-empty">暂无记录</div>`;
  } else {
    const tbl = document.createElement("table");
    tbl.className = "m-table";
    tbl.innerHTML = `<thead><tr><th>模型</th><th class="num">轮次</th><th class="num">缓存</th><th class="num">消耗</th></tr></thead>`;
    const tbody = document.createElement("tbody");
    for (const m of mon.usage.byModel) {
      const tr = document.createElement("tr");
      attachHoverPopover(
        tr,
        () => !elCtxMenu.classList.contains("open"),
        () => populateModelPopover(elTurnPopover, m)
      );

      const tdModel = document.createElement("td");
      tdModel.className = "model-cell";
      const mWrap = document.createElement("span");
      mWrap.className = "model-wrap";
      const mName = document.createElement("span");
      mName.className = "model-name";
      mName.textContent = m.model;
      mWrap.appendChild(mName);
      const effShort = formatShortEffort(m.effort);
      if (effShort) {
        const mEff = document.createElement("span");
        mEff.className = "effort-tag";
        mEff.textContent = effShort;
        mWrap.appendChild(mEff);
      }
      tdModel.appendChild(mWrap);

      const tdTurns = document.createElement("td");
      tdTurns.className = "num muted";
      tdTurns.textContent = String(m.turns);

      const tdCache = document.createElement("td");
      tdCache.className = `num${m.cacheRate !== null ? (m.cacheRate >= 80 ? " cache-hi" : m.cacheRate >= 40 ? " cache-mid" : " muted") : " empty-val"}`;
      tdCache.textContent = m.cacheRate !== null ? `${m.cacheRate}%` : "-";

      const tdTotal = document.createElement("td");
      tdTotal.className = `num ${m.totalTokens > 0 ? "val-primary" : "empty-val"}`;
      tdTotal.textContent = formatTokens(m.totalTokens) || "0";

      tr.append(tdModel, tdTurns, tdCache, tdTotal);
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    elUsageModelsWrap.appendChild(tbl);
  }

  hidePopoverIfInside(elUsageThreadsList);
  elUsageThreadsList.innerHTML = "";
  const pluginThreads = mon.pluginOnly
    ? mon.threads
    : mon.threads.filter((t) => t.turns > 0 || t.active);
  if (pluginThreads.length === 0) {
    elUsageThreadsList.innerHTML = `<div class="m-empty">暂无会话</div>`;
  } else {
    for (let idx = 0; idx < pluginThreads.length; idx++) {
      elUsageThreadsList.appendChild(buildThreadRow(pluginThreads[idx], { index: idx + 1, inPane: false }));
    }
  }
}

function renderMonitor(mon: MonitorState | null) {
  lastMonitor = mon;
  closeThreadCtxMenu();
  if (!mon) {
    if (surfaceMode === "pane") {
      lastPaneThreadsSig = lastPaneTurnsSig = "";
      btnPaneScope.style.display = "none";
      elPaneThreadsSection.classList.add("empty-threads");
      elPaneThreadsScroll.innerHTML = `<div class="pane-threads-empty">加载中...</div>`;
      elPaneDetailsLabel.textContent = "调用详情";
      elPaneTurnsSummary.textContent = "";
      elPaneTurnsScroll.innerHTML = `<div class="m-empty">发起 Codex 对话后自动记录详情</div>`;
    } else {
      elUsageTotalLine.textContent = "暂无调用记录";
      elUsageModelsWrap.innerHTML = `<div class="m-empty">暂无模型消耗记录</div>`;
      elUsageThreadsList.innerHTML = `<div class="m-empty">暂无最近会话</div>`;
    }
    return;
  }

  // 按当前可见表面渲染，避免在隐藏表面创建上千个无用 DOM 节点
  if (surfaceMode === "pane") {
    renderPaneMonitor(mon);
  } else {
    renderGlobalUsage(mon);
  }
}

async function fetchThreadTurns({ threadId, turns, updatedAt }: MonitorThreadItem) {
  const scopeSeq = paneScopeSeq;
  const seq = ++threadTurnsSeq;
  try {
    const res = await app.callServerTool({
      name: "app_get_monitor",
      arguments: { threadId, limit: 200, recentOnly: true, ...getPaneScopeArgs() },
    });
    if (seq !== threadTurnsSeq || scopeSeq !== paneScopeSeq) return;
    const sc = res.structuredContent as { usage?: { recent?: TurnMetricRecord[] } } | undefined;
    if (sc?.usage?.recent) {
      threadRecentOverrides.set(threadId, { turns, updatedAt, records: sc.usage.recent });
      if (selectedPaneThreadId === threadId && lastMonitor && surfaceMode === "pane") {
        renderPaneTurns(normalizePaneMonitorScope(lastMonitor));
      }
    }
  } catch {
    /* 保持现有列表 */
  }
}

function maybeFetchSelectedThreadTurns(mon: MonitorState) {
  if (!selectedPaneThreadId) return;
  const target = mon.threads.find((t) => t.threadId === selectedPaneThreadId);
  if (!target || target.turns <= 0) return;
  const cached = threadRecentOverrides.get(target.threadId);
  if (cached && cached.turns === target.turns && cached.updatedAt === target.updatedAt) return;
  const localCount = mon.usage.recent.filter((r) => r.threadId === target.threadId).length;
  if (cached || localCount < Math.min(target.turns, 200)) {
    void fetchThreadTurns(target);
  }
}

function stopPaneAutoRefresh() {
  if (paneAutoTimer !== null) {
    clearTimeout(paneAutoTimer);
    paneAutoTimer = null;
  }
}

function schedulePaneAutoRefresh() {
  stopPaneAutoRefresh();
  if (surfaceMode !== "pane" || activePaneTab !== "main" || document.visibilityState !== "visible") {
    return;
  }
  const interval = lastMonitor && lastMonitor.activeCount > 0 ? PANE_POLL_ACTIVE_MS : PANE_POLL_IDLE_MS;
  paneAutoTimer = setTimeout(() => {
    paneAutoTimer = null;
    void pollPaneMonitorSilent();
  }, interval);
}

function isPaneInteractionBusy(): boolean {
  if (splitDragState !== null) return true;
  if (elCtxMenu.classList.contains("open") || elPaneScopeMenu.classList.contains("open")) return true;
  for (const inst of FlexokiDropdown.instances) {
    // 若用户正打开下拉菜单，延后本轮自动刷新
    const root = (inst as unknown as { root?: HTMLElement }).root;
    if (root?.classList.contains("open")) return true;
  }
  return false;
}

async function pollPaneMonitorSilent() {
  if (surfaceMode !== "pane" || activePaneTab !== "main" || document.visibilityState !== "visible") {
    stopPaneAutoRefresh();
    return;
  }
  if (monitorSequence.busy || inFlightRefresh || inFlightPanePoll || isPaneInteractionBusy()) {
    schedulePaneAutoRefresh();
    return;
  }
  const now = Date.now();
  // 连续可见每 60 秒温和同步一次远端额度倒计时，其余全部走纯本地内存与管道（0 外网）
  if (hasHydratedOnce && now - lastFullQuotaSyncAt >= PANE_QUOTA_SYNC_MS) {
    lastFullQuotaSyncAt = now;
    lastPanePollAt = now;
    await refreshFromServer({ silent: true });
    schedulePaneAutoRefresh();
    return;
  }
  lastPanePollAt = now;
  const run = (async () => {
    try {
      const scopeSeq = paneScopeSeq;
      const monSeq = monitorSequence.next();
      const res = await app.callServerTool({
        name: "app_get_monitor",
        arguments: {
          limit: 200,
          includeRecent: true,
          activeThreadsOnly: true,
          includeQuotaCache: true,
          ...getPaneScopeArgs(),
        },
      });
      if (scopeSeq !== paneScopeSeq || surfaceMode !== "pane" || activePaneTab !== "main" ||
          document.visibilityState !== "visible" || isPaneInteractionBusy()) return;
      const sc = res.structuredContent as unknown as MonitorState | undefined;
      if (res.isError || !sc?.usage || !monitorSequence.accept(monSeq)) return;
      lastMonitor = sc;
      renderPaneMonitorQuota(sc);
      renderPaneMonitor(sc);
    } catch {
      /* 静默轮询失败不弹打扰提示 */
    }
  })();
  inFlightPanePoll = run;
  try {
    await run;
  } finally {
    if (inFlightPanePoll === run) inFlightPanePoll = null;
    schedulePaneAutoRefresh();
  }
}

function renderPaneMonitorQuota({ connected, quota }: MonitorState) {
  const sig = JSON.stringify([connected, quota?.windows, quota?.quotaGuard, quota?.quotaAlert?.triggered]);
  if (sig === lastPaneQuotaSig) return;
  lastPaneQuotaSig = sig;
  if (quota) {
    lastQuota = quota;
    renderPaneQuotaBars(quota);
  }
  if (connected === false) {
    elPaneDot.className = "dot";
    elPaneStatusText.textContent = "未连接";
  } else if (quota) {
    const triggered = Boolean(quota.quotaAlert?.triggered);
    elPaneDot.className = triggered ? "dot warn" : "dot ok";
    elPaneStatusText.textContent = triggered ? "低额度" : "在线";
  } else if (connected === true && elPaneStatusText.textContent === "未连接") {
    const triggered = Boolean(lastQuota?.quotaAlert?.triggered);
    elPaneDot.className = triggered ? "dot warn" : "dot ok";
    elPaneStatusText.textContent = triggered ? "低额度" : "在线";
  }
}

async function refreshMonitorOnly(): Promise<boolean> {
  try {
    const scopeSeq = paneScopeSeq;
    const reqUsageSeq = usageRangeSeq;
    const monSeq = monitorSequence.next();
    const isPane = surfaceMode === "pane";
    const res = await app.callServerTool({
      name: "app_get_monitor",
      arguments: {
        limit: 200,
        includeRecent: isPane,
        ...(isPane ? { activeThreadsOnly: true, includeQuotaCache: true, ...getPaneScopeArgs() } : getGlobalMonitorArgs()),
      },
    });
    const sc = res.structuredContent as unknown as MonitorState | undefined;
    if (isPane ? scopeSeq !== paneScopeSeq : reqUsageSeq !== usageRangeSeq) return true;
    if (res.isError || !sc?.usage) {
      throw new Error("未返回监控数据");
    }
    if (monitorSequence.accept(monSeq)) {
      if (isPane) renderPaneMonitorQuota(sc);
      renderMonitor(sc);
    }
    return true;
  } catch (err) {
    const msg = `刷新失败：${err instanceof Error ? err.message : String(err)}`;
    showFlash(surfaceMode === "pane" ? elPaneFlash : elUsageFlash, msg, true);
    return false;
  }
}

async function saveQuickPatch(patch: Partial<CodexControlConfig>) {
  const seq = ++quickSaveSeq;
  try {
    const res = await app.callServerTool({ name: "app_save_settings", arguments: patch });
    if (seq !== quickSaveSeq) return;
    const sc = res.structuredContent as { ok?: boolean; config?: CodexControlConfig } | undefined;
    if (res.isError || !sc?.ok || !sc.config) {
      showFlash(elPaneFlash, "保存失败", true);
      return;
    }
    configMutationSeq += 1;
    currentConfig = sc.config;
    btnSave.disabled = !currentConfig;
    showFlash(elPaneFlash, "已生效");
  } catch {
    if (seq === quickSaveSeq) showFlash(elPaneFlash, "保存失败", true);
  }
}

function extractToolErrorMessage(
  sc: { error?: string } | undefined,
  content: unknown,
  fallback: string
): string {
  if (typeof sc?.error === "string" && sc.error.trim()) return sc.error.trim();
  if (Array.isArray(content) && content[0] && typeof content[0] === "object" && "text" in content[0]) {
    const raw = String((content[0] as { text?: unknown }).text ?? "").trim();
    if (raw.startsWith("{")) {
      try {
        const parsed = JSON.parse(raw) as { error?: unknown };
        if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
      } catch {
        /* 非 JSON 文本直接回退原串 */
      }
    }
    if (raw) return raw;
  }
  return fallback;
}

async function runThreadAction(action: "close" | "archive" | "delete", threadId: string) {
  const monSeq = monitorSequence.beginAction(threadId);
  if (monSeq === null) return;
  const label = action === "close" ? "释放" : action === "archive" ? "归档" : "删除";
  const isPane = surfaceMode === "pane";
  const targetFlash = isPane ? elPaneFlash : elUsageFlash;
  try {
    const scopeSeq = paneScopeSeq;
    const reqUsageSeq = usageRangeSeq;
    let useSnapshot = false;
    const res = await app.callServerTool({
      name: "app_manage_thread",
      arguments: {
        action,
        threadId,
        includeRecent: isPane,
        ...(isPane ? { activeThreadsOnly: true, ...getPaneScopeArgs() } : getGlobalMonitorArgs()),
      },
    }).finally(() => {
      useSnapshot = monitorSequence.finishAction(threadId, monSeq);
    });
    const sc = res.structuredContent as {
      ok?: boolean; monitor?: MonitorState; error?: string; desktopWarning?: string;
    } | undefined;
    if (res.isError || !sc?.ok) {
      const errText = extractToolErrorMessage(sc, res.content, `${label}失败`);
      const displayMsg = errText.length > 64 ? `${errText.slice(0, 64)}…` : errText;
      // 级联可能只有子会话处理失败，按当前范围重新读取主会话状态。
      await refreshMonitorOnly();
      showFlash(targetFlash, displayMsg, true, errText);
      return;
    }
    if (action !== "close") {
      threadRecentOverrides.delete(threadId);
      if (selectedPaneThreadId === threadId) ++threadTurnsSeq;
    }
    const sameScope = isPane ? scopeSeq === paneScopeSeq : reqUsageSeq === usageRangeSeq;
    if (sameScope && sc.monitor && useSnapshot) {
      renderMonitor(sc.monitor);
    } else {
      await refreshMonitorOnly();
    }
    if (sc.desktopWarning) {
      showFlash(targetFlash, `已${label}，${sc.desktopWarning}`);
    } else {
      showFlash(targetFlash, `已${label}`);
    }
  } catch (err) {
    await refreshMonitorOnly();
    showFlash(targetFlash, err instanceof Error ? err.message : `${label}失败`, true);
  }
}

function readNum(input: HTMLInputElement): number {
  const n = Number(input.value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(99, Math.round(n)));
}

function syncQuotaWindowAvailability() {
  const planKey = (rawPlanKey || lastQuota?.planType || "").toLowerCase();
  const isProPlan = planKey === "pro" || planKey.startsWith("pro");
  const hasWindows = Boolean(lastQuota && lastQuota.windows.length > 0);
  const has5h = Boolean(
    lastQuota?.windows?.some((w) => w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720))
  );
  const hasWeekly = Boolean(
    lastQuota?.windows?.some((w) => w.key === "weekly" || (w.windowMins !== null && w.windowMins > 720))
  );

  // 已有实际额度窗口时严格以窗口能力为准（避免后端拦截但前端隐藏）；未拿到窗口时仅隐藏已确认的 Pro 5h 行
  const show5h = hasWindows ? has5h : !isProPlan;
  const showWeekly = hasWindows ? hasWeekly : true;

  elRowQuota5h.style.display = show5h ? "" : "none";
  elRowQuota5h.classList.remove("row-disabled");
  elQuota5hInput.disabled = !show5h;

  elRowQuotaWeekly.style.display = showWeekly ? "" : "none";
  elRowQuotaWeekly.classList.remove("row-disabled");
  elQuotaWeeklyInput.disabled = !showWeekly;
}

function renderEnvironment(items?: EnvironmentCheckItem[], platform?: string) {
  if (platform) rawPlatform = platform;
  elEnvList.innerHTML = "";
  if (!items || items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "meta-line";
    empty.textContent = "暂无环境信息";
    elEnvList.appendChild(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "env-item";
    if (item.tooltip) row.title = item.tooltip;

    const main = document.createElement("div");
    main.className = "env-main";

    const name = document.createElement("div");
    name.className = "env-name";
    const dot = document.createElement("span");
    dot.className = `dot ${item.ok ? "ok" : "err"}`;
    name.appendChild(dot);
    name.appendChild(document.createTextNode(item.label));

    const val = document.createElement("span");
    val.className = "env-val";
    val.textContent = item.value;

    main.appendChild(name);
    main.appendChild(val);
    row.appendChild(main);

    if (!item.ok && item.hint) {
      const hint = document.createElement("div");
      hint.className = "env-hint";
      hint.textContent = item.hint;
      row.appendChild(hint);
    }

    elEnvList.appendChild(row);
  }
}

function syncQuotaGuardUI() {
  syncQuotaWindowAvailability();
  const v5h = readNum(elQuota5hInput);
  const vWk = readNum(elQuotaWeeklyInput);

  for (const stp of steppers) {
    const target = stp.dataset.for;
    const curVal = target === "5h" ? v5h : vWk;
    const rowDisabled = target === "5h" ? elQuota5hInput.disabled : elQuotaWeeklyInput.disabled;
    for (const btn of Array.from(stp.querySelectorAll<HTMLButtonElement>(".step-btn"))) {
      const delta = Number(btn.dataset.step) || 0;
      btn.disabled = rowDisabled || (delta < 0 && curVal <= 0) || (delta > 0 && curVal >= 99);
    }
  }

  for (const grp of presetGroups) {
    const target = grp.dataset.for;
    const curVal = target === "5h" ? v5h : vWk;
    for (const btn of Array.from(grp.querySelectorAll<HTMLButtonElement>(".preset"))) {
      btn.classList.toggle("active", Number(btn.dataset.pct) === curVal);
    }
  }
  if (lastQuota) {
    const guardPreview = { threshold5h: v5h, thresholdWeekly: vWk };
    renderQuota(lastQuota, guardPreview);
    renderPaneQuotaBars(lastQuota, guardPreview);
  } else {
    renderQuota(null);
    renderPaneQuotaBars(null);
  }
}

function updatePersistentWarning() {
  elPersistentWarn.classList.toggle("show", ddEffort.getValue() === "persistent");
}

function rebuildEffortOptions(selectedModelId: string, selectedEffort: string) {
  const resolvedModelId = selectedModelId || liveCodexCfg?.model || "";
  const model =
    currentModels.find((m) => m.id === resolvedModelId) ??
    currentModels.find((m) => m.isDefault) ??
    currentModels[0];

  const efforts = model?.efforts?.length
    ? model.efforts
    : ["low", "medium", "high", "xhigh", "max", "ultra"];

  const liveEff = liveCodexCfg?.effort || model?.defaultEffort || "";
  const opts: DropdownOption[] = [
    {
      value: "",
      label: "跟随本机配置",
      tag: liveEff || "默认",
    },
  ];

  for (const eff of efforts) {
    opts.push({
      value: eff,
      label: EFFORT_LABELS[eff] ?? eff,
      tag: eff === liveCodexCfg?.effort ? "本机当前" : eff === "persistent" ? "慎选" : undefined,
    });
  }

  if (selectedEffort && !efforts.includes(selectedEffort)) {
    opts.push({ value: selectedEffort, label: selectedEffort });
  }

  const quickEffortOpts = opts.map((o) => (o.value === "" ? { ...o, label: "默认" } : o));
  ddEffort.setOptions(opts, selectedEffort || "");
  ddQuickEffort.setOptions(quickEffortOpts, selectedEffort || "");
  updatePersistentWarning();
}

function renderQuota(
  quota: QuotaSnapshot | null,
  guardPreview?: { threshold5h: number; thresholdWeekly: number }
) {
  elQuotaList.innerHTML = "";
  elQuotaFoot.innerHTML = "";
  elQuotaFoot.style.display = "none";

  if (!quota || quota.windows.length === 0) {
    elQuotaList.classList.remove("two-col");
    const empty = document.createElement("div");
    empty.className = "meta-line";
    empty.textContent = "暂无额度数据";
    elQuotaList.appendChild(empty);
    return;
  }
  elQuotaList.classList.toggle("two-col", quota.windows.length >= 2);

  const guard = guardPreview ?? quota.quotaGuard ?? { threshold5h: 0, thresholdWeekly: 0 };
  const activeThresholds: string[] = [];

  for (const w of quota.windows) {
    const row = document.createElement("div");
    row.className = "quota-row";

    const th =
      w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720)
        ? guard.threshold5h
        : guard.thresholdWeekly;
    if (th > 0) {
      activeThresholds.push(`${w.label} ≤ ${th}%`);
    }

    const health =
      w.remainingPercent <= Math.max(10, th)
        ? "err"
        : w.remainingPercent <= 25
          ? "warn"
          : "";

    const top = document.createElement("div");
    top.className = "quota-top";

    const label = document.createElement("span");
    label.className = "quota-label";
    label.textContent = w.label;
    if (w.resetsIn) {
      const reset = document.createElement("span");
      reset.className = "quota-reset";
      reset.textContent = `${w.resetsIn}重置`;
      label.appendChild(reset);
    }

    const val = document.createElement("span");
    val.className = "quota-val";
    const strong = document.createElement("strong");
    if (health) strong.className = health;
    strong.textContent = `剩余 ${w.remainingPercent}%`;
    val.appendChild(strong);
    val.appendChild(document.createTextNode(`已用 ${w.usedPercent}%`));

    top.appendChild(label);
    top.appendChild(val);

    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("div");
    fill.className = `bar-fill${health ? ` ${health}` : ""}`;
    fill.style.width = `${w.usedPercent}%`;
    bar.appendChild(fill);

    if (th > 0) {
      const cut = document.createElement("div");
      cut.className = "bar-cut";
      cut.style.left = `${Math.max(1, Math.min(99, 100 - th))}%`;
      cut.title = `提醒线：剩余 ${th}%`;
      bar.appendChild(cut);
    }

    row.appendChild(top);
    row.appendChild(bar);
    elQuotaList.appendChild(row);
  }

  if (activeThresholds.length > 0) {
    elQuotaFoot.style.display = "flex";
    const s = document.createElement("span");
    s.textContent = `低额度提醒：${activeThresholds.join(" · ")}`;
    elQuotaFoot.appendChild(s);
  }
}

function renderState(state: PanelState, opts?: { preserveDirtyForm?: boolean; configStale?: boolean }) {
  // 忽略已完成水合后迟到的 hydrating 快照，避免闪回「同步中」
  if (state.hydrating && hasHydratedOnce) {
    return;
  }
  if (!state.hydrating) {
    hasHydratedOnce = true;
  }
  const configStale = Boolean(opts?.configStale);
  const preserveForm = configStale || Boolean(opts?.preserveDirtyForm && isFormDirty());
  currentModels = Array.isArray(state.models) ? state.models : [];
  if (!configStale) {
    currentConfig = state.config;
    if (typeof state.skillText === "string") {
      currentSkillText = state.skillText.replace(/\r\n/g, "\n");
    } else if (!currentSkillText && typeof state.defaultSkillText === "string") {
      currentSkillText = state.defaultSkillText.replace(/\r\n/g, "\n");
    }
    btnSave.disabled = !currentConfig;
  }
  liveCodexCfg = state.codexLiveConfig ?? null;
  lastPaneQuotaSig = "";
  lastQuota = state.account?.quota ?? null;

  const pluginVer = state.pluginVersion || "0.1.9";
  elPluginVer.textContent = pluginVer;
  elPaneVer.textContent = pluginVer;
  if (!btnApplyUpdate.dataset.version) {
    elUpdateStatusText.textContent = `v${pluginVer}`;
    elUpdateStatusText.className = "update-status";
  }
  if (state.platform) rawPlatform = state.platform;
  if (!state.hydrating || (state.environment && state.environment.length > 0)) {
    renderEnvironment(state.environment, state.platform);
  }

  if (state.error) {
    elConnDot.className = "dot err";
    elConnText.textContent = "异常";
    elPaneDot.className = "dot err";
    elPaneStatusText.textContent = "异常";
    const badItem = state.environment?.find((e) => !e.ok);
    const errMsg = badItem
      ? `${badItem.label}异常：${badItem.hint || badItem.value}`
      : state.error.slice(0, 120);
    elErrBanner.textContent = errMsg;
    elErrBanner.classList.add("show");
    elPaneErrBanner.textContent = errMsg;
    elPaneErrBanner.classList.add("show");
    rawPlan = "";
    rawPlanKey = "";
    rawEmail = "";
    rawVersion = "";
    renderAccountMeta();
  } else if (state.account?.loggedIn) {
    elErrBanner.classList.remove("show");
    elPaneErrBanner.classList.remove("show");
    const planKey = (state.account.planType || lastQuota?.planType || "").toLowerCase();
    rawPlanKey = planKey;
    rawPlan = PLAN_LABELS[planKey] || (planKey ? planKey.toUpperCase() : "");
    const triggered = Boolean(lastQuota?.quotaAlert?.triggered);
    const statusLabel = triggered ? "低额度" : "在线";
    elConnDot.className = triggered ? "dot warn" : "dot ok";
    elConnText.textContent = statusLabel;
    elPaneDot.className = triggered ? "dot warn" : "dot ok";
    elPaneStatusText.textContent = statusLabel;
    rawEmail = state.account.email || "";
    const cliNum = state.version?.version ? state.version.version.replace(/^codex-cli\s+/i, "") : "";
    rawVersion = cliNum ? `CLI ${cliNum}` : "";
    renderAccountMeta();
  } else if (state.hydrating) {
    // 首次冷启动尚未完成后台远端拉取前，不闪红字报错，柔和展示同步中
    elErrBanner.classList.remove("show");
    elPaneErrBanner.classList.remove("show");
    elConnDot.className = "dot";
    elConnText.textContent = "同步中";
    elPaneDot.className = "dot";
    elPaneStatusText.textContent = "同步中";
    elRailPlanMeta.textContent = "";
    elRailEmailMeta.textContent = "";
  } else {
    elConnDot.className = "dot err";
    elConnText.textContent = "未登录";
    elPaneDot.className = "dot err";
    elPaneStatusText.textContent = "未登录";
    const loginMsg = "未检测到本机 Codex 登录，请在终端运行 codex login 后点刷新。";
    elErrBanner.textContent = loginMsg;
    elErrBanner.classList.add("show");
    elPaneErrBanner.textContent = loginMsg;
    elPaneErrBanner.classList.add("show");
    rawPlan = "";
    rawPlanKey = "";
    rawEmail = "";
    const cliNum = state.version?.version ? state.version.version.replace(/^codex-cli\s+/i, "") : "";
    rawVersion = cliNum ? `CLI ${cliNum}` : "";
    renderAccountMeta();
  }

  // 无论表单是否处于未保存编辑状态，始终刷新模型与思考深度候选项，保留用户当前选中值
  const liveModelId = liveCodexCfg?.model || currentModels.find((m) => m.isDefault)?.id || "";
  const liveModelObj = currentModels.find((m) => m.id === liveModelId);
  const selectedModelVal = preserveForm ? ddModel.getValue() : (state.config.model || "");
  const selectedEffortVal = preserveForm ? ddEffort.getValue() : (state.config.effort || "");
  const modelOpts: DropdownOption[] = [
    {
      value: "",
      label: "跟随本机配置",
      tag: liveModelObj?.displayName || liveModelId || "默认",
    },
  ];

  for (const m of currentModels) {
    modelOpts.push({
      value: m.id,
      label: m.displayName || m.id,
      tag: m.id === liveCodexCfg?.model ? "本机当前" : m.isDefault ? "默认" : undefined,
    });
  }
  if (selectedModelVal && !currentModels.some((m) => m.id === selectedModelVal)) {
    modelOpts.push({ value: selectedModelVal, label: selectedModelVal });
  }
  const quickModelOpts = modelOpts.map((o) => (o.value === "" ? { ...o, label: "默认" } : o));
  ddModel.setOptions(modelOpts, selectedModelVal);
  ddQuickModel.setOptions(quickModelOpts, selectedModelVal);
  rebuildEffortOptions(selectedModelVal, selectedEffortVal);

  if (!preserveForm) {
    activeVerbosity =
      state.config.verbosity === "low" || state.config.verbosity === "high" ? state.config.verbosity : "medium";
    setSegmented(verbosityButtons, "verbosity", activeVerbosity);
    setSegmented(quickVerbosityButtons, "qverb", activeVerbosity);

    activeTier = state.config.serviceTier === "priority" ? "priority" : "default";
    setSegmented(tierButtons, "tier", activeTier);
    setSegmented(quickTierButtons, "qtier", activeTier);

    activeReviewer = state.config.approvalsReviewer === "user" ? "user" : "auto_review";
    setSegmented(reviewerButtons, "reviewer", activeReviewer);

    ddSandbox.setValue(state.config.sandbox || "workspace-write", false);
    ddPolicy.setValue(state.config.approvalPolicy || "on-request", false);

    elQuota5hInput.value = String(state.config.quota5hMinRemainingPercent ?? 5);
    elQuotaWeeklyInput.value = String(state.config.quotaWeeklyMinRemainingPercent ?? 5);

    elSkillText.value = currentSkillText;

    elGuardrailsEnabled.checked = Boolean(state.config.guardrailsEnabled);
    elGuardrailsText.value = state.config.guardrailsText ?? state.defaultGuardrails ?? "";
    elGuardrailsText.classList.toggle("inactive", !elGuardrailsEnabled.checked);

    activeCloseThreadAction =
      state.config.closeThreadAction === "archive" || state.config.closeThreadAction === "delete"
        ? state.config.closeThreadAction
        : "keep";
    setSegmented(closeActionButtons, "closeaction", activeCloseThreadAction);
    updateDeleteCloseWarning();

    const waitVal = String(state.config.defaultWaitSeconds ?? 120);
    const waitOpts = WAIT_PRESETS.some((o) => o.value === waitVal)
      ? WAIT_PRESETS
      : [...WAIT_PRESETS, { value: waitVal, label: `每 ${waitVal} 秒回报进度`, tag: "自定义" }];
    ddWait.setOptions(waitOpts, waitVal);
    elAutoUpdateEnabled.checked = Boolean(state.config.autoUpdate);
    btnSave.classList.remove("dirty");
  }
  syncQuotaGuardUI();

  if (state.monitor !== undefined) {
    renderMonitor(state.monitor ?? null);
  }

  // 首开若是极速快照，立即在后台静默同步最新远端数据；冷启动无缓存（或主界面环境检测尚未就绪）时保持过渡页直到数据到位
  const hasWarmContent =
    !state.hydrating ||
    Boolean(state.error) ||
    (surfaceMode === "global"
      ? Boolean(state.account) && Boolean(state.environment && state.environment.length > 0)
      : Boolean(state.account) || currentModels.length > 0);
  if (hasWarmContent) {
    dismissBootOverlay();
  } else {
    setBootHint("正在同步本机 Codex 状态...");
  }

  if (state.hydrating && !hydrateTriggered) {
    hydrateTriggered = true;
    void refreshFromServer({ silent: true });
  }

  // 打开主面板或已开启静默自动更新时检查一次更新（命中 6 小时缓存时不发网络请求；侧栏未开自动更新时不发无用请求）
  if (!autoCheckStarted && !state.hydrating && (surfaceMode === "global" || Boolean(state.config.autoUpdate))) {
    autoCheckStarted = true;
    void checkUpdate({ force: false, silent: true });
  }
}

const app = new App({ name: "hip-agy-codex", version: "0.1.9" }, {});

function inferThemeFromColor(colorStr?: string): "dark" | "light" | null {
  if (!colorStr) return null;
  const hex = colorStr.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  let r = 0, g = 0, b = 0;
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3) {
      r = parseInt(raw[0] + raw[0], 16);
      g = parseInt(raw[1] + raw[1], 16);
      b = parseInt(raw[2] + raw[2], 16);
    } else {
      r = parseInt(raw.slice(0, 2), 16);
      g = parseInt(raw.slice(2, 4), 16);
      b = parseInt(raw.slice(4, 6), 16);
    }
  } else {
    const rgb = colorStr.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (!rgb) return null;
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
  }
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.5 ? "dark" : "light";
}

function applyTheme(ctx: ReturnType<App["getHostContext"]>) {
  const explicit = ctx?.theme === "dark" || ctx?.theme === "light" ? ctx.theme : null;
  const inferred = inferThemeFromColor(ctx?.styles?.variables?.["--color-background-primary"]);
  const resolved = explicit ?? inferred;
  if (resolved) {
    applyDocumentTheme(resolved);
    document.documentElement.dataset.theme = resolved;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.ontoolresult = (result) => {
  const sc = result.structuredContent as unknown as PanelState | undefined;
  if (sc && sc.config) {
    // 宿主能力尚未握手完毕前先暂存结果，等识别出侧栏/全局身份后再渲染并水合，避免首帧误按全局拉取
    if (!surfaceInitialized) {
      pendingInitialState = sc;
      return;
    }
    renderState(sc);
    if (!sc.hydrating) setToast("已同步实时配置", "ok");
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

async function refreshFromServer(opts?: { silent?: boolean }) {
  const silent = Boolean(opts?.silent);
  hydrateTriggered = true;
  if (inFlightRefresh && silent) {
    return inFlightRefresh;
  }
  const myRefreshSeq = ++refreshSeq;
  const startSeq = configMutationSeq;
  const startEditSeq = formEditedSeq;
  if (!silent) {
    btnRefresh.disabled = true;
    btnPaneRefresh.disabled = true;
    btnRefresh.textContent = "刷新中";
    btnPaneRefresh.textContent = "刷新中";
    setToast("刷新中...");
  }
  const run = (async () => {
    try {
      const scopeSeq = paneScopeSeq;
      const reqUsageSeq = usageRangeSeq;
      const monSeq = monitorSequence.next();
      const isPane = surfaceMode === "pane";
      const res = await app.callServerTool({
        name: "app_get_settings",
        arguments: {
          includeRecent: isPane,
          lightweight: isPane,
          ...(isPane ? { activeThreadsOnly: true, ...getPaneScopeArgs() } : getGlobalMonitorArgs()),
        },
      });
      if (myRefreshSeq !== refreshSeq) return;
      lastPanePollAt = Date.now();
      lastFullQuotaSyncAt = lastPanePollAt;
      const sc = res.structuredContent as unknown as PanelState | undefined;
      if (sc && sc.config) {
        if ((isPane ? scopeSeq !== paneScopeSeq : reqUsageSeq !== usageRangeSeq) || !monitorSequence.accept(monSeq)) {
          delete sc.monitor;
        }
        const configStale = configMutationSeq !== startSeq;
        const editedDuringRefresh = formEditedSeq !== startEditSeq;
        renderState(sc, { preserveDirtyForm: silent || editedDuringRefresh, configStale });
        if (!silent) {
          setToast(editedDuringRefresh && isFormDirty() ? "已刷新（保留未保存修改）" : "已刷新", "ok");
          if (surfaceMode === "pane") showFlash(elPaneFlash, "已刷新");
          else if (activeMainTab === "usage") showFlash(elUsageFlash, "已刷新");
        } else if (!isFormDirty()) {
          setToast("已同步实时配置", "ok");
        }
      } else {
        throw new Error("未收到配置");
      }
    } catch (err) {
      if (myRefreshSeq === refreshSeq && !hasHydratedOnce) {
        elConnDot.className = "dot err";
        elConnText.textContent = "异常";
        elPaneDot.className = "dot err";
        elPaneStatusText.textContent = "异常";
        for (const banner of [elErrBanner, elPaneErrBanner]) {
          banner.textContent = "初始化同步失败，请点击刷新重试";
          banner.classList.add("show");
        }
      }
      if (myRefreshSeq === refreshSeq && !silent) {
        const msg = `刷新失败：${err instanceof Error ? err.message : String(err)}`;
        setToast(msg, "err");
        if (surfaceMode === "pane") showFlash(elPaneFlash, "刷新失败", true);
        else if (activeMainTab === "usage") showFlash(elUsageFlash, "刷新失败", true);
      }
    } finally {
      dismissBootOverlay();
      if (!silent) {
        btnRefresh.disabled = false;
        btnPaneRefresh.disabled = false;
        btnRefresh.textContent = "刷新";
        btnPaneRefresh.textContent = "刷新";
      }
    }
  })();
  inFlightRefresh = run;
  void run.finally(() => {
    if (inFlightRefresh === run) {
      inFlightRefresh = null;
    }
  });
  return run;
}

async function saveSettings() {
  if (!currentConfig) return;
  btnSave.disabled = true;
  setToast("保存中...");
  try {
    const payload = collectFormPayload();
    const startSkillVal = elSkillText.value;
    const skillChanged = payload.skillText.replace(/\r\n/g, "\n") !== currentSkillText.replace(/\r\n/g, "\n");
    const args: Record<string, unknown> = { ...payload };
    if (!skillChanged) {
      delete args.skillText;
    }
    const res = await app.callServerTool({ name: "app_save_settings", arguments: args });
    const sc = res.structuredContent as { ok?: boolean; config?: CodexControlConfig; skillText?: string } | undefined;
    if (res.isError || !sc?.ok || !sc.config) {
      const errText = Array.isArray(res.content) && res.content[0] && "text" in res.content[0] ? String(res.content[0].text) : "保存失败";
      setToast(`保存失败：${errText}`, "err");
      return;
    }
    configMutationSeq += 1;
    currentConfig = sc.config;
    if (typeof sc.skillText === "string") {
      currentSkillText = sc.skillText.replace(/\r\n/g, "\n");
      // 跨窗口保存时若本次未改手册且请求期间无新输入，同步文本框基线，防止旧内容被误判为脏状态覆盖另一窗口的修改
      if (!skillChanged && elSkillText.value === startSkillVal) {
        elSkillText.value = currentSkillText;
      }
    } else if (skillChanged) {
      currentSkillText = payload.skillText.replace(/\r\n/g, "\n");
    }
    syncQuotaGuardUI();
    updateDeleteCloseWarning();
    const stillDirty = isFormDirty();
    btnSave.classList.toggle("dirty", stillDirty);
    if (stillDirty) {
      setToast("有未保存修改", "warn");
    } else {
      setToast("已保存并生效", "ok");
    }
  } catch (err) {
    setToast(`保存失败：${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    btnSave.disabled = false;
  }
}

async function resetSkill() {
  btnResetSkill.disabled = true;
  try {
    const res = await app.callServerTool({ name: "app_reset_skill", arguments: {} });
    const sc = res.structuredContent as { ok?: boolean; skillText?: string } | undefined;
    if (res.isError || !sc?.ok || typeof sc.skillText !== "string") {
      setToast("恢复默认技能手册失败", "err");
      return;
    }
    configMutationSeq += 1;
    currentSkillText = sc.skillText.replace(/\r\n/g, "\n");
    elSkillText.value = currentSkillText;
    const stillDirty = isFormDirty();
    btnSave.classList.toggle("dirty", stillDirty);
    if (stillDirty) {
      setToast("已恢复默认技能手册（尚有其他未保存修改）", "warn");
    } else {
      setToast("已恢复默认技能手册", "ok");
    }
  } catch (err) {
    setToast(`恢复失败：${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    btnResetSkill.disabled = false;
  }
}

async function resetGuardrails() {
  btnResetGuardrails.disabled = true;
  try {
    const res = await app.callServerTool({ name: "app_reset_guardrails", arguments: {} });
    const sc = res.structuredContent as { ok?: boolean; config?: CodexControlConfig } | undefined;
    if (res.isError || !sc?.ok || !sc.config) {
      setToast("恢复默认提示词失败", "err");
      return;
    }
    configMutationSeq += 1;
    currentConfig = sc.config;
    btnSave.disabled = !currentConfig;
    elGuardrailsEnabled.checked = sc.config.guardrailsEnabled;
    elGuardrailsText.value = sc.config.guardrailsText;
    elGuardrailsText.classList.toggle("inactive", !sc.config.guardrailsEnabled);
    const stillDirty = isFormDirty();
    btnSave.classList.toggle("dirty", stillDirty);
    if (stillDirty) {
      setToast("已恢复默认提示词（尚有其他未保存修改）", "warn");
    } else {
      setToast("已恢复默认提示词", "ok");
    }
  } catch (err) {
    setToast(`恢复失败：${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    btnResetGuardrails.disabled = false;
  }
}

elSkillText.addEventListener("input", syncDirtyState);
elSkillText.addEventListener("change", syncDirtyState);
elGuardrailsEnabled.addEventListener("change", () => {
  elGuardrailsText.classList.toggle("inactive", !elGuardrailsEnabled.checked);
  syncDirtyState();
});
elGuardrailsText.addEventListener("input", syncDirtyState);
elGuardrailsText.addEventListener("change", syncDirtyState);
elAutoUpdateEnabled.addEventListener("change", syncDirtyState);

for (const btn of closeActionButtons) {
  btn.addEventListener("click", () => {
    const v = btn.dataset.closeaction;
    activeCloseThreadAction = v === "archive" || v === "delete" ? v : "keep";
    setSegmented(closeActionButtons, "closeaction", activeCloseThreadAction);
    updateDeleteCloseWarning();
    syncDirtyState();
  });
}

function updateQuotaThreshold(target: "5h" | "weekly", rawValue: number, normalizeInput = true) {
  const input = target === "5h" ? elQuota5hInput : elQuotaWeeklyInput;
  const clamped = Math.max(0, Math.min(99, Math.round(Number.isFinite(rawValue) ? rawValue : 0)));
  if (normalizeInput) {
    input.value = String(clamped);
  }
  syncQuotaGuardUI();
  syncDirtyState();
}

for (const [target, input] of [
  ["5h", elQuota5hInput],
  ["weekly", elQuotaWeeklyInput],
] as const) {
  input.addEventListener("input", () => {
    syncQuotaGuardUI();
    syncDirtyState();
  });
  input.addEventListener("change", () => {
    updateQuotaThreshold(target, readNum(input), true);
  });
  input.addEventListener("blur", () => {
    updateQuotaThreshold(target, readNum(input), true);
  });
}

for (const stp of steppers) {
  const target = stp.dataset.for === "5h" ? "5h" : "weekly";
  const input = target === "5h" ? elQuota5hInput : elQuotaWeeklyInput;
  for (const btn of Array.from(stp.querySelectorAll<HTMLButtonElement>(".step-btn"))) {
    btn.addEventListener("click", () => {
      const delta = Number(btn.dataset.step) || 0;
      updateQuotaThreshold(target, readNum(input) + delta, true);
    });
  }
}

for (const btn of verbosityButtons) {
  btn.addEventListener("click", () => {
    const v = btn.dataset.verbosity;
    activeVerbosity = v === "low" || v === "high" ? v : "medium";
    setSegmented(verbosityButtons, "verbosity", activeVerbosity);
    setSegmented(quickVerbosityButtons, "qverb", activeVerbosity);
    syncDirtyState();
  });
}
for (const btn of quickVerbosityButtons) {
  btn.addEventListener("click", () => {
    const v = btn.dataset.qverb;
    activeVerbosity = v === "low" || v === "high" ? v : "medium";
    setSegmented(verbosityButtons, "verbosity", activeVerbosity);
    setSegmented(quickVerbosityButtons, "qverb", activeVerbosity);
    void saveQuickPatch({ verbosity: activeVerbosity });
  });
}
for (const btn of tierButtons) {
  btn.addEventListener("click", () => {
    activeTier = btn.dataset.tier === "priority" ? "priority" : "default";
    setSegmented(tierButtons, "tier", activeTier);
    setSegmented(quickTierButtons, "qtier", activeTier);
    syncDirtyState();
  });
}
for (const btn of quickTierButtons) {
  btn.addEventListener("click", () => {
    activeTier = btn.dataset.qtier === "priority" ? "priority" : "default";
    setSegmented(tierButtons, "tier", activeTier);
    setSegmented(quickTierButtons, "qtier", activeTier);
    void saveQuickPatch({ serviceTier: activeTier });
  });
}
for (const btn of reviewerButtons) {
  btn.addEventListener("click", () => {
    activeReviewer = btn.dataset.reviewer === "user" ? "user" : "auto_review";
    setSegmented(reviewerButtons, "reviewer", activeReviewer);
    syncDirtyState();
  });
}
for (const grp of presetGroups) {
  const target = grp.dataset.for === "5h" ? "5h" : "weekly";
  for (const chip of Array.from(grp.querySelectorAll<HTMLButtonElement>(".preset"))) {
    chip.addEventListener("click", () => {
      updateQuotaThreshold(target, Number(chip.dataset.pct ?? 5), true);
    });
  }
}

async function checkUpdate(opts?: { force?: boolean; silent?: boolean }) {
  const force = opts?.force !== false;
  const silent = Boolean(opts?.silent);
  if (!silent) {
    btnCheckUpdate.disabled = true;
    btnApplyUpdate.style.display = "none";
    delete btnApplyUpdate.dataset.version;
    elUpdateStatusText.textContent = "检查更新中...";
    elUpdateStatusText.className = "update-status";
  }
  try {
    const res = await app.callServerTool({ name: "app_check_update", arguments: { force } });
    const sc = res.structuredContent as
      | {
          ok?: boolean;
          currentVersion?: string;
          latestVersion?: string | null;
          hasUpdate?: boolean;
          noRelease?: boolean;
          assetUrl?: string | null;
          error?: string;
        }
      | undefined;
    if (!sc || !sc.ok) {
      if (!silent) {
        elUpdateStatusText.textContent = sc?.error || "检查更新失败";
        elUpdateStatusText.className = "update-status err";
      }
      return;
    }
    if (sc.noRelease) {
      elTabUpdateDot.classList.remove("show");
      if (!silent) {
        elUpdateStatusText.textContent = `v${sc.currentVersion || elPluginVer.textContent} · 暂无发布版本`;
        elUpdateStatusText.className = "update-status";
      }
      return;
    }
    if (sc.hasUpdate && sc.latestVersion) {
      elTabUpdateDot.classList.add("show");
      elUpdateStatusText.textContent = `有新版 v${sc.latestVersion}`;
      elUpdateStatusText.className = "update-status warn";
      if (sc.assetUrl) {
        btnApplyUpdate.textContent = `更新到 v${sc.latestVersion}`;
        btnApplyUpdate.dataset.version = sc.latestVersion;
        btnApplyUpdate.style.display = "inline-flex";
      }
      if (!silent) setToast(`发现新版本 v${sc.latestVersion}`, "warn");

      // 若开启自动更新，静默检查发现新版本后自动触发升级（后台仅在正式安装目录生效）
      if (silent && currentConfig?.autoUpdate && sc.assetUrl) {
        void applyPluginUpdate({ isAuto: true });
      }
    } else {
      elTabUpdateDot.classList.remove("show");
      if (!silent) {
        elUpdateStatusText.textContent = `已是最新 v${sc.currentVersion || elPluginVer.textContent}`;
        elUpdateStatusText.className = "update-status ok";
        setToast("已是最新版本", "ok");
      }
    }
  } catch (err) {
    if (!silent) {
      elUpdateStatusText.textContent = `检查失败：${err instanceof Error ? err.message : String(err)}`;
      elUpdateStatusText.className = "update-status err";
    }
  } finally {
    if (!silent) btnCheckUpdate.disabled = false;
  }
}

async function applyPluginUpdate(opts?: { isAuto?: boolean }) {
  const isAuto = Boolean(opts?.isAuto);
  btnApplyUpdate.disabled = true;
  btnCheckUpdate.disabled = true;
  elUpdateStatusText.textContent = isAuto ? "后台升级中..." : "正在下载更新...";
  elUpdateStatusText.className = "update-status";
  if (!isAuto) setToast("正在更新插件...");
  try {
    const res = await app.callServerTool({ name: "app_apply_update", arguments: { isAuto } });
    const sc = res.structuredContent as
      | { ok?: boolean; skipped?: boolean; reason?: string; updatedVersion?: string | null; error?: string }
      | undefined;
    if (sc?.skipped) {
      const pendingVer = btnApplyUpdate.dataset.version;
      if (pendingVer) {
        elUpdateStatusText.textContent =
          sc.reason === "active_tasks"
            ? `有新版 v${pendingVer}（任务运行中，稍后升级）`
            : `有新版 v${pendingVer}`;
        elUpdateStatusText.className = "update-status warn";
      } else {
        elUpdateStatusText.textContent = `v${elPluginVer.textContent}`;
        elUpdateStatusText.className = "update-status";
      }
      return;
    }
    if (!sc?.ok) {
      elUpdateStatusText.textContent = sc?.error || "更新失败";
      elUpdateStatusText.className = "update-status err";
      if (!isAuto) setToast(sc?.error || "更新失败", "err");
      return;
    }
    const ver = sc.updatedVersion || btnApplyUpdate.dataset.version || "";
    btnApplyUpdate.style.display = "none";
    delete btnApplyUpdate.dataset.version;
    elTabUpdateDot.classList.remove("show");
    elUpdateStatusText.textContent = `已更新至 v${ver}，正在重载`;
    elUpdateStatusText.className = "update-status ok";
    setToast(`已写入 v${ver}，正在重载...`, "ok");
    setTimeout(() => {
      void refreshFromServer();
    }, 1500);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    elUpdateStatusText.textContent = `更新失败：${msg}`;
    elUpdateStatusText.className = "update-status err";
    if (!isAuto) setToast(`更新失败：${msg}`, "err");
  } finally {
    btnApplyUpdate.disabled = false;
    btnCheckUpdate.disabled = false;
  }
}

btnRefresh.addEventListener("click", () => void refreshFromServer());
btnPaneRefresh.addEventListener("click", () => void refreshFromServer());
btnSave.addEventListener("click", saveSettings);
btnResetSkill.addEventListener("click", resetSkill);
btnResetGuardrails.addEventListener("click", resetGuardrails);
btnCheckUpdate.addEventListener("click", () => void checkUpdate({ force: true, silent: false }));
btnApplyUpdate.addEventListener("click", () => void applyPluginUpdate({ isAuto: false }));

window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    if (surfaceMode === "global" && activeMainTab !== "usage") {
      e.preventDefault();
      if (!currentConfig) return;
      void saveSettings();
    }
  }
});

void (async () => {
  try {
    await app.connect();
    applyTheme(app.getHostContext());
    const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
    const hasConversationSurface = Boolean(caps?.message || caps?.updateModelContext);
    surfaceInitialized = true;
    setBootHint("正在同步本机 Codex 状态...");
    applySurfaceMode(hasConversationSurface ? "pane" : "global");
    const initial = pendingInitialState as PanelState | null;
    if (initial) {
      pendingInitialState = null;
      renderState(initial);
      if (!initial.hydrating) setToast("已同步实时配置", "ok");
    }
    setTimeout(() => {
      if (!currentConfig) {
        void refreshFromServer({ silent: true });
      }
    }, 300);
  } catch (err) {
    dismissBootOverlay();
    const errText = `连接宿主失败：${err instanceof Error ? err.message : String(err)}`;
    elConnDot.className = "dot err";
    elConnText.textContent = "异常";
    elPaneDot.className = "dot err";
    elPaneStatusText.textContent = "异常";
    for (const banner of [elErrBanner, elPaneErrBanner]) {
      banner.textContent = errText;
      banner.classList.add("show");
    }
    setToast(errText, "err");
  }
})();

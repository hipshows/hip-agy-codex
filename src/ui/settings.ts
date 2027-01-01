import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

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
    enabled: boolean;
    mode: "warn" | "block";
    threshold5h: number;
    thresholdWeekly: number;
  };
  quotaAlert?: {
    triggered: boolean;
    mode: "warn" | "block";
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
  quotaGuardEnabled: boolean;
  quotaGuardMode: "warn" | "block";
  quota5hMinRemainingPercent: number;
  quotaWeeklyMinRemainingPercent: number;
  defaultWaitSeconds: number;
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
const elQuotaGuardEnabled = $<HTMLInputElement>("quotaGuardEnabled");
const elGuardBody = $<HTMLDivElement>("guardBody");
const elRowQuota5h = $<HTMLDivElement>("rowQuota5h");
const elDescQuota5h = $<HTMLDivElement>("descQuota5h");
const elQuota5hInput = $<HTMLInputElement>("quota5hInput");
const elRowQuotaWeekly = $<HTMLDivElement>("rowQuotaWeekly");
const elDescQuotaWeekly = $<HTMLDivElement>("descQuotaWeekly");
const elQuotaWeeklyInput = $<HTMLInputElement>("quotaWeeklyInput");
const elGuardrailsEnabled = $<HTMLInputElement>("guardrailsEnabled");
const elGuardrailsText = $<HTMLTextAreaElement>("guardrailsText");
const elAutoUpdateEnabled = $<HTMLInputElement>("autoUpdateEnabled");
const elEnvList = $<HTMLDivElement>("envList");
const elTabUpdateDot = $<HTMLSpanElement>("tabUpdateDot");
const elUpdateStatusText = $<HTMLDivElement>("updateStatusText");
const btnCheckUpdate = $<HTMLButtonElement>("btnCheckUpdate");
const btnApplyUpdate = $<HTMLButtonElement>("btnApplyUpdate");
const elToast = $<HTMLSpanElement>("toast");
const elSaveKbd = $<HTMLSpanElement>("saveKbd");
const btnRefresh = $<HTMLButtonElement>("btnRefresh");
const btnSave = $<HTMLButtonElement>("btnSave");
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

// 全局会话右键菜单
const elCtxMenu = $<HTMLDivElement>("threadCtxMenu");
const btnCtxClose = $<HTMLButtonElement>("ctxClose");
const btnCtxArchive = $<HTMLButtonElement>("ctxArchive");
const btnCtxDelete = $<HTMLButtonElement>("ctxDelete");

const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab-btn"));
const tabPanels = Array.from(document.querySelectorAll<HTMLDivElement>(".tab-panel"));
const paneTabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".pane-tab-btn"));
const paneTabPanels = Array.from(document.querySelectorAll<HTMLDivElement>(".pane-tab-panel"));
const verbosityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-verbosity]"));
const quickVerbosityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-qverb]"));
const tierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tier]"));
const quickTierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-qtier]"));
const reviewerButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-reviewer]"));
const qmodeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-qmode]"));
const presetGroups = Array.from(document.querySelectorAll<HTMLDivElement>(".preset-group"));

if (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
  elSaveKbd.textContent = "⌘S";
}

let currentModels: CompactModelInfo[] = [];
let currentConfig: CodexControlConfig | null = null;
let liveCodexCfg: CodexLiveConfig | null = null;
let lastQuota: QuotaSnapshot | null = null;
let lastMonitor: MonitorState | null = null;
let selectedPaneThreadId: string | null = null;
let paneProjectFilter: ProjectOption | "__all__" | null = null;
let paneScopeSeq = 0;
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
let activeQuotaMode: "warn" | "block" = "warn";
let rawPlan = "";
let rawEmail = "";
let rawVersion = "";
let rawPlatform = "";
let showEmail = false; // 默认隐藏账号邮箱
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

function showFlash(el: HTMLElement, msg: string, isErr = false) {
  el.textContent = msg;
  el.className = `flash-tip show${isErr ? " err" : ""}`;
  const prev = flashTimers.get(el);
  if (prev) clearTimeout(prev);
  flashTimers.set(
    el,
    setTimeout(() => {
      el.classList.remove("show");
    }, isErr ? 3000 : 1600)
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
    quotaGuardEnabled: elQuotaGuardEnabled.checked,
    quotaGuardMode: activeQuotaMode,
    quota5hMinRemainingPercent: readNum(elQuota5hInput),
    quotaWeeklyMinRemainingPercent: readNum(elQuotaWeeklyInput),
    guardrailsEnabled: elGuardrailsEnabled.checked,
    guardrailsText: elGuardrailsText.value,
    defaultWaitSeconds: Math.max(0, Math.min(150, Math.round(Number(ddWait.getValue()) || 0))),
    autoUpdate: elAutoUpdateEnabled.checked,
  };
}

function isFormDirty(): boolean {
  if (!currentConfig) return false;
  const f = collectFormPayload();
  return (
    f.model !== (currentConfig.model || "") ||
    f.effort !== (currentConfig.effort || "") ||
    f.verbosity !== (currentConfig.verbosity === "low" || currentConfig.verbosity === "high" ? currentConfig.verbosity : "medium") ||
    f.serviceTier !== (currentConfig.serviceTier === "priority" ? "priority" : "default") ||
    f.approvalsReviewer !== (currentConfig.approvalsReviewer === "user" ? "user" : "auto_review") ||
    f.approvalPolicy !== (currentConfig.approvalPolicy || "on-request") ||
    f.sandbox !== (currentConfig.sandbox || "workspace-write") ||
    f.quotaGuardEnabled !== Boolean(currentConfig.quotaGuardEnabled) ||
    f.quotaGuardMode !== (currentConfig.quotaGuardMode === "block" ? "block" : "warn") ||
    f.quota5hMinRemainingPercent !== (currentConfig.quota5hMinRemainingPercent ?? 10) ||
    f.quotaWeeklyMinRemainingPercent !== (currentConfig.quotaWeeklyMinRemainingPercent ?? 10) ||
    f.guardrailsEnabled !== Boolean(currentConfig.guardrailsEnabled) ||
    f.guardrailsText !== (currentConfig.guardrailsText ?? "") ||
    f.defaultWaitSeconds !== (currentConfig.defaultWaitSeconds ?? 120) ||
    f.autoUpdate !== Boolean(currentConfig.autoUpdate)
  );
}

function syncDirtyState() {
  formEditedSeq += 1;
  if (isFormDirty()) {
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
    activeMainTab = btn.dataset.tab || "general";
    syncMainTabPanels();
    if (activeMainTab === "usage") {
      void refreshMonitorOnly();
    }
  });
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
  if (paneProjectFilter === "__all__") return { project: "__all__" };
  if (paneProjectFilter) {
    return paneProjectFilter.cwd ? { cwd: paneProjectFilter.cwd } : { project: paneProjectFilter.key };
  }
  return { currentOnly: true };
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

function getMonitorProjectOptions(mon: MonitorState | null | undefined): ProjectOption[] {
  if (mon?.projectOptions && mon.projectOptions.length > 0) return mon.projectOptions;
  return (mon?.projects ?? []).map((p) => ({ key: p, label: p }));
}

function openScopeMenu() {
  closeThreadCtxMenu();
  FlexokiDropdown.closeAll();
  if (elPaneScopeMenu.classList.contains("open")) {
    closeScopeMenu();
    return;
  }
  const mon = lastMonitor;
  const projects = getMonitorProjectOptions(mon);
  const curProj = mon?.currentProject || "";
  const curOpt = mon?.currentCwd ? projects.find((p) => sameCwd(p.cwd, mon.currentCwd)) : undefined;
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
        threadRecentOverrides.clear();
        void refreshMonitorOnly();
      }
    });
    elPaneScopeMenu.appendChild(btn);
  };

  if (curProj) {
    const isCurrentActive =
      paneProjectFilter === null ||
      (paneProjectFilter !== "__all__" && Boolean(mon?.currentCwd) && sameCwd(paneProjectFilter.cwd, mon?.currentCwd));
    addItem(`当前项目 · ${curOpt?.label || curProj}`, null, isCurrentActive, mon?.currentCwd || curProj);
  }
  for (const p of projects) {
    if (curProj) {
      if (mon?.currentCwd && sameCwd(p.cwd, mon.currentCwd)) continue;
      if (!mon?.currentCwd && !p.cwd && p.label === curProj) continue;
    }
    const isActive = paneProjectFilter !== null && paneProjectFilter !== "__all__" && paneProjectFilter.key === p.key;
    addItem(p.label, p, isActive, p.cwd || p.label);
  }
  const sep = document.createElement("div");
  sep.className = "ctx-sep";
  elPaneScopeMenu.appendChild(sep);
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
  }
});
window.addEventListener("blur", () => {
  closeThreadCtxMenu();
  closeScopeMenu();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    closeThreadCtxMenu();
    closeScopeMenu();
    stopPaneAutoRefresh();
  } else if (surfaceMode === "pane" && activePaneTab === "main") {
    schedulePaneAutoRefresh();
    if (Date.now() - lastPanePollAt > 3000) {
      void pollPaneMonitorSilent();
    }
  }
});
elPaneThreadsScroll.addEventListener("scroll", closeThreadCtxMenu);
elPaneTurnsScroll.addEventListener("scroll", closeThreadCtxMenu);
window.addEventListener("scroll", closeThreadCtxMenu, true);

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
    btnCtxDelete.textContent = "确认永久删除（含分支）";
    btnCtxDelete.classList.add("confirm");
    return;
  }
  closeThreadCtxMenu();
  void runThreadAction("delete", t.threadId);
});

function renderPaneQuotaBars(
  quota: QuotaSnapshot | null,
  guardPreview?: { enabled: boolean; mode: "warn" | "block"; threshold5h: number; thresholdWeekly: number }
) {
  elPaneQuotaBars.innerHTML = "";
  if (!quota || quota.windows.length === 0) {
    elPaneQuotaBars.classList.add("empty");
    elPaneQuotaBars.classList.remove("two-col");
    return;
  }
  elPaneQuotaBars.classList.remove("empty");
  elPaneQuotaBars.classList.toggle("two-col", quota.windows.length >= 2);

  const guard = guardPreview ?? quota.quotaGuard ?? { enabled: false, mode: "warn", threshold5h: 0, thresholdWeekly: 0 };

  for (const w of quota.windows) {
    const th = guard.enabled
      ? w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720)
        ? guard.threshold5h
        : guard.thresholdWeekly
      : 0;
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

function formatShortEffort(effort?: string | null): string {
  if (!effort) return "";
  if (effort === "medium") return "med";
  if (effort === "persistent") return "24h";
  return effort;
}

function buildThreadRow(
  t: MonitorThreadItem,
  opts: { inPane: boolean; selectable?: boolean; selected?: boolean; onSelect?: () => void }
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

  const main = document.createElement("div");
  main.className = "thread-main";
  main.title = `${t.cwd || t.project}\nID: ${t.threadId}（右键管理会话）`;

  const top = document.createElement("div");
  top.className = "thread-top";
  const dot = document.createElement("span");
  dot.className = `dot ${t.active ? "warn" : t.loaded ? "ok" : ""}`;
  const title = document.createElement("span");
  title.className = "thread-title";
  title.textContent = t.title || t.project || t.threadId.slice(0, 12);
  top.append(dot, title);

  if (t.active) {
    const badge = document.createElement("span");
    badge.className = "thread-badge run";
    badge.textContent = "运行中";
    top.appendChild(badge);
  } else if (t.loaded) {
    const badge = document.createElement("span");
    badge.className = "thread-badge lock";
    badge.textContent = "占用中";
    top.appendChild(badge);
  }

  const sub = document.createElement("div");
  sub.className = "thread-sub";
  const subParts: string[] = [];
  if (!opts.inPane && t.project && t.title && t.title !== t.project) subParts.push(t.project);
  if (t.model) subParts.push(t.effort ? `${t.model} (${t.effort})` : t.model);
  else if (t.effort) subParts.push(t.effort);
  if (t.turns > 0) subParts.push(`${t.turns}轮`);
  const tokStr = formatTokens(t.totalTokens);
  if (tokStr) subParts.push(tokStr);
  if (t.cacheRate !== null) subParts.push(`缓 ${t.cacheRate}%`);
  const rel = formatRelTime(t.updatedAt);
  if (rel) subParts.push(rel);
  sub.textContent = subParts.join(" · ") || t.threadId.slice(0, 14);

  main.append(top, sub);

  const btnMore = document.createElement("button");
  btnMore.type = "button";
  btnMore.className = "more-btn";
  btnMore.textContent = "···";
  btnMore.title = "会话操作（或右键点击此行）";
  btnMore.setAttribute("aria-label", "会话操作");
  btnMore.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = btnMore.getBoundingClientRect();
    openThreadCtxMenu(t, r.right - 144, r.bottom + 4, item);
  });

  item.append(main, btnMore);
  return item;
}

function syncPaneThreadSelectionUI() {
  for (const el of Array.from(elPaneThreadsScroll.children)) {
    if (el instanceof HTMLElement) {
      el.classList.toggle("selected", Boolean(selectedPaneThreadId && el.dataset.threadId === selectedPaneThreadId));
    }
  }
}

function renderPaneTurns(mon: MonitorState) {
  const visibleTurns = selectedPaneThreadId
    ? (threadRecentOverrides.get(selectedPaneThreadId)?.records ?? mon.usage.recent.filter((r) => r.threadId === selectedPaneThreadId))
    : mon.usage.recent;
  const focusedThread = selectedPaneThreadId ? mon.threads.find((t) => t.threadId === selectedPaneThreadId) : null;

  const turnsSig = JSON.stringify([
    paneScopeSeq, selectedPaneThreadId, visibleTurns.length, visibleTurns[0],
    focusedThread
      ? [focusedThread.turns, focusedThread.totalTokens, focusedThread.cacheRate, focusedThread.avgTokPerSec]
      : mon.usage.totals,
  ]);
  if (turnsSig === lastPaneTurnsSig) return;
  lastPaneTurnsSig = turnsSig;

  elPaneDetailsLabel.textContent = "调用详情";
  btnPaneClearFilter.style.display = focusedThread ? "inline-flex" : "none";

  const sumParts: string[] = [];
  if (focusedThread) {
    const fTok = formatTokens(focusedThread.totalTokens);
    if (fTok) sumParts.push(fTok);
    if (focusedThread.cacheRate !== null) sumParts.push(`缓 ${focusedThread.cacheRate}%`);
    if (focusedThread.avgTokPerSec !== null) sumParts.push(`${focusedThread.avgTokPerSec} tok/s`);
  } else if (visibleTurns.length > 0) {
    let tokSum = 0;
    let inSum = 0;
    let cacheSum = 0;
    let outSum = 0;
    let genSum = 0;
    for (const r of visibleTurns) {
      tokSum += r.totalTokens;
      inSum += r.inputTokens;
      cacheSum += r.cachedTokens;
      if (r.outputTokens > 0 && r.genMs > 0) {
        outSum += r.outputTokens;
        genSum += r.genMs;
      }
    }
    const totStr = formatTokens(tokSum);
    if (totStr) sumParts.push(totStr);
    if (inSum > 0) sumParts.push(`缓 ${Math.round((cacheSum / inSum) * 1000) / 10}%`);
    if (outSum > 0 && genSum > 0) sumParts.push(`${Math.round((outSum / (genSum / 1000)) * 10) / 10} tok/s`);
  }
  elPaneTurnsSummary.textContent = sumParts.join(" · ");

  const prevTurnsScroll = elPaneTurnsScroll.scrollTop;
  elPaneTurnsScroll.innerHTML = "";
  if (visibleTurns.length === 0) {
    elPaneTurnsScroll.innerHTML = `<div class="m-empty">${focusedThread ? "该会话暂无经本插件记录的调用详情" : "本插件发起 Codex 对话后自动显示调用详情"}</div>`;
  } else {
    const tbl = document.createElement("table");
    tbl.className = "m-table";
    tbl.innerHTML = `<thead><tr><th>时间</th><th>模型</th><th class="num col-mid">首字</th><th class="num">缓存</th><th class="num">速度</th><th class="num col-wide">消耗</th></tr></thead>`;
    const tbody = document.createElement("tbody");
    for (const r of visibleTurns) {
      const tr = document.createElement("tr");
      tr.title = [
        r.effort ? `${r.model} (${r.effort})` : r.model,
        `总计 ${formatTokens(r.totalTokens) || "0"}`,
        `输入 ${formatTokens(r.inputTokens) || "0"}`,
        `缓存 ${formatTokens(r.cachedTokens) || "0"}`,
        `输出 ${formatTokens(r.outputTokens) || "0"}`,
        `首字 ${formatSec(r.ttftMs)}`,
        `耗时 ${formatSec(r.durationMs)}`,
      ].join(" · ");

      const fullTime = formatClockTime(r.ts);
      const tdTime = document.createElement("td");
      tdTime.className = "muted";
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

      const tdTtft = document.createElement("td");
      tdTtft.className = "num muted col-mid";
      tdTtft.textContent = formatSec(r.ttftMs);

      const tdCache = document.createElement("td");
      tdCache.className = `num${r.cacheRate !== null ? (r.cacheRate >= 80 ? " cache-hi" : r.cacheRate >= 40 ? " cache-mid" : " muted") : " muted"}`;
      tdCache.textContent = r.cacheRate !== null ? `${r.cacheRate}%` : "-";

      const tdSpeed = document.createElement("td");
      tdSpeed.className = "num";
      tdSpeed.textContent = r.tokPerSec !== null ? `${r.tokPerSec} tok/s` : "-";

      const tdTok = document.createElement("td");
      tdTok.className = "num muted col-wide";
      tdTok.textContent = formatTokens(r.totalTokens) || "0";

      tr.append(tdTime, tdModel, tdTtft, tdCache, tdSpeed, tdTok);
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    elPaneTurnsScroll.appendChild(tbl);
    elPaneTurnsScroll.scrollTop = prevTurnsScroll;
  }
}

function normalizePaneMonitorScope(mon: MonitorState): MonitorState {
  // 首次快开快照未带服务端过滤时，先按当前项目在客户端对齐，避免首帧闪现其他项目会话
  if (paneProjectFilter === null && mon.activeProject == null) {
    const target = (mon.currentProject || "").trim();
    if (!target) {
      // 尚未识别到当前项目且仍在首次水合时，不把全局对话闪到侧栏，等正式过滤结果返回
      if (!hasHydratedOnce) {
        return { ...mon, threads: [], usage: { ...mon.usage, recent: [] } };
      }
      return mon;
    }
    const key = (s: string) => (rawPlatform === "Windows" ? s.toLowerCase() : s);
    const matches = (item: { cwd: string; project: string }) =>
      mon.currentCwd && item.cwd ? sameCwd(item.cwd, mon.currentCwd) : key(item.project) === key(target);
    const filteredThreads = mon.threads.filter(matches);
    const filteredRecent = mon.usage.recent.filter(matches);
    return {
      ...mon,
      activeProject: target,
      threads: filteredThreads,
      usage: { ...mon.usage, recent: filteredRecent },
    };
  }
  return mon;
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
  if (selectedPaneThreadId && !mon.threads.some((t) => t.threadId === selectedPaneThreadId)) {
    selectedPaneThreadId = null;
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
  const prevThreadScroll = elPaneThreadsScroll.scrollTop;
  elPaneThreadsScroll.innerHTML = "";
  if (mon.threads.length > 0) {
    elPaneThreadsSection.classList.remove("empty-threads");
    for (const t of mon.threads) {
      elPaneThreadsScroll.appendChild(
        buildThreadRow(t, {
          inPane: true,
          selectable: true,
          selected: selectedPaneThreadId === t.threadId,
          onSelect: () => {
            if (selectedPaneThreadId === t.threadId) return;
            selectedPaneThreadId = t.threadId;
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
    const emptyMsg = !hasHydratedOnce
      ? "同步中..."
      : paneProjectFilter === "__all__"
        ? "暂无未归档的 Codex 对话"
        : "当前项目暂无未归档的 Codex 对话";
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
  addKpi("平均首字", formatSec(totals.avgTtftMs));
  addKpi("平均缓存", totals.cacheRate !== null ? `${totals.cacheRate}%` : "-", totals.cacheRate !== null && totals.cacheRate >= 80 ? "ok" : "");
  addKpi("平均速度", totals.avgTokPerSec !== null ? `${totals.avgTokPerSec} tok/s` : "-");

  elUsageModelsWrap.innerHTML = "";
  if (mon.usage.byModel.length === 0) {
    elUsageModelsWrap.innerHTML = `<div class="m-empty">暂无模型消耗记录</div>`;
  } else {
    const tbl = document.createElement("table");
    tbl.className = "m-table";
    tbl.innerHTML = `<thead><tr><th>模型</th><th class="num">轮次</th><th class="num">首字</th><th class="num">缓存</th><th class="num">均速</th><th class="num">消耗</th></tr></thead>`;
    const tbody = document.createElement("tbody");
    for (const m of mon.usage.byModel) {
      const tr = document.createElement("tr");
      tr.title = `输入 ${formatTokens(m.inputTokens) || "0"} · 缓存 ${formatTokens(m.cachedTokens) || "0"} · 输出 ${formatTokens(m.outputTokens) || "0"}`;

      const tdModel = document.createElement("td");
      tdModel.className = "model-cell";
      tdModel.textContent = m.model;

      const tdTurns = document.createElement("td");
      tdTurns.className = "num muted";
      tdTurns.textContent = String(m.turns);

      const tdTtft = document.createElement("td");
      tdTtft.className = "num muted";
      tdTtft.textContent = formatSec(m.avgTtftMs);

      const tdCache = document.createElement("td");
      tdCache.className = `num${m.cacheRate !== null ? (m.cacheRate >= 80 ? " cache-hi" : m.cacheRate >= 40 ? " cache-mid" : " muted") : " muted"}`;
      tdCache.textContent = m.cacheRate !== null ? `${m.cacheRate}%` : "-";

      const tdSpeed = document.createElement("td");
      tdSpeed.className = "num muted";
      tdSpeed.textContent = m.avgTokPerSec !== null ? `${m.avgTokPerSec} tok/s` : "-";

      const tdTotal = document.createElement("td");
      tdTotal.className = "num";
      tdTotal.textContent = formatTokens(m.totalTokens) || "0";

      tr.append(tdModel, tdTurns, tdTtft, tdCache, tdSpeed, tdTotal);
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    elUsageModelsWrap.appendChild(tbl);
  }

  elUsageThreadsList.innerHTML = "";
  if (mon.threads.length === 0) {
    elUsageThreadsList.innerHTML = `<div class="m-empty">暂无最近会话</div>`;
  } else {
    for (const t of mon.threads) {
      elUsageThreadsList.appendChild(buildThreadRow(t, { inPane: false }));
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
      arguments: { threadId, limit: 200, recentOnly: true },
    });
    if (seq !== threadTurnsSeq || scopeSeq !== paneScopeSeq) return;
    const sc = res.structuredContent as { usage?: { recent?: TurnMetricRecord[] } } | undefined;
    if (sc?.usage?.recent) {
      threadRecentOverrides.set(threadId, { turns, updatedAt, records: sc.usage.recent });
      if (selectedPaneThreadId === threadId && lastMonitor && surfaceMode === "pane") {
        renderPaneTurns(lastMonitor);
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
  if (inFlightRefresh || inFlightPanePoll || isPaneInteractionBusy()) {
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
      const res = await app.callServerTool({
        name: "app_get_monitor",
        arguments: {
          limit: 200,
          includeRecent: true,
          includeQuotaCache: true,
          ...getPaneScopeArgs(),
        },
      });
      if (scopeSeq !== paneScopeSeq || surfaceMode !== "pane" || activePaneTab !== "main" ||
          document.visibilityState !== "visible" || isPaneInteractionBusy()) return;
      const sc = res.structuredContent as unknown as MonitorState | undefined;
      if (!sc?.usage) return;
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

async function refreshMonitorOnly() {
  try {
    const scopeSeq = paneScopeSeq;
    const res = await app.callServerTool({
      name: "app_get_monitor",
      arguments: {
        limit: 200,
        includeRecent: surfaceMode === "pane",
        ...(surfaceMode === "pane" ? { includeQuotaCache: true, ...getPaneScopeArgs() } : {}),
      },
    });
    const sc = res.structuredContent as unknown as MonitorState | undefined;
    if (scopeSeq !== paneScopeSeq) return;
    if (sc && sc.usage) {
      if (surfaceMode === "pane") renderPaneMonitorQuota(sc);
      renderMonitor(sc);
    }
  } catch (err) {
    const msg = `刷新失败：${err instanceof Error ? err.message : String(err)}`;
    showFlash(surfaceMode === "pane" ? elPaneFlash : elUsageFlash, msg, true);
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

async function runThreadAction(action: "close" | "archive" | "delete", threadId?: string, btn?: HTMLButtonElement) {
  if (btn) btn.disabled = true;
  const label = action === "close" ? "释放" : action === "archive" ? "归档" : "删除";
  const targetFlash = surfaceMode === "pane" ? elPaneFlash : elUsageFlash;
  try {
    const scopeSeq = paneScopeSeq;
    const res = await app.callServerTool({
      name: "app_manage_thread",
      arguments: {
        action,
        ...(threadId ? { threadId } : {}),
        includeRecent: surfaceMode === "pane",
        ...(surfaceMode === "pane" ? getPaneScopeArgs() : {}),
      },
    });
    const sc = res.structuredContent as { ok?: boolean; monitor?: MonitorState; closed?: string[]; error?: string } | undefined;
    if (res.isError || !sc?.ok) {
      const errText =
        sc?.error ||
        (Array.isArray(res.content) && res.content[0] && "text" in res.content[0] ? String(res.content[0].text) : `${label}失败`);
      showFlash(targetFlash, errText.slice(0, 32), true);
      return;
    }
    if (scopeSeq !== paneScopeSeq) return;
    if (sc.monitor) {
      renderMonitor(sc.monitor);
    } else {
      await refreshMonitorOnly();
    }
    if (action === "close" && !threadId) {
      const count = Array.isArray(sc.closed) ? sc.closed.length : 0;
      showFlash(targetFlash, count > 0 ? `已释放 ${count} 个` : "无空闲占用");
    } else {
      showFlash(targetFlash, `已${label}`);
    }
  } catch {
    showFlash(targetFlash, `${label}失败`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function readNum(input: HTMLInputElement): number {
  const n = Number(input.value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(99, Math.round(n)));
}

function syncQuotaWindowAvailability() {
  if (!lastQuota || lastQuota.windows.length === 0) {
    elRowQuota5h.classList.remove("row-disabled");
    elRowQuotaWeekly.classList.remove("row-disabled");
    elQuota5hInput.disabled = false;
    elQuotaWeeklyInput.disabled = false;
    elDescQuota5h.textContent = "填 0 不监控";
    elDescQuotaWeekly.textContent = "填 0 不监控";
    return;
  }

  const has5h = lastQuota.windows.some((w) => w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720));
  const hasWeekly = lastQuota.windows.some((w) => w.key === "weekly" || (w.windowMins !== null && w.windowMins > 720));

  elRowQuota5h.classList.toggle("row-disabled", !has5h);
  elQuota5hInput.disabled = !has5h;
  elDescQuota5h.textContent = has5h ? "填 0 不监控" : "当前账号无 5 小时额度";

  elRowQuotaWeekly.classList.toggle("row-disabled", !hasWeekly);
  elQuotaWeeklyInput.disabled = !hasWeekly;
  elDescQuotaWeekly.textContent = hasWeekly ? "填 0 不监控" : "当前账号无周额度";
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
  const enabled = elQuotaGuardEnabled.checked;
  elGuardBody.classList.toggle("disabled", !enabled);
  syncQuotaWindowAvailability();
  const v5h = readNum(elQuota5hInput);
  const vWk = readNum(elQuotaWeeklyInput);

  for (const grp of presetGroups) {
    const target = grp.dataset.for;
    const curVal = target === "5h" ? v5h : vWk;
    for (const btn of Array.from(grp.querySelectorAll<HTMLButtonElement>(".preset"))) {
      btn.classList.toggle("active", enabled && Number(btn.dataset.pct) === curVal);
    }
  }
  if (lastQuota) {
    const guardPreview = { enabled, mode: activeQuotaMode, threshold5h: v5h, thresholdWeekly: vWk };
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
  guardPreview?: { enabled: boolean; mode: "warn" | "block"; threshold5h: number; thresholdWeekly: number }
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

  const guard = guardPreview ?? quota.quotaGuard ?? { enabled: false, mode: "warn", threshold5h: 0, thresholdWeekly: 0 };

  for (const w of quota.windows) {
    const row = document.createElement("div");
    row.className = "quota-row";

    const th = guard.enabled
      ? w.key === "5h" || (w.windowMins !== null && w.windowMins <= 720)
        ? guard.threshold5h
        : guard.thresholdWeekly
      : 0;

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
      cut.className = `bar-cut${guard.mode === "block" ? " block" : ""}`;
      cut.style.left = `${Math.max(1, Math.min(99, 100 - th))}%`;
      cut.title = `${guard.mode === "block" ? "拦截线" : "提醒线"}：剩余 ${th}%`;
      bar.appendChild(cut);
    }

    row.appendChild(top);
    row.appendChild(bar);
    elQuotaList.appendChild(row);
  }

  const foot: string[] = [];
  const todayStr = formatTokens(quota.todayTokens);
  if (todayStr) foot.push(`今日消耗 ${todayStr}`);
  const sessionStr = formatTokens(quota.sessionTokens?.total);
  if (sessionStr) foot.push(`当前会话 ${sessionStr}`);
  if (guard.enabled) {
    const modeTxt = guard.mode === "block" ? "阻止新任务" : "提醒主 Agent";
    foot.push(`低额度：${modeTxt}`);
  }

  if (foot.length > 0) {
    elQuotaFoot.style.display = "flex";
    for (const text of foot) {
      const s = document.createElement("span");
      s.textContent = text;
      elQuotaFoot.appendChild(s);
    }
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
    btnSave.disabled = !currentConfig;
  }
  liveCodexCfg = state.codexLiveConfig ?? null;
  lastPaneQuotaSig = "";
  lastQuota = state.account?.quota ?? null;

  const pluginVer = state.pluginVersion || "0.1.4";
  elPluginVer.textContent = pluginVer;
  elPaneVer.textContent = pluginVer;
  if (!btnApplyUpdate.dataset.version) {
    elUpdateStatusText.textContent = `v${pluginVer}`;
    elUpdateStatusText.className = "desc update-status";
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
    rawEmail = "";
    rawVersion = "";
    renderAccountMeta();
  } else if (state.account?.loggedIn) {
    elErrBanner.classList.remove("show");
    elPaneErrBanner.classList.remove("show");
    const planKey = (state.account.planType || lastQuota?.planType || "").toLowerCase();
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

    elQuotaGuardEnabled.checked = Boolean(state.config.quotaGuardEnabled);
    activeQuotaMode = state.config.quotaGuardMode === "block" ? "block" : "warn";
    setSegmented(qmodeButtons, "qmode", activeQuotaMode);
    elQuota5hInput.value = String(state.config.quota5hMinRemainingPercent ?? 10);
    elQuotaWeeklyInput.value = String(state.config.quotaWeeklyMinRemainingPercent ?? 10);

    elGuardrailsEnabled.checked = Boolean(state.config.guardrailsEnabled);
    elGuardrailsText.value = state.config.guardrailsText ?? state.defaultGuardrails ?? "";
    elGuardrailsText.disabled = !elGuardrailsEnabled.checked;

    const waitVal = String(state.config.defaultWaitSeconds ?? 120);
    const waitOpts = WAIT_PRESETS.some((o) => o.value === waitVal)
      ? WAIT_PRESETS
      : [...WAIT_PRESETS, { value: waitVal, label: `每 ${waitVal} 秒回报进度`, tag: "自定义" }];
    ddWait.setOptions(waitOpts, waitVal);
    elAutoUpdateEnabled.checked = Boolean(state.config.autoUpdate);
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

const app = new App({ name: "hip-agy-codex", version: "0.1.4" }, {});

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
      const res = await app.callServerTool({
        name: "app_get_settings",
        arguments: {
          includeRecent: surfaceMode === "pane",
          lightweight: surfaceMode === "pane",
          ...(surfaceMode === "pane" ? getPaneScopeArgs() : {}),
        },
      });
      if (myRefreshSeq !== refreshSeq) return;
      lastPanePollAt = Date.now();
      lastFullQuotaSyncAt = lastPanePollAt;
      const sc = res.structuredContent as unknown as PanelState | undefined;
      if (sc && sc.config) {
        if (scopeSeq !== paneScopeSeq) delete sc.monitor;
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
    const res = await app.callServerTool({ name: "app_save_settings", arguments: payload });
    const sc = res.structuredContent as { ok?: boolean; config?: CodexControlConfig } | undefined;
    if (res.isError || !sc?.ok || !sc.config) {
      const errText = Array.isArray(res.content) && res.content[0] && "text" in res.content[0] ? String(res.content[0].text) : "保存失败";
      setToast(`保存失败：${errText}`, "err");
      return;
    }
    configMutationSeq += 1;
    currentConfig = sc.config;
    syncQuotaGuardUI();
    if (isFormDirty()) {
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
    elGuardrailsText.disabled = !sc.config.guardrailsEnabled;
    if (isFormDirty()) {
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

elGuardrailsEnabled.addEventListener("change", () => {
  elGuardrailsText.disabled = !elGuardrailsEnabled.checked;
  syncDirtyState();
});
elGuardrailsText.addEventListener("input", syncDirtyState);
elAutoUpdateEnabled.addEventListener("change", syncDirtyState);

elQuotaGuardEnabled.addEventListener("change", () => {
  syncQuotaGuardUI();
  syncDirtyState();
});
elQuota5hInput.addEventListener("input", () => {
  syncQuotaGuardUI();
  syncDirtyState();
});
elQuotaWeeklyInput.addEventListener("input", () => {
  syncQuotaGuardUI();
  syncDirtyState();
});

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
for (const btn of qmodeButtons) {
  btn.addEventListener("click", () => {
    activeQuotaMode = btn.dataset.qmode === "block" ? "block" : "warn";
    setSegmented(qmodeButtons, "qmode", activeQuotaMode);
    syncQuotaGuardUI();
    syncDirtyState();
  });
}
for (const grp of presetGroups) {
  const target = grp.dataset.for;
  for (const chip of Array.from(grp.querySelectorAll<HTMLButtonElement>(".preset"))) {
    chip.addEventListener("click", () => {
      elQuotaGuardEnabled.checked = true;
      if (target === "5h") elQuota5hInput.value = chip.dataset.pct || "10";
      else elQuotaWeeklyInput.value = chip.dataset.pct || "10";
      syncQuotaGuardUI();
      syncDirtyState();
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
    elUpdateStatusText.textContent = "正在检查 GitHub Release...";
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
        elUpdateStatusText.className = "desc update-status err";
      }
      return;
    }
    if (sc.noRelease) {
      elTabUpdateDot.classList.remove("show");
      if (!silent) {
        elUpdateStatusText.textContent = `v${sc.currentVersion || elPluginVer.textContent} · 仓库尚未发布 Release`;
        elUpdateStatusText.className = "desc update-status";
      }
      return;
    }
    if (sc.hasUpdate && sc.latestVersion) {
      elTabUpdateDot.classList.add("show");
      elUpdateStatusText.textContent = `发现新版本 v${sc.latestVersion}（当前 v${sc.currentVersion}）`;
      elUpdateStatusText.className = "desc update-status warn";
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
        elUpdateStatusText.textContent = `已是最新版本 v${sc.currentVersion || elPluginVer.textContent}`;
        elUpdateStatusText.className = "desc update-status ok";
        setToast("已是最新版本", "ok");
      }
    }
  } catch (err) {
    if (!silent) {
      elUpdateStatusText.textContent = `检查失败：${err instanceof Error ? err.message : String(err)}`;
      elUpdateStatusText.className = "desc update-status err";
    }
  } finally {
    if (!silent) btnCheckUpdate.disabled = false;
  }
}

async function applyPluginUpdate(opts?: { isAuto?: boolean }) {
  const isAuto = Boolean(opts?.isAuto);
  btnApplyUpdate.disabled = true;
  btnCheckUpdate.disabled = true;
  elUpdateStatusText.textContent = isAuto ? "检测到新版本，正在后台静默升级..." : "正在下载并校验更新包...";
  elUpdateStatusText.className = "desc update-status";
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
            ? `发现新版本 v${pendingVer}（有运行中任务，已延后静默更新）`
            : `发现新版本 v${pendingVer}（当前 v${elPluginVer.textContent}）`;
        elUpdateStatusText.className = "desc update-status warn";
      } else {
        elUpdateStatusText.textContent = `v${elPluginVer.textContent}`;
        elUpdateStatusText.className = "desc update-status";
      }
      return;
    }
    if (!sc?.ok) {
      elUpdateStatusText.textContent = sc?.error || "更新失败";
      elUpdateStatusText.className = "desc update-status err";
      if (!isAuto) setToast(sc?.error || "更新失败", "err");
      return;
    }
    const ver = sc.updatedVersion || btnApplyUpdate.dataset.version || "";
    btnApplyUpdate.style.display = "none";
    delete btnApplyUpdate.dataset.version;
    elTabUpdateDot.classList.remove("show");
    elUpdateStatusText.textContent = `已写入 v${ver}，正在重载（若版本未更新请刷新或重启）`;
    elUpdateStatusText.className = "desc update-status ok";
    setToast(`已写入 v${ver}，正在重载...`, "ok");
    setTimeout(() => {
      void refreshFromServer();
    }, 1500);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    elUpdateStatusText.textContent = `更新失败：${msg}`;
    elUpdateStatusText.className = "desc update-status err";
    if (!isAuto) setToast(`更新失败：${msg}`, "err");
  } finally {
    btnApplyUpdate.disabled = false;
    btnCheckUpdate.disabled = false;
  }
}

btnRefresh.addEventListener("click", () => void refreshFromServer());
btnPaneRefresh.addEventListener("click", () => void refreshFromServer());
btnSave.addEventListener("click", saveSettings);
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

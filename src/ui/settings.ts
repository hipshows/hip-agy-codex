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
    this.setValue(value, false);
    this.renderMenu();
  }

  getValue(): string {
    return this.value;
  }

  setValue(value: string, triggerChange = false) {
    this.value = value;
    const match = this.options.find((o) => o.value === value) ?? this.options[0];
    this.textEl.textContent = match ? (match.value === "" && match.tag ? `${match.label} · ${match.tag}` : match.label) : value;
    this.renderMenu();
    if (triggerChange) this.onChange(this.value);
  }

  private renderMenu() {
    this.menu.innerHTML = "";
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
        this.renderMenu();
        if (changed) this.onChange(this.value);
      });
      this.menu.appendChild(btn);
    }
  }

  toggle() {
    if (this.root.classList.contains("open")) {
      this.close();
      return;
    }
    FlexokiDropdown.closeAll();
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

const elPluginVer = $<HTMLSpanElement>("pluginVer");
const elConnDot = $<HTMLSpanElement>("connDot");
const elConnText = $<HTMLSpanElement>("connText");
const elErrBanner = $<HTMLDivElement>("errBanner");
const elAccountMeta = $<HTMLSpanElement>("accountMeta");
const btnToggleEmail = $<HTMLButtonElement>("btnToggleEmail");
const elEffectiveModelMeta = $<HTMLSpanElement>("effectiveModelMeta");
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
const elEnvPlatform = $<HTMLSpanElement>("envPlatform");
const elEnvList = $<HTMLDivElement>("envList");
const elTabUpdateDot = $<HTMLSpanElement>("tabUpdateDot");
const elUpdateStatusText = $<HTMLDivElement>("updateStatusText");
const btnCheckUpdate = $<HTMLButtonElement>("btnCheckUpdate");
const btnApplyUpdate = $<HTMLButtonElement>("btnApplyUpdate");
const elConfigPathText = $<HTMLDivElement>("configPathText");
const elToast = $<HTMLSpanElement>("toast");
const elSaveKbd = $<HTMLSpanElement>("saveKbd");
const btnRefresh = $<HTMLButtonElement>("btnRefresh");
const btnSave = $<HTMLButtonElement>("btnSave");
const btnResetGuardrails = $<HTMLButtonElement>("btnResetGuardrails");

const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab-btn"));
const tabPanels = Array.from(document.querySelectorAll<HTMLDivElement>(".tab-panel"));
const verbosityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-verbosity]"));
const tierButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tier]"));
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
let activeVerbosity: "low" | "medium" | "high" = "medium";
let activeTier: "default" | "priority" = "default";
let activeReviewer: "auto_review" | "user" = "auto_review";
let activeQuotaMode: "warn" | "block" = "warn";
let rawPlan = "";
let rawEmail = "";
let rawVersion = "";
let showEmail = false; // 默认隐藏账号邮箱
let autoCheckStarted = false;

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
  updateEffectiveSummary();
  if (isFormDirty()) {
    setToast("有未保存修改", "warn");
  } else {
    setToast("已同步", "");
  }
}

function renderAccountMeta() {
  const parts: string[] = [];
  if (rawPlan) parts.push(rawPlan);
  if (rawVersion) parts.push(rawVersion);
  if (rawEmail) {
    parts.push(showEmail ? rawEmail : "已隐藏账号");
    btnToggleEmail.style.display = "inline-flex";
    btnToggleEmail.innerHTML = showEmail ? EYE_OPEN_SVG : EYE_OFF_SVG;
    btnToggleEmail.title = showEmail ? "隐藏账号" : "显示账号";
  } else {
    btnToggleEmail.style.display = "none";
  }
  elAccountMeta.textContent = parts.join(" · ") || "未登录";
}

btnToggleEmail.addEventListener("click", () => {
  showEmail = !showEmail;
  renderAccountMeta();
});

const ddModel = new FlexokiDropdown($("ddModel"), (val) => {
  rebuildEffortOptions(val, ddEffort.getValue());
  syncDirtyState();
});

const ddEffort = new FlexokiDropdown($("ddEffort"), () => {
  updatePersistentWarning();
  syncDirtyState();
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

for (const btn of tabButtons) {
  btn.addEventListener("click", () => {
    FlexokiDropdown.closeAll();
    const target = btn.dataset.tab;
    for (const b of tabButtons) b.classList.toggle("active", b.dataset.tab === target);
    for (const p of tabPanels) p.classList.toggle("active", p.id === `panel-${target}`);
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

function getEffectiveModelInfo(): CompactModelInfo | undefined {
  const chosenId = ddModel.getValue() || liveCodexCfg?.model || "";
  return (
    currentModels.find((m) => m.id === chosenId) ??
    currentModels.find((m) => m.isDefault) ??
    currentModels[0]
  );
}

function updateEffectiveSummary() {
  const effModel = ddModel.getValue() || liveCodexCfg?.model || getEffectiveModelInfo()?.id || "未指定";
  const effEffort = ddEffort.getValue() || liveCodexCfg?.effort || getEffectiveModelInfo()?.defaultEffort || "默认";
  const verbLabel = activeVerbosity === "low" ? "精简" : activeVerbosity === "high" ? "详尽" : "标准";
  const tierSuffix = activeTier === "priority" ? " · 2x" : "";
  elEffectiveModelMeta.textContent = `当前生效：${effModel} · ${effEffort} · ${verbLabel}${tierSuffix}`;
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
  elEnvPlatform.textContent = platform ? `当前平台：${platform}` : "";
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
    renderQuota(lastQuota, { enabled, mode: activeQuotaMode, threshold5h: v5h, thresholdWeekly: vWk });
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

  ddEffort.setOptions(opts, selectedEffort || "");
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
    const empty = document.createElement("div");
    empty.className = "meta-line";
    empty.textContent = "暂无额度数据";
    elQuotaList.appendChild(empty);
    return;
  }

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
  if (todayStr) foot.push(`今日消耗 ${todayStr} tokens`);
  const sessionStr = formatTokens(quota.sessionTokens?.total);
  if (sessionStr) foot.push(`当前会话 ${sessionStr} tokens`);
  if (guard.enabled) {
    const modeTxt = guard.mode === "block" ? "阻止新任务" : "提醒主 Agent";
    foot.push(`低额度策略：${modeTxt}`);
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

function renderState(state: PanelState) {
  currentModels = Array.isArray(state.models) ? state.models : [];
  currentConfig = state.config;
  liveCodexCfg = state.codexLiveConfig ?? null;
  lastQuota = state.account?.quota ?? null;

  const pluginVer = state.pluginVersion || "0.1.2";
  elPluginVer.textContent = pluginVer;
  if (!btnApplyUpdate.dataset.version) {
    elUpdateStatusText.textContent = `v${pluginVer}`;
    elUpdateStatusText.className = "desc update-status";
  }
  renderEnvironment(state.environment, state.platform);

  if (state.error) {
    elConnDot.className = "dot err";
    elConnText.textContent = "异常";
    const badItem = state.environment?.find((e) => !e.ok);
    elErrBanner.textContent = badItem
      ? `${badItem.label}异常：${badItem.hint || badItem.value}`
      : state.error.slice(0, 120);
    elErrBanner.classList.add("show");
    rawPlan = "";
    rawEmail = "";
    rawVersion = "";
    renderAccountMeta();
  } else if (state.account?.loggedIn) {
    elErrBanner.classList.remove("show");
    const planKey = (state.account.planType || lastQuota?.planType || "").toLowerCase();
    rawPlan = PLAN_LABELS[planKey] || (planKey ? planKey.toUpperCase() : "");
    const triggered = Boolean(lastQuota?.quotaAlert?.triggered);
    elConnDot.className = triggered ? "dot warn" : "dot ok";
    elConnText.textContent = triggered ? "低额度" : "在线";
    rawEmail = state.account.email || "";
    const cliNum = state.version?.version ? state.version.version.replace(/^codex-cli\s+/i, "") : "";
    rawVersion = cliNum ? `CLI ${cliNum}` : "";
    renderAccountMeta();
  } else {
    elConnDot.className = "dot err";
    elConnText.textContent = "未登录";
    elErrBanner.textContent = "未检测到本机 Codex 登录，请在终端运行 codex login 后点刷新。";
    elErrBanner.classList.add("show");
    rawPlan = "";
    rawEmail = "";
    const cliNum = state.version?.version ? state.version.version.replace(/^codex-cli\s+/i, "") : "";
    rawVersion = cliNum ? `CLI ${cliNum}` : "";
    renderAccountMeta();
  }

  const liveModelId = liveCodexCfg?.model || currentModels.find((m) => m.isDefault)?.id || "";
  const liveModelObj = currentModels.find((m) => m.id === liveModelId);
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
  if (state.config.model && !currentModels.some((m) => m.id === state.config.model)) {
    modelOpts.push({ value: state.config.model, label: state.config.model });
  }
  ddModel.setOptions(modelOpts, state.config.model || "");

  rebuildEffortOptions(state.config.model, state.config.effort);

  activeVerbosity =
    state.config.verbosity === "low" || state.config.verbosity === "high" ? state.config.verbosity : "medium";
  setSegmented(verbosityButtons, "verbosity", activeVerbosity);

  activeTier = state.config.serviceTier === "priority" ? "priority" : "default";
  setSegmented(tierButtons, "tier", activeTier);

  activeReviewer = state.config.approvalsReviewer === "user" ? "user" : "auto_review";
  setSegmented(reviewerButtons, "reviewer", activeReviewer);

  ddSandbox.setValue(state.config.sandbox || "workspace-write", false);
  ddPolicy.setValue(state.config.approvalPolicy || "on-request", false);

  elQuotaGuardEnabled.checked = Boolean(state.config.quotaGuardEnabled);
  activeQuotaMode = state.config.quotaGuardMode === "block" ? "block" : "warn";
  setSegmented(qmodeButtons, "qmode", activeQuotaMode);
  elQuota5hInput.value = String(state.config.quota5hMinRemainingPercent ?? 10);
  elQuotaWeeklyInput.value = String(state.config.quotaWeeklyMinRemainingPercent ?? 10);
  syncQuotaGuardUI();

  elGuardrailsEnabled.checked = Boolean(state.config.guardrailsEnabled);
  elGuardrailsText.value = state.config.guardrailsText ?? state.defaultGuardrails ?? "";
  elGuardrailsText.disabled = !elGuardrailsEnabled.checked;

  const waitVal = String(state.config.defaultWaitSeconds ?? 120);
  const waitOpts = WAIT_PRESETS.some((o) => o.value === waitVal)
    ? WAIT_PRESETS
    : [...WAIT_PRESETS, { value: waitVal, label: `每 ${waitVal} 秒回报进度`, tag: "自定义" }];
  ddWait.setOptions(waitOpts, waitVal);
  elAutoUpdateEnabled.checked = Boolean(state.config.autoUpdate);

  elConfigPathText.textContent = state.configPath ? `配置文件：${state.configPath}` : "";

  updateEffectiveSummary();

  // 打开面板时静默检查一次更新（命中 6 小时缓存时不发网络请求）
  if (!autoCheckStarted) {
    autoCheckStarted = true;
    void checkUpdate({ force: false, silent: true });
  }
}

const app = new App({ name: "hip-agy-codex", version: "0.1.2" }, {});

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
    renderState(sc);
    setToast("已同步实时配置", "ok");
  }
};

app.onhostcontextchanged = (ctx) => applyTheme(ctx);

async function refreshFromServer() {
  btnRefresh.disabled = true;
  setToast("刷新中...");
  try {
    const res = await app.callServerTool({ name: "app_get_settings", arguments: {} });
    const sc = res.structuredContent as unknown as PanelState | undefined;
    if (sc && sc.config) {
      renderState(sc);
      setToast("已刷新", "ok");
    }
  } catch (err) {
    setToast(`刷新失败：${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    btnRefresh.disabled = false;
  }
}

async function saveSettings() {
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
    currentConfig = sc.config;
    syncQuotaGuardUI();
    updateEffectiveSummary();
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
    currentConfig = sc.config;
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
    syncDirtyState();
  });
}
for (const btn of tierButtons) {
  btn.addEventListener("click", () => {
    activeTier = btn.dataset.tier === "priority" ? "priority" : "default";
    setSegmented(tierButtons, "tier", activeTier);
    syncDirtyState();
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
    if (ver) elPluginVer.textContent = ver;
    elUpdateStatusText.textContent = `已更新至 v${ver}，正在重载插件`;
    elUpdateStatusText.className = "desc update-status ok";
    setToast(`已更新至 v${ver}，正在重载...`, "ok");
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

btnRefresh.addEventListener("click", refreshFromServer);
btnSave.addEventListener("click", saveSettings);
btnResetGuardrails.addEventListener("click", resetGuardrails);
btnCheckUpdate.addEventListener("click", () => void checkUpdate({ force: true, silent: false }));
btnApplyUpdate.addEventListener("click", () => void applyPluginUpdate({ isAuto: false }));

window.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void saveSettings();
  }
});

void (async () => {
  try {
    await app.connect();
    applyTheme(app.getHostContext());
    setTimeout(() => {
      if (!currentConfig) {
        void refreshFromServer();
      }
    }, 300);
  } catch (err) {
    setToast(`连接宿主失败：${err instanceof Error ? err.message : String(err)}`, "err");
  }
})();

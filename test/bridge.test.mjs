import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const serverEntry = path.join(rootDir, "dist", "server.mjs");

class McpTestClient {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.buf = "";
    this.pending = new Map();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      this.buf += chunk;
      let idx = this.buf.indexOf("\n");
      while (idx !== -1) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(String(msg.id))) {
            const p = this.pending.get(String(msg.id));
            this.pending.delete(String(msg.id));
            if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
            else p.resolve(msg.result);
          }
        }
        idx = this.buf.indexOf("\n");
      }
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(String(id), { resolve, reject });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  close() {
    this.child.kill();
  }
}

test("MCP server lists unified deduplicated tools, app-only visibility, MCP App UI resource, and hot-reload", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hip-agy-codex-test-"));
  const fakePluginRoot = path.join(tmpDir, "plugin-root");
  fs.mkdirSync(path.join(fakePluginRoot, "skills", "hip-agy-codex"), { recursive: true });
  fs.copyFileSync(path.join(rootDir, "plugin.json"), path.join(fakePluginRoot, "plugin.json"));
  fs.copyFileSync(
    path.join(rootDir, "skills", "hip-agy-codex", "SKILL.md"),
    path.join(fakePluginRoot, "skills", "hip-agy-codex", "SKILL.md")
  );
  const child = spawn(process.execPath, [serverEntry, `--data-dir=${tmpDir}`], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, HIP_AGY_CODEX_PLUGIN_ROOT: fakePluginRoot },
  });
  const client = new McpTestClient(child);

  try {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-harness", version: "0.0.1" },
    });
    assert.equal(init.serverInfo.name, "hip-agy-codex");
    client.notify("notifications/initialized", {});

    // 1. 验证工具列表与可见性隔离（6 个去重模型工具 + 9 个 app-only 工具）
    const toolsRes = await client.request("tools/list", {});
    const tools = toolsRes.tools;
    const byName = new Map(tools.map((t) => [t.name, t]));

    const modelTools = ["info", "chat", "review", "control", "respond", "settings"];
    const appTools = [
      "app_get_settings",
      "app_get_monitor",
      "app_manage_thread",
      "app_clear_usage",
      "app_save_settings",
      "app_reset_guardrails",
      "app_reset_skill",
      "app_check_update",
      "app_apply_update",
    ];

    for (const name of modelTools) {
      assert.ok(byName.has(name), `missing tool ${name}`);
    }
    assert.equal(byName.get("info").annotations?.readOnlyHint, true);
    assert.equal(byName.get("review").annotations?.readOnlyHint, true);
    assert.equal(byName.get("settings").annotations?.readOnlyHint, true);
    assert.equal(byName.get("chat").annotations?.readOnlyHint, false);
    assert.equal(byName.get("control").annotations?.destructiveHint, true);
    assert.equal(byName.get("info").inputSchema.properties.fullReply.type, "boolean");
    assert.ok(byName.get("control").inputSchema.properties.action.enum.includes("close"));
    assert.ok(byName.get("control").inputSchema.properties.action.enum.includes("delete"));
    for (const name of ["chat", "review", "control", "respond"]) {
      const wait = byName.get(name).inputSchema.properties.waitSeconds;
      assert.equal(wait.minimum, 0);
      assert.equal(wait.maximum, 150);
    }
    assert.equal(byName.get("control").inputSchema.properties.config.properties.defaultWaitSeconds.maximum, 150);
    assert.equal(byName.get("app_save_settings").inputSchema.properties.defaultWaitSeconds.maximum, 150);
    const settingsTool = byName.get("settings");
    assert.equal(settingsTool._meta?.ui?.resourceUri, "ui://hip-agy-codex/settings.html");
    assert.equal(settingsTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.length, 2);
    assert.equal(settingsTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0]?.title, "hip-agy-codex");
    assert.equal(settingsTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0]?.hideFloatingComposer, true);

    for (const appToolName of appTools) {
      const t = byName.get(appToolName);
      assert.ok(t, `missing app tool ${appToolName}`);
      assert.deepEqual(t._meta?.ui?.visibility, ["app"]);
    }
    assert.equal(tools.length, modelTools.length + appTools.length);

    // 2. 验证 UI Resource 符合 MCP App 协议，包含 5%/10%/20% 预设、自动更新开关与统一命名
    const resList = await client.request("resources/list", {});
    const uiRes = resList.resources.find((r) => r.uri === "ui://hip-agy-codex/settings.html");
    assert.ok(uiRes, "missing settings UI resource");
    assert.equal(uiRes.mimeType, "text/html;profile=mcp-app");

    const uiRead = await client.request("resources/read", { uri: "ui://hip-agy-codex/settings.html" });
    const html = uiRead.contents[0].text;
    assert.ok(html.includes("<script>") && !html.includes("<!--__INLINE_SCRIPT__-->"), "UI script not inlined");
    assert.ok(html.includes("<title>hip-agy-codex</title>"));
    assert.ok(html.includes('data-tab="general"') && html.includes('data-tab="usage"') && html.includes('data-tab="safety"') && html.includes('data-tab="prompt"') && !html.includes('data-tab="system"'));
    assert.ok(html.includes('id="paneRoot"') && html.includes('id="globalRoot"') && html.includes('id="threadCtxMenu"'));
    assert.ok(html.includes('data-panetab="main"') && html.includes('data-panetab="quick"') && html.includes("实时监控") && html.includes("pane-tab-icon"));
    assert.ok(html.includes('id="paneQuotaBars"') && html.includes('id="paneVer"') && html.includes("brand-logo") && html.includes("help-tip") && html.includes("ctx-active"));
    assert.ok(html.indexOf("系统设置") < html.indexOf("数据统计"), "系统设置 should appear above 数据统计");
    assert.ok(!html.includes('btnToggleMode') && !html.includes('subtab-btn') && !html.includes('btnPaneReleaseAll') && !html.includes('configPathText') && !html.includes('tabLockBadge') && !html.includes("点选即生效") && !html.includes("点选即热生效"));
    assert.ok(html.includes(">详细<") && !html.includes(">详尽<") && html.includes("调用详情"));
    assert.ok(html.includes('data-verbosity="low"') && html.includes('data-verbosity="medium"') && html.includes('data-verbosity="high"'));
    assert.ok(html.includes('data-closeaction="keep"') && html.includes('data-closeaction="archive"') && html.includes('data-closeaction="delete"'));
    assert.ok(html.includes('id="skillText"') && html.includes('id="btnResetSkill"') && html.includes('id="deleteCloseWarn"') && html.includes("btn-clear-usage"));
    assert.ok(html.includes('class="stepper"') && html.includes('data-step="-1"') && html.includes('data-step="1"') && !html.includes('id="quotaGuardEnabled"') && !html.includes('data-qmode="block"'));
    assert.ok(html.includes('data-pct="5"') && html.includes('data-pct="10"') && html.includes('data-pct="20"'));
    assert.ok(!html.includes('data-pct="15"'), "Legacy 15% preset should be removed");
    assert.ok(html.includes("autoUpdateEnabled") && html.includes("btnCheckUpdate") && html.includes("btnApplyUpdate"));
    assert.ok(html.length < 10 * 1024 * 1024, "UI HTML exceeds 10 MiB limit");

    // 3. 验证默认配置（低额度提醒默认开启 5%、追加提示词默认关闭、autoUpdate=false）
    const initCfgRes = await client.request("tools/call", {
      name: "info",
      arguments: { action: "config" },
    });
    const initCfg = JSON.parse(initCfgRes.content[0].text);
    assert.equal(initCfg.config.guardrailsEnabled, false);
    assert.equal(initCfg.config.verbosity, "medium");
    assert.equal(initCfg.config.closeThreadAction, "keep");
    assert.equal(initCfg.config.quota5hMinRemainingPercent, 5);
    assert.equal(initCfg.config.quotaWeeklyMinRemainingPercent, 5);
    assert.equal(initCfg.config.autoUpdate, false);
    assert.equal(initCfg.usingDefaultGuardrails, true);
    assert.equal(initCfg.defaultGuardrails, undefined);
    assert.ok(initCfg.config.guardrailsText.includes("避免过度防御"));

    // 4. 验证主 Agent 通过 control(config_set / reset_guardrails) 热读写配置与提示词
    const agentSetRes = await client.request("tools/call", {
      name: "control",
      arguments: {
        action: "config_set",
        config: {
          model: "gpt-6.3-astra",
          effort: "high",
          verbosity: "low",
          closeThreadAction: "archive",
          autoUpdate: true,
          quota5hMinRemainingPercent: 5,
          quotaWeeklyMinRemainingPercent: 20,
          guardrailsText: "AGENT_TUNED_PROMPT_V1",
        },
      },
    });
    const agentSet = JSON.parse(agentSetRes.content[0].text);
    assert.equal(agentSet.ok, true);
    assert.equal(agentSet.config.model, "gpt-6.3-astra");
    assert.equal(agentSet.config.verbosity, "low");
    assert.equal(agentSet.config.closeThreadAction, "archive");
    assert.equal(agentSet.config.autoUpdate, true);
    assert.equal(agentSet.config.quota5hMinRemainingPercent, 5);
    assert.equal(agentSet.config.quotaWeeklyMinRemainingPercent, 20);
    assert.equal(agentSet.config.guardrailsText, "AGENT_TUNED_PROMPT_V1");

    const agentResetRes = await client.request("tools/call", {
      name: "control",
      arguments: { action: "reset_guardrails" },
    });
    const agentReset = JSON.parse(agentResetRes.content[0].text);
    assert.equal(agentReset.ok, true);
    assert.ok(agentReset.config.guardrailsText.includes("避免过度防御"));

    // 5. 验证面板 app_save_settings、app_reset_guardrails 与 SKILL.md 读写/重置热生效
    const saveRes = await client.request("tools/call", {
      name: "app_save_settings",
      arguments: {
        model: "gpt-6.2-sol",
        effort: "medium",
        serviceTier: "priority",
        approvalsReviewer: "auto_review",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        quota5hMinRemainingPercent: 10,
        quotaWeeklyMinRemainingPercent: 20,
        closeThreadAction: "delete",
        autoUpdate: false,
        guardrailsText: "CUSTOM_RULE_123",
        skillText: "---\nname: hip-agy-codex\ndescription: custom\n---\n\n# 自定义手册\n",
      },
    });
    assert.equal(saveRes.structuredContent.ok, true);
    assert.ok(saveRes.structuredContent.skillText.includes("# 自定义手册"));
    assert.ok(
      fs.readFileSync(path.join(fakePluginRoot, "skills", "hip-agy-codex", "SKILL.md"), "utf8").includes("# 自定义手册")
    );

    const cfgRes = await client.request("tools/call", {
      name: "info",
      arguments: { action: "config" },
    });
    const parsed = JSON.parse(cfgRes.content[0].text);
    assert.equal(parsed.config.model, "gpt-6.2-sol");
    assert.equal(parsed.config.effort, "medium");
    assert.equal(parsed.config.serviceTier, "priority");
    assert.equal(parsed.config.closeThreadAction, "delete");
    assert.equal(parsed.config.autoUpdate, false);
    assert.equal(parsed.config.guardrailsText, "CUSTOM_RULE_123");
    assert.equal(parsed.usingDefaultGuardrails, false);
    assert.ok(parsed.defaultGuardrails.includes("避免过度防御"));

    const resetRes = await client.request("tools/call", {
      name: "app_reset_guardrails",
      arguments: {},
    });
    assert.ok(resetRes.structuredContent.config.guardrailsText.includes("避免过度防御"));

    const resetSkillRes = await client.request("tools/call", {
      name: "app_reset_skill",
      arguments: {},
    });
    assert.equal(resetSkillRes.structuredContent.ok, true);
    assert.ok(resetSkillRes.structuredContent.skillText.includes("Terra") && resetSkillRes.structuredContent.skillText.includes("Luna"));
    assert.ok(
      fs.readFileSync(path.join(fakePluginRoot, "skills", "hip-agy-codex", "SKILL.md"), "utf8").includes("control(wait)")
    );
  } finally {
    client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("pack-release generates verified bundle, zip, release-manifest.json, SHA256SUMS, and guards tag mismatch", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "hip-agy-codex-rel-"));
  const packScript = path.join(rootDir, "scripts", "pack-release.mjs");
  const pluginJson = JSON.parse(fs.readFileSync(path.join(rootDir, "plugin.json"), "utf8"));

  try {
    const okRun = spawnSync(
      process.execPath,
      [packScript, `--out-dir=${outDir}`, `--expect-tag=v${pluginJson.version}`],
      { encoding: "utf8" }
    );
    assert.equal(okRun.status, 0, okRun.stderr);

    const bundlePath = path.join(outDir, "hip-agy-codex.bundle.json.gz");
    const zipPath = path.join(outDir, "hip-agy-codex.zip");
    const manifestPath = path.join(outDir, "release-manifest.json");
    const sumsPath = path.join(outDir, "SHA256SUMS.txt");

    assert.ok(fs.existsSync(bundlePath));
    assert.ok(fs.existsSync(zipPath));
    assert.ok(fs.existsSync(manifestPath));
    assert.ok(fs.existsSync(sumsPath));

    const gzBuf = fs.readFileSync(bundlePath);
    const zipBuf = fs.readFileSync(zipPath);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const bundle = JSON.parse(zlib.gunzipSync(gzBuf).toString("utf8"));

    assert.equal(bundle.schemaVersion, 1);
    assert.equal(bundle.version, pluginJson.version);
    assert.equal(manifest.version, pluginJson.version);
    assert.equal(manifest.bundleSha256, crypto.createHash("sha256").update(gzBuf).digest("hex"));
    assert.equal(manifest.zipSha256, crypto.createHash("sha256").update(zipBuf).digest("hex"));

    const expectedFiles = [
      "README.md",
      "assets/logo.svg",
      "skills/hip-agy-codex/SKILL.md",
      "dist/settings-app.html",
      "dist/server.mjs",
      "mcp_config.json",
      "plugin.json",
    ];
    for (const rel of expectedFiles) {
      assert.ok(bundle.files[rel], `bundle missing ${rel}`);
      const buf = Buffer.from(bundle.files[rel], "base64");
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      assert.equal(sha, bundle.sha256[rel], `sha256 mismatch for ${rel}`);
      if (rel === "README.md") {
        const md = buf.toString("utf8");
        assert.ok(!md.includes("<img") && !/!\[[^\]]*\]\(/.test(md), "Installed README.md must not include image tags");
      }
    }

    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, "Invalid ZIP local header magic");
    const sumsText = fs.readFileSync(sumsPath, "utf8");
    assert.ok(sumsText.includes(`${manifest.bundleSha256}  hip-agy-codex.bundle.json.gz`));
    assert.ok(sumsText.includes(`${manifest.zipSha256}  hip-agy-codex.zip`));

    const badTagRun = spawnSync(
      process.execPath,
      [packScript, `--out-dir=${outDir}`, "--expect-tag=v9.9.9"],
      { encoding: "utf8" }
    );
    assert.notEqual(badTagRun.status, 0, "Expected non-zero exit on mismatched tag");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("auto-updater enforces SHA-256, path allowlist, anti-downgrade gate, deferred plugin.json write, and dev-checkout skip", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hip-agy-codex-upd-"));
  const packOut = path.join(tmpDir, "pack");
  const fakePluginRoot = path.join(tmpDir, "installed");
  const compiledUpdater = path.join(tmpDir, "update.mjs");

  try {
    await esbuild.build({
      entryPoints: [path.join(rootDir, "src", "update.ts")],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: compiledUpdater,
    });
    const upd = await import(pathToFileURL(compiledUpdater).href);

    assert.equal(upd.compareSemver("0.1.1", "0.1.0"), 1);
    assert.equal(upd.compareSemver("0.1.0", "0.1.0"), 0);
    assert.equal(upd.compareSemver("0.1.0-beta.1", "0.1.0"), -1);
    assert.equal(upd.compareSemver("1.0.0-rc.10", "1.0.0-rc.2"), 1);
    assert.equal(upd.compareSemver("1.0.0-rc.2", "1.0.0-rc.10"), -1);
    assert.equal(upd.parseGitHubRepoSlug("https://github.com/hipshows/hip-agy-codex.git"), "hipshows/hip-agy-codex");
    assert.equal(upd.isAllowedDownloadUrl("https://github.com/hipshows/hip-agy-codex/releases/download/v0.1.0/a.gz"), true);
    assert.equal(upd.isAllowedDownloadUrl("http://github.com/hipshows/hip-agy-codex/a.gz"), false);
    assert.equal(upd.isAllowedDownloadUrl("https://evil.example.com/a.gz"), false);

    // 1. 首次安装更新包：验证全部 7 个文件落盘，且 plugin.json 必须是最后一个写入的触发文件
    const packRun = spawnSync(
      process.execPath,
      [path.join(rootDir, "scripts", "pack-release.mjs"), `--out-dir=${packOut}`],
      { encoding: "utf8" }
    );
    assert.equal(packRun.status, 0, packRun.stderr);
    const gzBuf = fs.readFileSync(path.join(packOut, "hip-agy-codex.bundle.json.gz"));

    const applyRes = await upd.applyUpdate({
      pluginRoot: fakePluginRoot,
      bundleBuffer: gzBuf,
      scheduleReload: false,
    });
    assert.equal(applyRes.ok, true, applyRes.error);
    assert.equal(applyRes.updatedFiles.length, 7);
    assert.equal(applyRes.updatedFiles[applyRes.updatedFiles.length - 1], "plugin.json");
    assert.equal(applyRes.updatedFiles[applyRes.updatedFiles.length - 2], "mcp_config.json");

    // 2. 防降级门禁：已安装 0.1.0 时，不带 force 再次应用 0.1.0 必须被拦截
    const downgradeRes = await upd.applyUpdate({
      pluginRoot: fakePluginRoot,
      bundleBuffer: gzBuf,
      scheduleReload: false,
    });
    assert.equal(downgradeRes.ok, false);
    assert.match(downgradeRes.error || "", /阻止降级/);

    // 2.5 自定义 SKILL.md 在更新时保留不被覆盖
    const customSkillDataDir = path.join(tmpDir, "custom-skill-data");
    fs.mkdirSync(customSkillDataDir, { recursive: true });
    fs.writeFileSync(path.join(customSkillDataDir, "config.json"), JSON.stringify({ skillCustomized: true }), "utf8");
    const installedSkillPath = path.join(fakePluginRoot, "skills", "hip-agy-codex", "SKILL.md");
    fs.writeFileSync(installedSkillPath, "# MY_CUSTOM_SKILL\n", "utf8");
    const keepSkillRes = await upd.applyUpdate({
      pluginRoot: fakePluginRoot,
      dataDir: customSkillDataDir,
      bundleBuffer: gzBuf,
      force: true,
      scheduleReload: false,
    });
    assert.equal(keepSkillRes.ok, true, keepSkillRes.error);
    assert.ok(!keepSkillRes.updatedFiles.includes("skills/hip-agy-codex/SKILL.md"));
    assert.equal(fs.readFileSync(installedSkillPath, "utf8"), "# MY_CUSTOM_SKILL\n");

    // 3. 本地开发仓库保护：isAuto=true 命中 .git + src 时必须跳过
    const devSkipRes = await upd.applyUpdate({
      pluginRoot: rootDir,
      bundleBuffer: gzBuf,
      isAuto: true,
      scheduleReload: false,
    });
    assert.equal(devSkipRes.ok, true);
    assert.equal(devSkipRes.skipped, true);

    // 3b. 落盘前 canApplyNow 返回 false 时必须中止落盘（不写任何文件）
    const activeAbortDir = path.join(tmpDir, "active-abort");
    const abortRes = await upd.applyUpdate({
      pluginRoot: activeAbortDir,
      bundleBuffer: gzBuf,
      scheduleReload: false,
      canApplyNow: () => false,
    });
    assert.equal(abortRes.ok, false);
    assert.equal(fs.existsSync(path.join(activeAbortDir, "plugin.json")), false);

    // 4. 篡改文件 SHA-256 必须拒绝
    const parsed = JSON.parse(zlib.gunzipSync(gzBuf).toString("utf8"));
    const tamperedHash = structuredClone(parsed);
    tamperedHash.sha256["plugin.json"] = "0".repeat(64);
    const tamperedHashGz = zlib.gzipSync(Buffer.from(JSON.stringify(tamperedHash), "utf8"));
    assert.throws(() => upd.validateAndDecodeBundle(tamperedHashGz), /SHA-256/);

    // 5. 路径穿越 / 未授权文件必须拒绝
    const traversal = structuredClone(parsed);
    const evilContent = Buffer.from("pwned");
    traversal.files["../evil.txt"] = evilContent.toString("base64");
    traversal.sha256["../evil.txt"] = crypto.createHash("sha256").update(evilContent).digest("hex");
    const traversalGz = zlib.gzipSync(Buffer.from(JSON.stringify(traversal), "utf8"));
    assert.throws(() => upd.validateAndDecodeBundle(traversalGz), /未授权路径/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("state manager enforces strict approval decisions, idempotent turn init, fileChange status, and itemId correlation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hip-agy-codex-state-"));
  const compiledState = path.join(tmpDir, "state.mjs");

  try {
    await esbuild.build({
      entryPoints: [path.join(rootDir, "src", "state.ts")],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: compiledState,
    });
    const { ThreadStateManager } = await import(pathToFileURL(compiledState).href);

    const mgr = new ThreadStateManager();
    const responses = [];
    const fakeClient = {
      respondToServerRequest: (id, result) => responses.push({ id, result }),
      rejectServerRequest: () => {},
    };

    // 1. 同块先收到 turn/completed 再调用 markTurnStarting(threadId, turnId) 不得重置终态
    mgr.handleNotification("turn/completed", {
      threadId: "t1",
      turn: { id: "turn1", status: "failed", error: { message: "boom" } },
    });
    mgr.markTurnStarting("t1", "turn1");
    assert.equal(mgr.get("t1").status, "failed");
    assert.equal(mgr.get("t1").lastError, "boom");

    // 1b. 上一轮有旧回复时，新一轮 turn/completed 先于 turn/started 到达，不得把上一轮回复继承给新一轮
    mgr.markTurnStarting("t3", "turnA");
    mgr.handleNotification("item/completed", {
      threadId: "t3",
      item: { type: "agentMessage", id: "msgA", text: "REPLY_FROM_TURN_A" },
    });
    mgr.handleNotification("turn/completed", {
      threadId: "t3",
      turn: { id: "turnA", status: "completed" },
    });
    mgr.handleNotification("turn/completed", {
      threadId: "t3",
      turn: {
        id: "turnB",
        status: "completed",
        items: [{ type: "agentMessage", text: "REPLY_FROM_TURN_B" }],
      },
    });
    mgr.markTurnStarting("t3", "turnB");
    assert.equal(mgr.buildSummary("t3").reply, "REPLY_FROM_TURN_B");

    // 2. item/started 文件路径应关联到 fileChange 审批详情，且 declined 的 fileChange 不应计入 changedFiles
    mgr.handleNotification("item/started", {
      threadId: "t2",
      item: { type: "fileChange", id: "item-fc-1", changes: [{ path: "src/a.ts" }] },
    });
    mgr.handleServerRequest(fakeClient, 101, "item/fileChange/requestApproval", {
      threadId: "t2",
      turnId: "turn2",
      itemId: "item-fc-1",
      reason: "update a.ts",
    });
    const sum = mgr.buildSummary("t2");
    assert.deepEqual(sum.pendingRequests[0].details.files, ["src/a.ts"]);
    assert.equal(mgr.hasActiveWork(), true);

    // 3. 审批请求省略 decision 必须拒绝（严禁默认 accept）
    assert.throws(() => mgr.respondPending(fakeClient, { threadId: "t2" }), /必须显式传入 decision/);

    // 再叠加第二个请求时省略 requestId 必须拒绝
    mgr.handleServerRequest(fakeClient, 102, "item/commandExecution/requestApproval", {
      threadId: "t2",
      turnId: "turn2",
      command: "rm -rf /tmp/x",
    });
    assert.throws(() => mgr.respondPending(fakeClient, { threadId: "t2", decision: "decline" }), /必须显式传入 requestId/);

    // 显式指定 requestId + decision 后正常回包
    mgr.respondPending(fakeClient, { requestId: "101", decision: "decline" });
    mgr.respondPending(fakeClient, { requestId: "102", decision: "decline" });
    assert.deepEqual(responses, [
      { id: 101, result: { decision: "decline" } },
      { id: 102, result: { decision: "decline" } },
    ]);

    // 4. declined 的 fileChange 完成事件不应计入 changedFiles
    mgr.handleNotification("item/completed", {
      threadId: "t2",
      item: { type: "fileChange", id: "item-fc-1", status: "declined", changes: [{ path: "src/a.ts" }] },
    });
    assert.equal(mgr.get("t2").changedFiles.size, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("bridge service regression checks", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hip-agy-codex-service-"));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(tmpDir, "codex-home");
  t.after(() => {
    if (oldHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldHome;
  });
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  await esbuild.build({
    entryPoints: ["service.ts", "config.ts", "usage-ledger.ts", "ui/monitor-sequence.ts"].map((file) => path.join(rootDir, "src", file)),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    outdir: tmpDir,
    outExtension: { ".js": ".mjs" },
  });
  const { CodexBridgeService } = await import(pathToFileURL(path.join(tmpDir, "service.mjs")).href);
  const { ConfigStore, defaultConfig } = await import(pathToFileURL(path.join(tmpDir, "config.mjs")).href);
  const { UsageLedger } = await import(pathToFileURL(path.join(tmpDir, "usage-ledger.mjs")).href);
  const bridge = (cfg = {}) => new CodexBridgeService({ load: () => ({ ...defaultConfig(), ...cfg }) });

  // 模拟两个持久索引和 thread/read，确保生命周期测试不靠空响应判定成功。
  function lifecycleStore(svc) {
    const archived = new Set();
    return (method, params) => {
      if (method === "thread/list") {
        const data = (params.includedThreadIds ?? []).filter((id) => params.archived && archived.has(id)).map((id) => ({ id }));
        return { data };
      }
      const id = params.threadId;
      if (method === "thread/read") throw new Error(`RPC thread/read failed [-32600]: thread not loaded: ${id}`);
      if (method === "thread/archive") archived.add(id);
      if (method === "thread/delete") archived.delete(id);
      if (method === "thread/unsubscribe") {
        svc.state.handleNotification("thread/closed", { threadId: id });
        return { status: "unsubscribed" };
      }
      return {};
    };
  }

  await t.test("stdin errors reject the handshake and disconnect only once", async (t) => {
    const { client, state } = bridge();
    const disconnect = t.mock.method(state, "onDisconnect");
    const connecting = client.ensureConnected(process.execPath);
    while (!client.child) await new Promise((r) => setTimeout(r, 5));
    const child = client.child;
    const closed = new Promise((resolve) => child.once("close", resolve));
    child.kill();
    child.stdin.emit("error", new Error("write EOF"));
    child.stdin.emit("error", new Error("EPIPE"));
    await assert.rejects(connecting, /stdin.*write EOF/);
    await closed;
    assert.equal(disconnect.mock.callCount(), 1);
    assert.equal(client.pending.size, 0);
  });

  await t.test("fullReply bypasses the history limit while summaries stay capped", async () => {
    const svc = bridge();
    const text = "x".repeat(12_001);
    const turn = { id: "a", status: "completed", items: [{ type: "agentMessage", text }] };
    svc.state.handleNotification("turn/completed", { threadId: "t", turn });
    const summary = svc.state.buildSummary("t");
    assert.equal(summary.reply.indexOf("\n"), 12_000);
    assert.ok(summary.reply.includes('info(action="read", fullReply=true)'));
    svc.rpc = async () => ({ thread: { turns: [turn] } });
    assert.equal((await svc.readThread("t")).turns[0].reply, text.slice(0, 4000) + "...[已截断]");
    assert.equal((await svc.readThread("t", 1, true)).turns[0].reply, text);
  });

  await t.test("context usage is finite and independent of cumulative session totals", () => {
    const { state } = bridge();
    const total = { inputTokens: 900, cachedInputTokens: 700, outputTokens: 100, totalTokens: 1000 };
    const update = (totalTokens) => state.handleNotification("thread/tokenUsage/updated", {
      threadId: "t", tokenUsage: { total, last: { totalTokens }, modelContextWindow: 4096 },
    });
    update(230);
    assert.deepEqual(state.getSessionTokenTotals(), { input: 900, cached: 700, output: 100, total: 1000 });
    assert.equal(state.buildSummary("t").usage.contextTokens, 230);
    assert.equal(state.buildSummary("t").usage.contextWindow, 4096);
    update(Infinity);
    assert.equal(state.buildSummary("t").usage.contextTokens, undefined);
  });

  await t.test("retry notices stay transient and non-failed turns clear errors", () => {
    const { state } = bridge();
    for (const status of ["completed", "interrupted"]) {
      state.markTurnStarting("t", status);
      state.handleNotification("error", { threadId: "t", message: "retry", willRetry: true });
      assert.equal(state.buildSummary("t").error, undefined);
      assert.equal(state.get("t").status, "inProgress");
      state.handleNotification("error", { threadId: "t", message: "fatal", willRetry: false });
      assert.equal(state.buildSummary("t").error, "fatal");
      state.handleNotification("turn/completed", { threadId: "t", turn: { id: status, status } });
      assert.equal(state.buildSummary("t").error, undefined);
    }
  });

  await t.test("invalid review targets fail before starting or resuming a thread", async (t) => {
    const svc = bridge();
    const rpc = t.mock.method(svc, "rpc", async () => ({}));
    for (const opts of [{ target: "uncommitted" }, { threadId: "t", baseBranch: "main" }, { commitSha: "abc" }]) {
      await assert.rejects(svc.review({ ...opts, instructions: "check" }), /instructions.*target="custom"/);
    }
    await assert.rejects(svc.review({ target: "commit" }), /commitSha/);
    await assert.rejects(svc.review({ target: "custom", instructions: "  " }), /instructions/);
    assert.equal(rpc.mock.callCount(), 0);
  });

  const compact = { action: "compact", threadId: "t" };
  await t.test("compact refuses active turns, approvals and pending requests", async (t) => {
    const svc = bridge();
    const rpc = t.mock.method(svc, "rpc", async () => ({}));
    const st = svc.state.getOrCreate("t");
    for (const status of ["inProgress", "waiting_approval", "idle"]) {
      st.status = status;
      if (status === "idle") st.pendingRequests.set("1", {});
      await assert.rejects(svc.control(compact), /无法压缩/);
    }
    assert.equal(rpc.mock.callCount(), 0);
  });

  await t.test("compact resumes first and catches completion before the RPC returns", async () => {
    const svc = bridge({ defaultWaitSeconds: 1 });
    const calls = [];
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/resume") return { thread: { cwd: rootDir } };
      svc.state.handleNotification("turn/completed", { threadId: "t", turn: { id: "new", status: "completed" } });
      return {};
    };
    assert.deepEqual(await svc.control(compact), {
      ok: true, ...compact, settled: true, status: "completed",
    });
    assert.deepEqual(calls, [
      ["thread/resume", { threadId: "t", excludeTurns: true }],
      ["thread/compact/start", { threadId: "t" }],
    ]);
    assert.equal(svc.state.get("t").cwd, rootDir);
    assert.equal(svc.state.waiters.size, 0);
  });

  await t.test("compact ignores stale and unrelated completions and releases waiters on every exit", async () => {
    const svc = bridge();
    const { state } = svc;
    state.handleNotification("turn/completed", { threadId: "t", turn: { id: "old", status: "completed" } });
    svc.rpc = async (method) => {
      assert.equal(method, "thread/compact/start");
      state.handleNotification("turn/completed", { threadId: "other", turn: { id: "x", status: "completed" } });
    };
    assert.equal((await svc.control({ ...compact, waitSeconds: 0.01 })).settled, false);
    assert.equal(state.waiters.size, 0);
    state.handleNotification("turn/completed", { threadId: "t", turn: { id: "c1", status: "completed" } });
    assert.equal((await svc.control({ ...compact, waitSeconds: 0 })).settled, false);
    assert.equal(state.waiters.size, 0);
    state.handleNotification("turn/completed", { threadId: "t", turn: { id: "c2", status: "completed" } });
    svc.rpc = async () => { throw new Error("RPC failed"); };
    await assert.rejects(svc.control(compact), /RPC failed/);
    assert.equal(state.waiters.size, 0);
    svc.rpc = async () => {
      state.markTurnStarting("t", "new");
      state.onDisconnect("closed");
    };
    const result = await svc.control({ ...compact, waitSeconds: 1 });
    assert.equal(result.status, "failed");
    assert.equal(result.settled, false);
    assert.equal(result.error, "closed");
    assert.equal(state.waiters.size, 0);

    // 致命 error(willRetry=false) 无 turn/completed 时也必须立刻唤醒 compact 等待器并透出错误
    state.getOrCreate("t", { loaded: true }).status = "idle";
    svc.rpc = async () => {
      state.markTurnStarting("t", "compact-err");
      state.handleNotification("error", { threadId: "t", message: "compact boom", willRetry: false });
    };
    const fatalRes = await svc.control({ ...compact, waitSeconds: 5 });
    assert.equal(fatalRes.settled, true);
    assert.equal(fatalRes.status, "failed");
    assert.equal(fatalRes.error, "compact boom");
    assert.equal(state.waiters.size, 0);
  });

  await t.test("sparse quota updates refresh windows without extending the full read TTL", async (t) => {
    let now = 100_000;
    t.mock.method(Date, "now", () => now);
    const svc = bridge({ quota5hMinRemainingPercent: 10, quotaWeeklyMinRemainingPercent: 10 });
    let reads = 0;
    const limits = (usedPercent) => ({ primary: { usedPercent, windowDurationMins: 300 } });
    svc.rpc = async (method) => {
      if (method === "account/rateLimits/read") return { rateLimits: limits(10), ordinaryUsageAllowed: ++reads > 1 };
      if (method === "thread/start") return { thread: { id: "t" } };
      assert.equal(method, "turn/start");
      now += 1;
      return { turn: { id: "a" } };
    };
    const quota = () => svc.getQuota({ includeUsageHistory: false });
    assert.equal((await quota()).ordinaryUsageAllowed, false);
    now += 14_999;
    svc.state.handleNotification("account/rateLimits/updated", { rateLimits: limits(25) });
    const cached = await quota();
    assert.equal(cached.windows[0].usedPercent, 25);
    assert.equal(cached.ordinaryUsageAllowed, false);
    assert.equal(reads, 1);
    const reply = await svc.chat({ prompt: "test", waitSeconds: 0 });
    assert.equal(reply.quotaAlert, undefined);
    assert.equal((await quota()).ordinaryUsageAllowed, true);
    assert.equal(reads, 2);
  });

  await t.test("config and service clamp waits to 0..150 seconds", async () => {
    const store = new ConfigStore(tmpDir);
    assert.equal(store.save({ defaultWaitSeconds: 600 }).defaultWaitSeconds, 150);
    assert.equal(store.save({ defaultWaitSeconds: -1 }).defaultWaitSeconds, 0);
    assert.equal(store.save({ defaultWaitSeconds: null }).defaultWaitSeconds, 120);
    const svc = bridge();
    const waits = [];
    svc.state.waitFor = async (_ids, _mode, seconds) => waits.push(seconds);
    for (const waitSeconds of [-1, 0, 0.5, 151]) {
      await svc.control({ action: "wait", threadId: "t", waitSeconds });
    }
    assert.deepEqual(waits, [0, 0, 0.5, 150]);
  });

  await t.test("verbosity defaults to medium and forwards config.model_verbosity on start/resume/fork/review", async () => {
    const svc = bridge({ verbosity: "low" });
    const calls = [];
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/start" || method === "thread/fork") return { thread: { id: "t1", cwd: rootDir } };
      if (method === "thread/resume") return { thread: { id: "t1", cwd: rootDir } };
      return { turn: { id: "turn1" } };
    };
    await svc.chat({ prompt: "hi", waitSeconds: 0 });
    await svc.chat({ prompt: "fork", forkFrom: "t1", verbosity: "high", waitSeconds: 0 });
    svc.state.get("t1").loaded = false;
    await svc.chat({ prompt: "resume", threadId: "t1", waitSeconds: 0 });
    await svc.review({ target: "uncommitted", effort: "medium", waitSeconds: 0 });

    assert.equal(calls.find(([m]) => m === "thread/start")[1].config.model_verbosity, "low");
    assert.equal(calls.find(([m]) => m === "thread/fork")[1].config.model_verbosity, "high");
    assert.equal(calls.find(([m]) => m === "thread/resume")[1].config.model_verbosity, "low");
    const reviewStart = calls.filter(([m]) => m === "thread/start")[1][1];
    assert.deepEqual(reviewStart.config, { model_verbosity: "low", model_reasoning_effort: "medium" });
  });

  await t.test("control(close) and manageThread(archive/delete) respect active locks and release idle threads", async () => {
    const svc = bridge();
    const calls = [];
    const store = lifecycleStore(svc);
    svc.client.isRunning = () => true;
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/loaded/list") return { data: ["idle-a", "busy-b", "remote-c"] };
      return store(method, params);
    };
    svc.state.getOrCreate("idle-a", { loaded: true, cwd: rootDir, model: "gpt-6.3-astra" });
    svc.state.markTurnStarting("busy-b", "turn-1");

    await assert.rejects(() => svc.control({ action: "close", threadId: "busy-b" }), /活动任务/);
    const batch = await svc.control({ action: "close" });
    assert.deepEqual(batch.closed.sort(), ["idle-a", "remote-c"]);
    assert.deepEqual(batch.skippedActive, ["busy-b"]);
    assert.equal(svc.state.get("idle-a").loaded, false);

    svc.state.getOrCreate("del-d", { loaded: true, cwd: rootDir });
    await assert.rejects(() => svc.manageThread({ action: "delete", threadId: "busy-b" }), /活动任务/);
    await svc.manageThread({ action: "delete", threadId: "del-d" });
    assert.equal(svc.state.get("del-d"), undefined);
    assert.ok(!calls.some(([m, p]) => m === "thread/unsubscribe" && p.threadId === "del-d"));
    assert.ok(calls.some(([m, p]) => m === "thread/delete" && p.threadId === "del-d"));

    svc.state.getOrCreate("arch-e", { loaded: true, cwd: rootDir });
    await svc.manageThread({ action: "archive", threadId: "arch-e" });
    assert.equal(svc.state.get("arch-e"), undefined);
    assert.ok(calls.some(([m, p]) => m === "thread/archive" && p.threadId === "arch-e"));
  });

  await t.test("usage ledger records incremental tokens, cache rate, TTFT, tool-adjusted speed, and monitor state", async () => {
    const ledgerDir = path.join(tmpDir, "ledger-case");
    const svc = new CodexBridgeService(new ConfigStore(ledgerDir));
    let now = 10_000;
    const origNow = Date.now;
    Date.now = () => now;
    try {
      // 模拟恢复的老会话：首轮收到历史累计 total=50000，本步 last=2000，不应把 50000 错算成单轮增量
      svc.state.getOrCreate("t-1", { loaded: true, cwd: path.join(rootDir, "proj-alpha"), model: "gpt-6.3-astra" });
      svc.state.markTurnStarting("t-1", "turn-1");
      now += 1500;
      svc.state.handleNotification("item/reasoning/summaryTextDelta", { threadId: "t-1", delta: "thinking" });
      // 中间跑了 10 秒命令，计算 tok/s 时应扣除命令耗时
      svc.state.handleNotification("item/started", { threadId: "t-1", item: { id: "cmd-1", type: "commandExecution" } });
      now += 10_000;
      svc.state.handleNotification("item/completed", { threadId: "t-1", item: { id: "cmd-1", type: "commandExecution", command: "cargo test", exitCode: 0 } });
      now += 500;
      svc.state.handleNotification("item/agentMessage/delta", { threadId: "t-1", itemId: "m1", delta: "done" });
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-1",
        tokenUsage: {
          total: { inputTokens: 48000, cachedInputTokens: 40000, outputTokens: 2000, reasoningOutputTokens: 500, totalTokens: 50000 },
          last: { inputTokens: 1800, cachedInputTokens: 1620, outputTokens: 200, reasoningOutputTokens: 100, totalTokens: 2000 },
        },
      });
      svc.state.handleNotification("turn/completed", { threadId: "t-1", turn: { id: "turn-1", status: "completed" } });

      // 第二轮增量消耗：total 从 50000 涨到 55000（+5000）
      now += 1000;
      svc.state.markTurnStarting("t-1", "turn-2");
      now += 1000;
      svc.state.handleNotification("item/agentMessage/delta", { threadId: "t-1", itemId: "m2", delta: "ok" });
      now += 1000;
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-1",
        tokenUsage: {
          total: { inputTokens: 52500, cachedInputTokens: 44000, outputTokens: 2500, reasoningOutputTokens: 700, totalTokens: 55000 },
          last: { inputTokens: 4500, cachedInputTokens: 4000, outputTokens: 500, reasoningOutputTokens: 200, totalTokens: 5000 },
        },
      });
      svc.state.handleNotification("turn/completed", { threadId: "t-1", turn: { id: "turn-2", status: "completed" } });
    } finally {
      Date.now = origNow;
    }

    svc.client.isRunning = () => true;
    svc.rpc = async (method) => {
      if (method === "thread/loaded/list") return { data: ["t-1"] };
      if (method === "thread/list") {
        return { data: [{ id: "t-1", name: "Alpha Task", cwd: path.join(rootDir, "proj-alpha"), updatedAt: 1000 }] };
      }
      return {};
    };

    const mon = await svc.getMonitorState({ limit: 10 });
    assert.equal(mon.loadedCount, 1);
    assert.equal(mon.usage.totals.turns, 2);
    assert.equal(mon.usage.totals.totalTokens, 7000);
    assert.equal(mon.usage.totals.avgTtftMs, 1250);
    assert.equal(mon.usage.byModel.length, 1);
    assert.equal(mon.usage.byModel[0].model, "gpt-6.3-astra");
    assert.equal(mon.usage.byModel[0].avgTtftMs, 1250);
    // 第一轮（列表第二项，因为 recent 倒序）：TTFT=1500ms，总耗时 12000ms 但扣掉 10000ms 命令耗时 -> genMs=2000ms，200/2s = 100 tok/s
    const turn1 = mon.usage.recent[1];
    assert.equal(turn1.ttftMs, 1500);
    assert.equal(turn1.totalTokens, 2000);
    assert.equal(turn1.outputTokens, 200);
    assert.equal(turn1.cacheRate, 90);
    assert.equal(turn1.tokPerSec, 100);
    // 第二轮：input=4500, cached=4000, output=500, total=5000, genMs=2000 -> 250 tok/s
    const turn2 = mon.usage.recent[0];
    assert.equal(turn2.totalTokens, 5000);
    assert.equal(turn2.tokPerSec, 250);
    assert.equal(mon.threads[0].title, "Alpha Task");
    assert.equal(mon.threads[0].loaded, true);
    assert.equal(mon.threads[0].totalTokens, 7000);

    // 验证重启后可从 usage-ledger.jsonl 恢复历史统计
    const svcReloaded = new CodexBridgeService(new ConfigStore(ledgerDir));
    const reloadedSummary = svcReloaded.ledger.summarize();
    assert.equal(reloadedSummary.totals.turns, 2);
    assert.equal(reloadedSummary.totals.totalTokens, 7000);
  });

  await t.test("first-turn multi-step tokens and overlapping tool+approval pauses are accounted accurately", () => {
    const ledgerDir = path.join(tmpDir, "ledger-overlap");
    const svc = new CodexBridgeService(new ConfigStore(ledgerDir));
    let now = 50_000;
    const origNow = Date.now;
    Date.now = () => now;
    try {
      svc.state.getOrCreate("t-new", { loaded: true, cwd: rootDir, model: "gpt-6.3-astra" });
      svc.state.markTurnStarting("t-new", "turn-1");
      now += 1000; // 1s 模型思考
      // 两个完全重叠的并行工具（各 6s），中间叠加审批等待（4s），总墙钟暂停应为 6s 而非 16s
      svc.state.handleNotification("item/started", { threadId: "t-new", item: { id: "cmd-a", type: "commandExecution" } });
      svc.state.handleNotification("item/started", { threadId: "t-new", item: { id: "cmd-b", type: "mcpToolCall" } });
      now += 1000;
      svc.state.handleServerRequest(
        { respondToServerRequest() {}, rejectServerRequest() {} },
        "req-1",
        "item/commandExecution/requestApproval",
        { threadId: "t-new", command: "npm test" }
      );
      now += 4000;
      svc.state.handleNotification("serverRequest/resolved", { threadId: "t-new", requestId: "req-1" });
      now += 1000;
      svc.state.handleNotification("item/completed", { threadId: "t-new", item: { id: "cmd-a", type: "commandExecution" } });
      svc.state.handleNotification("item/completed", { threadId: "t-new", item: { id: "cmd-b", type: "mcpToolCall" } });
      // 第 1 次模型调用
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-new",
        tokenUsage: {
          total: { inputTokens: 70, cachedInputTokens: 0, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 100 },
          last: { inputTokens: 70, cachedInputTokens: 0, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 100 },
        },
      });
      now += 3000; // 再生成 3s（整轮总耗时 10s，暂停并集 6s => genMs = 4s）
      // 第 2 次模型调用
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-new",
        tokenUsage: {
          total: { inputTokens: 140, cachedInputTokens: 70, outputTokens: 60, reasoningOutputTokens: 0, totalTokens: 200 },
          last: { inputTokens: 70, cachedInputTokens: 70, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 100 },
        },
      });
      svc.state.handleNotification("item/agentMessage/delta", { threadId: "t-new", itemId: "m1", delta: "ok" });
      svc.state.handleNotification("turn/completed", { threadId: "t-new", turn: { id: "turn-1", status: "completed" } });
    } finally {
      Date.now = origNow;
    }

    const rec = svc.ledger.summarize().recent[0];
    assert.equal(rec.inputTokens, 140);
    assert.equal(rec.outputTokens, 60);
    assert.equal(rec.totalTokens, 200);
    assert.equal(rec.genMs, 4000);
    assert.equal(rec.tokPerSec, 15);
    assert.equal(svc.state.getSessionTokenTotals().total, 200);
  });

  await t.test("pendingRequests clear on terminal turn/error/close and interrupt waits during waiting_approval", async () => {
    const svc = bridge();
    svc.state.markTurnStarting("t-int", "turn-1");
    svc.state.handleServerRequest(
      { respondToServerRequest() {}, rejectServerRequest() {} },
      "req-9",
      "item/commandExecution/requestApproval",
      { threadId: "t-int", command: "rm -rf /tmp/x" }
    );
    assert.equal(svc.state.hasActiveWork(), true);

    svc.rpc = async (method) => {
      if (method === "turn/interrupt") {
        setTimeout(() => {
          svc.state.handleNotification("turn/completed", { threadId: "t-int", turn: { id: "turn-1", status: "interrupted" } });
        }, 15);
      }
      return {};
    };
    const summary = await svc.control({ action: "interrupt", threadId: "t-int" });
    assert.equal(summary.status, "interrupted");
    assert.equal(svc.state.hasActiveWork(), false);

    // 致命 error(willRetry=false) 同样释放挂起的 compact 等待与审批锁
    svc.state.getOrCreate("t-cmp", { loaded: true });
    svc.rpc = async (method) => {
      if (method === "thread/compact/start") {
        setTimeout(() => {
          svc.state.handleNotification("error", { threadId: "t-cmp", willRetry: false, error: { message: "compact boom" } });
        }, 15);
      }
      return {};
    };
    const cmp = await svc.control({ action: "compact", threadId: "t-cmp", waitSeconds: 5 });
    assert.equal(cmp.settled, true);
    assert.equal(cmp.status, "failed");
    assert.equal(cmp.error, "compact boom");
  });

  await t.test("per-thread lock prevents close/chat race and guardrails hot-sync handles close+disable and review", async () => {
    let cfg = { ...defaultConfig(), guardrailsEnabled: true, guardrailsText: "RULE_A" };
    const svc = new CodexBridgeService({ load: () => cfg });
    const calls = [];
    let releaseUnsubscribe;
    svc.client.isRunning = () => true;
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/start") return { thread: { id: "t-sync", cwd: rootDir }, model: "gpt-6.3-astra" };
      if (method === "thread/resume") return { thread: { id: "t-sync", cwd: rootDir }, model: "gpt-6.3-astra" };
      if (method === "thread/unsubscribe") {
        if (releaseUnsubscribe) return { status: "notLoaded" };
        await new Promise((r) => {
          releaseUnsubscribe = r;
        });
        svc.state.handleNotification("thread/closed", { threadId: params.threadId });
        return { status: "unsubscribed" };
      }
      if (method === "review/start") return { turn: { id: "rev-1" }, reviewThreadId: "t-sync" };
      return { turn: { id: `turn-${calls.length}` } };
    };

    await svc.chat({ prompt: "first", waitSeconds: 0 });
    svc.state.handleNotification("turn/completed", { threadId: "t-sync", turn: { id: svc.state.get("t-sync").activeTurnId, status: "completed" } });

    // 交错 close 与 chat：chat 必须等待 unsubscribe 完成后再 resume+start，不会丢掉 inProgress
    const closePromise = svc.control({ action: "close", threadId: "t-sync" });
    const chatPromise = svc.chat({ prompt: "second", threadId: "t-sync", waitSeconds: 0 });
    while (!releaseUnsubscribe) await new Promise((r) => setTimeout(r, 2));
    releaseUnsubscribe();
    await Promise.all([closePromise, chatPromise]);
    assert.equal(svc.state.get("t-sync").status, "inProgress");
    // 提示词未变时 close 后 resume 不应重复注入，保留 Prompt Cache
    assert.equal(calls.filter(([m]) => m === "thread/inject_items").length, 0);

    svc.state.handleNotification("turn/completed", { threadId: "t-sync", turn: { id: svc.state.get("t-sync").activeTurnId, status: "completed" } });
    // 关闭线程后关闭 guardrailsEnabled，再恢复续聊应注入禁用指令
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/resume") return { thread: { id: "t-sync", cwd: rootDir }, model: "gpt-6.3-astra" };
      if (method === "thread/unsubscribe") return { status: "notLoaded" };
      if (method === "review/start") return { turn: { id: "rev-2" }, reviewThreadId: "t-sync" };
      return { turn: { id: `turn-${calls.length}` } };
    };
    await svc.control({ action: "close", threadId: "t-sync" });
    cfg = { ...cfg, guardrailsEnabled: false };
    await svc.chat({ prompt: "third", threadId: "t-sync", waitSeconds: 0 });
    const disableInjects = calls.filter(([m]) => m === "thread/inject_items");
    assert.equal(disableInjects.length, 1);
    assert.match(disableInjects[0][1].items[0].content[0].text, /disabled/);

    svc.state.handleNotification("turn/completed", { threadId: "t-sync", turn: { id: svc.state.get("t-sync").activeTurnId, status: "completed" } });
    // 重新启用并修改提示词后对已有线程 review 应同步注入
    cfg = { ...cfg, guardrailsEnabled: true, guardrailsText: "RULE_B" };
    await svc.review({ threadId: "t-sync", target: "uncommitted", waitSeconds: 0 });
    assert.equal(calls.filter(([m]) => m === "thread/inject_items").length, 2);
  });

  await t.test("UsageLedger merges concurrent multi-window writes on compaction and quota reminder never blocks new tasks", async () => {
    const sharedDir = path.join(tmpDir, "ledger-multi");
    const ledgerA = new UsageLedger(sharedDir);
    const ledgerB = new UsageLedger(sharedDir);
    const mk = (i, tid) => ({
      ts: 1000 + i,
      threadId: tid,
      turnId: `t-${i}`,
      cwd: rootDir,
      project: "agy-Codex",
      model: "gpt-6.3-astra",
      status: "completed",
      durationMs: 1000,
      ttftMs: 200,
      genMs: 800,
      inputTokens: 100,
      cachedTokens: 80,
      outputTokens: 20,
      totalTokens: 120,
      cacheRate: 80,
      tokPerSec: 25,
    });
    for (let i = 0; i < 1798; i++) ledgerA.record(mk(i, "win-a"));
    ledgerB.record(mk(1799, "win-b"));
    ledgerA.record(mk(1800, "win-a"));
    ledgerA.record(mk(1801, "win-a")); // 触发压缩，必须保留 win-b 刚追加的记录
    const summaryB = ledgerB.summarize({ threadId: "win-b" });
    assert.equal(summaryB.totals.turns, 1);

    // 低额度提醒常开且永不阻断新任务；低于阈值仅返回 warn 提醒，阈值设为 0 时不提醒
    const svcWarn = bridge({ quotaWeeklyMinRemainingPercent: 10 });
    svcWarn.state.handleNotification("account/rateLimits/updated", {
      rateLimits: { secondary: { usedPercent: 92, windowDurationMins: 10080 } },
    });
    svcWarn.rpc = async (method) => {
      if (method === "thread/start") return { thread: { id: "t-ok", cwd: rootDir } };
      return { turn: { id: "turn-ok" } };
    };
    const resWarn = await svcWarn.chat({ prompt: "hi", waitSeconds: 0 });
    assert.equal(resWarn.threadId, "t-ok");
    assert.equal(resWarn.quotaAlert?.triggered, true);
    assert.equal(resWarn.quotaAlert?.mode, "warn");

    const svcZero = bridge({ quotaWeeklyMinRemainingPercent: 0, quota5hMinRemainingPercent: 0 });
    svcZero.state.handleNotification("account/rateLimits/updated", {
      rateLimits: { secondary: { usedPercent: 98, windowDurationMins: 10080 } },
    });
    svcZero.rpc = async (method) => {
      if (method === "thread/start") return { thread: { id: "t-zero", cwd: rootDir } };
      return { turn: { id: "turn-zero" } };
    };
    const resZero = await svcZero.chat({ prompt: "hi", waitSeconds: 0 });
    assert.equal(resZero.quotaAlert, undefined);
  });

  await t.test("close/resume resets usage baseline, compact holds active lock, delete failure retains state, and thread/deleted cleans up", async () => {
    const ledgerDir = path.join(tmpDir, "ledger-handoff");
    const svc = new CodexBridgeService(new ConfigStore(ledgerDir));
    svc.client.isRunning = () => true;
    svc.state.getOrCreate("t-hand", { loaded: true, cwd: rootDir, model: "gpt-6.3-astra" });
    svc.state.markTurnStarting("t-hand", "turn-1");
    svc.state.handleNotification("thread/tokenUsage/updated", {
      threadId: "t-hand",
      tokenUsage: {
        total: { inputTokens: 40000, cachedInputTokens: 30000, outputTokens: 10000, reasoningOutputTokens: 0, totalTokens: 50000 },
        last: { inputTokens: 40000, cachedInputTokens: 30000, outputTokens: 10000, reasoningOutputTokens: 0, totalTokens: 50000 },
      },
    });
    svc.state.handleNotification("turn/completed", { threadId: "t-hand", turn: { id: "turn-1", status: "completed" } });

    // 释放给 Codex Desktop，外部累计涨到 203000（本轮仅 3000），回到插件续聊不得把外部 150000 算进本轮
    svc.rpc = lifecycleStore(svc);
    svc.state.markUnloaded("t-hand");
    svc.state.markTurnStarting("t-hand", "turn-2");
    svc.state.handleNotification("thread/tokenUsage/updated", {
      threadId: "t-hand",
      tokenUsage: {
        total: { inputTokens: 192500, cachedInputTokens: 170000, outputTokens: 10500, reasoningOutputTokens: 0, totalTokens: 203000 },
        last: { inputTokens: 2500, cachedInputTokens: 2000, outputTokens: 500, reasoningOutputTokens: 0, totalTokens: 3000 },
      },
    });
    svc.state.handleNotification("turn/completed", { threadId: "t-hand", turn: { id: "turn-2", status: "completed" } });
    assert.equal(svc.ledger.recentForThread("t-hand", 1)[0].totalTokens, 3000);

    // compact 启动期间应立即进入活动保护，禁止并发 close
    let releaseCompactRpc;
    svc.state.getOrCreate("t-cmp2", { loaded: true });
    svc.rpc = async (method) => {
      if (method === "thread/unsubscribe") return { status: "notLoaded" };
      if (method === "thread/compact/start") {
        await new Promise((r) => {
          releaseCompactRpc = r;
        });
      }
      return {};
    };
    const cmpP = svc.control({ action: "compact", threadId: "t-cmp2", waitSeconds: 0 });
    while (!releaseCompactRpc) await new Promise((r) => setTimeout(r, 2));
    assert.equal(svc.state.hasActiveWork(), true);
    assert.equal(svc.state.hasActiveWork(svc.state.get("t-cmp2")), true);
    releaseCompactRpc();
    await cmpP;
    assert.equal(svc.state.hasActiveWork(svc.state.get("t-cmp2")), true);
    svc.state.handleNotification("turn/completed", { threadId: "t-cmp2", turn: { id: "cmp", status: "completed" } });
    assert.equal(svc.state.hasActiveWork(), false);

    // 删除失败且未收到关闭通知时，不得丢弃仍然持有的线程。
    svc.state.getOrCreate("t-del-fail", { loaded: true, cwd: rootDir });
    svc.rpc = async (method) => {
      if (method === "thread/unsubscribe") return { status: "notLoaded" };
      if (method === "thread/list") return { data: [] };
      if (method === "thread/delete") throw new Error("delete failed");
      return { status: "unsubscribed" };
    };
    await assert.rejects(() => svc.manageThread({ action: "delete", threadId: "t-del-fail" }), /delete failed/);
    assert.equal(svc.state.get("t-del-fail").loaded, true);

    // thread/deleted 通知清理派生子会话
    svc.state.getOrCreate("t-child", { loaded: true });
    svc.state.handleNotification("thread/deleted", { threadId: "t-child" });
    assert.equal(svc.state.get("t-child"), undefined);

    // 列表态 control(status) 对已卸载空闲线程省略 reply
    svc.state.getOrCreate("t-idle", { loaded: false });
    svc.state.get("t-idle").lastReply = "LONG_OLD_REPLY";
    svc.state.get("t-idle").lastReplyOrigLen = 14;
    const stList = await svc.control({ action: "status" });
    const idleEntry = stList.threads.find((x) => x.threadId === "t-idle");
    assert.equal(idleEntry.reply, undefined);
  });

  await t.test("same-name projects isolate threads and usage by cwd in live and fast monitors", async (t) => {
    const svc = new CodexBridgeService(new ConfigStore(path.join(tmpDir, "ledger-collision")));
    const win = process.platform === "win32";
    const a = win ? "D:\\A\\demo" : "/A/demo";
    const b = win ? "E:\\B\\demo" : "/B/demo";
    const variant = win ? "d:\\a\\DEMO" : a;
    svc.setHostRoots([a]);
    svc.client.isRunning = () => true;
    const rows = [{ id: "a", cwd: variant }, { id: "b", cwd: b }];
    svc.rpc = async (method) => ({ data: method === "thread/list" ? rows : [] });
    for (const { id, cwd } of rows) {
      svc.ledger.record({
        ts: Date.now(), threadId: id, turnId: id, cwd, project: path.basename(cwd),
        model: "test", status: "completed", durationMs: 100, ttftMs: 20, genMs: 80,
        inputTokens: 10, cachedTokens: 0, outputTokens: 2, totalTokens: 12, cacheRate: 0, tokPerSec: 25,
      });
    }
    assert.equal(svc.ledger.summarize({ project: "demo" }).totals.turns, 2);
    assert.deepEqual(svc.ledger.summarize({ cwd: a }).recent.map((r) => r.threadId), ["a"]);
    const summarize = t.mock.method(svc.ledger, "summarize");
    const all = await svc.getMonitorState({ project: "__all__" });
    assert.equal(summarize.mock.callCount(), 1);
    const options = all.projectOptions.filter((p) => p.label.startsWith("demo ("));
    assert.equal(options.length, 2);
    assert.notEqual(options[0].label, options[1].label);
    assert.notEqual(options[0].key, options[1].key);
    for (const mon of [svc.getMonitorStateFast({ cwd: a }), await svc.getMonitorState({ currentOnly: true })]) {
      assert.deepEqual(mon.threads.map((r) => r.threadId), ["a"]);
      assert.deepEqual(mon.usage.recent.map((r) => r.threadId), ["a"]);
      assert.equal(mon.usage.totals.totalTokens, 12);
    }
    const other = await svc.getMonitorState({ cwd: b, project: "demo" });
    assert.deepEqual(other.threads.map((r) => r.threadId), ["b"]);
    assert.deepEqual(other.usage.recent.map((r) => r.threadId), ["b"]);
  });

  await t.test("remote projects appear immediately and an empty scope evicts only its own threads", async () => {
    const svc = new CodexBridgeService(new ConfigStore(path.join(tmpDir, "ledger-remote")));
    const a = path.join(tmpDir, "remote-a");
    const b = path.join(tmpDir, "remote-b");
    svc.client.isRunning = () => true;
    let rows = [{ id: "a", cwd: a }, { id: "b", cwd: b }];
    svc.rpc = async (method) => ({ data: method === "thread/list" ? rows : [] });
    const all = await svc.getMonitorState({ project: "__all__" });
    assert.ok(all.projects.includes("remote-a") && all.projects.includes("remote-b"));
    assert.ok(all.projectOptions.some((p) => p.label === "remote-b" && p.cwd === b));
    rows = [];
    await svc.getMonitorState({ cwd: a });
    const fast = svc.getMonitorStateFast();
    assert.deepEqual(fast.threads.map((r) => r.threadId), ["b"]);
    assert.ok(!fast.projects.includes("remote-a"));
  });

  await t.test("lightweight panel keeps usage history only for the same account", async () => {
    const svc = bridge();
    svc.cachedPanelData = {
      account: { loggedIn: true, email: "a@example.test", quota: { todayTokens: 12, lifetimeTokens: 123 } },
    };
    let nextAccount = { loggedIn: true, email: "a@example.test", quota: { windows: [] } };
    svc.getAccount = async () => nextAccount;
    svc.getModels = async () => [];
    svc.getCodexLiveConfig = async () => null;
    await svc.getPanelState({ lightweight: true });
    assert.deepEqual(svc.getPanelStateFast().account.quota, { windows: [], todayTokens: 12, lifetimeTokens: 123 });
    nextAccount = { loggedIn: true, accountType: "apiKey", quota: { windows: [] } };
    await svc.getPanelState({ lightweight: true });
    assert.deepEqual(svc.getPanelStateFast().account.quota, { windows: [] });
    svc.cachedPanelData = {
      account: { loggedIn: true, email: "a@example.test", quota: { todayTokens: 12, lifetimeTokens: 123 } },
    };
    nextAccount = { loggedIn: true, email: "b@example.test", quota: { windows: [] } };
    await svc.getPanelState({ lightweight: true });
    assert.deepEqual(svc.getPanelStateFast().account.quota, { windows: [] });
  });

  await t.test("connection failure skips all panel RPCs while keeping version diagnostics", async (t) => {
    const svc = bridge();
    const rpc = t.mock.method(svc, "rpc", async () => ({}));
    svc.getVersionCached = async () => ({ available: true, version: "codex-cli 1.2.3" });
    const panel = await svc.getPanelState({ connectError: "startup timeout" });
    assert.equal(panel.error, "startup timeout");
    assert.equal(panel.version.version, "codex-cli 1.2.3");
    assert.equal(rpc.mock.callCount(), 0);
  });

  await t.test("null reasoningEffort does not inherit cached live config", async () => {
    const svc = bridge({ effort: "" });
    svc.cachedPanelData = { codexLiveConfig: { effort: "high" } };
    svc.rpc = async (method) => {
      if (method === "thread/start") return { thread: { id: "unknown" }, reasoningEffort: null };
      if (method === "turn/start") return { turn: { id: "turn-unknown" } };
      return {};
    };
    await svc.chat({ prompt: "run", cwd: tmpDir, waitSeconds: 0 });
    assert.equal(svc.state.get("unknown").effort, null);
  });

  await t.test("effort capture, current-project monitor scoping, and zero-RPC cached quota snapshot", async () => {
    const scopeDir = path.join(tmpDir, "ledger-scope");
    const svc = new CodexBridgeService(new ConfigStore(scopeDir));
    const projA = path.join(tmpDir, "proj-alpha");
    const projB = path.join(tmpDir, "proj-beta");
    svc.setHostRoots([projA]);
    svc.client.isRunning = () => true;

    const listCalls = [];
    svc.rpc = async (method, params) => {
      if (method === "thread/start") {
        return { thread: { id: "t-alpha", cwd: params.cwd }, model: "gpt-6.3-astra", reasoningEffort: "high" };
      }
      if (method === "turn/start") return { turn: { id: "turn-a1" } };
      if (method === "thread/unsubscribe") return { status: "notLoaded" };
      if (method === "thread/loaded/list") return { data: ["t-alpha"] };
      if (method === "thread/list") {
        listCalls.push(params);
        const all = [
          { id: "t-alpha", cwd: projA, name: "Alpha 任务", updatedAt: 200 },
          { id: "t-beta", cwd: projB, name: "Beta 外部任务", updatedAt: 250 },
        ];
        return { data: params?.cwd ? all.filter((r) => r.cwd === params.cwd) : all };
      }
      return {};
    };

    // 未显式传 effort（跟随本机配置）时，也应捕获 thread/start 返回的 reasoningEffort 并记入账本和线程监控
    await svc.chat({ prompt: "run", cwd: projA, waitSeconds: 0 });
    svc.state.handleNotification("thread/tokenUsage/updated", {
      threadId: "t-alpha",
      tokenUsage: {
        total: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200, reasoningOutputTokens: 0, totalTokens: 1200 },
        last: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200, reasoningOutputTokens: 0, totalTokens: 1200 },
      },
    });
    svc.state.handleNotification("turn/completed", { threadId: "t-alpha", turn: { id: "turn-a1", status: "completed" } });

    // 额外写入一条 proj-beta 的历史账本记录，验证 currentOnly=true 严格过滤
    svc.ledger.record({
      ts: Date.now() + 10,
      threadId: "t-beta",
      turnId: "turn-b1",
      cwd: projB,
      project: "proj-beta",
      model: "gpt-6.2-sol",
      effort: "low",
      status: "completed",
      durationMs: 1000,
      ttftMs: 200,
      genMs: 800,
      inputTokens: 500,
      cachedTokens: 400,
      outputTokens: 100,
      totalTokens: 600,
      cacheRate: 80,
      tokPerSec: 125,
    });

    const curMon = await svc.getMonitorState({ currentOnly: true, limit: 20 });
    assert.equal(curMon.currentProject, "proj-alpha");
    assert.equal(curMon.activeProject, "proj-alpha");
    assert.equal(curMon.projectScopeSource, "roots");
    assert.deepEqual(curMon.threads.map((x) => x.threadId), ["t-alpha"]);
    assert.equal(curMon.threads[0].effort, "high");
    assert.equal(curMon.usage.recent.length, 1);
    assert.equal(curMon.usage.recent[0].effort, "high");
    assert.ok(listCalls.some((p) => p?.cwd));
    assert.ok(curMon.projects.includes("proj-alpha") && curMon.projects.includes("proj-beta"));

    // 切到全部项目应能看到两边
    const allMon = await svc.getMonitorState({ project: "__all__", limit: 20 });
    assert.equal(allMon.activeProject, null);
    assert.equal(allMon.threads.length, 2);

    // 收到实时额度推送后，getQuotaCachedSnapshot 应纯内存返回（0 RPC）
    assert.equal(svc.getQuotaCachedSnapshot(), null);
    svc.state.handleNotification("account/rateLimits/updated", {
      rateLimits: {
        planType: "plus",
        primary: { usedPercent: 30, windowDurationMins: 300 },
        secondary: { usedPercent: 45, windowDurationMins: 10080 },
      },
    });
    const cachedQ = svc.getQuotaCachedSnapshot();
    assert.equal(cachedQ.windows.length, 2);
    assert.equal(cachedQ.windows[0].remainingPercent, 70);
    assert.equal(cachedQ.windows[1].remainingPercent, 55);
  });

  await t.test("activeThreadsOnly aligns pane turns, pluginOnly filters native threads, sinceTs & clear work across readers", async () => {
    const dir = path.join(tmpDir, "ledger-usage-scope");
    const svc = new CodexBridgeService(new ConfigStore(dir));
    const peerLedger = new UsageLedger(dir);
    const proj = path.join(tmpDir, "proj-clean");
    svc.setHostRoots([proj]);
    svc.client.isRunning = () => true;

    const now = Date.now();
    const tenDaysAgo = now - 10 * 86_400_000;
    const mkRec = (threadId, turnId, ts, totalTokens) => ({
      ts,
      threadId,
      turnId,
      cwd: proj,
      project: "proj-clean",
      model: "gpt-6.3-astra",
      effort: "medium",
      status: "completed",
      durationMs: 1000,
      ttftMs: 200,
      genMs: 800,
      inputTokens: Math.round(totalTokens * 0.8),
      cachedTokens: Math.round(totalTokens * 0.6),
      outputTokens: Math.round(totalTokens * 0.2),
      totalTokens,
      cacheRate: 75,
      tokPerSec: 40,
    });

    // t-archived 已归档（不在 thread/list 中），t-old 10 天前未归档，t-today 今日未归档，t-native 为 Codex 原生会话
    svc.ledger.record(mkRec("t-archived", "turn-arch", now - 3600_000, 3000));
    svc.ledger.record({ ...mkRec("t-old", "turn-old", tenDaysAgo, 2000), effort: "high", durationMs: 4200 });
    svc.ledger.record({ ...mkRec("t-today", "turn-today", now - 60_000, 1000), effort: "medium", durationMs: 1800 });

    const nativeProj = path.join(tmpDir, "native-desktop-proj");
    svc.rpc = async (method) => {
      if (method === "thread/list") {
        return {
          data: [
            { id: "t-today", cwd: proj, name: "今日插件对话", updatedAt: Math.floor(now / 1000) },
            { id: "t-old", cwd: proj, name: "十天前插件对话", updatedAt: Math.floor(tenDaysAgo / 1000) },
            { id: "t-native", cwd: proj, name: "Codex 原生对话", updatedAt: Math.floor(now / 1000) },
            { id: "t-native-other", cwd: nativeProj, name: "原生其他项目", updatedAt: Math.floor(now / 1000) },
          ],
        };
      }
      return { data: [] };
    };

    // 1) 侧栏 activeThreadsOnly + pluginOnly：排除原生对话与原生项目，只保留上方未归档插件对话的调用详情（排除已归档 t-archived）
    const paneMon = await svc.getMonitorState({ currentOnly: true, activeThreadsOnly: true, pluginOnly: true, limit: 200 });
    assert.deepEqual(paneMon.threads.map((r) => r.threadId), ["t-today", "t-old"]);
    assert.deepEqual(paneMon.usage.recent.map((r) => r.threadId), ["t-today", "t-old"]);
    assert.equal(paneMon.threads[0].totalDurationMs, 1800);
    assert.ok(!paneMon.projects.includes("native-desktop-proj"));

    // 2) 主界面 pluginOnly=true + 近 7 天：排除 Codex 原生对话 t-native，且按时间范围只返回 t-today（不污染侧栏缓存）
    const weekSince = now - 7 * 86_400_000;
    const global7d = await svc.getMonitorState({ pluginOnly: true, sinceTs: weekSince, limit: 1 });
    assert.equal(global7d.pluginOnly, true);
    assert.equal(global7d.usage.totals.turns, 2); // t-archived + t-today 均在 7 天内
    assert.equal(global7d.usage.totals.totalTokens, 4000);
    assert.deepEqual(global7d.threads.map((x) => x.threadId), ["t-today"]);
    assert.equal(global7d.threads[0].totalTokens, 1000);
    assert.equal(global7d.threads[0].totalDurationMs, 1800);

    // 侧栏快开缓存仍保留远端原生对话（未被主界面 pluginOnly 污染）
    const fastAll = svc.getMonitorStateFast({ currentOnly: true });
    assert.ok(fastAll.threads.some((x) => x.threadId === "t-native"));

    // 3) 全部时间范围下 pluginOnly=true 按 (model, effort) 拆分模型用量，并返回全部插件未归档会话
    const globalAll = await svc.getMonitorState({ pluginOnly: true, limit: 1 });
    assert.equal(globalAll.usage.totals.turns, 3);
    assert.deepEqual(globalAll.threads.map((x) => x.threadId), ["t-today", "t-old"]);
    assert.deepEqual(
      globalAll.usage.byModel.map((m) => `${m.model}:${m.effort}:${m.totalTokens}`),
      ["gpt-6.3-astra:medium:4000", "gpt-6.3-astra:high:2000"]
    );

    // 4) clear() 原子清空本地账本，跨实例同步可见；Fast 快照不得残留旧 turns/tokens
    const res = svc.ledger.clear();
    assert.equal(res.cleared, 3);
    assert.equal(svc.ledger.summarize().totals.turns, 0);
    assert.equal(peerLedger.summarize().totals.turns, 0);
    const fastAfterClear = svc.getMonitorStateFast({ currentOnly: true });
    assert.ok(fastAfterClear.threads.every((x) => x.turns === 0 && x.totalTokens === 0));
    const afterClear = await svc.getMonitorState({ pluginOnly: true, limit: 1 });
    assert.equal(afterClear.usage.totals.turns, 0);
    assert.deepEqual(afterClear.threads, []);

    // 5) activeThreadsOnly 严格保留 cwd、sinceTs 与 threadId 过滤（跨目录续聊不泄露，且不会混入其他已加载线程）
    const otherProj = path.join(tmpDir, "proj-other");
    svc.ledger.record({ ...mkRec("t-cross", "turn-e", now - 5000, 500), cwd: otherProj, project: "proj-other" });
    svc.ledger.record({ ...mkRec("t-cross", "turn-d1", now - 3000, 600), cwd: proj, project: "proj-clean" });
    svc.ledger.record({ ...mkRec("t-cross", "turn-d2", now - 1000, 700), cwd: proj, project: "proj-clean" });
    svc.ledger.record({ ...mkRec("t-other-loaded", "turn-other", now - 500, 400), cwd: proj, project: "proj-clean" });
    svc.state.getOrCreate("t-other-loaded", { loaded: true, cwd: proj });
    const allRows = [
      ...Array.from({ length: 105 }, (_, i) => ({ id: `nat-${i}`, cwd: proj, updatedAt: Math.floor(now / 1000) - i })),
      { id: "t-cross", cwd: proj, name: "第106条插件对话", updatedAt: Math.floor(now / 1000) - 200 },
    ];
    svc.rpc = async (method, params) => {
      if (method === "thread/list") {
        if (Array.isArray(params?.includedThreadIds)) {
          const allow = new Set(params.includedThreadIds);
          return { data: allRows.filter((r) => allow.has(r.id)), nextCursor: null };
        }
        const offset = params?.cursor ? Number(params.cursor) : 0;
        const lim = params?.limit ?? 25;
        const slice = allRows.slice(offset, offset + lim);
        return { data: slice, nextCursor: offset + lim < allRows.length ? String(offset + lim) : null };
      }
      return { data: [] };
    };
    // 6) pluginOnly 通过 includedThreadIds 穿透 105 条原生对话找到第 106 条插件对话，且 threadId 过滤不混入 t-other-loaded，同时保留进 Fast 缓存
    const paged = await svc.getMonitorState({
      currentOnly: true,
      pluginOnly: true,
      activeThreadsOnly: true,
      threadId: "t-cross",
      sinceTs: now - 2000,
      limit: 200,
    });
    assert.ok(paged.threads.some((x) => x.threadId === "t-cross"));
    assert.deepEqual(paged.usage.recent.map((r) => r.turnId), ["turn-d2"]);
    assert.ok(svc.getMonitorStateFast({ currentOnly: true, pluginOnly: true }).threads.some((x) => x.threadId === "t-cross"));

    // 7) 收到 thread/archived 通知后立刻移出跟踪与远端缓存，同时保留账本统计
    svc.state.getOrCreate("t-cross", { loaded: true, cwd: proj });
    svc.state.handleNotification("thread/archived", { threadId: "t-cross" });
    assert.equal(svc.state.get("t-cross"), undefined);
    assert.ok(!svc.getMonitorStateFast({ currentOnly: true }).threads.some((x) => x.threadId === "t-cross"));
    assert.equal(svc.ledger.summarize({ threadId: "t-cross" }).totals.turns, 3);
  });

  await t.test("UsageLedger.clear throws on disk rename error without dropping memory cache", (t) => {
    const dir = path.join(tmpDir, "ledger-clear-fail");
    const ledger = new UsageLedger(dir);
    ledger.record({
      ts: Date.now(),
      threadId: "t-keep",
      turnId: "turn-keep",
      cwd: rootDir,
      project: "agy-Codex",
      model: "gpt-6.3-astra",
      status: "completed",
      durationMs: 100,
      ttftMs: 20,
      genMs: 80,
      inputTokens: 10,
      cachedTokens: 0,
      outputTokens: 2,
      totalTokens: 12,
      cacheRate: 0,
      tokPerSec: 25,
    });
    t.mock.method(fs, "renameSync", () => {
      const err = new Error("busy");
      err.code = "EBUSY";
      throw err;
    });
    assert.throws(() => ledger.clear(), /busy/);
    assert.equal(ledger.summarize().totals.turns, 1);
  });

  await t.test("SKILL.md matches DEFAULT_SKILL_MD, legacy guardrails migrate to concise Chinese, and idle chat releases its writer and explicit close respects the selected policy", async () => {
    const cfgMod = await import(pathToFileURL(path.join(tmpDir, "config.mjs")).href);
    const repoSkill = fs
      .readFileSync(path.join(rootDir, "skills", "hip-agy-codex", "SKILL.md"), "utf8")
      .replace(/\r\n/g, "\n");
    assert.equal(repoSkill, cfgMod.DEFAULT_SKILL_MD);

    // 旧版英文默认护栏平滑迁移至精简中文，用户自定义文本不被覆盖
    const migDir = path.join(tmpDir, "cfg-migrate");
    fs.mkdirSync(migDir, { recursive: true });
    fs.writeFileSync(
      path.join(migDir, "config.json"),
      JSON.stringify({
        guardrailsEnabled: false,
        guardrailsText: [
          "Override default habits where they conflict with the rules below:",
          "1. Trace first, challenge bad premises: inspect the full call path and data flow before editing. If a local fix conflicts with the overall architecture or a premise is wrong, stop and report the root cause instead of patching symptoms.",
          "2. Delete and reshape before adding: if performance or clarity can be improved by deleting code, simplifying control flow, or fixing data layout, never add cache layers, state-machine patches, wrapper layers, or speculative abstractions.",
          "3. No unrequested defense or compat: trust existing invariants and caller contracts. Unless explicitly asked, do not add legacy-data compatibility, fallback/retry/concurrency guards, or defensive checks for impossible states.",
          "4. No overfitting, no \"keep going\" extras: fix the general mechanism, not a single special case. Deliver strictly what was asked—do not expand scope or add unsolicited work.",
          "5. Fact-only handoff: report only commands actually run, files changed, and any unverified assumptions.",
        ].join("\n"),
      }),
      "utf8"
    );
    const migStore = new ConfigStore(migDir);
    assert.equal(migStore.load().guardrailsText, cfgMod.DEFAULT_GUARDRAILS);
    assert.equal(migStore.load().quota5hMinRemainingPercent, 5);
    assert.equal(migStore.load().quotaWeeklyMinRemainingPercent, 5);

    migStore.save({ guardrailsText: "保留自定义提示词" });
    assert.equal(migStore.load().guardrailsText, "保留自定义提示词");

    // 轮次结束释放写锁，保留上下文和回复，直到显式删除。
    const svc = new CodexBridgeService(new ConfigStore(path.join(tmpDir, "ctrl-del")));
    const store = lifecycleStore(svc);
    const calls = [];
    svc.client.isRunning = () => true;
    svc.rpc = async (method, params) => {
      calls.push([method, params]);
      if (method === "thread/start") return { thread: { id: "t-multi", cwd: rootDir }, model: "gpt-6.3-astra" };
      if (method === "turn/start") {
        setTimeout(() => {
          svc.state.handleNotification("turn/started", { threadId: "t-multi", turn: { id: "turn-m1" } });
          svc.state.handleNotification("item/agentMessage/delta", { threadId: "t-multi", itemId: "m1", delta: "r1" });
          svc.state.handleNotification("turn/completed", { threadId: "t-multi", turn: { id: "turn-m1", status: "completed" } });
        }, 5);
        return { turn: { id: "turn-m1" } };
      }
      return store(method, params);
    };

    const r1 = await svc.chat({ prompt: "turn 1", waitSeconds: 5 });
    assert.equal(r1.status, "completed");
    assert.equal(r1.reply, "r1");
    await svc.threadLocks.get("t-multi");
    assert.equal(svc.state.get("t-multi").loaded, false);
    assert.equal(svc.state.buildSummary("t-multi").reply, "r1");
    assert.equal(calls.filter(([m]) => m === "thread/unsubscribe").length, 1);
    assert.ok(!calls.some(([m]) => m === "thread/archive" || m === "thread/delete"));

    const delRes = await svc.control({ action: "delete", threadId: "t-multi" });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.deleted, true);
    assert.equal(svc.state.get("t-multi"), undefined);
    const methods = calls.map(([m]) => m);
    assert.ok(methods.indexOf("thread/unsubscribe") >= 0);
    assert.ok(methods.indexOf("thread/delete") > methods.indexOf("thread/unsubscribe"));

    // 验证 control(close) 严格按面板 closeThreadAction 执行（keep/archive/delete），而面板手动 manageThread(close) 始终仅解锁不删除
    const closeStore = new ConfigStore(path.join(tmpDir, "close-policy"));
    const svcClose = new CodexBridgeService(closeStore);
    const closeCalls = [];
    svcClose.client.isRunning = () => true;
    const closeStorage = lifecycleStore(svcClose);
    svcClose.rpc = async (method, params) => {
      closeCalls.push([method, params]);
      return closeStorage(method, params);
    };

    // 归档和删除直接由持锁端处理，避免先退订再抢锁。
    closeStore.save({ closeThreadAction: "archive" });
    svcClose.state.getOrCreate("t-arch", { loaded: true, cwd: rootDir });
    const archClose = await svcClose.control({ action: "close", threadId: "t-arch" });
    assert.equal(archClose.closeAction, "archive");
    assert.deepEqual(archClose.archived, ["t-arch"]);
    assert.equal(svcClose.state.get("t-arch"), undefined);
    assert.ok(!closeCalls.some(([m, p]) => m === "thread/unsubscribe" && p.threadId === "t-arch"));
    assert.ok(closeCalls.some(([m, p]) => m === "thread/archive" && p.threadId === "t-arch"));

    // 2) 面板设为 delete 时直接删除
    closeCalls.length = 0;
    closeStore.save({ closeThreadAction: "delete" });
    svcClose.state.getOrCreate("t-del", { loaded: true, cwd: rootDir });
    const delClose = await svcClose.control({ action: "close", threadId: "t-del" });
    assert.equal(delClose.closeAction, "delete");
    assert.deepEqual(delClose.deleted, ["t-del"]);
    assert.equal(svcClose.state.get("t-del"), undefined);
    assert.ok(!closeCalls.some(([m, p]) => m === "thread/unsubscribe" && p.threadId === "t-del"));
    assert.ok(closeCalls.some(([m, p]) => m === "thread/delete" && p.threadId === "t-del"));

    // 3) 即使面板设为 delete，用户在面板右键手动 manageThread(close) 也只做纯解锁，绝不误删
    closeCalls.length = 0;
    svcClose.state.getOrCreate("t-manual", { loaded: true, cwd: rootDir });
    const manualClose = await svcClose.manageThread({ action: "close", threadId: "t-manual" });
    assert.equal(manualClose.closeAction, "keep");
    assert.equal(svcClose.state.get("t-manual").loaded, false);
    assert.ok(closeCalls.some(([m, p]) => m === "thread/unsubscribe" && p.threadId === "t-manual"));
    assert.ok(!closeCalls.some(([m]) => m === "thread/delete" || m === "thread/archive"));

    // 4) 禁止 delete/archive 模式下无目标调用 control(close) 误删全量会话
    await assert.rejects(
      () => svcClose.control({ action: "close" }),
      /必须显式提供 threadId 或 threadIds/
    );
    closeStore.save({ closeThreadAction: "archive" });
    await assert.rejects(
      () => svcClose.control({ action: "close" }),
      /必须显式提供 threadId 或 threadIds/
    );

    // 5) 收集派生关系超时必须中止变更，手动释放超时也必须抛错
    closeCalls.length = 0;
    closeStore.save({ closeThreadAction: "delete" });
    svcClose.state.getOrCreate("t-unsub-err", { loaded: true, cwd: rootDir });
    svcClose.rpc = async (method, params) => {
      closeCalls.push([method, params]);
      if (method === "thread/unsubscribe" || method === "thread/list") throw new Error("RPC timeout");
      return { ok: true };
    };
    await assert.rejects(() => svcClose.manageThread({ action: "close", threadId: "t-unsub-err" }), /RPC timeout/);
    await assert.rejects(() => svcClose.control({ action: "close", threadId: "t-unsub-err" }), /RPC timeout/);
    assert.ok(!closeCalls.some(([m]) => m === "thread/delete"));
    await assert.rejects(() => svcClose.control({ action: "delete", threadId: "t-unsub-err" }), /RPC timeout/);
    assert.ok(!closeCalls.some(([m]) => m === "thread/delete"));
  });

  await t.test("review sub-turn rootTurnId and subAgentReview rollout hydration preserve TTFT, duration, cache, speed, and tokens", async () => {
    const revDir = path.join(tmpDir, "review-telemetry");
    fs.mkdirSync(revDir, { recursive: true });
    const rolloutPath = path.join(revDir, "rollout-sub-review.jsonl");
    fs.writeFileSync(
      rolloutPath,
      [
        JSON.stringify({ timestamp: "2027-01-02T00:54:15.000Z", type: "session_meta", payload: { id: "sub-rev-1", parent_thread_id: "t-rev-parent" } }),
        JSON.stringify({ timestamp: "2027-01-02T00:54:16.000Z", type: "turn_context", payload: { turn_id: "rev-child-1", root_turn_id: "rev-root-1" } }),
        JSON.stringify({ timestamp: "2027-01-02T00:54:17.200Z", type: "response_item", payload: { type: "message", role: "assistant" } }),
        JSON.stringify({
          timestamp: "2027-01-02T00:54:20.000Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 10000,
                cached_input_tokens: 8000,
                output_tokens: 400,
                reasoning_output_tokens: 100,
                total_tokens: 10400,
              },
            },
          },
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    const svc = new CodexBridgeService(new ConfigStore(revDir));
    svc.client.isRunning = () => true;
    let fakeNow = 100_000;
    const origNow = Date.now;
    Date.now = () => fakeNow;
    try {
      svc.rpc = async (method, params) => {
        if (method === "thread/start") {
          return { thread: { id: "t-rev-parent", cwd: rootDir }, model: "gpt-6.3-astra", reasoningEffort: "high" };
        }
        if (method === "review/start") {
          setTimeout(() => {
            svc.state.handleNotification("item/started", {
              threadId: "t-rev-parent",
              turnId: "rev-root-1",
              item: { id: "enter-1", type: "enteredReviewMode", review: "check" },
            });
            fakeNow += 400;
            // 内层子轮次携带不同 turn.id 但共享 rootTurnId，不得覆盖或清零外层计时
            svc.state.handleNotification("turn/started", {
              threadId: "t-rev-parent",
              turn: { id: "rev-child-1", rootTurnId: "rev-root-1", status: "inProgress" },
            });
            fakeNow += 1400; // T+1800ms 首包 item/started（无任何 delta 事件）
            svc.state.handleNotification("item/started", {
              threadId: "t-rev-parent",
              turnId: "rev-root-1",
              item: { id: "msg-json", type: "agentMessage", text: "" },
            });
            fakeNow += 2200; // T+4000ms 完成评审退出（无父线程 thread/tokenUsage/updated）
            svc.state.handleNotification("item/completed", {
              threadId: "t-rev-parent",
              turnId: "rev-root-1",
              item: { id: "exit-1", type: "exitedReviewMode", review: "Full review findings OK" },
            });
            svc.state.handleNotification("turn/completed", {
              threadId: "t-rev-parent",
              turn: {
                id: "rev-root-1",
                rootTurnId: "rev-root-1",
                status: "completed",
                durationMs: 4000,
                items: [{ type: "agentMessage", id: "msg-sum", text: "Summary short" }],
              },
            });
          }, 5);
          return { reviewThreadId: "t-rev-parent", turn: { id: "rev-root-1", rootTurnId: null } };
        }
        if (method === "thread/unsubscribe") return { status: "notLoaded" };
        if (method === "thread/list" && Array.isArray(params?.sourceKinds) && params.sourceKinds.includes("subAgentReview")) {
          return {
            data: [
              {
                id: "sub-rev-1",
                parentThreadId: "t-rev-parent",
                createdAt: 1798851254,
                path: rolloutPath,
              },
            ],
          };
        }
        return { data: [] };
      };

      const summary = await svc.review({ target: "custom", instructions: "Block B review", waitSeconds: 5 });
      assert.equal(summary.status, "completed");
      // 保留完整 exitedReviewMode 输出而非被 turn/completed 重置成短摘要
      assert.equal(summary.reply, "Full review findings OK");
      assert.equal(summary.usage.total, 10400);
    } finally {
      Date.now = origNow;
    }

    const rec = svc.ledger.recentForThread("t-rev-parent", 1)[0];
    assert.ok(rec, "missing review metric record");
    assert.equal(rec.durationMs, 4000);
    assert.equal(rec.ttftMs, 1200); // 子会话 turn_context -> 首条 assistant 响应 = 1200ms (< 父线程 1800ms)
    assert.equal(rec.inputTokens, 10000);
    assert.equal(rec.cachedTokens, 8000);
    assert.equal(rec.outputTokens, 400);
    assert.equal(rec.totalTokens, 10400);
    assert.equal(rec.cacheRate, 80);
    assert.equal(rec.tokPerSec, 100); // 400 outputTokens / 4s = 100 tok/s

    // 验证磁盘持久化文件同样已被原子更新（重启后读取不为 0/-）
    const reloaded = new UsageLedger(revDir).recentForThread("t-rev-parent", 1)[0];
    assert.equal(reloaded.totalTokens, 10400);
    assert.equal(reloaded.ttftMs, 1200);
    assert.equal(reloaded.durationMs, 4000);
    assert.equal(reloaded.cacheRate, 80);
    assert.equal(reloaded.tokPerSec, 100);
  });

  await t.test("non-streaming tool-first chat captures TTFT on first model item and falls back to server durationMs", () => {
    const chatDir = path.join(tmpDir, "chat-ttft-fallback");
    const svc = new CodexBridgeService(new ConfigStore(chatDir));
    let fakeNow = 200_000;
    const origNow = Date.now;
    Date.now = () => fakeNow;
    try {
      // 场景 1：无 reasoning/agentMessage delta，模型直接发起工具调用再整块完成 agentMessage
      svc.state.getOrCreate("t-nodelta", { loaded: true, cwd: rootDir, model: "gpt-6.3-astra", effort: "high" });
      svc.state.markTurnStarting("t-nodelta", "pending");
      fakeNow += 50;
      // pending 占位符升级为真实 turnId 时不得抹除 turnStartedAt
      svc.state.handleNotification("turn/started", {
        threadId: "t-nodelta",
        turn: { id: "turn-nd-1", rootTurnId: "turn-nd-1" },
      });
      fakeNow += 850; // T+900ms 模型直接发起命令调用（这就是首包响应时刻）
      svc.state.handleNotification("item/started", {
        threadId: "t-nodelta",
        item: { id: "cmd-nd", type: "commandExecution" },
      });
      fakeNow += 5000; // 工具运行 5s
      svc.state.handleNotification("item/completed", {
        threadId: "t-nodelta",
        item: { id: "cmd-nd", type: "commandExecution", command: "git status", exitCode: 0 },
      });
      fakeNow += 1100; // T+7000ms 直接 item/completed 返回无 delta
      svc.state.handleNotification("item/completed", {
        threadId: "t-nodelta",
        item: { id: "msg-nd", type: "agentMessage", text: "Done without delta" },
      });
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-nodelta",
        tokenUsage: {
          total: { inputTokens: 5000, cachedInputTokens: 4500, outputTokens: 200, reasoningOutputTokens: 0, totalTokens: 5200 },
          last: { inputTokens: 5000, cachedInputTokens: 4500, outputTokens: 200, reasoningOutputTokens: 0, totalTokens: 5200 },
        },
      });
      svc.state.handleNotification("turn/completed", {
        threadId: "t-nodelta",
        turn: { id: "turn-nd-1", status: "completed", durationMs: 7000 },
      });

      // 场景 2：重载后中途接管会话，未收到 turn/started 但收到 tokenUsage + turn/completed(durationMs)
      svc.state.getOrCreate("t-midway", { loaded: true, cwd: rootDir, model: "gpt-6.3-astra" });
      svc.state.handleNotification("thread/tokenUsage/updated", {
        threadId: "t-midway",
        tokenUsage: {
          total: { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 300, reasoningOutputTokens: 0, totalTokens: 2300 },
          last: { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 300, reasoningOutputTokens: 0, totalTokens: 2300 },
        },
      });
      svc.state.handleNotification("turn/completed", {
        threadId: "t-midway",
        turn: {
          id: "turn-mid-1",
          status: "completed",
          durationMs: 3000,
          items: [{ type: "agentMessage", text: "Midway done" }],
        },
      });
    } finally {
      Date.now = origNow;
    }

    const r1 = svc.ledger.recentForThread("t-nodelta", 1)[0];
    assert.equal(r1.ttftMs, 900);
    assert.equal(r1.durationMs, 7000);
    assert.equal(r1.genMs, 2000); // 7000 - 5000 工具暂停
    assert.equal(r1.cacheRate, 90);
    assert.equal(r1.tokPerSec, 100);
    assert.equal(r1.totalTokens, 5200);

    const r2 = svc.ledger.recentForThread("t-midway", 1)[0];
    assert.equal(r2.durationMs, 3000);
    assert.equal(r2.totalTokens, 2300);
    assert.equal(r2.cacheRate, 50);
    assert.equal(r2.tokPerSec, 100);
  });

  await t.test("idle handoff waits for thread/closed, serializes resume and never applies the close deletion policy", async () => {
    const svc = bridge({ closeThreadAction: "delete" });
    const calls = [];
    const threadId = "plain-chat";
    svc.client.isRunning = () => true;
    svc.rpc = async (method) => {
      calls.push(method);
      if (method === "thread/unsubscribe") return { status: "unsubscribed" };
      if (method === "thread/resume") return { thread: { id: threadId, cwd: rootDir } };
      if (method === "turn/start") return { turn: { id: "second" } };
      throw new Error(method);
    };
    svc.state.markTurnStarting(threadId, "first");
    svc.state.handleNotification("turn/completed", {
      threadId, turn: { id: "nested", rootTurnId: "first", status: "completed" },
    });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls, []);
    svc.state.handleNotification("turn/completed", { threadId, turn: { id: "first", status: "completed" } });
    const next = svc.chat({ threadId, prompt: "continue", waitSeconds: 0 });
    await new Promise((r) => setImmediate(r));
    svc.state.handleNotification("thread/closed", { threadId: "other" });
    assert.deepEqual(calls, ["thread/unsubscribe"]);
    svc.state.handleNotification("thread/closed", { threadId });
    await next;
    assert.deepEqual(calls, ["thread/unsubscribe", "thread/resume", "turn/start"]);
    assert.equal(svc.state.get(threadId).activeTurnId, "second");
    assert.equal(svc.state.waiters.size, 0);
  });

  await t.test("plain chat lifecycle verifies live and archived indexes and does not mask writer or missing-rollout failures", async () => {
    const svc = bridge();
    svc.client.isRunning = () => true;
    const threadId = "plain";
    svc.state.getOrCreate(threadId, { cwd: rootDir, loaded: false });
    const act = (action) => svc.manageThread({ threadId, action });
    let indexed = "active";
    let failure = "thread plain already has an active writer";
    let readable = true;
    svc.rpc = async (method, params) => {
      if (method === "thread/list") {
        if (!params.includedThreadIds) return { data: [] };
        assert.deepEqual(params.includedThreadIds, [threadId]);
        const found = indexed === (params.archived ? "archived" : "active");
        return { data: found ? [{ id: threadId }] : [] };
      }
      if (method === "thread/read") {
        if (readable) return { thread: { id: threadId } };
        throw new Error("RPC thread/read failed [-32600]: thread not loaded: plain");
      }
      assert.ok(["thread/archive", "thread/delete"].includes(method));
      if (failure) throw new Error(`RPC ${method} failed [-32600]: ${failure}`);
      return {};
    };
    for (const action of ["archive", "delete"]) await assert.rejects(act(action), /写锁冲突/);
    failure = "no rollout found for thread id plain";
    await assert.rejects(act("delete"), /未能确认删除/);
    await assert.rejects(act("archive"), /未能确认归档/);
    failure = "";
    await assert.rejects(act("delete"), /未能确认删除/);
    indexed = "missing";
    await assert.rejects(act("delete"), /未能确认删除/);
    await assert.rejects(act("archive"), /未能确认归档/);
    assert.ok(svc.state.get(threadId));
    indexed = "archived";
    failure = "no rollout found for thread id plain";
    assert.equal((await act("archive")).archived, true);
    await assert.rejects(act("delete"), /未能确认删除/);
    indexed = "missing";
    readable = false;
    assert.equal((await act("delete")).deleted, true);
    svc.state.handleNotification("thread/closed", { threadId });
    assert.equal(svc.state.get(threadId), undefined);
  });

  await t.test("confirmed deletion hides only the matching local plugin row and atomically advances the Desktop catalog", async (t) => {
    const sqlite = process.getBuiltinModule?.("node:sqlite");
    if (!sqlite) return t.skip("当前 Node 无内置 SQLite");
    const dir = path.join(process.env.CODEX_HOME, "sqlite");
    fs.mkdirSync(dir, { recursive: true });
    const db = new sqlite.DatabaseSync(path.join(dir, "codex.db"));
    t.after(() => db.close());
    db.exec(`
      CREATE TABLE local_thread_catalog(host_id TEXT, thread_id TEXT, originator TEXT, missing_candidate INTEGER);
      CREATE TABLE local_thread_catalog_metadata(id INTEGER PRIMARY KEY, catalog_revision INTEGER);
      INSERT INTO local_thread_catalog_metadata VALUES(1, 41);
      INSERT INTO local_thread_catalog VALUES
        ('local','visible','hip-agy-codex',0),
        ('ssh','visible','hip-agy-codex',0),
        ('local','hidden','hip-agy-codex',1),
        ('local','native','Codex Desktop',0),
        ('ssh','remote','hip-agy-codex',0);
    `);
    const svc = bridge();
    svc.rpc = lifecycleStore(svc);
    const revision = () => db.prepare("SELECT catalog_revision AS n FROM local_thread_catalog_metadata").get().n;
    const visibleCount = () => db.prepare("SELECT count(*) AS n FROM local_thread_catalog WHERE missing_candidate=0").get().n;
    for (const threadId of ["hidden", "native", "remote", "absent"]) {
      assert.equal((await svc.manageThread({ action: "delete", threadId })).desktopWarning, undefined);
    }
    const archived = await svc.manageThread({ action: "archive", threadId: "visible" });
    assert.match(archived.desktopWarning, /桌面列表仍有旧条目/);
    assert.equal(revision(), 41);
    assert.equal(visibleCount(), 4);
    const rpc = svc.rpc;
    svc.rpc = (method, params) => method === "thread/read" ? { thread: { id: "visible" } } : rpc(method, params);
    await assert.rejects(svc.manageThread({ action: "delete", threadId: "visible" }), /未能确认删除/);
    assert.equal(revision(), 41);
    assert.equal(visibleCount(), 4);
    svc.rpc = rpc;
    const result = await svc.manageThread({ action: "delete", threadId: "visible" });
    assert.equal(result.deleted, true);
    assert.equal(result.desktopWarning, undefined);
    await svc.manageThread({ action: "delete", threadId: "visible" });
    assert.equal(revision(), 42);
    assert.equal(visibleCount(), 3);
    assert.equal(db.prepare("SELECT missing_candidate AS n FROM local_thread_catalog WHERE host_id='local' AND thread_id='visible'").get().n, 1);
    db.exec("UPDATE local_thread_catalog_metadata SET id=2; INSERT INTO local_thread_catalog VALUES('local','rollback','hip-agy-codex',0)");
    const log = t.mock.method(console, "error", () => {});
    const failed = await svc.manageThread({ action: "delete", threadId: "rollback" });
    assert.equal(failed.deleted, true);
    assert.match(failed.desktopWarning, /同步失败/);
    assert.equal(log.mock.callCount(), 1);
    assert.equal(visibleCount(), 4);
    assert.equal(revision(), 42);

    const old = new sqlite.DatabaseSync(path.join(dir, "codex-dev.db"));
    t.after(() => old.close());
    old.exec(`
      CREATE TABLE local_thread_catalog(host_id TEXT, thread_id TEXT, missing_candidate INTEGER);
      CREATE TABLE local_thread_catalog_metadata(id INTEGER PRIMARY KEY, catalog_revision INTEGER);
      INSERT INTO local_thread_catalog_metadata VALUES(1, 5);
      INSERT INTO local_thread_catalog VALUES('local','old',0), ('local','unknown',0),
        ('local','rollback',0), ('ssh','old',0);
    `);
    svc.ledger.recentForThread = id => id === "unknown" ? [] : [{ threadId: id }];
    const del = threadId => svc.manageThread({ action: "delete", threadId });
    assert.match((await del("unknown")).desktopWarning, /插件调用记录/);
    assert.match((await del("rollback")).desktopWarning, /多个桌面目录/);
    assert.equal((await del("old")).desktopWarning, undefined);
    assert.equal(old.prepare("SELECT catalog_revision FROM local_thread_catalog_metadata").get().catalog_revision, 6);
    assert.deepEqual(old.prepare("SELECT host_id,thread_id FROM local_thread_catalog WHERE missing_candidate=1").all().map(r => [r.host_id,r.thread_id]), [["local","old"]]);
    assert.equal(visibleCount(), 4);

    if (process.platform !== "darwin") {
      const origGetBuiltin = process.getBuiltinModule;
      process.getBuiltinModule = () => undefined;
      try {
        const archivedNoSqlite = await svc.manageThread({ action: "archive", threadId: "missing-sqlite-arch" });
        assert.equal(archivedNoSqlite.archived, true);
        assert.equal(archivedNoSqlite.desktopWarning, "核对桌面列表需 Node 22.13+");
        const deletedNoSqlite = await del("missing-sqlite-del");
        assert.equal(deletedNoSqlite.deleted, true);
        assert.equal(deletedNoSqlite.desktopWarning, "桌面列表同步需 Node 22.13+");
      } finally {
        process.getBuiltinModule = origGetBuiltin;
      }
    }
  });

  await t.test("panel rejects stale polls across deletion, overlapping actions and project refresh", async () => {
    const { MonitorSequence } = await import(pathToFileURL(path.join(tmpDir, "ui", "monitor-sequence.mjs")).href);
    const seq = new MonitorSequence();
    const before = seq.next();
    const del = seq.beginAction("a");
    assert.equal(seq.beginAction("a"), null);
    assert.equal(seq.busy, true);
    assert.equal(seq.accept(before), false);
    const during = seq.next();
    assert.equal(seq.accept(during), false);
    assert.equal(seq.finishAction("a", del), true);
    assert.equal(seq.accept(during), false);
    assert.equal(seq.busy, false);
    const first = seq.beginAction("a");
    const second = seq.beginAction("b");
    assert.equal(seq.finishAction("b", second), true);
    assert.equal(seq.busy, true);
    assert.equal(seq.finishAction("a", first), false);
    const archive = seq.beginAction("c");
    assert.equal(seq.accept(seq.next()), false);
    assert.equal(seq.finishAction("c", archive), true);
    assert.equal(seq.accept(seq.next()), true);
  });

  await t.test("release checks every loaded page and keeps a still loaded thread after unsubscribe", async () => {
    for (const status of ["unsubscribed", "notSubscribed"]) {
      const svc = bridge();
      svc.client.isRunning = () => true;
      const threadId = "check-unload";
      const st = svc.state.getOrCreate(threadId, { loaded: true });
      svc.state.waitForUnload = () => ({ promise: Promise.resolve(false), cancel() {} });
      let loaded = true;
      svc.rpc = async (method, params) => {
        if (method === "thread/unsubscribe") return { status };
        assert.equal(method, "thread/loaded/list");
        if (!params.cursor) return { data: ["other"], nextCursor: "next" };
        assert.equal(params.cursor, "next");
        return { data: loaded ? [threadId] : [] };
      };
      await assert.rejects(svc.closeThreads({ threadId }), /尚未确认释放/);
      assert.equal(st.loaded, true);
      loaded = false;
      assert.deepEqual((await svc.closeThreads({ threadId })).closed, [threadId]);
      assert.equal(st.loaded, false);
    }
  });

  await t.test("a delayed loaded list cannot show a closed thread as busy or reload a finished turn", async () => {
    const svc = bridge();
    svc.client.isRunning = () => true;
    const threadId = "unload";
    const st = svc.state.getOrCreate(threadId, { loaded: true });
    st.initializedTurnId = "done";
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    svc.rpc = async method => {
      if (method === "thread/list") return { data: [{ id: threadId }] };
      await delayed;
      return { data: [threadId] };
    };
    const pending = svc.getMonitorState();
    svc.state.handleNotification("thread/closed", { threadId });
    svc.state.markTurnStarting(threadId, "done");
    svc.state.handleNotification("turn/completed", { threadId, turn: { id: "done" } });
    release();
    for (const view of [await pending, svc.getMonitorStateFast()]) {
      assert.equal(view.threads[0].loaded, false);
      assert.equal(view.activeCount, 0);
    }
    assert.equal(st.loaded, false);
    st.loaded = true;
    assert.equal((await svc.getMonitorState()).loadedCount, 1);
    svc.state.handleNotification("thread/status/changed", { threadId, status: { type: "notLoaded" } });
    assert.equal(svc.getMonitorStateFast().loadedCount, 0);
    // 未收到 closed 时，完整加载列表也应覆盖旧的本地标记。
    st.loaded = true;
    svc.rpc = async () => ({ data: [] });
    assert.equal((await svc.getMonitorState()).threads.length, 0);
    assert.equal(svc.getMonitorStateFast().threads.length, 0);
  });

  await t.test("failed turn start releases idle sessions only after checking Codex status", async () => {
    for (const type of ["idle", "active", "notLoaded"]) {
      const svc = bridge();
      svc.client.isRunning = () => true;
      const threadId = "failed-start";
      const calls = [];
      svc.rpc = async method => {
        calls.push(method);
        if (method === "thread/start") return { thread: { id: threadId } };
        if (method === "turn/start") throw new Error("timeout");
        if (method === "thread/read") return { thread: { status: { type } } };
        if (method === "thread/unsubscribe") return { status: "notLoaded" };
        assert.fail(method);
      };
      await assert.rejects(svc.chat({ prompt: "test", waitSeconds: 0 }), /timeout/);
      await svc.withThreadLock(threadId, async () => {});
      assert.ok(calls.includes("thread/read"));
      assert.equal(calls.includes("thread/unsubscribe"), type === "idle");
      assert.equal(svc.state.get(threadId).loaded, type === "active");
    }
  });

  await t.test("late list and loaded responses cannot restore removed threads to live or fast views", async () => {
    for (const action of ["delete", "archive"]) {
      const svc = bridge();
      const lifecycle = lifecycleStore(svc);
      svc.client.isRunning = () => true;
      const id = "removed";
      let release;
      const delayed = new Promise((resolve) => { release = resolve; });
      let rows = [{ id }, { id: "still-here" }];
      svc.rpc = async (method, params) => {
        if (method === "thread/loaded/list") return { data: [id] };
        if (method === "thread/list" && !params.sourceKinds) {
          const snapshot = rows;
          await delayed;
          return { data: snapshot };
        }
        return lifecycle(method, params);
      };
      const pending = svc.getMonitorState();
      await svc.manageThread({ action, threadId: id });
      rows = [{ id: "still-here" }];
      release();
      const result = await pending;
      for (const view of [result, svc.getMonitorStateFast()]) {
        assert.deepEqual(view.threads.map(t => t.threadId), ["still-here"]);
        assert.equal(view.loadedCount, 0);
      }
      if (action === "archive") {
        rows = [{ id }];
        assert.equal((await svc.getMonitorState()).threads[0].threadId, id);
      }
    }
  });

  await t.test("a fresh list drops an unloaded chat removed by Desktop from both panel views", async () => {
    const svc = bridge();
    svc.client.isRunning = () => true;
    const threadId = "external";
    svc.state.getOrCreate(threadId, { loaded: false, cwd: rootDir });
    let data = [{ id: threadId, cwd: rootDir }];
    svc.rpc = async (method) => ({ data: method === "thread/list" ? data : [] });
    assert.equal((await svc.getMonitorState()).threads.length, 1);
    data = [];
    assert.equal((await svc.getMonitorState()).threads.length, 0);
    assert.equal(svc.getMonitorStateFast().threads.length, 0);
    svc.rpc = async (method) => {
      if (method === "thread/list") throw new Error("list unavailable");
      return { data: [] };
    };
    await assert.rejects(svc.getMonitorState(), /list unavailable/);
    assert.equal(svc.monitorReads.size, 0);
    svc.client.isRunning = () => false;
    assert.equal((await svc.getMonitorState()).threads.length, 0);
  });

  await t.test("delete and archive cascade bottom-up across review/guardian subthreads, handle missing rollout idempotently, and isolate subAgent notifications", async () => {
    const casDir = path.join(tmpDir, "cascade-lifecycle");
    const svc = new CodexBridgeService(new ConfigStore(casDir));
    svc.client.isRunning = () => true;

    // 1) 内部 subAgent 的 thread/started 通知只建立父子映射，不得混入主会话跟踪表
    svc.state.handleNotification("thread/started", {
      thread: {
        id: "sub-live-mem",
        parentThreadId: "p-del-1",
        cwd: rootDir,
        source: { subAgent: "review" },
      },
    });
    assert.equal(svc.state.get("sub-live-mem"), undefined);

    const actions = [];
    const store = lifecycleStore(svc);
    svc.rpc = async (method, params) => {
      if (params.includedThreadIds || method === "thread/read") return store(method, params);
      if (method === "thread/list") {
        if (Array.isArray(params?.sourceKinds)) {
          assert.equal(params.modelProviders, undefined, "按供应商索引查不到 review 的父 ID");
          if (!params.archived && Number(params.cursor ?? 0) < 4) {
            return { data: [], nextCursor: String(Number(params.cursor ?? 0) + 1) };
          }
          if (params.archived === true) {
            return {
              data: [{ id: "sub-arch-old", parentThreadId: "p-del-1", source: { subAgent: "review" } }],
            };
          }
          return {
            data: [
              { id: "sub-rev-a", parentThreadId: "p-del-1", source: { subAgent: "review" } },
              { id: "sub-guard-a", parentThreadId: "p-del-1", source: { subAgent: { other: "guardian" } } },
              { id: "sub-nested-grand", parentThreadId: "sub-rev-a", source: { subAgent: "other" } },
              { id: "sub-rev-arch", parentThreadId: "p-arch-1", source: { subAgent: "review" } },
              { id: "sub-writer-locked", parentThreadId: "p-writer-locked", source: { subAgent: "review" } },
              { id: "sub-busy", parentThreadId: "p-busy", status: { type: "active" } },
              { id: "sub-blocked", parentThreadId: "p-partial" },
              { id: "sub-free", parentThreadId: "p-partial" },
              { id: "sub-unrelated", parentThreadId: "p-other", source: { subAgent: "review" } },
            ],
          };
        }
        return {
          data: [{ id: "side-attached-1", attachedToThreadId: "p-del-1" }],
        };
      }
      if (method === "thread/delete") {
        actions.push(`del:${params.threadId}`);
        if (params.threadId === "p-already-gone") {
          throw new Error("RPC thread/delete failed [-32600]: no rollout found for thread id p-already-gone");
        }
        if (params.threadId === "p-fork-blocked") {
          throw new Error("RPC thread/delete failed [-32600]: cannot delete thread p-fork-blocked: forked history still references it");
        }
        if (params.threadId === "sub-blocked") throw new Error("thread sub-blocked already has an active writer");
        if (params.threadId === "p-writer-locked") {
          throw new Error("RPC thread/delete failed [-32600]: thread p-writer-locked already has an active writer");
        }
        return {};
      }
      if (method === "thread/archive") {
        actions.push(`arch:${params.threadId}`);
        return store(method, params);
      }
      return {};
    };

    svc.state.getOrCreate("p-del-1", { loaded: true, cwd: rootDir });
    const delRes = await svc.manageThread({ action: "delete", threadId: "p-del-1" });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.deleted, true);
    assert.equal(svc.state.get("p-del-1"), undefined);

    const delCalls = actions.filter((a) => a.startsWith("del:"));
    // 独立附加聊天不抢先删除，父会话成功后才清理派生的子会话。
    assert.ok(!delCalls.includes("del:side-attached-1"));
    assert.ok(delCalls.indexOf("del:p-del-1") < delCalls.indexOf("del:sub-rev-a"));
    assert.ok(delCalls.indexOf("del:sub-nested-grand") < delCalls.indexOf("del:sub-rev-a"));
    for (const expected of ["del:sub-live-mem", "del:sub-rev-a", "del:sub-guard-a", "del:sub-arch-old"]) {
      assert.ok(delCalls.includes(expected), `missing ${expected} in ${delCalls.join(",")}`);
    }
    assert.ok(!delCalls.includes("del:sub-unrelated"));

    // 2) 归档同样先归档父会话再级联归档未归档的 subAgent* 子会话
    actions.length = 0;
    svc.state.getOrCreate("p-arch-1", { loaded: true, cwd: rootDir });
    const archRes = await svc.manageThread({ action: "archive", threadId: "p-arch-1" });
    assert.equal(archRes.ok, true);
    assert.deepEqual(
      actions.filter((a) => a.startsWith("arch:")),
      ["arch:p-arch-1", "arch:sub-rev-arch"]
    );

    // 3) 已被外部删除的会话报 no rollout found 时幂等成功；分叉引用或被 Codex Desktop 占用则转译中文且不误删其 subAgent 子会话
    const goneRes = await svc.manageThread({ action: "delete", threadId: "p-already-gone" });
    assert.equal(goneRes.ok, true);
    await assert.rejects(
      () => svc.manageThread({ action: "delete", threadId: "p-fork-blocked" }),
      /分叉子会话引用/
    );
    actions.length = 0;
    await assert.rejects(
      () => svc.manageThread({ action: "delete", threadId: "p-writer-locked" }),
      /写锁冲突/
    );
    assert.ok(!actions.includes("del:sub-writer-locked"));
    await assert.rejects(svc.manageThread({ action: "delete", threadId: "p-busy" }), /子会话 sub-busy 有活动任务/);
    assert.ok(!actions.includes("del:p-busy"));
    await assert.rejects(svc.manageThread({ action: "delete", threadId: "p-partial" }), /主会话已删除.*sub-blocked/);
    assert.ok(actions.includes("del:sub-free"));
  });

  await t.test("reconcileOrphanSubthreads cleans up orphaned/desynced plugin subthreads while sparing active and native Codex threads", async () => {
    const recDir = path.join(tmpDir, "reconcile-orphans");
    const svc = new CodexBridgeService(new ConfigStore(recDir));
    svc.client.isRunning = () => true;

    const ops = [];
    const store = lifecycleStore(svc);
    svc.rpc = async (method, params) => {
      if (params.includedThreadIds?.[0].startsWith("sub-")) return store(method, params);
      if (method === "thread/list") {
        if (!params.includedThreadIds && Array.isArray(params?.sourceKinds)) {
          return {
            data: [
              // 父会话正常未归档 -> 保留
              { id: "sub-parent-alive", parentThreadId: "p-alive", originator: "hip-agy-codex", createdAt: 1000, status: { type: "notLoaded" } },
              // 父会话已归档 -> 应同步归档
              { id: "sub-parent-archived", parentThreadId: "p-archived", originator: "hip-agy-codex", createdAt: 1000, status: { type: "notLoaded" } },
              // 历史孤儿只做可恢复归档，不做永久删除
              { id: "sub-parent-deleted", parentThreadId: "p-deleted", originator: "hip-agy-codex", createdAt: 1000, status: { type: "notLoaded" } },
              { id: "sub-active", parentThreadId: "p-deleted", originator: "hip-agy-codex", status: { type: "active" } },
              { id: "sub-readable", parentThreadId: "p-unlisted", originator: "hip-agy-codex", status: { type: "notLoaded" } },
              // 非本插件（Codex Desktop 原生）的孤儿子会话 -> 严禁触碰
              { id: "sub-native-desktop", parentThreadId: "p-native-deleted", originator: "Codex Desktop", createdAt: 1000, status: { type: "notLoaded" } },
            ],
          };
        }
        if (Array.isArray(params?.includedThreadIds)) {
          if (params.archived === false) {
            return { data: params.includedThreadIds.includes("p-alive") ? [{ id: "p-alive" }] : [] };
          }
          if (params.archived === true) {
            return { data: params.includedThreadIds.includes("p-archived") ? [{ id: "p-archived" }] : [] };
          }
        }
        return { data: [] };
      }
      if (method === "thread/read") {
        if (params.threadId === "p-deleted") {
          throw new Error("RPC thread/read failed [-32600]: thread not loaded: p-deleted");
        }
        return { thread: { id: params.threadId } };
      }
      if (method === "thread/archive") {
        ops.push(`arch:${params.threadId}`);
        return store(method, params);
      }
      if (method === "thread/delete") {
        ops.push(`del:${params.threadId}`);
        return {};
      }
      return {};
    };

    const res = await svc.reconcileOrphanSubthreads();
    assert.deepEqual(res.archived, ["sub-parent-archived", "sub-parent-deleted"]);
    assert.deepEqual(ops, ["arch:sub-parent-archived", "arch:sub-parent-deleted"]);
    assert.equal(svc.orphanReconcileInFlight, null);
  });
});

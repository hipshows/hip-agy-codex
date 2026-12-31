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
  const child = spawn(process.execPath, [serverEntry, `--data-dir=${tmpDir}`], {
    stdio: ["pipe", "pipe", "pipe"],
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

    // 1. 验证工具列表与可见性隔离（6 个去重模型工具 + 5 个 app-only 工具）
    const toolsRes = await client.request("tools/list", {});
    const tools = toolsRes.tools;
    const byName = new Map(tools.map((t) => [t.name, t]));

    const modelTools = ["info", "chat", "review", "control", "respond", "settings"];
    const appTools = [
      "app_get_settings",
      "app_save_settings",
      "app_reset_guardrails",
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
    assert.equal(byName.get("info").inputSchema.properties.fullReply.type, "boolean");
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
    assert.ok(html.includes('data-tab="general"') && html.includes('data-tab="safety"') && html.includes('data-tab="prompt"') && html.includes('data-tab="system"'));
    assert.ok(html.includes('data-verbosity="low"') && html.includes('data-verbosity="medium"') && html.includes('data-verbosity="high"'));
    assert.ok(html.includes('data-pct="5"') && html.includes('data-pct="10"') && html.includes('data-pct="20"'));
    assert.ok(!html.includes('data-pct="15"'), "Legacy 15% preset should be removed");
    assert.ok(html.includes("autoUpdateEnabled") && html.includes("btnCheckUpdate") && html.includes("btnApplyUpdate"));
    assert.ok(html.length < 10 * 1024 * 1024, "UI HTML exceeds 10 MiB limit");

    // 3. 验证开源默认配置（低额度 10%、追加提示词默认关闭、autoUpdate=false、使用默认模板时不重复下发 defaultGuardrails）
    const initCfgRes = await client.request("tools/call", {
      name: "info",
      arguments: { action: "config" },
    });
    const initCfg = JSON.parse(initCfgRes.content[0].text);
    assert.equal(initCfg.config.guardrailsEnabled, false);
    assert.equal(initCfg.config.verbosity, "medium");
    assert.equal(initCfg.config.quota5hMinRemainingPercent, 10);
    assert.equal(initCfg.config.quotaWeeklyMinRemainingPercent, 10);
    assert.equal(initCfg.config.autoUpdate, false);
    assert.equal(initCfg.usingDefaultGuardrails, true);
    assert.equal(initCfg.defaultGuardrails, undefined);
    assert.ok(initCfg.config.guardrailsText.includes("Delete and reshape before adding"));

    // 4. 验证主 Agent 通过 control(config_set / reset_guardrails) 热读写配置与提示词
    const agentSetRes = await client.request("tools/call", {
      name: "control",
      arguments: {
        action: "config_set",
        config: {
          model: "gpt-6.3-astra",
          effort: "high",
          verbosity: "low",
          autoUpdate: true,
          quotaGuardEnabled: true,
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
    assert.ok(agentReset.config.guardrailsText.includes("Delete and reshape before adding"));

    // 5. 验证面板 app_save_settings 与 app_reset_guardrails 热生效
    const saveRes = await client.request("tools/call", {
      name: "app_save_settings",
      arguments: {
        model: "gpt-6.2-sol",
        effort: "medium",
        serviceTier: "priority",
        approvalsReviewer: "auto_review",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        quotaGuardEnabled: true,
        quotaGuardMode: "warn",
        quota5hMinRemainingPercent: 10,
        quotaWeeklyMinRemainingPercent: 20,
        autoUpdate: false,
        guardrailsText: "CUSTOM_RULE_123",
      },
    });
    assert.equal(saveRes.structuredContent.ok, true);

    const cfgRes = await client.request("tools/call", {
      name: "info",
      arguments: { action: "config" },
    });
    const parsed = JSON.parse(cfgRes.content[0].text);
    assert.equal(parsed.config.model, "gpt-6.2-sol");
    assert.equal(parsed.config.effort, "medium");
    assert.equal(parsed.config.serviceTier, "priority");
    assert.equal(parsed.config.autoUpdate, false);
    assert.equal(parsed.config.guardrailsText, "CUSTOM_RULE_123");
    assert.equal(parsed.usingDefaultGuardrails, false);
    assert.ok(parsed.defaultGuardrails.includes("Delete and reshape before adding"));

    const resetRes = await client.request("tools/call", {
      name: "app_reset_guardrails",
      arguments: {},
    });
    assert.ok(resetRes.structuredContent.config.guardrailsText.includes("Delete and reshape before adding"));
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
      target: "node20",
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
      target: "node20",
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
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  await esbuild.build({
    entryPoints: ["service.ts", "config.ts"].map((file) => path.join(rootDir, "src", file)),
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    outdir: tmpDir,
    outExtension: { ".js": ".mjs" },
  });
  const { CodexBridgeService } = await import(pathToFileURL(path.join(tmpDir, "service.mjs")).href);
  const { ConfigStore, defaultConfig } = await import(pathToFileURL(path.join(tmpDir, "config.mjs")).href);
  const bridge = (cfg = {}) => new CodexBridgeService({ load: () => ({ ...defaultConfig(), ...cfg }) });

  await t.test("stdin errors reject the handshake and disconnect only once", async (t) => {
    const { client, state } = bridge();
    const disconnect = t.mock.method(state, "onDisconnect");
    const connecting = client.ensureConnected(process.execPath);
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
    assert.equal((await svc.control({ ...compact, waitSeconds: 0 })).settled, false);
    assert.equal(state.waiters.size, 0);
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
    const svc = bridge({ quotaGuardEnabled: true });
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
});

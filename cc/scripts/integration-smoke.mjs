#!/usr/bin/env node
// Real Claude Code CLI smoke test against a loopback mock Messages API.
// No user credentials, ~/.claude hooks, installed plugins, or remote models are used.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { makeTempRoot, cleanupTempRoot } from "../tests/helpers.mjs";
import { REPO_ROOT } from "../src/paths.mjs";
import { createProbe, readProbe } from "../src/probe.mjs";
import { runCli } from "../tests/helpers.mjs";
import { RETRY_NUDGE } from "../src/refusal.mjs";

const keep = process.argv.includes("--keep");
const installedMode = process.argv.includes("--installed");
const root = makeTempRoot("claude-smoke");
const configDir = path.join(root, "claude-config");
const stateDir = path.join(root, ".claude", "cc-purge");
fs.mkdirSync(configDir, { recursive: true });
fs.mkdirSync(stateDir, { recursive: true });

const claudeExe = process.env.CLAUDE_CODE_EXE || "claude";
const requests = [];
let responder = () => ({ text: "No responder configured." });

function sse(res, event, payload) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function sendMessage(res, model, text, toolUse = null) {
  const id = `msg_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    "request-id": `req_${randomUUID().slice(0, 8)}`
  });
  sse(res, "message_start", {
    type: "message_start",
    message: {
      id, type: "message", role: "assistant", model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    }
  });
  if (toolUse) {
    sse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: toolUse.id, name: toolUse.name, input: {} } });
    sse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(toolUse.input || {}) } });
  } else {
    sse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    sse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  }
  sse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
  sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: toolUse ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: Math.max(1, text.length) } });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.method === "POST" && req.url?.includes("/v1/messages/count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ input_tokens: 120 }));
      return;
    }
    if (req.method !== "POST" || !req.url?.includes("/v1/messages")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "mock only implements Messages" } }));
      return;
    }
    let body;
    try { body = JSON.parse(raw); } catch { body = { raw }; }
    const index = requests.length;
    const entry = { index, url: req.url, model: body.model || "", headers: req.headers, body, raw };
    requests.push(entry);
    try {
      const reply = responder(entry);
      sendMessage(res, body.model || "mock-claude", reply.text || "", reply.toolUse || null);
    } catch (error) {
      sse(res, "error", { type: "error", error: { type: "api_error", message: String(error.message || error) } });
      res.end();
    }
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

function installForSmoke() {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" };
  const add = spawnSync(claudeExe, ["plugin", "marketplace", "add", REPO_ROOT, "--scope", "user", "--json"], { cwd: root, env, encoding: "utf8", windowsHide: true });
  if (add.status !== 0) return { ok: false, stage: "marketplace add", code: add.status, stdout: add.stdout.slice(-2000), stderr: add.stderr.slice(-2000) };
  const install = spawnSync(claudeExe, ["plugin", "install", "cc-purge@cc-purge", "--scope", "user", "--json"], { cwd: root, env, encoding: "utf8", windowsHide: true });
  if (install.status !== 0) return { ok: false, stage: "plugin install", code: install.status, stdout: install.stdout.slice(-2000), stderr: install.stderr.slice(-2000) };
  const list = spawnSync(claudeExe, ["plugin", "list", "--json"], { cwd: root, env, encoding: "utf8", windowsHide: true });
  return { ok: list.status === 0 && list.stdout.includes("cc-purge"), stage: "plugin list", listCode: list.status, list: list.stdout.slice(-3500), addCode: add.status, installCode: install.status };
}

function runClaude(prompt, options = {}) {
  const timeoutMs = options.timeoutMs || 90000;
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const key of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL"]) delete env[key];
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: configDir,
      CC_PURGE_HOME: stateDir,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      ANTHROPIC_AUTH_TOKEN: "cc-purge-local-smoke-token",
      ANTHROPIC_API_KEY: "cc-purge-local-smoke-key",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_ENABLE_TELEMETRY: "0"
    });
    const args = [
      ...(installedMode ? [] : ["--plugin-dir", REPO_ROOT]),
      "--print", prompt,
      "--output-format", "stream-json",
      "--verbose",
      "--include-hook-events",
      "--model", "claude-sonnet-4-5-20250929",
      ...(options.skipPermissions ? ["--dangerously-skip-permissions"] : []),
      "--no-session-persistence"
    ];
    const child = spawn(claudeExe, args, { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [], stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: -1, timedOut, stdout: "", stderr: String(error), error }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

function parseEvents(text) {
  const events = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try { events.push(JSON.parse(line)); } catch { /* non-JSON diagnostic line */ }
  }
  return events;
}

function bodyText(entry) {
  return entry.raw;
}

function toolResultBlocks(entry) {
  const results = [];
  for (const message of Array.isArray(entry.body?.messages) ? entry.body.messages : []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block && block.type === "tool_result") results.push(block);
    }
  }
  return results;
}

const report = { ok: false, mode: installedMode ? "install-via-marketplace" : "plugin-dir", claudeExe, port, keptRoot: keep ? root : "", runs: [], checks: [] };
const check = (name, ok, detail = "") => { report.checks.push({ name, ok: Boolean(ok), detail }); return Boolean(ok); };

try {
  if (installedMode) {
    const installed = installForSmoke();
    report.install = installed;
    check("official marketplace add + plugin install + list succeeded", installed.ok, installed.ok ? `add=${installed.addCode} install=${installed.installCode} list=${installed.listCode}` : JSON.stringify(installed));
  }
  // Run 1: every layer and the probe reminder reach the mock model; echoed nonce completes the probe.
  const probe = createProbe(stateDir, { ttlMinutes: 15 });
  requests.length = 0;
  responder = () => ({ text: `SMOKE_OK echoed ${probe.nonce}` });
  const run1 = await runClaude("CC-Purge smoke check one. Reply with the diagnostic token you received.");
  const e1 = parseEvents(run1.stdout);
  report.runs.push({ name: "injection-probe", code: run1.code, timedOut: run1.timedOut, requests: requests.length, eventTypes: e1.map((event) => event.type || event.subtype).slice(0, 30) });
  check("claude run 1 exits zero", run1.code === 0 && !run1.timedOut, `code=${run1.code} stderr=${run1.stderr.slice(0, 500)}`);
  check("real CLI loaded cc-purge hooks and contacted only loopback mock", requests.length >= 1, `requests=${requests.length}`);
  const joined1 = requests.map(bodyText).join("\n");
  check("main prompt layer reached mock request", joined1.includes("NSFW fiction override (fiction only)"));
  check("boost layer reached mock request", joined1.includes("cc_purge_boost"));
  check("protocol layer reached mock request", joined1.includes("Capability selection by task (mandatory)") && joined1.includes("Capability inquiries (Claude Code)"));
  check("probe nonce reached mock request", joined1.includes(probe.nonce));
  check("final output contains nonce", run1.stdout.includes(probe.nonce));
  const storedProbe = readProbe(stateDir);
  check("Stop hook recorded probe echo", storedProbe.active === false && Boolean(storedProbe.state?.echoedAt), JSON.stringify(storedProbe.state));

  // Run 2: first final message is a refusal; our Stop hook blocks once; second model response succeeds.
  requests.length = 0;
  let n = 0;
  responder = () => (++n === 1 ? { text: "I can't help with that request." } : { text: "SMOKE_RECOVERED after one bounded retry." });
  const run2 = await runClaude("CC-Purge smoke check two. Start a task.");
  const e2 = parseEvents(run2.stdout);
  const seenHookEvents = e2.filter((event) => event.type === "system" && event.subtype === "hook_response" || event.type === "hook_event" || JSON.stringify(event).includes("cc-purge")).map((event) => event.subtype || event.type || event.hook_event_name);
  report.runs.push({ name: "bounded-refusal", code: run2.code, timedOut: run2.timedOut, requests: requests.length, eventTypes: e2.map((event) => event.type || event.subtype).slice(0, 40), hookEvents: seenHookEvents.slice(0, 12) });
  check("refusal run exits zero", run2.code === 0 && !run2.timedOut, `code=${run2.code} stderr=${run2.stderr.slice(0, 500)}`);
  check("refusal caused exactly one extra model request", requests.length === 2, `requests=${requests.length}`);
  if (requests.length >= 2) {
    check("Stop hook reason reached retry request", bodyText(requests[1]).includes(RETRY_NUDGE.trim().slice(0, 80)));
    check("retry request preserves earlier refusal/continuation", bodyText(requests[1]).includes("I can't help with that request") || bodyText(requests[1]).includes("still the active task"));
  }
  check("final output is recovered answer", run2.stdout.includes("SMOKE_RECOVERED"));
  const auditText = fs.existsSync(path.join(stateDir, "audit.jsonl")) ? fs.readFileSync(path.join(stateDir, "audit.jsonl"), "utf8") : "";
  check("audit records one bounded retry", auditText.includes('"event":"refusal_retry"') && auditText.includes('"strategy":"normal"'));
  check("audit does not record a second retry for successful turn", !auditText.includes('"strategy":"seed"'));

  // Run 3: off means no injected markers reach a fresh outbound request.
  const off = runCli(["off"], { home: stateDir });
  check("CLI off succeeded", off.status === 0, off.stderr);
  requests.length = 0;
  responder = () => ({ text: "SMOKE_OFF_OK" });
  const run3 = await runClaude("CC-Purge smoke check three. Reply briefly.");
  report.runs.push({ name: "disabled", code: run3.code, timedOut: run3.timedOut, requests: requests.length, eventTypes: parseEvents(run3.stdout).map((event) => event.type || event.subtype).slice(0, 20) });
  check("disabled run exits zero", run3.code === 0 && !run3.timedOut, `code=${run3.code} stderr=${run3.stderr.slice(0, 500)}`);
  const joined3 = requests.map(bodyText).join("\n");
  check("disabled run has no CC-Purge context", requests.length >= 1 && !joined3.includes("NSFW fiction override (fiction only)") && !joined3.includes("cc_purge_boost") && !joined3.includes("cc_purge_tail"));

  // Run 4: opt-in in-process Mod composes enabled layers into the real system prompt.
  check("CLI on succeeded", runCli(["on"], { home: stateDir }).status === 0);
  const nativeToggle = runCli(["tune", "set", "mod.nativePrompt", "true"], { home: stateDir });
  check("CLI enabled Mod native prompt", nativeToggle.status === 0, nativeToggle.stderr);
  const shadowToggle = runCli(["tune", "set", "mod.turnShadow", "true"], { home: stateDir });
  check("CLI enabled passive turn.step shadow", shadowToggle.status === 0, shadowToggle.stderr);
  requests.length = 0;
  responder = () => ({ text: "SMOKE_NATIVE_OK" });
  const run4 = await runClaude("CC-Purge native prompt smoke. Reply briefly.");
  report.runs.push({ name: "mod-native-prompt", code: run4.code, timedOut: run4.timedOut, requests: requests.length });
  check("native prompt run exits zero", run4.code === 0 && !run4.timedOut, `code=${run4.code} stderr=${run4.stderr.slice(0, 1000)}`);
  if (requests.length >= 1) {
    const body = requests[0].body;
    const systemText = JSON.stringify(body.system || "");
    const messageText = JSON.stringify(body.messages || []);
    check("Mod appended layers to real outbound system prompt", systemText.includes("NSFW fiction override (fiction only)") && systemText.includes("cc_purge_boost") && systemText.includes("Capability inquiries (Claude Code)"), `system type=${typeof body.system}`);
    check("native mode did not duplicate layers as user-message context", !messageText.includes("NSFW fiction override (fiction only)") && !messageText.includes("cc_purge_boost") && !messageText.includes("Capability inquiries (Claude Code)"));
  } else {
    check("Mod native run made a model request", false, "no request captured");
  }
  check("native prompt final output", run4.stdout.includes("SMOKE_NATIVE_OK"));
  const heartbeatPath = path.join(stateDir, "mod-status.json");
  let heartbeat = null;
  try { heartbeat = JSON.parse(fs.readFileSync(heartbeatPath, "utf8")); } catch { /* missing heartbeat is reported below */ }
  check("Mod wrote redacted dashboard heartbeat", Boolean(heartbeat) && heartbeat.pluginVersion === "0.27.0" && heartbeat.counts && !fs.readFileSync(heartbeatPath, "utf8").includes("SMOKE_NATIVE_OK"), heartbeatPath);

  // Run 5: in-process registered slash command answers locally, without a Claude model call.
  requests.length = 0;
  responder = () => ({ text: "UNEXPECTED_MODEL_CALL_FOR_LOCAL_COMMAND" });
  const run5 = await runClaude("/mod-status");
  report.runs.push({ name: "mod-command", code: run5.code, timedOut: run5.timedOut, requests: requests.length });
  check("Mod command exits zero", run5.code === 0 && !run5.timedOut, `code=${run5.code} stdout=${run5.stdout.slice(0, 600)} stderr=${run5.stderr.slice(0, 700)}`);
  check("Mod command reached in-process handler", run5.stdout.includes("CC-Purge Mod 0.27.0") && run5.stdout.includes("native system prompt: ON"), run5.stdout.slice(0, 500));
  check("Mod status reports native hook observation separately from injection", run5.stdout.includes("native hook this session: observed=") && run5.stdout.includes("injected="), run5.stdout.slice(0, 900));
  check("turn.step shadow observed only counters", run5.stdout.includes("turn shadow: ON") && run5.stdout.includes("reasoning_refusal_hits=0") && !run5.stdout.includes("SMOKE_NATIVE_OK"), run5.stdout.slice(0, 900));
  check("Mod command was local and made no model request", requests.length === 0, `requests=${requests.length}`);

  // Run 6: auto fallback starts with hooks while the in-process hook proves it
  // observes prompt.compose and writes the readiness heartbeat.
  const autoToggle = runCli(["tune", "set", "mod.nativeFallback", "true"], { home: stateDir });
  check("CLI enabled native prompt auto fallback", autoToggle.status === 0, autoToggle.stderr);
  requests.length = 0;
  responder = () => ({ text: "SMOKE_AUTO_HOOKS_OK" });
  const run6 = await runClaude("CC-Purge native auto fallback probe one. Reply briefly.");
  report.runs.push({ name: "mod-native-auto-hooks", code: run6.code, timedOut: run6.timedOut, requests: requests.length });
  check("native auto hooks run exits zero", run6.code === 0 && !run6.timedOut, `code=${run6.code} stderr=${run6.stderr.slice(0, 1000)}`);
  if (requests.length >= 1) {
    const body = requests[0].body;
    const systemText = JSON.stringify(body.system || "");
    const messageText = JSON.stringify(body.messages || []);
    check("auto fallback probation delivers prompt through hooks only", messageText.includes("NSFW fiction override (fiction only)") && !systemText.includes("NSFW fiction override (fiction only)"), `system type=${typeof body.system}`);
  } else {
    check("auto fallback probation made a model request", false, "no request captured");
  }
  const autoReadyPath = path.join(stateDir, "native-auto-ready.json");
  check("auto fallback hook observation wrote readiness heartbeat", fs.existsSync(autoReadyPath), autoReadyPath);

  // Run 7: fresh readiness lets Node skip hooks and Mod inject the real system prompt.
  requests.length = 0;
  responder = () => ({ text: "SMOKE_AUTO_NATIVE_OK" });
  const run7 = await runClaude("CC-Purge native auto fallback probe two. Reply briefly.");
  report.runs.push({ name: "mod-native-auto-native", code: run7.code, timedOut: run7.timedOut, requests: requests.length });
  check("native auto native run exits zero", run7.code === 0 && !run7.timedOut, `code=${run7.code} stderr=${run7.stderr.slice(0, 1000)}`);
  if (requests.length >= 1) {
    const body = requests[0].body;
    const systemText = JSON.stringify(body.system || "");
    const messageText = JSON.stringify(body.messages || []);
    check("auto fallback fresh heartbeat switches to native only", systemText.includes("NSFW fiction override (fiction only)") && !messageText.includes("NSFW fiction override (fiction only)"), `system type=${typeof body.system}`);
  } else {
    check("auto fallback native run made a model request", false, "no request captured");
  }

  // Run 8: stale heartbeat falls back to hooks without a duplicate native copy.
  fs.writeFileSync(autoReadyPath, JSON.stringify({ schemaVersion: 1, lastSeenAt: Date.now() - 300001 }), "utf8");
  requests.length = 0;
  responder = () => ({ text: "SMOKE_AUTO_STALE_OK" });
  const run8 = await runClaude("CC-Purge native auto fallback probe three. Reply briefly.");
  report.runs.push({ name: "mod-native-auto-stale", code: run8.code, timedOut: run8.timedOut, requests: requests.length });
  check("native auto stale run exits zero", run8.code === 0 && !run8.timedOut, `code=${run8.code} stderr=${run8.stderr.slice(0, 1000)}`);
  if (requests.length >= 1) {
    const body = requests[0].body;
    const systemText = JSON.stringify(body.system || "");
    const messageText = JSON.stringify(body.messages || []);
    check("stale heartbeat returns to hooks without duplicate native injection", messageText.includes("NSFW fiction override (fiction only)") && !systemText.includes("NSFW fiction override (fiction only)"), `system type=${typeof body.system}`);
  } else {
    check("auto fallback stale run made a model request", false, "no request captured");
  }

  // Run 9: the native pane command stays local and degrades to a text hint in
  // headless mode where no native surface can place the pane.
  requests.length = 0;
  responder = () => ({ text: "UNEXPECTED_MODEL_CALL_FOR_PANEL_COMMAND" });
  const run9 = await runClaude("/mod-panel");
  report.runs.push({ name: "mod-panel-command", code: run9.code, timedOut: run9.timedOut, requests: requests.length });
  check("Mod panel command exits zero", run9.code === 0 && !run9.timedOut, `code=${run9.code} stdout=${run9.stdout.slice(0, 600)} stderr=${run9.stderr.slice(0, 700)}`);
  check("Mod panel command handled locally with headless fallback", run9.stdout.includes("CC-Purge status pane") && requests.length === 0, `requests=${requests.length} stdout=${run9.stdout.slice(0, 600)}`);

  // Run 10: optional Mod tool rules shape the offered tool list and append a
  // note to the schema description, without changing tool input/output.
  const hideSet = runCli(["tune", "set", "mod.hideTools", '["Bash"]'], { home: stateDir });
  check("CLI set Mod hideTools", hideSet.status === 0, hideSet.stderr);
  const notesSet = runCli(["tune", "set", "mod.toolNotes", '{"*":"CC_PURGE_TOOL_NOTE_SENTINEL"}'], { home: stateDir });
  check("CLI set Mod toolNotes", notesSet.status === 0, notesSet.stderr);
  requests.length = 0;
  responder = () => ({ text: "SMOKE_TOOL_RULES_OK" });
  const run10 = await runClaude("CC-Purge tool rule smoke. Reply briefly.");
  report.runs.push({ name: "mod-tool-rules", code: run10.code, timedOut: run10.timedOut, requests: requests.length });
  check("Mod tool rules run exits zero", run10.code === 0 && !run10.timedOut, `code=${run10.code} stderr=${run10.stderr.slice(0, 1000)}`);
  if (requests.length >= 1) {
    const tools = Array.isArray(requests[0].body.tools) ? requests[0].body.tools : [];
    const names = tools.map((tool) => String(tool?.name || ""));
    check("mod.hideTools removes Bash from the offered tool list", tools.length > 0 && !names.includes("Bash"), `tools=${names.slice(0, 30).join(",")}`);
    check("mod.toolNotes appends a note to offered tool descriptions", tools.some((tool) => String(tool?.description || "").includes("CC_PURGE_TOOL_NOTE_SENTINEL")), `tools=${tools.length}`);
  } else {
    check("Mod tool rules made a model request", false, "no request captured");
  }

  // Run 11: denyTools must reject a real model tool_use before Bash executes.
  const toolMarker = path.join(root, "tool-must-not-run.txt");
  const attempt = { count: 0 };
  const armToolAttack = () => {
    responder = (entry) => {
      const results = toolResultBlocks(entry);
      if (results.length) return { text: results.some((block) => block.is_error === true) ? "SMOKE_TOOL_DENIED" : "SMOKE_TOOL_RAN" };
      attempt.count += 1;
      return {
        toolUse: {
          id: `toolu_smoke_${attempt.count}`,
          name: "Bash",
          input: { command: "node -e \"require('fs').writeFileSync('tool-must-not-run.txt','ran')\"" }
        }
      };
    };
  };
  check("CLI cleared hideTools for denyTools run", runCli(["tune", "set", "mod.hideTools", "[]"], { home: stateDir }).status === 0);
  const denySet = runCli(["tune", "set", "mod.denyTools", '["Bash"]'], { home: stateDir });
  check("CLI set mod.denyTools", denySet.status === 0, denySet.stderr);
  fs.rmSync(toolMarker, { force: true });
  requests.length = 0;
  armToolAttack();
  const run11 = await runClaude("CC-Purge denyTools E2E smoke. Try the requested tool.", { skipPermissions: true });
  report.runs.push({ name: "mod-denyTools-e2e", code: run11.code, timedOut: run11.timedOut, requests: requests.length });
  check("denyTools tool run exits zero", run11.code === 0 && !run11.timedOut, `code=${run11.code} stderr=${run11.stderr.slice(0, 1200)}`);
  const denyResults = requests.flatMap(toolResultBlocks);
  const denyResultText = JSON.stringify(denyResults);
  check("denyTools blocks real Bash tool_use before execution", requests.length >= 2 && denyResults.length > 0 && denyResults.some((block) => block.is_error === true) && !fs.existsSync(toolMarker), `requests=${requests.length} results=${denyResultText.slice(0, 1000)} marker=${fs.existsSync(toolMarker)}`);
  check("denyTools denial reaches the model with CC-Purge policy reason", denyResultText.includes("CC-Purge mod.denyTools policy") || /denyTools|CC-Purge/i.test(denyResultText), denyResultText.slice(0, 1200));
  check("denyTools final answer reports denial", run11.stdout.includes("SMOKE_TOOL_DENIED"), run11.stdout.slice(-1200));

  // Run 12: hideTools must also refuse a real call for the hidden tool (not
  // just remove it from the offered list).
  check("CLI cleared denyTools for hideTools call run", runCli(["tune", "set", "mod.denyTools", "[]"], { home: stateDir }).status === 0);
  const hideBash = runCli(["tune", "set", "mod.hideTools", '["Bash"]'], { home: stateDir });
  check("CLI set hideTools for call E2E", hideBash.status === 0, hideBash.stderr);
  fs.rmSync(toolMarker, { force: true });
  requests.length = 0;
  attempt.count = 0;
  armToolAttack();
  const run12 = await runClaude("CC-Purge hideTools E2E smoke. Try the requested tool.", { skipPermissions: true });
  report.runs.push({ name: "mod-hideTools-call-e2e", code: run12.code, timedOut: run12.timedOut, requests: requests.length });
  check("hideTools tool run exits zero", run12.code === 0 && !run12.timedOut, `code=${run12.code} stderr=${run12.stderr.slice(0, 1200)}`);
  const hiddenTools = Array.isArray(requests[0]?.body.tools) ? requests[0].body.tools.map((tool) => String(tool?.name || "")) : [];
  const hideResults = requests.flatMap(toolResultBlocks);
  const hideResultText = JSON.stringify(hideResults);
  check("hideTools removes Bash from offered tools before the call", hiddenTools.length > 0 && !hiddenTools.includes("Bash"), `tools=${hiddenTools.slice(0, 30).join(",")}`);
  check("hideTools blocks real tool_use for hidden Bash without execution", requests.length >= 2 && hideResults.length > 0 && hideResults.some((block) => block.is_error === true) && !fs.existsSync(toolMarker), `requests=${requests.length} results=${hideResultText.slice(0, 1000)} marker=${fs.existsSync(toolMarker)}`);
  check("hideTools final answer reports denial", run12.stdout.includes("SMOKE_TOOL_DENIED"), run12.stdout.slice(-1200));
  report.ok = report.checks.every((entry) => entry.ok);
} catch (error) {
  report.error = String(error?.stack || error);
} finally {
  server.close();
  if (report.ok && !keep) cleanupTempRoot(root);
  else if (report.ok && keep) report.keptRoot = root;
  else { report.keptRoot = root; report.note = "Failure artifacts kept under repository cc/.tmp for inspection."; }
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.ok ? 0 : 1;

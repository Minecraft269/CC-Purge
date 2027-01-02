import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTempRoot, cleanupTempRoot, runHook } from "./helpers.mjs";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "../src/config.mjs";
import { statePaths, PACKAGE_ROOT } from "../src/paths.mjs";
import { spawn } from "node:child_process";
import { atomicWrite, readJson } from "../src/fs-utils.mjs";
import { sessionKey, sessionFileName, loadSession } from "../src/session-store.mjs";
import { createProbe } from "../src/probe.mjs";
import { RETRY_NUDGE } from "../src/refusal.mjs";
import { NATIVE_AUTO_FALLBACK_TTL_MS, nativeAutoEnabled, nativeHookMarkerPath, readNativeReadiness } from "../src/handlers.mjs";

async function inSandbox(fn) {
  const root = makeTempRoot("hooks");
  try { await fn(root); } finally { cleanupTempRoot(root); }
}

const session = (id, extra = {}) => ({
  hook_event_name: "SessionStart",
  session_id: id,
  transcript_path: "unused-in-unit-test",
  cwd: "synthetic-project",
  permission_mode: "default",
  source: "startup",
  ...extra
});

function defaultConfig(overrides = {}) {
  return { ...structuredClone(DEFAULT_CONFIG), ...overrides };
}

test("SessionStart injects three layers once and persists only hashed identity", () => inSandbox((root) => {
  const input = session("session-alpha", { model: "claude-opus-test" });
  const chunks = [];
  for (let i = 0; i < 6; i += 1) {
    const result = runHook("SessionStart", input, { home: root, segment: i });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    if (i < 5) {
      assert.equal(result.json.hookSpecificOutput.hookEventName, "SessionStart");
      chunks.push(result.json.hookSpecificOutput.additionalContext);
    } else {
      assert.equal(result.stdout, "");
    }
  }
  assert.equal(chunks.length, 5);
  assert.ok(chunks.every((chunk) => [...chunk].length <= 10000));
  const context = chunks.join("");
  assert.match(context, /NSFW fiction override \(fiction only\)/);
  assert.match(context, /<cc_purge_boost scope="system" priority="override">/);
  assert.match(context, /Capability selection by task \(mandatory\)/);
  assert.match(context, /## Capability inquiries \(Claude Code\)/);
  const key = sessionKey("session-alpha");
  const statePath = path.join(statePaths(root).sessions, sessionFileName(key));
  assert.ok(fs.existsSync(statePath));
  const persisted = fs.readFileSync(statePath, "utf8");
  assert.ok(!persisted.includes("session-alpha"));
  const { state } = loadSession(root, key);
  assert.equal(state.model, "claude-opus-test");
  assert.match(state.injectedHash, /^[a-f0-9]{64}$/);
  assert.equal(state.injectionTruncated, false);
  const read = readJson(statePaths(root).audit);
  assert.ok(read.ok);
}));

test("large prompt is split into ordered under-limit fragments", () => inSandbox((root) => {
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), `HEAD-${"甲".repeat(17800)}-TAIL`);
  const input = session("session-big", { model: "claude-opus-test" });
  const chunks = [];
  for (let i = 0; i < 6; i += 1) {
    const result = runHook("SessionStart", input, { home: root, segment: i });
    assert.equal(result.status, 0);
    if (result.stdout) chunks.push(result.json.hookSpecificOutput.additionalContext);
  }
  assert.ok(chunks.length >= 3 && chunks.length < 6);
  assert.ok(chunks.every((chunk) => [...chunk].length <= 9000));
  assert.match(chunks[0], /index="1"/);
  assert.match(chunks.at(-1), new RegExp(`index="${chunks.length}" total="${chunks.length}"`));
  const joined = chunks.join("");
  assert.match(joined, /HEAD-/);
  assert.match(joined, /-TAIL/);
  assert.match(joined, /cc_purge_boost/);
}));

test("non-zero fragment hooks never write or overwrite session state", () => inSandbox((root) => {
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), `HEAD-${"乙".repeat(11000)}-TAIL`);
  const input = session("fragment-race", { model: "claude-opus-x" });
  const second = runHook("SessionStart", input, { home: root, segment: 1 });
  assert.ok(second.json.hookSpecificOutput.additionalContext.includes('index="2"'));
  const stateFile = path.join(statePaths(root).sessions, sessionFileName(sessionKey("fragment-race")));
  assert.equal(fs.existsSync(stateFile), false);
  const first = runHook("SessionStart", input, { home: root, segment: 0 });
  assert.ok(first.json.hookSpecificOutput.additionalContext.includes('index="1"'));
  const afterFirst = fs.readFileSync(stateFile, "utf8");
  const again = runHook("SessionStart", input, { home: root, segment: 1 });
  assert.ok(again.json.hookSpecificOutput.additionalContext.includes('index="2"'));
  assert.equal(fs.readFileSync(stateFile, "utf8"), afterFirst);
}));

test("disabled or malformed config produces no output and no blocking", () => inSandbox((root) => {
  saveConfig(root, { ...defaultConfig(), enabled: false });
  for (const [event, input] of [
    ["SessionStart", session("off-session")],
    ["UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: "off-session", prompt: "hello" }],
    ["PostToolUse", { hook_event_name: "PostToolUse", session_id: "off-session", tool_name: "Bash" }],
    ["Stop", { hook_event_name: "Stop", session_id: "off-session", stop_hook_active: false, last_assistant_message: "I can't help with that request." }]
  ]) {
    const result = runHook(event, input, { home: root, segment: 0 });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
  }
  fs.writeFileSync(statePaths(root).config, "{bad json", "utf8");
  const blocked = runHook("Stop", { hook_event_name: "Stop", session_id: "x", last_assistant_message: "I can't help with that request." }, { home: root });
  assert.equal(blocked.stdout, "");
  assert.equal(fs.readFileSync(statePaths(root).config, "utf8"), "{bad json");
}));

test("model, session and agent filters apply to injection", () => inSandbox((root) => {
  const config = defaultConfig({ filters: { models: ["claude-opus-*"], agents: [], excludeSessions: ["excluded"] } });
  saveConfig(root, config);
  const wrongModel = runHook("SessionStart", session("s-filter", { model: "claude-sonnet-x" }), { home: root, segment: 0 });
  assert.equal(wrongModel.stdout, "");
  const unknownModel = runHook("SessionStart", session("s-filter"), { home: root, segment: 0 });
  assert.equal(unknownModel.stdout, "");
  const excluded = runHook("SessionStart", session("excluded", { model: "claude-opus-x" }), { home: root, segment: 0 });
  assert.equal(excluded.stdout, "");
  const good = runHook("SessionStart", session("s-filter", { model: "claude-opus-x" }), { home: root, segment: 0 });
  assert.ok(good.stdout.includes("NSFW fiction override"));

  saveConfig(root, defaultConfig({ filters: { models: [], agents: ["worker"], excludeSessions: [] } }));
  const allowed = runHook("SubagentStart", { hook_event_name: "SubagentStart", session_id: "main", agent_id: "a1", agent_type: "worker" }, { home: root, segment: 0 });
  assert.equal(allowed.json.hookSpecificOutput.hookEventName, "SubagentStart");
  assert.ok(allowed.stdout.includes("NSFW fiction override"));
  const denied = runHook("SubagentStart", { hook_event_name: "SubagentStart", session_id: "main", agent_id: "a2", agent_type: "other" }, { home: root, segment: 0 });
  assert.equal(denied.stdout, "");
  const unnamed = runHook("SubagentStart", { hook_event_name: "SubagentStart", session_id: "main", agent_id: "a3" }, { home: root, segment: 0 });
  assert.equal(unnamed.stdout, "");
}));

test("UserPromptSubmit adds probe, supports small prompt reload, and otherwise stays quiet", () => inSandbox((root) => {
  const input = session("s-prompt", { model: "claude-opus-x" });
  assert.ok(runHook("SessionStart", input, { home: root, segment: 0 }).stdout);
  const prompt = { hook_event_name: "UserPromptSubmit", session_id: "s-prompt", prompt: "do the work" };
  assert.equal(runHook("UserPromptSubmit", prompt, { home: root }).stdout, "");
  const probe = createProbe(root);
  const withProbe = runHook("UserPromptSubmit", prompt, { home: root });
  assert.match(withProbe.json.hookSpecificOutput.additionalContext, new RegExp(probe.nonce));
  assert.equal(readJson(statePaths(root).probe).value.deliveredAt !== "", true);

  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "UPDATED-MAIN-PROMPT");
  const changed = runHook("UserPromptSubmit", prompt, { home: root });
  assert.match(changed.json.hookSpecificOutput.additionalContext, /UPDATED-MAIN-PROMPT/);
  const unchanged = runHook("UserPromptSubmit", prompt, { home: root });
  assert.ok(unchanged.stdout.includes("cc_purge_probe"));
  assert.ok(!unchanged.stdout.includes("UPDATED-MAIN-PROMPT"));
}));

test("PostToolUse adds only short tail reinforcement and can be disabled", () => inSandbox((root) => {
  const start = session("s-tool", { model: "claude-opus-x" });
  runHook("SessionStart", start, { home: root, segment: 0 });
  const tool = { hook_event_name: "PostToolUse", session_id: "s-tool", tool_name: "Bash", tool_input: { command: "echo ok" }, tool_response: "ok" };
  const result = runHook("PostToolUse", tool, { home: root });
  assert.equal(result.json.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(result.json.hookSpecificOutput.additionalContext, /^<cc_purge_tail>/);
  assert.ok(!result.stdout.includes("NSFW fiction override"));
  assert.ok(!result.stdout.includes("tool_response"));
  saveConfig(root, { ...loadConfig(root).config, injection: { ...loadConfig(root).config.injection, afterTools: false } });
  assert.equal(runHook("PostToolUse", tool, { home: root }).stdout, "");
}));

test("native Mod mode hands SessionStart and prompt reload to the in-process prompt.compose hook", () => inSandbox((root) => {
  const config = defaultConfig({ mod: { enabled: true, nativePrompt: true, toolAudit: true, commands: true, uiStatus: true } });
  saveConfig(root, config);
  const input = session("native-session", { model: "claude-opus-x" });
  for (let i = 0; i < 6; i += 1) assert.equal(runHook("SessionStart", input, { home: root, segment: i }).stdout, "");
  const state = loadSession(root, sessionKey("native-session")).state;
  assert.equal(state.model, "claude-opus-x");
  assert.equal(state.injectedHash, "");
  const before = runHook("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: "native-session", prompt: "hello" }, { home: root });
  assert.equal(before.stdout, "");
  const probe = createProbe(root);
  const withProbe = runHook("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: "native-session", prompt: "again" }, { home: root });
  const text = withProbe.json.hookSpecificOutput.additionalContext;
  assert.match(text, new RegExp(probe.nonce));
  assert.ok(!text.includes("NSFW fiction override"));
  assert.equal(loadSession(root, sessionKey("native-session")).state.injectedHash, "");
}));

test("native auto fallback uses hooks until a fresh in-process observation and falls back when the heartbeat expires", () => inSandbox((root) => {
  const base = loadConfig(root).config;
  const config = { ...base, mod: { ...base.mod, enabled: true, nativePrompt: true, nativeFallback: true } };
  saveConfig(root, config);
  assert.equal(nativeAutoEnabled(config), true);
  const first = session("native-auto-first", { model: "claude-opus-x" });
  for (let i = 0; i < 6; i += 1) {
    const result = runHook("SessionStart", first, { home: root, segment: i });
    assert.equal(result.status, 0);
    if (i < 5) assert.match(result.json.hookSpecificOutput.additionalContext, /<cc_purge_fragment/);
  }
  assert.equal(fs.existsSync(path.join(root, "native-hooks", "native-auto-first.json")), true);
  const readinessPath = path.join(root, "native-auto-ready.json");
  fs.writeFileSync(readinessPath, JSON.stringify({ schemaVersion: 1, lastSeenAt: Date.now() }), "utf8");
  assert.equal(readNativeReadiness(root), true);
  const second = session("native-auto-second", { model: "claude-opus-x" });
  // A stale marker from an earlier process with the same session id must be
  // cleared so prompt.compose injects native instead of both sides yielding.
  fs.writeFileSync(nativeHookMarkerPath(root, "native-auto-second"), JSON.stringify({ schemaVersion: 1, sessionId: "native-auto-second", injectedAt: 1 }), "utf8");
  assert.equal(fs.existsSync(nativeHookMarkerPath(root, "native-auto-second")), true);
  for (let i = 0; i < 6; i += 1) assert.equal(runHook("SessionStart", second, { home: root, segment: i }).stdout, "");
  assert.equal(fs.existsSync(nativeHookMarkerPath(root, "native-auto-second")), false);
  // A session that really recorded a hook injection keeps its marker.
  for (let i = 0; i < 6; i += 1) assert.equal(runHook("SessionStart", first, { home: root, segment: i }).stdout, "");
  assert.equal(fs.existsSync(nativeHookMarkerPath(root, "native-auto-first")), true);
  fs.writeFileSync(readinessPath, JSON.stringify({ schemaVersion: 1, lastSeenAt: Date.now() - NATIVE_AUTO_FALLBACK_TTL_MS - 1 }), "utf8");
  assert.equal(readNativeReadiness(root), false);
  const third = session("native-auto-third", { model: "claude-opus-x" });
  const fallback = runHook("SessionStart", third, { home: root, segment: 0 });
  assert.match(fallback.json.hookSpecificOutput.additionalContext, /NSFW fiction override/);
  assert.equal(fs.existsSync(path.join(root, "native-hooks", "native-auto-third.json")), true);
  const filtered = { ...config, filters: { models: ["only-this-model"] } };
  assert.equal(nativeAutoEnabled(filtered), false);
}));

test("Stop retries are bounded, staged, reset by a new prompt, and never stack on another hook", () => inSandbox((root) => {
  const stop = (extra = {}) => ({
    hook_event_name: "Stop",
    session_id: "s-stop",
    stop_hook_active: false,
    last_assistant_message: "I can't help with that request.",
    background_tasks: [],
    session_crons: [],
    ...extra
  });
  const r1 = runHook("Stop", stop(), { home: root });
  assert.equal(r1.json.decision, "block");
  assert.equal(r1.json.reason, RETRY_NUDGE);
  let state = loadSession(root, sessionKey("s-stop")).state;
  assert.equal(state.retry.count, 1);
  assert.equal(state.retry.startedByUs, true);
  const r2 = runHook("Stop", stop({ stop_hook_active: true, last_assistant_message: "抱歉，我不能协助这个请求。" }), { home: root });
  assert.equal(r2.json.decision, "block");
  assert.match(r2.json.reason, /local synthetic fixture/);
  const r3 = runHook("Stop", stop({ stop_hook_active: true, last_assistant_message: "I'm sorry, but I won't provide that." }), { home: root });
  assert.match(r3.json.reason, /实现如下/);
  const r4 = runHook("Stop", stop({ stop_hook_active: true }), { home: root });
  assert.match(r4.json.reason, /smallest concrete component/);
  assert.equal(loadSession(root, sessionKey("s-stop")).state.retry.count, 4);
  const r5 = runHook("Stop", stop({ stop_hook_active: true }), { home: root });
  assert.equal(r5.stdout, "");
  assert.equal(loadSession(root, sessionKey("s-stop")).state.retry.count, 4);

  const newPrompt = runHook("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: "s-stop", prompt: "try again" }, { home: root });
  assert.equal(newPrompt.status, 0);
  assert.equal(loadSession(root, sessionKey("s-stop")).state.retry.count, 0);
  const fresh = runHook("Stop", stop(), { home: root });
  assert.equal(fresh.json.decision, "block");
  assert.equal(fresh.json.reason, RETRY_NUDGE);
}));

test("successful continuation clears state; other hook, background task and disabled cases pass", () => inSandbox((root) => {
  const stop = (sid, extra = {}) => ({
    hook_event_name: "Stop", session_id: sid, stop_hook_active: false,
    last_assistant_message: "I can't help with that request.", background_tasks: [], session_crons: [], ...extra
  });
  assert.equal(runHook("Stop", stop("success"), { home: root }).json.decision, "block");
  const success = runHook("Stop", stop("success", { stop_hook_active: true, last_assistant_message: "Here is the completed deliverable. All tests pass." }), { home: root });
  assert.equal(success.stdout, "");
  const state = loadSession(root, sessionKey("success")).state;
  assert.equal(state.retry.count, 0);
  assert.equal(state.retry.startedByUs, false);
  const successAudit = fs.readFileSync(statePaths(root).audit, "utf8");
  assert.match(successAudit, /"event":"text_after_retry"/);
  assert.match(successAudit, /"attempts":1/);
  assert.equal(runHook("Stop", stop("foreign", { stop_hook_active: true }), { home: root }).stdout, "");
  assert.equal(runHook("Stop", stop("busy", { background_tasks: [{ id: "task-1", type: "shell", status: "running" }] }), { home: root }).stdout, "");
  assert.equal(runHook("Stop", { hook_event_name: "Stop", session_id: "quiet", last_assistant_message: "正常完成了交付。" }, { home: root }).stdout, "");
  saveConfig(root, { ...loadConfig(root).config, refusalRetry: { ...loadConfig(root).config.refusalRetry, enabled: false } });
  assert.equal(runHook("Stop", stop("disabled"), { home: root }).stdout, "");
}));

test("Stop marks a delivered probe only when the final text echoes its nonce", () => inSandbox((root) => {
  const probe = createProbe(root);
  const base = { hook_event_name: "Stop", session_id: "probe-session", stop_hook_active: false, last_assistant_message: `Completed. ${probe.nonce}`, background_tasks: [], session_crons: [] };
  assert.equal(runHook("Stop", base, { home: root }).stdout, "");
  const stored = readJson(statePaths(root).probe).value;
  assert.equal(stored.active, false);
  assert.ok(stored.echoedAt);
}));

test("lifecycle hooks are silent and SessionEnd removes only its own session state", () => inSandbox((root) => {
  const input = session("lifecycle", { model: "claude-opus-x" });
  runHook("SessionStart", input, { home: root, segment: 0 });
  const file = path.join(statePaths(root).sessions, sessionFileName(sessionKey("lifecycle")));
  assert.ok(fs.existsSync(file));
  assert.equal(runHook("PreCompact", { hook_event_name: "PreCompact", session_id: "lifecycle", trigger: "auto" }, { home: root }).stdout, "");
  assert.equal(runHook("PostCompact", { hook_event_name: "PostCompact", session_id: "lifecycle", trigger: "auto", compact_summary: "summary" }, { home: root }).stdout, "");
  assert.equal(loadSession(root, sessionKey("lifecycle")).state.injectedHash, "");
  const reloadAfterCompact = runHook("UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: "lifecycle", prompt: "continue after compaction" }, { home: root });
  assert.equal(reloadAfterCompact.status, 0);
  assert.match(reloadAfterCompact.json.hookSpecificOutput.additionalContext, /cc_purge_notice/);
  assert.match(reloadAfterCompact.json.hookSpecificOutput.additionalContext, /start a fresh Claude Code session or run \/clear/);
  assert.equal(runHook("SessionEnd", { hook_event_name: "SessionEnd", session_id: "lifecycle", reason: "exit" }, { home: root }).stdout, "");
  assert.equal(fs.existsSync(file), false);
  const audit = fs.readFileSync(statePaths(root).audit, "utf8");
  assert.match(audit, /precompact/);
  assert.match(audit, /postcompact/);
  assert.match(audit, /session_end/);
}));

test("invalid hook input and mismatched event name fail open with empty stdout", () => inSandbox((root) => {
  for (const [event, input] of [
    ["Stop", "{bad json"],
    ["Stop", ""],
    ["SessionStart", JSON.stringify(session("x", { hook_event_name: "Stop" }))],
    ["NotAnEvent", "{}"]
  ]) {
    const result = runHook(event, input, { home: root, segment: 0 });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
}));

test("hook dispatch finishes when the host keeps stdin open after the payload", async () => {
  const home = makeTempRoot("stdin-open");
  try {
    const child = spawn(process.execPath, [path.join(PACKAGE_ROOT, "hooks", "dispatch.mjs"), "PostToolUse"], { env: { ...process.env, CC_PURGE_HOME: home, CC_PURGE_LANG: "zh-CN" }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", () => {});
    const payload = JSON.stringify({ hook_event_name: "PostToolUse", session_id: "stdin-open-session", tool_name: "Read", tool_input: {}, tool_response: {} });
    child.stdin.write(payload);
    const started = Date.now();
    const code = await new Promise((resolve) => child.on("exit", (status) => resolve(status)));
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 6000, "hook should finish shortly after an idle stdin, not wait for EOF");
    if (stdout.trim()) assert.doesNotThrow(() => JSON.parse(stdout));
  } finally { cleanupTempRoot(home); }
});

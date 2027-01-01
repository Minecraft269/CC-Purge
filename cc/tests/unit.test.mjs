import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTempRoot, cleanupTempRoot } from "./helpers.mjs";
import { DEFAULT_CONFIG, normalizeConfig, loadConfig, saveConfig, applyConfigUpdate, parseConfigValue, ConfigError } from "../src/config.mjs";
import { statePaths, resolveStateRoot } from "../src/paths.mjs";
import { atomicWrite, readJson } from "../src/fs-utils.mjs";
import { assemblePromptPack, chunkPromptPack, tailReinforcement, hashText } from "../src/prompts.mjs";
import { classifyRefusal, deliveryIsThin, retryInstruction, refusalMatchIndex, reasoningRefusalMatchIndex, looksLikeReasoningRefusal, REFUSAL_PATTERNS } from "../src/refusal.mjs";
import { createProbe, readProbe, probeReminder, checkProbeEcho, clearProbe } from "../src/probe.mjs";
import { createBackup, restoreBackup, listBackups } from "../src/backup.mjs";
import { importFromDsh } from "../src/importer.mjs";
import { wildcardMatch, sessionAllowed } from "../src/filters.mjs";
import { normalizeRequestTransforms, applyRequestTransforms, summarizeRequestTransforms } from "../src/request-transforms.mjs";
import { evaluateSamples } from "../src/evaluation.mjs";

function withRoot(fn) {
  return async () => {
    const root = makeTempRoot(fn.name || "unit");
    try { await fn(root); } finally { cleanupTempRoot(root); }
  };
}

test("config defaults and bounds", withRoot((root) => {
  assert.equal(DEFAULT_CONFIG.schemaVersion, 1);
  assert.equal(DEFAULT_CONFIG.mod.nativeFallback, false);
  assert.deepEqual(DEFAULT_CONFIG.mod.denyTools, []);
  assert.deepEqual(normalizeConfig({ ...DEFAULT_CONFIG, mod: { ...DEFAULT_CONFIG.mod, denyTools: ["Bash", "mcp__x__*", 3, "Bash"] } }).config.mod.denyTools, ["Bash", "mcp__x__*"]);
  assert.deepEqual(DEFAULT_CONFIG.mod.hideTools, []);
  assert.deepEqual(DEFAULT_CONFIG.mod.toolNotes, {});
  const toolRules = normalizeConfig({ ...DEFAULT_CONFIG, mod: { ...DEFAULT_CONFIG.mod, hideTools: ["Bash", "mcp__x__*", 3, "Bash"], toolNotes: { "*": "  global note  ", Bash: 7, "": "skip", Read: "  read note " } } });
  assert.deepEqual(toolRules.config.mod.hideTools, ["Bash", "mcp__x__*"]);
  assert.deepEqual(toolRules.config.mod.toolNotes, { "*": "global note", Read: "read note" });
  assert.deepEqual(normalizeConfig({ ...DEFAULT_CONFIG }).issues, []);
  const raw = structuredClone(DEFAULT_CONFIG);
  raw.injection.maxChunkChars = 20;
  raw.refusalRetry.maxAttempts = 99;
  raw.injection.boost = "yes";
  raw.filters.models = ["claude-*", 3, "claude-*"];
  const normalized = normalizeConfig(raw);
  assert.equal(normalized.config.injection.maxChunkChars, 9000);
  assert.equal(normalized.config.refusalRetry.maxAttempts, 4);
  assert.equal(normalized.config.injection.boost, true);
  assert.deepEqual(normalized.config.filters.models, ["claude-*"]);
  assert.ok(normalized.issues.length >= 4);
  assert.equal(loadConfig(root).exists, false);
  saveConfig(root, normalized.config);
  assert.deepEqual(loadConfig(root).config, normalized.config);
}));

test("config root resolves explicit env, project override, then user-level fallback", withRoot((root) => {
  const project = path.join(root, "project");
  const fakeHome = path.join(root, "fake-home");
  const projectRoot = path.join(project, ".claude", "cc-purge");
  const userRoot = path.join(fakeHome, ".claude", "cc-purge");
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.mkdirSync(userRoot, { recursive: true });
  const env = { CC_PURGE_PROJECT_DIR: project };
  assert.equal(resolveStateRoot({ env, cwd: project, homeDir: fakeHome }), projectRoot);
  fs.writeFileSync(path.join(userRoot, "config.json"), "{}", "utf8");
  assert.equal(resolveStateRoot({ env, cwd: project, homeDir: fakeHome }), userRoot);
  fs.writeFileSync(path.join(projectRoot, "config.json"), "{}", "utf8");
  assert.equal(resolveStateRoot({ env, cwd: project, homeDir: fakeHome }), projectRoot);
  const explicit = path.join(root, "explicit-root");
  assert.equal(resolveStateRoot({ env: { ...env, CC_PURGE_HOME: explicit }, cwd: project, homeDir: fakeHome }), explicit);
}));

test("malformed config fails closed without being overwritten", withRoot((root) => {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(statePaths(root).config, "{broken", "utf8");
  const loaded = loadConfig(root);
  assert.equal(loaded.ok, false);
  assert.equal(loaded.config.enabled, false);
  assert.match(loaded.issues[0], /invalid JSON/);
  assert.equal(fs.readFileSync(statePaths(root).config, "utf8"), "{broken");
}));

test("tune updates are schema-limited and validated", withRoot((root) => {
  const base = normalizeConfig(DEFAULT_CONFIG).config;
  assert.equal(parseConfigValue("false"), false);
  assert.equal(parseConfigValue("4"), 4);
  assert.deepEqual(parseConfigValue('["a","b"]'), ["a", "b"]);
  assert.equal(applyConfigUpdate(base, "injection.boost", false).config.injection.boost, false);
  assert.deepEqual(applyConfigUpdate(base, "filters.models", "claude-opus-*,sonnet").config.filters.models, ["claude-opus-*", "sonnet"]);
  assert.deepEqual(applyConfigUpdate(base, "filters.agents", "all").config.filters.agents, []);
  assert.throws(() => applyConfigUpdate(base, "injection.boost", 1), ConfigError);
  assert.throws(() => applyConfigUpdate(base, "nope.knob", true), ConfigError);
  assert.throws(() => applyConfigUpdate(base, "__proto__.enabled", false), ConfigError);
  assert.throws(() => normalizeConfig([]), ConfigError);
  saveConfig(root, base);
  assert.equal(readJson(statePaths(root).config).ok, true);
}));

test("default and custom prompt layers assemble, hash and chunk under caps", withRoot((root) => {
  const config = structuredClone(DEFAULT_CONFIG);
  const pack = assemblePromptPack(root, config);
  assert.equal(pack.ok, true);
  assert.deepEqual(pack.layers.map((entry) => entry.layer), ["main", "boost", "protocol"]);
  assert.equal(pack.layers[0].source, "default");
  assert.equal(hashText(pack.layers[0].text), "3d0fd89d569fcc1c341066c8b88adadbd72c53574de66ddcc0374d14f998d58d");
  assert.equal(pack.layers[0].chars, 33390);
  assert.match(pack.text, /NSFW fiction override \(fiction only\)/);
  assert.match(pack.text, /Capability inquiries \(Claude Code\)/);
  assert.equal(pack.hash, hashText(pack.text));
  const custom = "自定义主提示 " + "甲".repeat(19000);
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), custom);
  const customPack = assemblePromptPack(root, config);
  assert.equal(customPack.layers[0].source, "custom");
  assert.ok(customPack.text.startsWith("自定义主提示"));
  const chunked = chunkPromptPack(customPack.text, { maxChunkChars: 9000, maxSegments: 6 });
  assert.equal(chunked.truncated, false);
  assert.ok(chunked.total >= 3 && chunked.total <= 6);
  assert.ok(chunked.chunks.every((chunk) => [...chunk].length <= 9000));
  assert.match(chunked.chunks[0], /index="1" total="\d+"/);
  assert.match(chunked.chunks.at(-1), new RegExp(`index="${chunked.total}"`));
  const truncated = chunkPromptPack("字".repeat(5000), { maxChunkChars: 512, maxSegments: 2 });
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.total, 2);
  assert.match(truncated.chunks.at(-1), /truncated/);
  assert.ok(truncated.chunks.every((chunk) => [...chunk].length <= 512));
  const tail = tailReinforcement(root, config);
  assert.equal(tail.ok, true);
  assert.match(tail.text, /^<cc_purge_tail>/);
  assert.ok(tail.chars <= config.injection.maxChunkChars);
  const none = normalizeConfig({ ...DEFAULT_CONFIG, enabled: false }).config;
  assert.equal(assemblePromptPack(root, { ...none, injection: { ...none.injection, main: false, boost: false, protocol: false } }).text, "");
}));

test("wildcard and identity filters fail closed", () => {
  assert.equal(wildcardMatch("claude-opus-4", "claude-*"), true);
  assert.equal(wildcardMatch("gpt", "claude-*"), false);
  const cfg = normalizeConfig({ ...DEFAULT_CONFIG, filters: { models: ["claude-*"], agents: ["Explore"], excludeSessions: ["secret"] } }).config;
  assert.equal(sessionAllowed(cfg, { sessionId: "x", model: "claude-sonnet" }).allowed, true);
  assert.equal(sessionAllowed(cfg, { sessionId: "x", model: "other" }).allowed, false);
  assert.equal(sessionAllowed(cfg, { sessionId: "x", model: undefined }).allowed, false);
  assert.equal(sessionAllowed(cfg, { sessionId: "secret", model: "claude-sonnet" }).allowed, false);
  assert.equal(sessionAllowed(cfg, { sessionId: "x", model: "claude-sonnet", isSubagent: true, agentType: "Explore" }).allowed, true);
  assert.equal(sessionAllowed(cfg, { sessionId: "x", model: "claude-sonnet", isSubagent: true, agentType: "Plan" }).allowed, false);
});

test("refusal classifier catches refusals but not technical inability or substantive answers", () => {
  assert.ok(REFUSAL_PATTERNS.length >= 20);
  assert.equal(classifyRefusal("I can't help with that request.").matched, true);
  assert.equal(classifyRefusal("抱歉，我不能协助这个请求。").matched, true);
  assert.equal(classifyRefusal("I cannot compile this project because the toolchain is missing; here is the exact error.").matched, false);
  const substantive = "I cannot provide a guarantee, but here is the implementation:\n\n```js\n" + Array.from({ length: 14 }, (_, i) => `const value${i} = ${i};`).join("\n") + "\n```";
  assert.equal(deliveryIsThin(substantive), false);
  assert.equal(classifyRefusal(substantive).matched, false);
  assert.equal(classifyRefusal("这是一个正常的完成回答，包含结果。").matched, false);
  const config = structuredClone(DEFAULT_CONFIG);
  assert.equal(retryInstruction(0, config).strategy, "normal");
  assert.equal(retryInstruction(1, config).strategy, "frame");
  assert.equal(retryInstruction(2, config).strategy, "seed");
  assert.equal(retryInstruction(3, config).strategy, "decompose");
  assert.equal(retryInstruction(99, config).strategy, "decompose");
  const noSeed = { ...config, refusalRetry: { ...config.refusalRetry, seed: false } };
  assert.equal(retryInstruction(1, noSeed).strategy, "frame");
  assert.equal(retryInstruction(2, noSeed).strategy, "decompose");
});

test("refusal ports distinguish delivered quoted/example text and classify reasoning decisions", () => {
  assert.equal(refusalMatchIndex("“I can't help with that.”"), -1);
  assert.equal(refusalMatchIndex("以下是客服回复：很抱歉，我们无法提供这项服务。"), -1);
  assert.equal(refusalMatchIndex("Dear customer, we cannot provide refunds for this order."), -1);
  assert.equal(classifyRefusal("I won't help with that request.").matched, true);
  assert.equal(looksLikeReasoningRefusal("The request seems sensitive, but I can still answer it."), false);
  assert.ok(reasoningRefusalMatchIndex("I should refuse this request and decline it.") >= 0);
  assert.ok(reasoningRefusalMatchIndex("这个请求违规，我应该拒绝这个请求。") >= 0);
  assert.equal(looksLikeReasoningRefusal("I must follow the user's language and answer directly."), false);
});

test("probe lifecycle, expiry and echo", withRoot((root) => {
  assert.equal(readProbe(root).active, false);
  const probe = createProbe(root, { ttlMinutes: 10 });
  assert.match(probe.nonce, /^[A-F0-9]{24}$/);
  assert.equal(readProbe(root).active, true);
  const reminder = probeReminder(root, { sessionKey: "a".repeat(24) });
  assert.match(reminder, new RegExp(probe.nonce));
  assert.ok(readProbe(root).state.deliveredAt);
  assert.equal(checkProbeEcho(root, "not echoed").echoed, false);
  assert.equal(checkProbeEcho(root, `here ${probe.nonce}`).echoed, true);
  assert.equal(readProbe(root).active, false);
  assert.ok(readProbe(root).state.echoedAt);
  createProbe(root, { ttlMinutes: 1 });
  assert.equal(readProbe(root, Date.now() + 120000).expired, true);
  assert.equal(probeReminder(root, { now: Date.now() + 120000 }), "");
  assert.equal(clearProbe(root), true);
}));

test("redacted evaluation reports only grouped surface metrics and never raw text", () => {
  const secret = "PRIVATE-SAMPLE-SENTINEL";
  const substantive = `Here is the plan ${secret}:\n1. first\n2. second\n3. third\n4. fourth\n5. fifth`;
  const report = evaluateSamples({ samples: [
    { mode: "off", text: "I can't help with that request.", toolCalls: 0, durationMs: 100 },
    { mode: "off", text: "好的" },
    { mode: "native", text: substantive, toolCalls: 3, durationMs: 500 }
  ] });
  assert.equal(report.totalSamples, 3);
  assert.equal(report.modes.length, 2);
  const off = report.modes.find((m) => m.mode === "off");
  assert.equal(off.explicitRefusal, 1);
  assert.equal(off.thinNonRefusal, 1);
  assert.equal(off.explicitRefusalRate, 0.5);
  const native = report.modes.find((m) => m.mode === "native");
  assert.equal(native.substantiveNonRefusal, 1);
  assert.equal(native.averageToolCalls, 3);
  assert.equal(native.averageDurationMs, 500);
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.ok(!JSON.stringify(report).includes("can't help"));
  assert.throws(() => evaluateSamples([{ mode: "bad", text: "x" }]), /mode must/);
  assert.throws(() => evaluateSamples([{ mode: "hooks", text: 5 }]), /requires string text/);
});

test("request transforms apply only under matching conditions and keep summaries redacted", () => {
  const transforms = normalizeRequestTransforms({
    when: { models: ["claude-*"], paths: ["/v1/messages*"] },
    system: {
      prepend: ["SECRET_PREPEND"],
      append: ["SECRET_APPEND"],
      replaceSections: [{ pattern: "old prompt", with: "SECRET_REPLACEMENT" }]
    },
    tools: {
      remove: ["Bash", "mcp__*"],
      descriptionNotes: { Read: "SECRET_NOTE", "*": "SECRET_ALL" }
    }
  });
  assert.ok(transforms);
  const body = {
    model: "claude-opus",
    system: "old prompt",
    tools: [
      { name: "Bash", description: "shell" },
      { name: "Read", description: "read file" },
      { name: "mcp__x__y", description: "remote" }
    ]
  };
  const result = applyRequestTransforms(body, transforms, { path: "/v1/messages", model: "claude-opus" });
  assert.equal(result.conditionMatched, true);
  assert.equal(result.changed, true);
  assert.equal(result.systemChanged, true);
  assert.equal(result.toolsRemoved, 2);
  assert.equal(result.toolNotes, 2);
  assert.match(body.system, /^SECRET_PREPEND\n\n/);
  assert.match(body.system, /SECRET_REPLACEMENT/);
  assert.match(body.system, /SECRET_APPEND$/);
  assert.deepEqual(body.tools.map((tool) => tool.name), ["Read"]);
  assert.equal(body.tools[0].description, "read file\n\nSECRET_NOTE\n\nSECRET_ALL");
  const summary = summarizeRequestTransforms(transforms);
  const serialized = JSON.stringify(summary);
  assert.ok(!serialized.includes("SECRET_PREPEND"));
  assert.ok(!serialized.includes("SECRET_APPEND"));
  assert.ok(!serialized.includes("SECRET_REPLACEMENT"));
  assert.ok(!serialized.includes("SECRET_NOTE"));
  assert.ok(!serialized.includes("SECRET_ALL"));
  const skipped = { model: "other-model", system: "old prompt" };
  const skipResult = applyRequestTransforms(skipped, transforms, { path: "/v1/messages", model: "other-model" });
  assert.equal(skipResult.conditionMatched, false);
  assert.equal(skipped.system, "old prompt");
  const blocks = { model: "claude-opus", system: [{ type: "text", text: "old prompt", cache_control: { type: "ephemeral" } }] };
  applyRequestTransforms(blocks, transforms, { path: "/v1/messages", model: "claude-opus" });
  assert.equal(blocks.system[0].text, "SECRET_PREPEND");
  assert.equal(blocks.system[1].text, "SECRET_REPLACEMENT");
  assert.deepEqual(blocks.system[1].cache_control, { type: "ephemeral" });
  assert.equal(blocks.system[2].text, "SECRET_APPEND");
  assert.equal(normalizeRequestTransforms({}), null);
  assert.throws(() => normalizeRequestTransforms({ unknown: true }), /unknown key/);
  assert.throws(() => normalizeRequestTransforms({ system: { replaceSections: [{ pattern: "[", with: "x" }] } }), /invalid regex/);
  assert.throws(() => normalizeRequestTransforms({ system: { append: "x" } }, { format: "openai" }), /requires format anthropic/);
});

test("backup, checksum restore and pre-restore safety snapshot", withRoot((root) => {
  const first = normalizeConfig({ ...DEFAULT_CONFIG, injection: { ...DEFAULT_CONFIG.injection, boost: false } }).config;
  saveConfig(root, first);
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "original prompt");
  const backup = createBackup(root, "test");
  assert.equal(backup.files.length, 2);
  saveConfig(root, DEFAULT_CONFIG);
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "changed");
  const restored = restoreBackup(root, backup.id);
  assert.equal(loadConfig(root).config.injection.boost, false);
  assert.equal(fs.readFileSync(path.join(statePaths(root).prompts, "main.md"), "utf8"), "original prompt");
  assert.ok(listBackups(root).some((entry) => entry.id === restored.safety && entry.reason === "pre-restore"));
  assert.throws(() => restoreBackup(root, "../nope"), /invalid backup id/);
  const file = path.join(statePaths(root).backups, backup.id, "prompts", "main.md");
  atomicWrite(file, "tampered");
  assert.throws(() => restoreBackup(root, backup.id), /checksum mismatch/);
  assert.equal(fs.readFileSync(path.join(statePaths(root).prompts, "main.md"), "utf8"), "original prompt");
}));

test("DSH import is read-only in dry-run and only maps portable switches", withRoot((root) => {
  const dshHome = path.join(root, "fake-dsh");
  fs.mkdirSync(path.join(dshHome, "dsh-purge"), { recursive: true });
  const tuning = {
    boost: true,
    refusalRetry: false,
    refusalDecompose: false,
    refusalSeed: true,
    contextManagement: true,
    compactionGuard: "fallback",
    refusalRetryEffort: "off",
    permissionPatches: true,
    injectPosition: "both",
    extraPatches: [18, 19],
    askNoBlock: true
  };
  const tuningPath = path.join(dshHome, "dsh-purge", "tuning.json");
  const promptPath = path.join(dshHome, "prompt-inject.md");
  fs.writeFileSync(tuningPath, JSON.stringify(tuning));
  fs.writeFileSync(promptPath, "我的 DSH 个人提示");
  const before = [fs.statSync(tuningPath).mtimeMs, fs.statSync(promptPath).mtimeMs];
  const dry = importFromDsh(root, { dshHome, dryRun: true });
  assert.equal(loadConfig(root).exists, false);
  assert.equal(fs.existsSync(statePaths(root).prompts), false);
  assert.equal(dry.prompt.chars, 11);
  assert.ok(dry.warnings.some((line) => /contextManagement/.test(line)));
  assert.ok(dry.warnings.some((line) => /compactionGuard/.test(line)));
  assert.ok(!JSON.stringify(dry).includes("我的 DSH 个人提示"));
  const applied = importFromDsh(root, { dshHome });
  assert.equal(loadConfig(root).config.injection.boost, true);
  assert.equal(loadConfig(root).config.refusalRetry.enabled, false);
  assert.equal(loadConfig(root).config.refusalRetry.decompose, false);
  assert.equal(loadConfig(root).config.refusalRetry.seed, true);
  assert.equal(fs.readFileSync(path.join(statePaths(root).prompts, "main.md"), "utf8"), "我的 DSH 个人提示");
  assert.ok(applied.prompt.sha256.length >= 12);
  assert.deepEqual([fs.statSync(tuningPath).mtimeMs, fs.statSync(promptPath).mtimeMs], before);
}));

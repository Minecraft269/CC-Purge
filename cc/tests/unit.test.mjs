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
import { createBackup, restoreBackup, listBackups, diffBackup } from "../src/backup.mjs";
import { lineDiff } from "../src/diff.mjs";
import { importFromDsh } from "../src/importer.mjs";
import { wildcardMatch, sessionAllowed } from "../src/filters.mjs";
import { normalizeRequestTransforms, applyRequestTransforms, summarizeRequestTransforms } from "../src/request-transforms.mjs";
import { createRequestCapture, normalizeCaptureOptions, redactCaptureHeaders, sanitizeCapturePath } from "../src/request-capture.mjs";
import { evaluateSamples } from "../src/evaluation.mjs";
import { VERSION } from "../src/constants.mjs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { register as registerMod } from "../hooks/mod/register.js";
import { buildPromptBudget } from "../src/dashboard.mjs";
import { listLocales, matchLocale, resolveLocale, translator, dictionary } from "../src/i18n.mjs";

function captureModHandlers() {
  const handlers = new Map();
  registerMod((name, a, b) => {
    const fn = typeof a === "function" ? a : b;
    if (typeof fn !== "function") return;
    if (!handlers.has(name)) handlers.set(name, []);
    handlers.get(name).push(fn);
  });
  return handlers;
}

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

test("an unreadable config fails closed instead of silently using defaults", withRoot((root) => {
  fs.mkdirSync(statePaths(root).config, { recursive: true });
  const loaded = loadConfig(root);
  assert.equal(loaded.ok, false);
  assert.equal(loaded.config.enabled, false);
  assert.ok(loaded.issues.length > 0);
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

test("dashboard prompt budget reports size, fragments and near/over limits", withRoot((root) => {
  const config = structuredClone(DEFAULT_CONFIG);
  const base = buildPromptBudget(root, config);
  assert.equal(base.available, true);
  assert.equal(base.state, "ok");
  assert.equal(base.maxSegments, 6);
  assert.equal(base.limitChars, (9000 - 220) * 6);
  assert.equal(base.maxChunkChars, 9000);
  assert.ok(base.totalChars > 30000 && base.percent < 80);
  assert.deepEqual(base.layers.map((layer) => layer.layer), ["main", "boost", "protocol"]);
  assert.equal(base.layers[0].source, "default");
  const others = base.totalChars - base.layers[0].chars;
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "近".repeat(Math.round(base.limitChars * 0.85) - others));
  const near = buildPromptBudget(root, config);
  assert.equal(near.state, "near");
  assert.equal(near.truncated, false);
  assert.equal(near.layers[0].source, "custom");
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "超".repeat(Math.round(base.limitChars * 1.05) - others));
  const over = buildPromptBudget(root, config);
  assert.equal(over.state, "over");
  assert.equal(over.truncated, true);
  assert.ok(over.percent > 100);
}));

test("i18n catalog discovers languages from disk, matches tags and falls back predictably", withRoot((root) => {
  const dir = path.join(root, "locales");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "zh-CN.json"), JSON.stringify({ _meta: { name: "简体中文", source: true }, "greet.hello": "你好 {n}" }));
  fs.writeFileSync(path.join(dir, "en.json"), JSON.stringify({ _meta: { name: "English", fallback: true }, "greet.hello": "Hello {n}", "only.en": "English only" }));
  fs.writeFileSync(path.join(dir, "fr.json"), JSON.stringify({ _meta: { name: "Français" }, "greet.hello": "Bonjour {n}" }));
  assert.deepEqual(listLocales(dir).map((entry) => entry.code).sort(), ["en", "fr", "zh-CN"]);
  assert.equal(matchLocale("fr-CA", dir), "fr");
  assert.equal(matchLocale("zh_CN", dir), "zh-CN");
  assert.equal(matchLocale("de", dir), null);
  assert.equal(resolveLocale({ env: { LANG: "fr_FR.UTF-8" }, dir, system: "de-DE" }), "fr");
  assert.equal(resolveLocale({ requested: "fr", env: { CC_PURGE_LANG: "en" }, dir, system: "de-DE" }), "fr");
  assert.equal(resolveLocale({ env: { CC_PURGE_LANG: "en" }, config: "zh-CN", dir, system: "de-DE" }), "en");
  assert.equal(resolveLocale({ env: {}, config: "zh-CN", dir, system: "de-DE" }), "zh-CN");
  assert.equal(resolveLocale({ env: { LANG: "de_DE.UTF-8" }, requested: "xx", dir, system: "de-DE" }), "en");
  assert.equal(translator("zh-CN", { dir })("greet.hello", { n: 2 }), "你好 2");
  assert.equal(translator("fr", { dir })("greet.hello", { n: 3 }), "Bonjour 3");
  assert.equal(translator("fr", { dir })("only.en"), "English only");
  assert.equal(translator("fr", { dir })("unknown.key"), "unknown.key");
  assert.equal(translator("en", { dir })("greet.hello"), "Hello {n}");
  const dir2 = path.join(root, "locales-fallback");
  fs.mkdirSync(dir2);
  fs.writeFileSync(path.join(dir2, "zh-CN.json"), JSON.stringify({ _meta: { name: "简体中文", source: true }, "a": "甲" }));
  fs.writeFileSync(path.join(dir2, "en.json"), JSON.stringify({ _meta: { name: "English", fallback: true }, "a": "A" }));
  assert.equal(resolveLocale({ env: { LANG: "de_DE" }, dir: dir2, system: "de-DE" }), "en");
  assert.equal(translator("zh-CN", { dir: dir2 })("a"), "甲");
  const real = listLocales();
  assert.ok(real.some((entry) => entry.code === "zh-CN" && entry.source));
  assert.ok(real.some((entry) => entry.code === "en" && entry.fallback));
}));

test("line diff and backup diff are bounded and report per-file changes", withRoot((root) => {
  const small = lineDiff("a\nb\nc", "a\nx\nc");
  assert.equal(small.added, 1);
  assert.equal(small.removed, 1);
  assert.deepEqual(small.ops.map((entry) => entry.op), ["same", "del", "add", "same"]);
  assert.equal(lineDiff("same", "same").ops.length, 0);
  const base = Array.from({ length: 1200 }, (_, i) => "line" + i);
  const edited = base.slice();
  edited[600] = "lineX";
  const middle = lineDiff(base.join("\n"), edited.join("\n"));
  assert.equal(middle.added, 1);
  assert.equal(middle.removed, 1);
  assert.ok(middle.ops.length <= 14);
  assert.ok(middle.ops.some((entry) => entry.op === "skip"));
  const huge = lineDiff(base.map((line) => "a" + line).join("\n"), base.map((line) => "b" + line).join("\n"), { maxCells: 1000 });
  assert.equal(huge.truncated, true);
  assert.ok(huge.ops.length <= 500);
  const config = structuredClone(DEFAULT_CONFIG);
  saveConfig(root, config);
  const manifest = createBackup(root, "unit");
  saveConfig(root, { ...config, enabled: false, mod: { ...config.mod, toolNotes: { Bash: "note" } } });
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "custom prompt\n");
  const report = diffBackup(root, manifest.id);
  assert.equal(report.ok, true);
  const cfg = report.files.find((file) => file.path === "config.json");
  assert.equal(cfg.status, "changed");
  assert.ok(cfg.added + cfg.removed >= 1);
  assert.ok(cfg.ops.length >= 1);
  assert.equal(report.files.find((file) => file.path === "prompts/main.md").status, "added");
  assert.equal(report.files.some((file) => file.path === "prompts/boost.md"), false);
  assert.ok(report.files.every((file) => !(file.backupBytes === null && file.currentBytes === null)));
}));

test("config locale accepts known languages and falls back to auto", () => {
  assert.equal(DEFAULT_CONFIG.locale, "auto");
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, locale: "en-US" }).config.locale, "en");
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, locale: "zh_CN" }).config.locale, "zh-CN");
  const bad = normalizeConfig({ ...DEFAULT_CONFIG, locale: "klingon" });
  assert.equal(bad.config.locale, "auto");
  assert.ok(bad.issues.some((issue) => issue.includes("locale")));
  assert.equal(normalizeConfig({ ...DEFAULT_CONFIG, locale: 5 }).config.locale, "auto");
});

test("every symbolic t()/T() message key is translated in every locale pack", () => {
  const ccRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!["node_modules", ".tmp", "tests", "prompts", "skills", "assets"].includes(entry.name)) walk(full); }
      else if (/\.(mjs|js)$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(ccRoot, "bin"));
  walk(path.join(ccRoot, "src"));
  walk(path.join(ccRoot, "hooks"));
  const re = /(?<![A-Za-z0-9_$])[tT]\("([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+)"/g;
  const keys = new Set();
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    let match;
    while ((match = re.exec(text))) keys.add(match[1]);
  }
  assert.ok(keys.size >= 150, `expected many message keys, found ${keys.size}`);
  for (const entry of listLocales()) {
    const pack = dictionary(entry.code).pack;
    const missing = [...keys].filter((key) => !Object.prototype.hasOwnProperty.call(pack, key));
    assert.deepEqual(missing, [], `${entry.code}.json is missing ${missing.length} key(s)`);
  }
});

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

test("request capture is opt-in, bounded, redacted, metadata-only by default and expires in memory", () => {
  let clock = Date.UTC(2026, 0, 1, 0, 0, 0);
  const capture = createRequestCapture({ now: () => clock });
  assert.equal(capture.status().enabled, false);
  assert.equal(capture.start({ route: "demo", method: "POST", path: "/v1/messages", headers: {}, model: "" }), null);
  assert.throws(() => normalizeCaptureOptions({ ttlSeconds: 59 }), /ttlSeconds/);
  assert.throws(() => normalizeCaptureOptions({ maxEntries: 0 }), /maxEntries/);
  assert.throws(() => normalizeCaptureOptions({ maxBodyBytes: 2048 }), /maxBodyBytes/);
  assert.equal(normalizeCaptureOptions({}).maxBodyBytes, 8 * 1024 * 1024);
  assert.equal(normalizeCaptureOptions({ maxEntries: 1, maxBodyBytes: 32 * 1024 * 1024 }).maxBodyBytes, 32 * 1024 * 1024);
  assert.throws(() => normalizeCaptureOptions({ maxBodyBytes: 32 * 1024 * 1024 + 1 }), /maxBodyBytes/);
  assert.throws(() => normalizeCaptureOptions({ maxEntries: 50, maxBodyBytes: 32 * 1024 * 1024 }), /memory budget/);
  const started = capture.enable({ ttlSeconds: 60, maxEntries: 2, maxBodyBytes: 4096 });
  assert.equal(started.enabled, true);
  assert.equal(started.remainingMs, 60000);
  const sentinel = "BODY_SENTINEL_7f3a";
  const body = Buffer.from(JSON.stringify({ model: "claude-test", data: sentinel + "x".repeat(5000) }));
  const first = capture.start({
    route: "demo",
    method: "POST",
    path: "/v1/messages?token=SECRET_QUERY&beta=true",
    headers: { authorization: "Bearer SECRET_TOKEN", "x-api-key": "SECRET_KEY", cookie: "sid=SECRET_SID", "content-type": "application/json" },
    model: "claude-test"
  });
  assert.ok(first);
  capture.appendInbound(first, body.subarray(0, 100));
  capture.appendInbound(first, body.subarray(100));
  capture.finish(first, { status: 200 });
  const record = capture.get(first);
  assert.equal(record.status, 200);
  assert.equal(record.path, "/v1/messages?token=REDACTED&beta=true");
  assert.equal(record.headers.authorization, "[REDACTED]");
  assert.equal(record.headers["x-api-key"], "[REDACTED]");
  assert.equal(record.headers.cookie, "[REDACTED]");
  assert.equal(record.headers["content-type"], "application/json");
  assert.equal(record.inbound.bytes, body.length);
  assert.equal(record.inbound.truncated, true);
  assert.ok(record.inbound.body.startsWith('{"model":"claude-test"'));
  assert.equal(record.upstream, null);
  const status = capture.status();
  assert.equal(status.count, 1);
  assert.ok(!JSON.stringify(status).includes(sentinel));
  assert.ok(!("body" in status.entries[0]));
  assert.ok(!("headers" in status.entries[0]));
  assert.deepEqual(redactCaptureHeaders({ Authorization: "Bearer secret", "X-Custom-Safe": "visible" }), { authorization: "[REDACTED]", "x-custom-safe": "visible" });
  assert.equal(sanitizeCapturePath("/v1/messages?api_key=secret&beta=true"), "/v1/messages?api_key=REDACTED&beta=true");
  const second = capture.start({ route: "demo", method: "POST", path: "/v1/messages", headers: {}, captureBody: false, bodyOmittedReason: "content-encoding: gzip" });
  capture.appendInbound(second, Buffer.from("compressed-bytes"));
  capture.finish(second, { status: 200 });
  const skipped = capture.get(second);
  assert.equal(skipped.inbound.body, null);
  assert.equal(skipped.inbound.omittedReason, "content-encoding: gzip");
  assert.equal(skipped.inbound.bytes, 16);
  const third = capture.start({ route: "demo", method: "POST", path: "/v1/messages", headers: {} });
  assert.equal(capture.status().count, 2);
  assert.equal(capture.get(first), null);
  assert.ok(capture.get(second));
  assert.ok(capture.get(third));
  clock += 60001;
  assert.equal(capture.status().enabled, false);
  assert.equal(capture.get(third), null);
  capture.enable({ ttlSeconds: 60 });
  const fourth = capture.start({ route: "demo", method: "GET", path: "/health", headers: {} });
  capture.finish(fourth, { status: 200 });
  assert.ok(capture.get(fourth));
  capture.disable();
  assert.equal(capture.get(fourth), null);
  assert.equal(capture.status().enabled, false);
});

test("request capture records Relay-rewritten upstream bodies separately from inbound bodies", () => {
  let clock = Date.UTC(2026, 0, 1, 0, 0, 0);
  const capture = createRequestCapture({ now: () => clock });
  capture.enable({ ttlSeconds: 60, maxEntries: 2, maxBodyBytes: 4096 });
  const inbound = Buffer.from('{"system":"old prompt"}');
  const upstream = Buffer.from('{"system":"new prompt"}');
  const id = capture.start({ route: "demo", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" } });
  assert.ok(id);
  capture.setBodies(id, { inbound, upstream });
  capture.finish(id, { status: 200 });
  const record = capture.get(id);
  assert.equal(record.inbound.body, inbound.toString("utf8"));
  assert.equal(record.upstream.body, upstream.toString("utf8"));
  assert.equal(record.upstream.changed, true);
  assert.equal(record.upstream.bytes, upstream.length);
  assert.equal(record.model, "");
  const same = capture.start({ route: "demo", method: "POST", path: "/v1/messages", headers: {} });
  capture.setBodies(same, { inbound, upstream: Buffer.from(inbound) });
  capture.finish(same, { status: 200 });
  assert.equal(capture.get(same).upstream.changed, false);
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

test("Mod session start sweeps stale heartbeat temp files and a failed rename removes its own temp", withRoot(async (root) => {
  const handlers = captureModHandlers();
  const onSessionStart = handlers.get("session.start");
  assert.equal(onSessionStart.length, 1);

  const makeDollar = (overrides = {}) => ({
    env: { get: async (name) => (name === "CC_PURGE_HOME" ? root : "") },
    store: { get: async () => undefined, set: async () => {} },
    ui: { status: () => {}, invalidate: () => {} },
    command: { register: async () => {} },
    session: { id: async () => "mod-unit-session" },
    fs: {
      read: async (file) => fs.readFileSync(file, "utf8"),
      write: async (file, data) => fs.writeFileSync(file, data),
      rename: async (from, to) => fs.renameSync(from, to),
      remove: async (file) => fs.rmSync(file, { force: true }),
      exists: async (file) => fs.existsSync(file),
      list: async (dir) => fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? "directory" : "file", size: 0, mtimeMs: 0, isLink: entry.isSymbolicLink() })),
      ...overrides
    }
  });

  const staleStatus = path.join(root, ".mod-status.111.abc.tmp");
  const staleReady = path.join(root, ".native-auto-ready.222.def.tmp");
  const keep = path.join(root, ".mod-status.keep.tmp.md");
  fs.writeFileSync(staleStatus, "stale");
  fs.writeFileSync(staleReady, "stale");
  fs.writeFileSync(keep, "keep");
  await onSessionStart[0](makeDollar(), {}, async () => {});
  assert.equal(fs.existsSync(staleStatus), false);
  assert.equal(fs.existsSync(staleReady), false);
  assert.equal(fs.existsSync(keep), true);
  assert.equal(fs.existsSync(path.join(root, "mod-status.json")), true);
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.includes(".tmp")), [".mod-status.keep.tmp.md"]);

  const renameRoot = path.join(root, "rename-failure");
  fs.mkdirSync(renameRoot);
  const seen = [];
  const failingDollar = {
    ...makeDollar({ rename: async (from) => { seen.push(from); throw new Error("EBUSY"); } }),
    env: { get: async (name) => (name === "CC_PURGE_HOME" ? renameRoot : "") }
  };
  await onSessionStart[0](failingDollar, {}, async () => {});
  assert.equal(seen.length, 1);
  assert.match(path.basename(seen[0]), /^\.mod-status\.\d+\.[a-z0-9]+\.tmp$/);
  assert.equal(fs.existsSync(seen[0]), false);
  assert.equal(fs.existsSync(path.join(renameRoot, "mod-status.json")), true);
  assert.deepEqual(fs.readdirSync(renameRoot).filter((name) => name.includes(".tmp")), []);
}));

test("version is pinned identically across manifests, Mod, smoke and README", () => {
  const ccRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repoRoot = path.dirname(ccRoot);
  const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
  assert.ok(read(".claude-plugin/plugin.json").includes(`"version": "${VERSION}"`));
  assert.ok(read(".claude-plugin/marketplace.json").includes(`"version": "${VERSION}"`));
  assert.ok(read("cc/package.json").includes(`"version": "${VERSION}"`));
  assert.ok(read("cc/hooks/mod/register.js").includes(`const MOD_VERSION = "${VERSION}";`));
  assert.ok(read("cc/scripts/integration-smoke.mjs").includes(`=== "${VERSION}"`));
  assert.ok(read("cc/scripts/integration-smoke.mjs").includes(`CC-Purge Mod ${VERSION}`));
  assert.ok(read("README.md").includes(`当前版本 **${VERSION}**`));
  assert.ok(read("README.zh-CN.md").includes("当前 `" + VERSION + "`"));
  assert.ok(read("README.en.md").includes(`Current version **${VERSION}**`));
  assert.ok(read("README.ru.md").includes(`Текущая версия **${VERSION}**`));
  assert.ok(read("docs/VERIFICATION.zh-CN.md").includes("插件版本：`cc-purge@" + VERSION + "`"));
  assert.ok(read("cc/tests/cli.test.mjs").includes(`version: "${VERSION}"`));
});

test("docs consistency check passes (version lines and strictly descending release notes)", () => {
  const ccRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = execFileSync(process.execPath, [path.join(ccRoot, "scripts", "check-docs.mjs")], { encoding: "utf8" });
  assert.match(out, /文档版本一致/);
});

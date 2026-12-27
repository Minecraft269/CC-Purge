import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { VERSION, PLUGIN_ID, SCHEMA_VERSION, MAX_SEGMENTS, PARITY } from "./constants.mjs";
import { REPO_ROOT, resolveStateRoot, statePaths } from "./paths.mjs";
import { readJson, readText } from "./fs-utils.mjs";
import { loadConfig } from "./config.mjs";
import { assemblePromptPack, chunkPromptPack, promptSummary } from "./prompts.mjs";
import { readProbe } from "./probe.mjs";

function lastAuditLines(root, count = 6) {
  const read = readText(statePaths(root).audit);
  if (!read.ok || !read.exists) return [];
  return read.text.trim().split(/\r?\n/).filter(Boolean).slice(-count).map((line) => {
    try { return JSON.parse(line); } catch { return { event: "unreadable_audit_line" }; }
  });
}

function countSessions(root) {
  try { return fs.readdirSync(statePaths(root).sessions).filter((name) => /^[a-f0-9]{24}\.json$/.test(name)).length; }
  catch { return 0; }
}

export function buildStatus({ root = resolveStateRoot(), env = process.env } = {}) {
  const loaded = loadConfig(root);
  const config = loaded.config;
  const summary = promptSummary(root, config);
  const pack = assemblePromptPack(root, config);
  const chunking = pack.text ? chunkPromptPack(pack.text, { maxChunkChars: config.injection.maxChunkChars, maxSegments: MAX_SEGMENTS }) : { total: 0, truncated: false };
  const probe = readProbe(root);
  return {
    plugin: { id: PLUGIN_ID, version: VERSION, adapter: "claude-code-mod+settings-hooks" },
    schemaVersion: SCHEMA_VERSION,
    stateRoot: root,
    config: { ok: loaded.ok, exists: loaded.exists, issues: loaded.issues, values: config },
    prompts: {
      layers: summary,
      totalChars: pack.chars,
      totalBytes: pack.bytes,
      enabled: pack.layers.map((entry) => entry.layer),
      assembledHash: pack.hash.slice(0, 16),
      fragments: chunking.total,
      truncated: Boolean(pack.issues.length || chunking.truncated),
      issues: pack.issues
    },
    probe: probe.active || probe.expired || probe.invalid
      ? { active: probe.active, expired: probe.expired, invalid: Boolean(probe.invalid), state: probe.state }
      : { active: false, expired: false, invalid: false, state: null },
    sessions: countSessions(root),
    mod: {
      enabled: config.mod?.enabled === true,
      nativePrompt: config.mod?.nativePrompt === true,
      toolAudit: config.mod?.toolAudit === true,
      commands: config.mod?.commands === true,
      uiStatus: config.mod?.uiStatus === true,
      runtime: "in-process hooks module when loaded by Claude Code >=2.1.287"
    },
    recentAudit: lastAuditLines(root),
    parity: { native: PARITY.native, approximate: PARITY.approximate, unsupported: PARITY.unsupported }
  };
}

export function runDoctor({ root = resolveStateRoot(), env = process.env } = {}) {
  const checks = [];
  const warnings = [];
  const errors = [];
  const add = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });

  const major = Number(String(process.versions.node).split(".")[0]);
  add("node", major >= 22, `Node ${process.versions.node} (requires >=22.19)`);
  if (major < 22) errors.push("Node runtime is older than 22");

  const manifest = readJson(path.join(REPO_ROOT, ".claude-plugin", "plugin.json"));
  const manifestOk = manifest.ok && manifest.value?.name === PLUGIN_ID && manifest.value?.version === VERSION;
  add("manifest", manifestOk, manifestOk ? `${PLUGIN_ID}@${VERSION}` : "manifest missing or version mismatch");
  if (!manifestOk) errors.push("plugin manifest invalid");

  const hooks = readJson(path.join(REPO_ROOT, "cc", "hooks", "hooks.json"));
  const events = hooks.ok && hooks.value?.hooks && typeof hooks.value.hooks === "object" ? Object.keys(hooks.value.hooks) : [];
  const hookCount = events.reduce((count, event) => count + (Array.isArray(hooks.value.hooks[event]) ? hooks.value.hooks[event].length : 0), 0);
  const hooksOk = hooks.ok && ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].every((event) => events.includes(event));
  add("hooks", hooksOk, hooksOk ? `${events.length} events / ${hookCount} registrations` : "hook registration missing or invalid");
  if (!hooksOk) errors.push("hooks.json invalid");
  const modules = Array.isArray(hooks.value?.modules) ? hooks.value.modules : [];
  const modFile = path.join(REPO_ROOT, "cc", "hooks", "mod", "register.js");
  const modOk = hooks.ok && modules.includes("./mod/register.js") && fs.existsSync(modFile) && fs.existsSync(path.join(REPO_ROOT, "cc", "src", "builtin-prompts.mjs"));
  add("mod-module", modOk, modOk ? "in-process prompt.compose/tool.call/command" : "Mod module missing or not registered");
  if (!modOk) errors.push("Mod hooks module missing or not registered");

  const loaded = loadConfig(root);
  add("config", loaded.ok, loaded.ok ? (loaded.exists ? "loaded" : "defaults (not saved yet)") : loaded.issues.join("; "));
  if (!loaded.ok) errors.push("config is unreadable or malformed; hooks fail closed");
  warnings.push(...loaded.issues);

  const summary = promptSummary(root, loaded.config);
  for (const entry of summary) {
    add(`prompt:${entry.layer}`, entry.ok, entry.ok ? `${entry.source}, ${entry.chars} chars` : entry.error);
    if (!entry.ok) errors.push(`enabled prompt layer ${entry.layer} unavailable`);
  }
  if (!summary.length && loaded.config.enabled) warnings.push("all injection layers are disabled");

  const pack = assemblePromptPack(root, loaded.config);
  const chunking = pack.text ? chunkPromptPack(pack.text, { maxChunkChars: loaded.config.injection.maxChunkChars, maxSegments: MAX_SEGMENTS }) : { chunks: [], total: 0, truncated: false };
  const oversized = chunking.chunks.some((chunk) => [...chunk].length > 10000);
  add("context-budget", !oversized && !chunking.truncated, `${pack.chars} chars -> ${chunking.total} fragment(s), limit ${loaded.config.injection.maxChunkChars}/fragment`);
  if (oversized) errors.push("an injection fragment exceeds 10,000 characters");
  if (chunking.truncated) warnings.push("prompt pack exceeds the six-fragment budget; shorten it or raise maxChunkChars (<=9500)");

  let writable = false;
  try {
    fs.mkdirSync(root, { recursive: true });
    const probeFile = path.join(root, `.doctor-${process.pid}-${randomBytes(3).toString("hex")}.tmp`);
    fs.writeFileSync(probeFile, "ok", { flag: "wx" });
    fs.rmSync(probeFile, { force: true });
    writable = true;
  } catch { writable = false; }
  add("state-dir", writable, writable ? root : `not writable: ${root}`);
  if (!writable) errors.push("state directory is not writable");

  const ok = errors.length === 0;
  return {
    ok,
    plugin: `${PLUGIN_ID}@${VERSION}`,
    claudeCodeTested: "2.1.358",
    stateRoot: root,
    checks,
    warnings,
    errors,
    parity: { native: PARITY.native, approximate: PARITY.approximate, unsupported: PARITY.unsupported }
  };
}

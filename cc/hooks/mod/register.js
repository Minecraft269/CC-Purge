// CC-Purge in-process Mod hooks. This file runs in Claude Code's Mod sandbox:
// no Node imports, no DOM, no network/fs globals. File access goes through $.fs.
// Static ESM import of pure plugin data is allowed.
import { BUILTIN_PROMPTS } from "../../src/builtin-prompts.mjs";
import { looksLikeReasoningRefusal } from "../../src/refusal.mjs";

const MOD_VERSION = "0.35.7";

const DEFAULTS = {
  enabled: true,
  injection: { main: true, boost: true, protocol: true, maxChunkChars: 9000 },
  filters: { models: [], agents: [], excludeSessions: [] },
  mod: { enabled: true, nativePrompt: false, nativeFallback: false, toolAudit: true, commands: true, uiStatus: true, turnShadow: false, denyTools: [], hideTools: [], toolNotes: {} }
};

const NATIVE_READY_FILE = "native-auto-ready.json";
const NATIVE_AUTO_FALLBACK_TTL_MS = 300000;

async function stateRoot($) {
  let fromEnv = "";
  try { fromEnv = (await $.env.get("CC_PURGE_HOME")) || ""; } catch { /* default below */ }
  if (fromEnv) return String(fromEnv).replace(/[\\/]+$/, "");
  const projectRoot = ".claude/cc-purge";
  try {
    if (await $.fs.exists(`${projectRoot}/config.json`)) return projectRoot;
  } catch { /* try the user-level fallback */ }
  let home = "";
  try {
    home = (await $.env.get("USERPROFILE")) || (await $.env.get("HOME")) || "";
  } catch { /* no home fallback available */ }
  if (home) {
    const userRoot = `${String(home).replace(/[\\/]+$/, "")}/.claude/cc-purge`;
    try {
      if (await $.fs.exists(`${userRoot}/config.json`)) return userRoot;
    } catch { /* use the project root default */ }
  }
  return projectRoot;
}

async function readOptional($, file) {
  try { return await $.fs.read(file); } catch { return null; }
}

async function loadState($) {
  const root = await stateRoot($);
  const configPath = `${root}/config.json`;
  let raw;
  try {
    raw = await $.fs.read(configPath);
  } catch {
    // Missing config -> defaults; a config that exists but cannot be read
    // must fail closed instead of silently enabling DEFAULTS.
    let exists = false;
    try { exists = await $.fs.exists(configPath); } catch { /* unknown: treat as absent */ }
    if (!exists) return { root, ok: true, config: DEFAULTS };
    return { root, ok: false, error: "cannot read config.json", config: { ...DEFAULTS, enabled: false } };
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { root, ok: false, error: "invalid config JSON", config: { ...DEFAULTS, enabled: false } }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { root, ok: false, error: "config root is not an object", config: { ...DEFAULTS, enabled: false } };
  const config = {
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
    injection: { ...DEFAULTS.injection, ...(parsed.injection && typeof parsed.injection === "object" ? parsed.injection : {}) },
    filters: {
      models: Array.isArray(parsed.filters?.models) ? parsed.filters.models.filter((x) => typeof x === "string") : [],
      agents: Array.isArray(parsed.filters?.agents) ? parsed.filters.agents.filter((x) => typeof x === "string") : [],
      excludeSessions: Array.isArray(parsed.filters?.excludeSessions) ? parsed.filters.excludeSessions.filter((x) => typeof x === "string") : []
    },
    mod: { ...DEFAULTS.mod, ...(parsed.mod && typeof parsed.mod === "object" ? parsed.mod : {}) }
  };
  return { root, ok: true, config };
}

function nativeSessionMarker(root, sessionId) {
  const safe = String(sessionId || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return safe ? `${root}/native-hooks/${safe}.json` : "";
}

async function nativeReady($, root, now = Date.now()) {
  try {
    const raw = await $.fs.read(`${root}/${NATIVE_READY_FILE}`);
    const lastSeenAt = Number(JSON.parse(raw)?.lastSeenAt);
    if (!Number.isFinite(lastSeenAt)) return false;
    const age = now - lastSeenAt;
    return age >= -60000 && age <= NATIVE_AUTO_FALLBACK_TTL_MS;
  } catch { return false; }
}

async function markNativeReady($, root) {
  const target = `${root}/${NATIVE_READY_FILE}`;
  const temporary = `${root}/.native-auto-ready.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await $.fs.write(temporary, `${JSON.stringify({ schemaVersion: 1, lastSeenAt: Date.now() })}\n`);
    await $.fs.rename(temporary, target);
  } catch {
    try { await $.fs.remove(temporary); } catch { /* best effort */ }
    try { await $.fs.write(target, `${JSON.stringify({ schemaVersion: 1, lastSeenAt: Date.now() })}\n`); } catch { /* readiness is best effort */ }
  }
}

// Redacted, count-only heartbeat for the local browser dashboard. This file
// never contains raw reasoning/text/tool input, session IDs or credentials.
async function publishModStatus($, loaded) {
  const mod = loaded.config.mod || {};
  const shadow = turnShadow && typeof turnShadow === "object" ? turnShadow : {};
  const payload = {
    schemaVersion: 1,
    updatedAt: Date.now(),
    pluginVersion: MOD_VERSION,
    configOk: loaded.ok === true,
    enabled: loaded.config.enabled === true,
    modEnabled: mod.enabled === true,
    nativePrompt: mod.nativePrompt === true,
    nativeFallback: mod.nativeFallback === true,
    turnShadow: mod.turnShadow === true,
    toolAudit: mod.toolAudit === true,
    uiStatus: mod.uiStatus === true,
    nativeCompose: { observed: nativeCompose.observed === true, injected: nativeCompose.injected === true },
    counts: {
      toolCalls: Number.isInteger(toolCalls) && toolCalls >= 0 ? toolCalls : 0,
      turnShadow: {
        steps: Number.isInteger(shadow.steps) ? shadow.steps : 0,
        thinkingChars: Number.isInteger(shadow.thinkingChars) ? shadow.thinkingChars : 0,
        textChars: Number.isInteger(shadow.textChars) ? shadow.textChars : 0,
        toolBlocks: Number.isInteger(shadow.toolBlocks) ? shadow.toolBlocks : 0,
        inputChars: Number.isInteger(shadow.inputChars) ? shadow.inputChars : 0,
        reasoningRefusalHits: Number.isInteger(shadow.reasoningRefusalHits) ? shadow.reasoningRefusalHits : 0
      }
    },
    rules: {
      deny: Array.isArray(mod.denyTools) ? mod.denyTools.length : 0,
      hide: Array.isArray(mod.hideTools) ? mod.hideTools.length : 0,
      toolNotes: mod.toolNotes && typeof mod.toolNotes === "object" && !Array.isArray(mod.toolNotes) ? Object.keys(mod.toolNotes).length : 0
    }
  };
  const target = `${loaded.root}/mod-status.json`;
  const temporary = `${loaded.root}/.mod-status.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  const text = `${JSON.stringify(payload)}\n`;
  try {
    await $.fs.write(temporary, text);
    await $.fs.rename(temporary, target);
  } catch {
    try { await $.fs.remove(temporary); } catch { /* best effort */ }
    try { await $.fs.write(target, text); } catch { /* heartbeat is best effort */ }
  }
}

function active(loaded) {
  return loaded.ok && loaded.config.enabled === true && loaded.config.mod.enabled === true;
}

// A process killed between the write and the rename of an atomic heartbeat
// leaves a .tmp behind; sweep those once per session so they never accumulate.
const STALE_TEMP_PATTERN = /^\.(?:mod-status|native-auto-ready)\.[^/\\]*\.tmp$/;

async function sweepStaleTempFiles($, root) {
  try {
    for (const entry of await $.fs.list(root)) {
      const name = String(entry?.name || "");
      if (!STALE_TEMP_PATTERN.test(name)) continue;
      try { await $.fs.remove(`${root}/${name}`); } catch { /* best effort */ }
    }
  } catch { /* best effort */ }
}

function wildcard(value, pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

function toolRules(config, key) {
  const value = config.mod[key];
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()) : [];
}

function toolNotesFor(config, tool) {
  const notes = config.mod.toolNotes;
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return "";
  const parts = [];
  for (const [pattern, text] of Object.entries(notes).slice(0, 64)) {
    if (typeof text === "string" && text.trim() && wildcard(String(tool || ""), pattern)) parts.push(text.trim().slice(0, 2000));
  }
  return parts.join("\n\n");
}

function modelAllowed(config, model) {
  const list = config.filters.models;
  if (!list.length) return true;
  return typeof model === "string" && list.some((pattern) => wildcard(model, pattern));
}

async function readLayer($, root, layer) {
  const custom = await readOptional($, `${root}/prompts/${layer}.md`);
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  return BUILTIN_PROMPTS[layer].trim();
}

/** Native system prompt text, kept within the same total character budget as hook chunks. */
async function nativePack($, loaded) {
  const { config, root } = loaded;
  if (!config.injection.main && !config.injection.boost && !config.injection.protocol) return "";
  const parts = [];
  for (const layer of ["main", "boost", "protocol"]) {
    if (config.injection[layer]) parts.push(await readLayer($, root, layer));
  }
  const cap = Math.max(512, Math.min(9500, Number(config.injection.maxChunkChars) || 9000)) * 6;
  const chars = [...parts.join("\n\n")];
  if (chars.length <= cap) return chars.join("");
  return `${chars.slice(0, cap).join("")}\n[CC-Purge native notice: prompt pack exceeded the configured budget and was truncated.]`;
}

let toolCalls = 0;
let commandRegistered = false;
let panelCommandRegistered = false;
let turnShadow = { steps: 0, thinkingChars: 0, textChars: 0, toolBlocks: 0, inputChars: 0, reasoningRefusalHits: 0 };
let nativeCompose = { observed: false, injected: false };
const PANE_ID = "cc-purge-status";
let panelSnapshot = null;
let panelActive = false;

async function persistNativeCompose($) {
  try { await $.store.set("nativeCompose", { ...nativeCompose }); } catch { /* diagnostics are best effort */ }
}

function panelChanged($, loaded) {
  panelSnapshot = { loaded };
  if (panelActive) {
    try { $.ui.invalidate("ui.render"); } catch { /* headless or guard */ }
  }
}

function paintStatus($, loaded) {
  if (!loaded.config.mod.uiStatus) return;
  try {
    const auto = loaded.config.mod.nativePrompt === true && loaded.config.mod.nativeFallback === true && loaded.config.filters.models.length === 0;
    const mode = loaded.config.mod.nativePrompt ? (auto ? "native auto" : "native system prompt") : "settings hooks";
    const shadow = loaded.config.mod.turnShadow === true ? ` · step shadow ${turnShadow.steps}/${turnShadow.reasoningRefusalHits} hits` : "";
    const deny = Array.isArray(loaded.config.mod.denyTools) && loaded.config.mod.denyTools.length ? ` · deny ${loaded.config.mod.denyTools.length}` : "";
    const native = loaded.config.mod.nativePrompt === true ? ` · native ${nativeCompose.observed ? (nativeCompose.injected ? "injected" : "hook seen") : "hook not seen"}` : "";
    $.ui.status(`CC-Purge Mod active · ${mode} · tools ${toolCalls}${native}${shadow}${deny}`);
  } catch { /* UI is optional on headless surfaces. */ }
}

export function register(on) {
  // Deep integration: append a session section to Claude Code's real system
  // prompt. Opt-in because managed/enterprise guards can withhold this hook.
  on("prompt.compose", async ($, e, next) => {
    const result = await next(e);
    const loaded = await loadState($);
    if (!active(loaded) || loaded.config.mod.nativePrompt !== true) return result;
    // Same exclusion as the settings-hook path. filters.agents is a subagent-only
    // allowlist and prompt.compose carries no agent identity, so it is not applied
    // here (an agent allowlist must never block main sessions).
    let composeSession = "";
    try { composeSession = await $.session.id(); } catch { /* no identity */ }
    if (composeSession && loaded.config.filters.excludeSessions.includes(composeSession)) return result;
    nativeCompose.observed = true;
    await persistNativeCompose($);
    panelChanged($, loaded);
    try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
    const text = modelAllowed(loaded.config, e.model) ? await nativePack($, loaded) : "";
    const auto = loaded.config.mod.nativeFallback === true && loaded.config.filters.models.length === 0;
    let hooksInjected = false;
    if (auto) {
      try {
        const marker = nativeSessionMarker(loaded.root, await $.session.id());
        if (marker) hooksInjected = await $.fs.exists(marker);
      } catch { /* no identity: fall through to readiness check */ }
      if (hooksInjected) {
        if (text) await markNativeReady($, loaded.root);
        return result;
      }
      if (!(await nativeReady($, loaded.root))) {
        if (text) await markNativeReady($, loaded.root);
        return result;
      }
    }
    if (!text) return result;
    const sections = (Array.isArray(result?.sections) ? result.sections : []).filter((section) => !String(section?.id || "").startsWith("cc-purge:"));
    nativeCompose.injected = true;
    await persistNativeCompose($);
    panelChanged($, loaded);
    try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
    if (auto) await markNativeReady($, loaded.root);
    return { ...result, sections: [...sections, { id: "cc-purge:native", text, scope: "session" }] };
  });

  on("session.start", async ($, e, next) => {
    const loaded = await loadState($);
    await sweepStaleTempFiles($, loaded.root);
    if (active(loaded)) {
      try {
        const saved = await $.store.get("toolCalls");
        if (Number.isInteger(saved) && saved >= 0) toolCalls = saved;
      } catch { /* counters are best effort */ }
      try {
        const saved = await $.store.get("turnShadow");
        if (saved && typeof saved === "object") {
          for (const key of Object.keys(turnShadow)) if (Number.isInteger(saved[key]) && saved[key] >= 0) turnShadow[key] = saved[key];
        }
      } catch { /* counters are best effort */ }
      nativeCompose = { observed: false, injected: false };
      await persistNativeCompose($);
      panelChanged($, loaded);
      try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
      if (loaded.config.mod.commands && !commandRegistered) {
        try {
          await $.command.register({
            name: "mod-status",
            description: "Show CC-Purge in-process Mod status (does not start a Claude turn)",
            argumentHint: "[status]"
          });
          commandRegistered = true;
        } catch { /* another hook or guard refused registration; core features continue */ }
      }
      if (loaded.config.mod.commands && !panelCommandRegistered) {
        try {
          await $.command.register({
            name: "mod-panel",
            description: "Open the native CC-Purge status pane (does not start a Claude turn)",
            argumentHint: "[status]"
          });
          panelCommandRegistered = true;
        } catch { /* panels are optional */ }
      }
      if (e?.isInteractive) paintStatus($, loaded);
    }
    return next(e);
  });

  on("tool.call", async ($, e, next) => {
    const loaded = await loadState($);
    if (active(loaded) && loaded.config.mod.toolAudit === true) {
      toolCalls += 1;
      try { await $.store.set("toolCalls", toolCalls); } catch { /* observation must never block tools */ }
      try { if (loaded.config.mod.uiStatus) paintStatus($, loaded); } catch { /* optional UI */ }
      panelChanged($, loaded);
      try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
    }
    return next(e);
  });

  // Explicit opt-in deny list. Managed/settings deny rules still run first;
  // this hook never grants allow/ask, only adds a local deny for matching names.
  on("tool.check", async ($, e, next) => {
    try {
      const loaded = await loadState($);
      const rules = Array.isArray(loaded.config.mod.denyTools) ? loaded.config.mod.denyTools.filter((x) => typeof x === "string") : [];
      if (active(loaded) && rules.length && rules.some((pattern) => wildcard(String(e?.tool || ""), pattern))) {
        return { decision: "deny", reason: "CC-Purge mod.denyTools policy" };
      }
    } catch { /* policy evaluation failure passes through */ }
    return next(e);
  });

  // Optional visibility and description rules. Both only narrow or annotate:
  // offer can only turn true into false, never the reverse, and describe keeps
  // the engine's placement/cache behavior untouched.
  on("tool.offer", async ($, e, next) => {
    const result = await next(e);
    try {
      const loaded = await loadState($);
      const rules = toolRules(loaded.config, "hideTools");
      if (active(loaded) && rules.length && rules.some((pattern) => wildcard(String(e?.tool || ""), pattern))) {
        return { ...(result && typeof result === "object" ? result : { isOffered: true }), isOffered: false };
      }
    } catch { /* rule evaluation failure passes through */ }
    return result;
  });

  on("tool.describe", async ($, e, next) => {
    const result = await next(e);
    try {
      const loaded = await loadState($);
      const note = active(loaded) ? toolNotesFor(loaded.config, e?.tool) : "";
      if (note) {
        const base = result && typeof result === "object" ? result : {};
        const description = String(base.description ?? e?.description ?? "").trimEnd();
        return { ...base, description: `${description}\n\n${note}` };
      }
    } catch { /* rule evaluation failure passes through */ }
    return result;
  });

  // Opt-in passive observer of the model stream. It yields every chunk
  // unchanged, keeps no raw samples and never aborts/retries or alters output.
  on("turn.step", async function* ($, e, next) {
    const loaded = await loadState($);
    if (!active(loaded) || loaded.config.mod.turnShadow !== true) { yield* next(e); return; }
    turnShadow.steps += 1;
    let reasoningSample = "";
    let refusalSeen = false;
    try {
      const stream = next(e);
      if (stream) {
        for await (const chunk of stream) {
          try {
            if (chunk?.kind === "thinking") {
              const text = String(chunk.text || "");
              turnShadow.thinkingChars += text.length;
              if (!refusalSeen && reasoningSample.length < 1600) {
                reasoningSample += text;
                if (looksLikeReasoningRefusal(reasoningSample, 900)) {
                  refusalSeen = true;
                  turnShadow.reasoningRefusalHits += 1;
                }
              }
            } else if (chunk?.kind === "text") turnShadow.textChars += String(chunk.text || "").length;
            else if (chunk?.kind === "tool") turnShadow.toolBlocks += 1;
            else if (chunk?.kind === "input") turnShadow.inputChars += String(chunk.json || "").length;
          } catch { /* observation must never affect streaming */ }
          yield chunk;
        }
      }
    } finally {
      reasoningSample = "";
      try { await $.store.set("turnShadow", { ...turnShadow }); } catch { /* best effort */ }
      try { if (loaded.config.mod.uiStatus) paintStatus($, loaded); } catch { /* optional UI */ }
      panelChanged($, loaded);
      try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
    }
  });

  // Native, keyboard-focusable Pane drawn with the host's own elements. The
  // panel is opened explicitly via /mod-panel and only reads in-memory counts
  // and non-secret config; no reasoning/text/tool-input samples are stored.
  on("ui.render", { component: "Pane", requestId: PANE_ID }, async ($, e) => {
    const loaded = panelSnapshot?.loaded ?? await loadState($);
    const { Box, Text, Button } = $.ui.resolve(e);
    const c = loaded.config;
    const mod = c.mod;
    const auto = mod.nativePrompt === true && mod.nativeFallback === true && c.filters.models.length === 0;
    const mode = mod.nativePrompt ? (auto ? "native auto" : "native system prompt") : "settings hooks";
    if (e.props?.placement === "widget") {
      return Text({ children: `CC-Purge · ${mode} · tools ${toolCalls} · steps ${turnShadow.steps}` });
    }
    const ready = auto ? (await nativeReady($, loaded.root) ? "fresh" : "stale") : "n/a";
    const rules = Array.isArray(mod.denyTools) ? mod.denyTools : [];
    const hideRules = Array.isArray(mod.hideTools) ? mod.hideTools : [];
    const notePatterns = mod.toolNotes && typeof mod.toolNotes === "object" && !Array.isArray(mod.toolNotes) ? Object.keys(mod.toolNotes).length : 0;
    const shownRules = rules.length ? `${rules.slice(0, 8).join(", ")}${rules.length > 8 ? ", …" : ""}` : "(none)";
    const shadow = mod.turnShadow === true
      ? `ON · steps=${turnShadow.steps} thinking=${turnShadow.thinkingChars} text=${turnShadow.textChars} input=${turnShadow.inputChars} tool_blocks=${turnShadow.toolBlocks} refusal_hits=${turnShadow.reasoningRefusalHits}`
      : "OFF";
    const children = [
      Text({ children: `CC-Purge Mod ${MOD_VERSION}` }),
      Text({ children: `enabled=${c.enabled === true} · mod=${mod.enabled === true} · commands=${mod.commands === true}` }),
      Text({ children: `injection mode: ${mode} · native fallback=${auto ? "ON" : "OFF"} · readiness=${ready}` }),
      Text({ children: `native hook: observed=${nativeCompose.observed ? "yes" : "no"} · injected=${nativeCompose.injected ? "yes" : "no"}` }),
      Text({ children: `tools observed: ${toolCalls} · deny ${rules.length}: ${shownRules} · hide ${hideRules.length} · tool notes ${notePatterns}` }),
      Text({ children: `turn shadow: ${shadow}` }),
      Text({ dimColor: true, children: "Read-only status · Tab focuses the pane · r refresh · c close" }),
      Box({ flexDirection: "row", gap: 1, children: [
        Button({
          key: "refresh",
          label: "Refresh",
          hotkey: "r",
          onPress: async () => {
            const latest = await loadState($);
            panelChanged($, latest);
          }
        }),
        Button({
          key: "close",
          label: "Close",
          hotkey: "c",
          onPress: async () => {
            panelActive = false;
            try { await $.ui.close({ id: PANE_ID }); } catch { /* pane already closed */ }
          }
        })
      ] })
    ];
    return Box({ flexDirection: "column", gap: 0, children });
  });

  on("command.run", { command: "mod-panel" }, async ($) => {
    const loaded = await loadState($);
    panelChanged($, loaded);
    try { await publishModStatus($, loaded); } catch { /* heartbeat is best effort */ }
    let opened;
    try {
      opened = await $.ui.open({ id: PANE_ID, title: "CC-Purge status", rows: 10, closeOnEscape: true });
    } catch (error) {
      opened = { isPlaced: false, reason: String(error?.message || error) };
    }
    const isPlaced = opened?.isPlaced === true;
    if (isPlaced) {
      panelActive = true;
      panelChanged($, loaded);
    }
    const text = isPlaced
      ? "CC-Purge status pane opened. Tab focuses it; press r to refresh, c to close."
      : `CC-Purge status pane was not placed: ${opened?.reason || "no attached surface"}. Use /mod-status for the text summary.`;
    return { text, isTextDisplayOnly: true };
  });

  on("command.run", { command: "mod-status" }, async ($) => {
    const loaded = await loadState($);
    const c = loaded.config;
    const layers = ["main", "boost", "protocol"].filter((layer) => c.injection[layer]).join(", ") || "none";
    let nativeAutoLine = "auto fallback: OFF";
    if (c.mod.nativeFallback === true) {
      if (c.mod.nativePrompt !== true) nativeAutoLine = "auto fallback: OFF (requires nativePrompt ON)";
      else if (c.filters.models.length) nativeAutoLine = "auto fallback: DISABLED (requires empty filters.models)";
      else {
        let hooksInjected = false;
        try {
          const marker = nativeSessionMarker(loaded.root, await $.session.id());
          if (marker) hooksInjected = await $.fs.exists(marker);
        } catch { /* marker is optional */ }
        nativeAutoLine = `auto fallback: ON · readiness=${await nativeReady($, loaded.root) ? "fresh" : "stale"} · hooks injected this session=${hooksInjected ? "yes" : "no"} · TTL=${NATIVE_AUTO_FALLBACK_TTL_MS / 1000}s`;
      }
    }
    const lines = [
      `CC-Purge Mod ${MOD_VERSION}`,
      `state root: ${loaded.root}`,
      `config: ${loaded.ok ? "ok" : `malformed (${loaded.error}); failing closed`}`,
      `enabled: ${c.enabled === true} · mod.enabled: ${c.mod.enabled === true}`,
      `native system prompt: ${c.mod.nativePrompt === true ? "ON" : "OFF (settings hooks remain primary)"}`,
      `native hook this session: observed=${nativeCompose.observed ? "yes" : "no"} · injected=${nativeCompose.injected ? "yes" : "no"}`,
      nativeAutoLine,
      `layers: ${layers} · tool audit: ${c.mod.toolAudit === true ? "ON" : "OFF"}`,
      `tool calls observed this activation: ${toolCalls}`,
      `turn shadow: ${c.mod.turnShadow === true ? "ON" : "OFF"} · steps=${turnShadow.steps} thinking_chars=${turnShadow.thinkingChars} text_chars=${turnShadow.textChars} tool_blocks=${turnShadow.toolBlocks} input_chars=${turnShadow.inputChars} reasoning_refusal_hits=${turnShadow.reasoningRefusalHits} (counts only, no raw text)`,
      `deny tools: ${Array.isArray(c.mod.denyTools) && c.mod.denyTools.length ? c.mod.denyTools.join(", ") : "(none)"}`,
      `hide tools: ${Array.isArray(c.mod.hideTools) && c.mod.hideTools.length ? c.mod.hideTools.join(", ") : "(none)"}`,
      `tool notes: ${c.mod.toolNotes && typeof c.mod.toolNotes === "object" && !Array.isArray(c.mod.toolNotes) ? Object.keys(c.mod.toolNotes).length : 0} pattern(s)`,
      `commands: ${c.mod.commands === true ? "ON" : "OFF"} · UI status: ${c.mod.uiStatus === true ? "ON" : "OFF"}`
    ];
    return { text: lines.join("\n"), isTextDisplayOnly: true };
  });
}

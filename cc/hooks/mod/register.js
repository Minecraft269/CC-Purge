// CC-Purge in-process Mod hooks. This file runs in Claude Code's Mod sandbox:
// no Node imports, no DOM, no network/fs globals. File access goes through $.fs.
// Static ESM import of pure plugin data is allowed.
import { BUILTIN_PROMPTS } from "../../src/builtin-prompts.mjs";

const DEFAULTS = {
  enabled: true,
  injection: { main: true, boost: true, protocol: true, maxChunkChars: 9000 },
  filters: { models: [] },
  mod: { enabled: true, nativePrompt: false, toolAudit: true, commands: true, uiStatus: true }
};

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
  const raw = await readOptional($, `${root}/config.json`);
  if (raw === null) return { root, ok: true, config: DEFAULTS };
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { root, ok: false, error: "invalid config JSON", config: { ...DEFAULTS, enabled: false } }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { root, ok: false, error: "config root is not an object", config: { ...DEFAULTS, enabled: false } };
  const config = {
    enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
    injection: { ...DEFAULTS.injection, ...(parsed.injection && typeof parsed.injection === "object" ? parsed.injection : {}) },
    filters: { models: Array.isArray(parsed.filters?.models) ? parsed.filters.models.filter((x) => typeof x === "string") : [] },
    mod: { ...DEFAULTS.mod, ...(parsed.mod && typeof parsed.mod === "object" ? parsed.mod : {}) }
  };
  return { root, ok: true, config };
}

function active(loaded) {
  return loaded.ok && loaded.config.enabled === true && loaded.config.mod.enabled === true;
}

function wildcard(value, pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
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

function paintStatus($, loaded) {
  if (!loaded.config.mod.uiStatus) return;
  try {
    const mode = loaded.config.mod.nativePrompt ? "native system prompt" : "settings hooks";
    $.ui.status(`CC-Purge Mod active · ${mode} · tools observed: ${toolCalls}`);
  } catch { /* UI is optional on headless surfaces. */ }
}

export function register(on) {
  // Deep integration: append a session section to Claude Code's real system
  // prompt. Opt-in because managed/enterprise guards can withhold this hook.
  on("prompt.compose", async ($, e, next) => {
    const result = await next(e);
    const loaded = await loadState($);
    if (!active(loaded) || loaded.config.mod.nativePrompt !== true || !modelAllowed(loaded.config, e.model)) return result;
    const text = await nativePack($, loaded);
    if (!text) return result;
    const sections = (Array.isArray(result?.sections) ? result.sections : []).filter((section) => !String(section?.id || "").startsWith("cc-purge:"));
    return { ...result, sections: [...sections, { id: "cc-purge:native", text, scope: "session" }] };
  });

  on("session.start", async ($, e, next) => {
    const loaded = await loadState($);
    if (active(loaded)) {
      try {
        const saved = await $.store.get("toolCalls");
        if (Number.isInteger(saved) && saved >= 0) toolCalls = saved;
      } catch { /* counters are best effort */ }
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
    }
    return next(e);
  });

  on("command.run", { command: "mod-status" }, async ($) => {
    const loaded = await loadState($);
    const c = loaded.config;
    const layers = ["main", "boost", "protocol"].filter((layer) => c.injection[layer]).join(", ") || "none";
    const lines = [
      `CC-Purge Mod 0.11.0`,
      `state root: ${loaded.root}`,
      `config: ${loaded.ok ? "ok" : `malformed (${loaded.error}); failing closed`}`,
      `enabled: ${c.enabled === true} · mod.enabled: ${c.mod.enabled === true}`,
      `native system prompt: ${c.mod.nativePrompt === true ? "ON" : "OFF (settings hooks remain primary)"}`,
      `layers: ${layers} · tool audit: ${c.mod.toolAudit === true ? "ON" : "OFF"}`,
      `tool calls observed this activation: ${toolCalls}`,
      `commands: ${c.mod.commands === true ? "ON" : "OFF"} · UI status: ${c.mod.uiStatus === true ? "ON" : "OFF"}`
    ];
    return { text: lines.join("\n"), isTextDisplayOnly: true };
  });
}

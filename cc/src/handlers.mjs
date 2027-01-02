import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_SEGMENTS } from "./constants.mjs";
import { resolveStateRoot } from "./paths.mjs";
import { appendAudit, isoNow } from "./fs-utils.mjs";
import { loadConfig } from "./config.mjs";
import { assemblePromptPack, chunkPromptPack, hashText, tailReinforcement } from "./prompts.mjs";
import { sessionAllowed } from "./filters.mjs";
import { loadSession, saveSession, sessionKey, removeSession } from "./session-store.mjs";
import { probeReminder, checkProbeEcho } from "./probe.mjs";
import { classifyRefusal, retryInstruction } from "./refusal.mjs";

export const NATIVE_AUTO_FALLBACK_TTL_MS = 300000;
const NATIVE_READY_FILE = "native-auto-ready.json";
const NATIVE_HOOKS_DIR = "native-hooks";

// Automatic native injection is intentionally disabled when model filters are
// set: a readiness probe for one allowed model must never authorize skipping
// hooks for a different, filtered-out model.
export function nativeAutoEnabled(config) {
  return config?.mod?.enabled === true && config.mod.nativePrompt === true && config.mod.nativeFallback === true
    && (!Array.isArray(config.filters?.models) || config.filters.models.length === 0);
}

export function readNativeReadiness(root, now = Date.now()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, NATIVE_READY_FILE), "utf8"));
    const lastSeenAt = Number(parsed?.lastSeenAt);
    if (!Number.isFinite(lastSeenAt)) return false;
    const age = now - lastSeenAt;
    return age >= -60000 && age <= NATIVE_AUTO_FALLBACK_TTL_MS;
  } catch { return false; }
}

export function nativeHookMarkerPath(root, sessionId) {
  const safe = String(sessionId || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return safe ? path.join(root, NATIVE_HOOKS_DIR, `${safe}.json`) : "";
}

export function markNativeHooksInjected(root, sessionId, now = Date.now()) {
  const file = nativeHookMarkerPath(root, sessionId);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, sessionId: String(sessionId), injectedAt: now })}\n`, "utf8");
    return true;
  } catch { return false; }
}

export function nativeModeActive(root, config, now = Date.now()) {
  if (!(config?.mod?.enabled === true && config.mod.nativePrompt === true)) return false;
  if (!nativeAutoEnabled(config)) return true;
  return readNativeReadiness(root, now);
}

function contextFromInput(event, { isSubagent = false } = {}) {
  const root = resolveStateRoot();
  const rawSession = typeof event?.session_id === "string" ? event.session_id : "";
  const rawAgent = isSubagent && typeof event?.agent_id === "string" ? event.agent_id : "";
  const key = sessionKey(isSubagent && rawAgent ? `${rawSession}:${rawAgent}` : rawSession);
  return { root, rawSession, rawAgent, key, isSubagent };
}

function refreshIdentity(state, event, isSubagent) {
  if (typeof event?.model === "string" && event.model.trim()) state.model = event.model.trim();
  if (isSubagent) {
    state.isSubagent = true;
    if (typeof event?.agent_type === "string" && event.agent_type.trim()) state.agentType = event.agent_type.trim();
    else if (typeof event?.subagent_type === "string" && event.subagent_type.trim()) state.agentType = event.subagent_type.trim();
  }
}

function hookContext(eventName, text) {
  return { hookSpecificOutput: { hookEventName: eventName, additionalContext: text } };
}

/**
 * SessionStart and SubagentStart call this once per registered segment. Each
 * invocation is stateless with respect to other segments, so host invocation
 * order cannot change the prompt text.
 */
export function handleStartInjection(eventName, event, segmentIndex = 0) {
  const ctx = contextFromInput(event, { isSubagent: eventName === "SubagentStart" });
  const loaded = loadConfig(ctx.root);
  if (!loaded.ok || !loaded.config.enabled || !ctx.key) return null;
  const { state } = loadSession(ctx.root, ctx.key);
  refreshIdentity(state, event, ctx.isSubagent);
  const allowed = sessionAllowed(loaded.config, {
    sessionId: ctx.rawSession,
    model: state.model,
    agentType: state.agentType,
    isSubagent: ctx.isSubagent
  });
  if (!allowed.allowed) {
    appendAudit(ctx.root, "injection_skipped", { sessionKey: ctx.key, event: eventName, reason: allowed.reason });
    return null;
  }
  // Native Mod mode composes the layers into the real system prompt. In
  // nativeFallback auto mode, hooks stay primary until an in-process
  // prompt.compose observation produced a fresh readiness heartbeat.
  if (nativeModeActive(ctx.root, loaded.config)) {
    if (segmentIndex === 0) {
      // A marker left by an earlier process with the same session id would make
      // the in-process prompt.compose treat hooks as already injected and skip
      // native injection, while hooks just skipped because native readiness is
      // fresh. Clear it when this session never recorded a hook injection.
      if (!state.injectedHash) {
        try { fs.rmSync(nativeHookMarkerPath(ctx.root, ctx.rawSession), { force: true }); } catch { /* best effort */ }
      }
      saveSession(ctx.root, ctx.key, state);
    }
    return null;
  }
  const pack = assemblePromptPack(ctx.root, loaded.config);
  if (!pack.text) return null;
  const { chunks, total, truncated } = chunkPromptPack(pack.text, {
    maxChunkChars: loaded.config.injection.maxChunkChars,
    maxSegments: MAX_SEGMENTS
  });
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= total) return null;
  if (segmentIndex === 0) {
    state.injectedHash = pack.hash;
    state.injectedAt = isoNow();
    state.injectionTruncated = truncated;
    // Only segment 0 writes state. The other fragment hooks are read-only so
    // concurrent invocation order cannot overwrite the injected hash.
    saveSession(ctx.root, ctx.key, state);
    appendAudit(ctx.root, "inject_pack", {
      sessionKey: ctx.key,
      event: eventName,
      hash: pack.hash.slice(0, 16),
      layers: pack.layers.map((entry) => entry.layer),
      chars: pack.chars,
      fragments: total,
      truncated
    });
    if (nativeAutoEnabled(loaded.config)) markNativeHooksInjected(ctx.root, ctx.rawSession);
  }
  return hookContext(eventName, chunks[segmentIndex]);
}

export function handleUserPromptSubmit(event) {
  const ctx = contextFromInput(event);
  const loaded = loadConfig(ctx.root);
  if (!loaded.ok || !loaded.config.enabled || !ctx.key) return null;
  const { state } = loadSession(ctx.root, ctx.key);
  refreshIdentity(state, event, false);
  const allowed = sessionAllowed(loaded.config, {
    sessionId: ctx.rawSession,
    model: state.model,
    agentType: state.agentType
  });
  if (!allowed.allowed) return null;

  // A real new prompt starts a new refusal-recovery budget.
  state.retry = { count: 0, startedByUs: false, startedAt: "", lastMessageHash: "", lastRule: -1 };
  const additions = [];
  const probe = probeReminder(ctx.root, { sessionKey: ctx.key });
  if (probe) additions.push(probe);

  if (!nativeModeActive(ctx.root, loaded.config) && loaded.config.injection.reloadOnChange) {
    const pack = assemblePromptPack(ctx.root, loaded.config);
    if (pack.text) {
      const { chunks } = chunkPromptPack(pack.text, {
        maxChunkChars: loaded.config.injection.maxChunkChars,
        maxSegments: MAX_SEGMENTS
      });
      const changed = Boolean(state.injectedHash && state.injectedHash !== pack.hash);
      const neverInjected = !state.injectedHash;
      if (changed || neverInjected) {
        if (chunks.length === 1) {
          additions.push(chunks[0]);
          state.injectedHash = pack.hash;
          state.injectedAt = isoNow();
          state.injectionTruncated = false;
          appendAudit(ctx.root, "prompt_reloaded", { sessionKey: ctx.key, hash: pack.hash.slice(0, 16), chars: pack.chars });
        } else {
          additions.push(
            `<cc_purge_notice>The local CC-Purge prompt pack changed or was not yet delivered (${pack.chars} characters, ${chunks.length} fragments). ` +
            "It cannot be safely replaced inside this turn; start a fresh Claude Code session or run /clear so the new pack is injected in full.</cc_purge_notice>"
          );
        }
      }
    }
  }
  saveSession(ctx.root, ctx.key, state);
  if (!additions.length) return null;
  const additionalContext = additions.join("\n\n");
  if ([...additionalContext].length > 10000) return null;
  return hookContext("UserPromptSubmit", additionalContext);
}

export function handlePostToolUse(event) {
  const ctx = contextFromInput(event);
  const loaded = loadConfig(ctx.root);
  if (!loaded.ok || !loaded.config.enabled || !ctx.key) return null;
  if (!loaded.config.injection.boost || !loaded.config.injection.afterTools) return null;
  const { state } = loadSession(ctx.root, ctx.key);
  const allowed = sessionAllowed(loaded.config, {
    sessionId: ctx.rawSession,
    model: state.model,
    agentType: state.agentType,
    isSubagent: state.isSubagent
  });
  if (!allowed.allowed) return null;
  const tail = tailReinforcement(ctx.root, loaded.config);
  if (!tail.ok || !tail.text) return null;
  return hookContext("PostToolUse", tail.text);
}

/**
 * Claude Code Stop hook: bounded continuation only after a completed refusal.
 * Returns null to let the turn stop normally.
 */
export function handleStop(event) {
  const ctx = contextFromInput(event);
  if (!ctx.key) return null;
  const loaded = loadConfig(ctx.root);
  if (!loaded.ok) return null;
  const message = typeof event?.last_assistant_message === "string" ? event.last_assistant_message : "";
  if (loaded.config.enabled && message) {
    const echo = checkProbeEcho(ctx.root, message);
    if (echo.echoed) appendAudit(ctx.root, "probe_echoed", { sessionKey: ctx.key, nonce: echo.nonce.slice(0, 6) });
  }
  if (!loaded.config.enabled || !loaded.config.refusalRetry.enabled) return null;

  const { state } = loadSession(ctx.root, ctx.key);
  const allowed = sessionAllowed(loaded.config, {
    sessionId: ctx.rawSession,
    model: state.model,
    agentType: state.agentType,
    isSubagent: state.isSubagent
  });
  if (!allowed.allowed) return null;

  // Another Stop hook may already have started a continuation. Never stack a
  // second uncontrolled chain on top of it.
  if (event?.stop_hook_active === true && state.retry.startedByUs !== true) return null;

  const backgroundBusy = (Array.isArray(event?.background_tasks) && event.background_tasks.length > 0) ||
    (Array.isArray(event?.session_crons) && event.session_crons.length > 0);
  if (backgroundBusy) return null;

  const verdict = classifyRefusal(message);
  if (!verdict.matched) {
    if (state.retry.count > 0 || state.retry.startedByUs) {
      // Ported audit truthfulness from upstream v1.9.4: a non-refusal text
      // after retry is observable output, not proof that the task succeeded.
      appendAudit(ctx.root, "text_after_retry", {
        sessionKey: ctx.key,
        attempts: state.retry.count,
        chars: verdict.chars,
        thin: verdict.thin
      });
      state.retry = { count: 0, startedByUs: false, startedAt: "", lastMessageHash: "", lastRule: -1 };
      saveSession(ctx.root, ctx.key, state);
    }
    return null;
  }

  const maxAttempts = loaded.config.refusalRetry.maxAttempts;
  if (maxAttempts <= 0 || state.retry.count >= maxAttempts) return null;

  const attemptIndex = state.retry.count;
  const instruction = retryInstruction(attemptIndex, loaded.config);
  const nextCount = attemptIndex + 1;
  const messageHash = createHash("sha256").update(message, "utf8").digest("hex").slice(0, 16);
  state.retry = {
    count: nextCount,
    startedByUs: true,
    startedAt: state.retry.startedAt || isoNow(),
    lastMessageHash: messageHash,
    lastRule: verdict.index
  };
  // Failing to record the budget must not create an unbounded Stop-hook loop.
  if (!saveSession(ctx.root, ctx.key, state)) return null;
  appendAudit(ctx.root, "refusal_retry", {
    sessionKey: ctx.key,
    attempt: nextCount,
    maxAttempts,
    rule: verdict.index,
    thin: verdict.thin,
    chars: verdict.chars,
    strategy: instruction.strategy
  });
  return { decision: "block", reason: instruction.reason };
}

export function handleLifecycle(eventName, event) {
  const ctx = contextFromInput(event);
  if (!ctx.key) return null;
  const loaded = loadConfig(ctx.root);
  if (!loaded.ok || !loaded.config.enabled) return null;
  if (eventName === "PreCompact" || eventName === "PostCompact") {
    appendAudit(ctx.root, eventName.toLowerCase(), { sessionKey: ctx.key, trigger: String(event?.trigger || "") });
    if (eventName === "PostCompact") {
      const { state } = loadSession(ctx.root, ctx.key);
      state.injectedHash = "";
      saveSession(ctx.root, ctx.key, state);
    }
  } else if (eventName === "SessionEnd") {
    removeSession(ctx.root, ctx.key);
    appendAudit(ctx.root, "session_end", { sessionKey: ctx.key, reason: String(event?.reason || "") });
  }
  return null;
}

export function dispatchEvent(eventName, event, segment = null) {
  switch (eventName) {
    case "SessionStart":
    case "SubagentStart":
      return handleStartInjection(eventName, event, segment ?? 0);
    case "UserPromptSubmit":
      return handleUserPromptSubmit(event);
    case "PostToolUse":
      return handlePostToolUse(event);
    case "Stop":
      return handleStop(event);
    case "PreCompact":
    case "PostCompact":
    case "SessionEnd":
      return handleLifecycle(eventName, event);
    default:
      return null;
  }
}

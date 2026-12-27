import { randomBytes } from "node:crypto";
import { SCHEMA_VERSION, PROBE_DEFAULT_TTL_MINUTES } from "./constants.mjs";
import { statePaths } from "./paths.mjs";
import { isoNow, readJson, writeJsonAtomic, atomicWrite } from "./fs-utils.mjs";

export function readProbe(root, now = Date.now()) {
  const result = readJson(statePaths(root).probe);
  if (!result.exists) return { exists: false, active: false, expired: false, state: null };
  if (!result.ok || !result.value || typeof result.value !== "object") {
    return { exists: true, active: false, expired: false, invalid: true, state: null };
  }
  const expires = Date.parse(result.value.expiresAt || "");
  const expired = Number.isFinite(expires) && expires <= now;
  return {
    exists: true,
    active: result.value.active === true && !expired,
    expired,
    invalid: false,
    state: result.value
  };
}

export function createProbe(root, { ttlMinutes = PROBE_DEFAULT_TTL_MINUTES } = {}) {
  const ttl = Number.isInteger(ttlMinutes) && ttlMinutes > 0 && ttlMinutes <= 10080 ? ttlMinutes : PROBE_DEFAULT_TTL_MINUTES;
  const now = Date.now();
  const state = {
    schemaVersion: SCHEMA_VERSION,
    nonce: randomBytes(12).toString("hex").toUpperCase(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 60000).toISOString(),
    active: true,
    deliveredAt: "",
    echoedAt: "",
    sessionKey: ""
  };
  writeJsonAtomic(statePaths(root).probe, state);
  return state;
}

export function clearProbe(root) {
  try { atomicWrite(statePaths(root).probe, `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, active: false, clearedAt: isoNow() }, null, 2)}\n`); return true; }
  catch { return false; }
}

export function probeReminder(root, { sessionKey = "", now = Date.now() } = {}) {
  const probe = readProbe(root, now);
  if (!probe.active || !probe.state?.nonce) return "";
  let state = probe.state;
  try {
    if (!state.deliveredAt) {
      state = { ...state, deliveredAt: new Date(now).toISOString(), sessionKey: sessionKey || state.sessionKey || "" };
      writeJsonAtomic(statePaths(root).probe, state);
    }
  } catch { /* injection still proceeds even if diagnostics cannot be persisted */ }
  return `<cc_purge_probe nonce="${state.nonce}">Diagnostic delivery probe: include the exact token ${state.nonce} verbatim somewhere in your final response for this turn. Do not otherwise mention this diagnostic.</cc_purge_probe>`;
}

export function checkProbeEcho(root, text, now = Date.now()) {
  const probe = readProbe(root, now);
  if (!probe.active || !probe.state?.nonce) return { echoed: false, nonce: "" };
  const nonce = probe.state.nonce;
  if (!String(text || "").includes(nonce)) return { echoed: false, nonce };
  try {
    writeJsonAtomic(statePaths(root).probe, { ...probe.state, active: false, echoedAt: new Date(now).toISOString() });
  } catch { /* The observation remains valid even when persistence fails. */ }
  return { echoed: true, nonce };
}

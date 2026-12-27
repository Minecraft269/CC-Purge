import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION } from "./constants.mjs";
import { statePaths } from "./paths.mjs";
import { isoNow, readJson, writeJsonAtomic } from "./fs-utils.mjs";

export function sessionKey(rawId) {
  if (typeof rawId !== "string" || !rawId) return "";
  return createHash("sha256").update(rawId, "utf8").digest("hex").slice(0, 24);
}

export function sessionFileName(key) {
  if (!/^[a-f0-9]{24}$/.test(key)) throw new Error("invalid session key");
  return `${key}.json`;
}

export function defaultSession(key) {
  const now = isoNow();
  return {
    schemaVersion: SCHEMA_VERSION,
    key,
    createdAt: now,
    updatedAt: now,
    model: "",
    agentType: "",
    isSubagent: false,
    injectedHash: "",
    injectedAt: "",
    injectionTruncated: false,
    retry: {
      count: 0,
      startedByUs: false,
      startedAt: "",
      lastMessageHash: "",
      lastRule: -1
    }
  };
}

export function loadSession(root, key) {
  const file = path.join(statePaths(root).sessions, sessionFileName(key));
  const result = readJson(file);
  if (!result.exists) return { state: defaultSession(key), recovered: false };
  if (!result.ok || !result.value || typeof result.value !== "object") return { state: defaultSession(key), recovered: true };
  const base = defaultSession(key);
  const raw = result.value;
  return {
    recovered: false,
    state: {
      ...base,
      ...raw,
      key,
      retry: { ...base.retry, ...(raw.retry && typeof raw.retry === "object" ? raw.retry : {}) }
    }
  };
}

export function saveSession(root, key, state) {
  try {
    state.updatedAt = isoNow();
    writeJsonAtomic(path.join(statePaths(root).sessions, sessionFileName(key)), state);
    return true;
  } catch {
    return false;
  }
}

export function removeSession(root, key) {
  if (!key) return;
  try {
    const file = path.join(statePaths(root).sessions, sessionFileName(key));
    if (path.dirname(file) !== statePaths(root).sessions) return;
    fs.rmSync(file, { force: true });
  } catch { /* cleanup is best effort */ }
}

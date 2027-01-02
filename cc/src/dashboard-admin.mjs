// Validated administrator operations for the local dashboard. Every change is
// normalized through the same config functions used by the CLI and is backed
// up before writing.
import fs from "node:fs";
import { statePaths } from "./paths.mjs";
import { loadConfig, saveConfig, applyConfigUpdate } from "./config.mjs";
import { applyBackupPolicy, createBackup, deleteBackup, diffBackup, listBackups, readBackupBundle, readBackupPolicy, restoreBackup, writeBackupPolicy } from "./backup.mjs";

export const EDITABLE_CONFIG_KEYS = Object.freeze([
  "enabled",
  "injection.main",
  "injection.boost",
  "injection.protocol",
  "injection.afterTools",
  "injection.reloadOnChange",
  "injection.maxChunkChars",
  "refusalRetry.enabled",
  "refusalRetry.maxAttempts",
  "refusalRetry.seed",
  "refusalRetry.decompose",
  "mod.enabled",
  "mod.nativePrompt",
  "mod.nativeFallback",
  "mod.toolAudit",
  "mod.commands",
  "mod.uiStatus",
  "mod.turnShadow",
  "mod.denyTools",
  "mod.hideTools",
  "mod.toolNotes",
  "filters.models",
  "filters.agents",
  "filters.excludeSessions",
  "diagnostics.verbose",
  "locale"
]);
const EDITABLE = new Set(EDITABLE_CONFIG_KEYS);
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const AUDIT_FILE = "dashboard-admin-audit.jsonl";

function editableView(config) {
  return {
    schemaVersion: config.schemaVersion,
    enabled: config.enabled,
    injection: { ...config.injection },
    filters: {
      models: [...config.filters.models],
      agents: [...config.filters.agents],
      excludeSessions: [...config.filters.excludeSessions],
      excludeSessionsCount: config.filters.excludeSessions.length
    },
    refusalRetry: { ...config.refusalRetry },
    mod: {
      ...config.mod,
      denyTools: [...config.mod.denyTools],
      hideTools: [...config.mod.hideTools],
      toolNotes: { ...config.mod.toolNotes }
    },
    diagnostics: { ...config.diagnostics },
    locale: config.locale
  };
}

function configMtime(stateRoot) {
  try { return fs.statSync(statePaths(stateRoot).config).mtimeMs; } catch { return null; }
}

export function dashboardAdminConfig(stateRoot) {
  const loaded = loadConfig(stateRoot);
  if (!loaded.ok) return { ok: false, error: "config is malformed; fix it with the CLI before editing" };
  return { ok: true, config: editableView(loaded.config), mtimeMs: configMtime(stateRoot) };
}

export function applyDashboardConfigUpdates(stateRoot, updates) {
  if (!isObject(updates)) throw new Error("updates must be an object");
  const entries = Object.entries(updates);
  if (!entries.length || entries.length > 64) throw new Error("updates must contain 1..64 settings");
  const loaded = loadConfig(stateRoot);
  if (!loaded.ok) throw new Error("config is malformed; refusing to overwrite");
  let config = loaded.config;
  for (const [key, value] of entries) {
    if (!EDITABLE.has(key)) throw new Error(`setting is not editable from the dashboard: ${key}`);
    if (key === "mod.toolNotes" && !isObject(value)) throw new Error("mod.toolNotes must be a JSON object");
    const applied = applyConfigUpdate(config, key, value);
    if (applied.issues.length) throw new Error(`${key}: ${applied.issues.join("; ")}`);
    config = applied.config;
  }
  const backup = fs.existsSync(statePaths(stateRoot).config) ? createBackup(stateRoot, "dashboard") : null;
  const saved = saveConfig(stateRoot, config);
  if (saved.issues.length) throw new Error(saved.issues.join("; "));
  const pruned = applyBackupPolicy(stateRoot, { protect: [backup?.id].filter(Boolean) }).removed;
  return { ok: true, config: editableView(saved.config), mtimeMs: configMtime(stateRoot), backup: backup?.id ?? null, updated: entries.map(([key]) => key), pruned };
}

export function dashboardBackups(stateRoot) {
  return listBackups(stateRoot).slice(0, 100).map((backup) => ({
    id: backup.id,
    createdAt: backup.createdAt ?? null,
    reason: backup.reason ?? "",
    files: Array.isArray(backup.files) ? backup.files.length : null,
    damaged: backup.damaged === true
  }));
}

export function createDashboardBackup(stateRoot) {
  const manifest = createBackup(stateRoot, "dashboard");
  const pruned = applyBackupPolicy(stateRoot, { protect: [manifest.id] }).removed;
  return { id: manifest.id, files: manifest.files.length, createdAt: manifest.createdAt, pruned };
}

export function restoreDashboardBackup(stateRoot, id) {
  const result = restoreBackup(stateRoot, id);
  const pruned = applyBackupPolicy(stateRoot, { protect: [result.restored, result.safety] }).removed;
  return { restored: result.restored, safety: result.safety, files: result.files, pruned };
}

export function dashboardBackupPolicy(stateRoot) {
  return readBackupPolicy(stateRoot);
}

export function setDashboardBackupPolicy(stateRoot, policy) {
  return writeBackupPolicy(stateRoot, policy);
}

export function deleteDashboardBackup(stateRoot, id) {
  return deleteBackup(stateRoot, id);
}

export function readDashboardBackupBundle(stateRoot, id) {
  return readBackupBundle(stateRoot, id);
}

export function diffDashboardBackup(stateRoot, id) {
  return diffBackup(stateRoot, id);
}

export function pruneDashboardBackups(stateRoot) {
  return applyBackupPolicy(stateRoot, { protect: [] });
}

function auditRecord(entry) {
  const record = {
    at: new Date().toISOString(),
    action: String(entry?.action || "").slice(0, 64),
    result: String(entry?.result || "ok").slice(0, 32)
  };
  if (typeof entry?.role === "string") record.role = entry.role.slice(0, 24);
  if (Array.isArray(entry?.fields)) record.fields = entry.fields.filter((item) => typeof item === "string").slice(0, 64).map((item) => item.slice(0, 120));
  if (typeof entry?.backup === "string") record.backup = entry.backup.slice(0, 80);
  if (typeof entry?.safety === "string") record.safety = entry.safety.slice(0, 80);
  if (typeof entry?.skill === "string") record.skill = entry.skill.slice(0, 80);
  if (typeof entry?.capture === "string") record.capture = entry.capture.slice(0, 80);
  if (Number.isInteger(entry?.count) && entry.count >= 0) record.count = entry.count;
  if (Array.isArray(entry?.routes)) record.routes = entry.routes.filter((item) => typeof item === "string").slice(0, 32).map((item) => item.slice(0, 64));
  return record;
}

export function appendDashboardAudit(stateRoot, entry) {
  try {
    fs.mkdirSync(stateRoot, { recursive: true });
    fs.appendFileSync(`${stateRoot}/${AUDIT_FILE}`, `${JSON.stringify(auditRecord(entry))}\n`, { mode: 0o600 });
  } catch { /* audit is best effort */ }
}

export function recentDashboardAudit(stateRoot, limit = 40) {
  try {
    const lines = fs.readFileSync(`${stateRoot}/${AUDIT_FILE}`, "utf8").split(/\r?\n/).filter(Boolean).slice(-Math.max(1, Math.min(100, limit)));
    return lines.map((line) => {
      try { return auditRecord(JSON.parse(line)); } catch { return null; }
    }).filter(Boolean).reverse();
  } catch { return []; }
}

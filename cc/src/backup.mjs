import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { SCHEMA_VERSION, VERSION } from "./constants.mjs";
import { statePaths } from "./paths.mjs";
import { ensureDir, atomicWrite, readJson, isoNow } from "./fs-utils.mjs";
import { lineDiff } from "./diff.mjs";

const BACKUP_ID = /^\d{8}-\d{6}-[a-f0-9]{6}$/;
const SAVE_FILES = ["config.json", "prompts/main.md", "prompts/boost.md", "prompts/protocol.md", "prompts/origin.json"];
const POLICY_FILE = "backup-policy.json";
export const DEFAULT_BACKUP_POLICY = Object.freeze({ keep: 30, autoPrune: true });

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function createBackup(root, reason = "manual") {
  const paths = statePaths(root);
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-");
  const id = `${stamp}-${randomBytes(3).toString("hex")}`;
  const dir = path.join(paths.backups, id);
  ensureDir(dir);
  const files = [];
  for (const rel of SAVE_FILES) {
    const source = path.join(root, ...rel.split("/"));
    let buffer;
    try { buffer = fs.readFileSync(source); } catch (error) { if (error?.code === "ENOENT") continue; throw error; }
    const target = path.join(dir, ...rel.split("/"));
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, buffer, { mode: 0o600 });
    files.push({ path: rel, bytes: buffer.length, sha256: sha256(buffer) });
  }
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    id,
    pluginVersion: VERSION,
    createdAt: now.toISOString(),
    reason: String(reason || "manual").slice(0, 80),
    files
  };
  atomicWrite(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function listBackups(root) {
  const base = statePaths(root).backups;
  let names;
  try { names = fs.readdirSync(base, { withFileTypes: true }); } catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  const out = [];
  for (const entry of names) {
    if (!entry.isDirectory() || !BACKUP_ID.test(entry.name)) continue;
    const manifest = readJson(path.join(base, entry.name, "manifest.json"));
    out.push(manifest.ok && manifest.value ? manifest.value : { id: entry.name, damaged: true });
  }
  return out.sort((a, b) => String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id)));
}

export function restoreBackup(root, id) {
  if (typeof id !== "string" || !BACKUP_ID.test(id)) throw new Error("invalid backup id");
  const paths = statePaths(root);
  const dir = path.resolve(paths.backups, id);
  if (path.dirname(dir) !== path.resolve(paths.backups)) throw new Error("backup path escaped state directory");
  const manifest = readJson(path.join(dir, "manifest.json"));
  if (!manifest.ok || !manifest.value || !Array.isArray(manifest.value.files)) throw new Error(`backup manifest missing or invalid: ${id}`);
  // Validate every entry before writing any destination.
  const staged = [];
  for (const entry of manifest.value.files) {
    if (!SAVE_FILES.includes(entry?.path) || path.isAbsolute(entry.path) || entry.path.includes("..")) throw new Error("backup contains a disallowed path");
    const source = path.join(dir, ...entry.path.split("/"));
    const buffer = fs.readFileSync(source);
    if (sha256(buffer) !== entry.sha256) throw new Error(`checksum mismatch in backup file ${entry.path}`);
    staged.push({ rel: entry.path, buffer });
  }
  // Snapshot the current state first, so restoring is itself reversible.
  const safety = createBackup(root, "pre-restore");
  for (const { rel, buffer } of staged) {
    const target = path.join(root, ...rel.split("/"));
    atomicWrite(target, buffer);
  }
  return { restored: id, safety: safety.id, files: staged.map((entry) => entry.rel) };
}

function validBackupId(id) {
  if (typeof id !== "string" || !BACKUP_ID.test(id)) throw new Error("invalid backup id");
}

export function deleteBackup(root, id) {
  validBackupId(id);
  const paths = statePaths(root);
  const base = path.resolve(paths.backups);
  const dir = path.resolve(base, id);
  if (path.dirname(dir) !== base) throw new Error("backup path escaped backup directory");
  let stat;
  try { stat = fs.lstatSync(dir); }
  catch (error) { if (error?.code === "ENOENT") return { deleted: false, id }; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("backup entry is not a real directory");
  fs.rmSync(dir, { recursive: true, force: false });
  return { deleted: true, id };
}

export function readBackupPolicy(root) {
  try {
    const parsed = readJson(path.join(root, POLICY_FILE));
    if (parsed.ok && parsed.value && typeof parsed.value === "object") {
      const keep = Number(parsed.value.keep);
      return {
        keep: Number.isInteger(keep) && keep >= 1 && keep <= 500 ? keep : DEFAULT_BACKUP_POLICY.keep,
        autoPrune: typeof parsed.value.autoPrune === "boolean" ? parsed.value.autoPrune : DEFAULT_BACKUP_POLICY.autoPrune
      };
    }
  } catch { /* use default */ }
  return { ...DEFAULT_BACKUP_POLICY };
}

export function writeBackupPolicy(root, policy) {
  const keep = Number(policy?.keep);
  if (!Number.isInteger(keep) || keep < 1 || keep > 500) throw new Error("backup keep must be an integer 1..500");
  if (policy?.autoPrune !== undefined && typeof policy.autoPrune !== "boolean") throw new Error("backup autoPrune must be boolean");
  const normalized = { keep, autoPrune: policy?.autoPrune !== false };
  atomicWrite(path.join(root, POLICY_FILE), `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

export function pruneBackups(root, { keep = DEFAULT_BACKUP_POLICY.keep, protect = [] } = {}) {
  const limit = Number(keep);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("backup keep must be an integer 1..500");
  const backups = listBackups(root);
  const kept = new Set(backups.slice(0, limit).map((entry) => entry.id));
  for (const id of protect) if (typeof id === "string" && BACKUP_ID.test(id)) kept.add(id);
  const removed = [];
  for (const backup of backups) {
    if (kept.has(backup.id)) continue;
    try { const result = deleteBackup(root, backup.id); if (result.deleted) removed.push(backup.id); }
    catch { /* leave a backup that cannot be safely removed */ }
  }
  return { removed, kept: [...kept], keep: limit };
}

export function applyBackupPolicy(root, { protect = [] } = {}) {
  const policy = readBackupPolicy(root);
  if (!policy.autoPrune) return { skipped: true, policy, removed: [] };
  return { ...pruneBackups(root, { keep: policy.keep, protect }), policy };
}

export function readBackupBundle(root, id) {
  validBackupId(id);
  const paths = statePaths(root);
  const dir = path.resolve(paths.backups, id);
  if (path.dirname(dir) !== path.resolve(paths.backups)) throw new Error("backup path escaped backup directory");
  const manifest = readJson(path.join(dir, "manifest.json"));
  if (!manifest.ok || !manifest.value || !Array.isArray(manifest.value.files)) throw new Error(`backup manifest missing or invalid: ${id}`);
  const files = [];
  for (const entry of manifest.value.files) {
    if (!SAVE_FILES.includes(entry?.path) || path.isAbsolute(entry.path) || entry.path.includes("..")) throw new Error("backup contains a disallowed path");
    const source = path.join(dir, ...entry.path.split("/"));
    const buffer = fs.readFileSync(source);
    if (sha256(buffer) !== entry.sha256) throw new Error(`checksum mismatch in backup file ${entry.path}`);
    files.push({ path: entry.path, bytes: buffer.length, sha256: entry.sha256, base64: buffer.toString("base64") });
  }
  return { schemaVersion: 1, id, manifest: manifest.value, files };
}

/** Compare one backup snapshot against the current state files (admin dashboard diff). */
export function diffBackup(root, id, { maxOps = 500 } = {}) {
  const bundle = readBackupBundle(root, id);
  const backupFiles = new Map(bundle.files.map((entry) => [entry.path, entry]));
  const paths = [...new Set([...SAVE_FILES, ...bundle.files.map((entry) => entry.path)])];
  const files = [];
  for (const rel of paths) {
    const source = path.join(root, ...rel.split("/"));
    let current = null;
    try { current = fs.readFileSync(source); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    const saved = backupFiles.get(rel);
    const previous = saved ? Buffer.from(saved.base64, "base64") : null;
    if (!previous && !current) continue;
    let status;
    if (previous && current) status = previous.equals(current) ? "same" : "changed";
    else if (current) status = "added";
    else status = "removed";
    const item = { path: rel, status, backupBytes: previous ? previous.length : null, currentBytes: current ? current.length : null, added: 0, removed: 0, ops: [], truncated: false };
    if (status !== "same") {
      const diff = lineDiff(previous ? previous.toString("utf8") : "", current ? current.toString("utf8") : "", { maxOps });
      item.added = diff.added;
      item.removed = diff.removed;
      item.ops = diff.ops;
      item.truncated = diff.truncated;
    }
    files.push(item);
  }
  return { ok: true, id, pluginVersion: bundle.manifest.pluginVersion ?? null, createdAt: bundle.manifest.createdAt ?? null, files };
}

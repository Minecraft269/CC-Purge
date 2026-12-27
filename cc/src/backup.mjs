import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { SCHEMA_VERSION, VERSION } from "./constants.mjs";
import { statePaths } from "./paths.mjs";
import { ensureDir, atomicWrite, readJson, isoNow } from "./fs-utils.mjs";

const BACKUP_ID = /^\d{8}-\d{6}-[a-f0-9]{6}$/;
const SAVE_FILES = ["config.json", "prompts/main.md", "prompts/boost.md", "prompts/protocol.md", "prompts/origin.json"];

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

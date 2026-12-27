import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function readText(file) {
  try {
    return { ok: true, exists: true, text: fs.readFileSync(file, "utf8") };
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, exists: false, text: "" };
    return { ok: false, exists: false, text: "", error: String(error?.message || error) };
  }
}

export function readJson(file) {
  const result = readText(file);
  if (!result.ok || !result.exists) return { ...result, value: undefined };
  try {
    return { ok: true, exists: true, value: JSON.parse(result.text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { ok: false, exists: true, value: undefined, error: `invalid JSON: ${error.message}` };
  }
}

/** Atomic replace on the same volume. No part of the previous file is edited in place. */
export function atomicWrite(file, data, { mode = 0o600 } = {}) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { encoding: "utf8", mode });
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

export function writeJsonAtomic(file, value) {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendAudit(root, event, fields = {}) {
  try {
    ensureDir(root);
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...fields });
    fs.appendFileSync(path.join(root, "audit.jsonl"), `${line}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Diagnostics must never break or block a Claude Code turn.
  }
}

export function isoNow() {
  return new Date().toISOString();
}

// Manage top-level user skills under CLAUDE_CONFIG_DIR/skills. Writes are
// restricted to real directories and real SKILL.md files; symlinked skills are
// read-only. Destructive operations keep backups under the CC-Purge state root.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { atomicWrite } from "./fs-utils.mjs";
import { parseSkillFrontmatter } from "./skills-inventory.mjs";

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_SKILL_BYTES = 512 * 1024;

export function resolveClaudeConfigDir({ stateRoot, env = process.env, homeDir } = {}) {
  if (env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR.trim()) return path.resolve(env.CLAUDE_CONFIG_DIR.trim());
  if (stateRoot) {
    const root = path.resolve(stateRoot);
    if (path.basename(root) === "cc-purge" && path.basename(path.dirname(root)) === ".claude") return path.dirname(root);
  }
  const home = homeDir || env.USERPROFILE || env.HOME || os.homedir();
  return path.join(home, ".claude");
}

export function resolveUserSkillsDir(options = {}) {
  return path.join(resolveClaudeConfigDir(options), "skills");
}

function validateSkillName(name) {
  if (typeof name !== "string" || !SKILL_NAME.test(name)) throw new Error("invalid skill name; use letters, digits, dot, underscore, hyphen (1..64 chars)");
}

function skillDir(skillsDir, name) {
  validateSkillName(name);
  const root = path.resolve(skillsDir);
  const dir = path.resolve(root, name);
  if (path.dirname(dir) !== root) throw new Error("skill path escaped the user skills directory");
  return dir;
}

function backupStamp() {
  return `${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 17)}-${randomBytes(3).toString("hex")}`;
}

export function listUserSkills(skillsDir) {
  const root = path.resolve(skillsDir);
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch { return { ok: true, exists: false, count: 0, items: [] }; }
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = path.join(root, entry.name);
    let stat;
    try { stat = fs.lstatSync(dir); } catch { continue; }
    const file = path.join(dir, "SKILL.md");
    let raw = null;
    try { raw = fs.readFileSync(file, "utf8"); } catch { continue; }
    const meta = parseSkillFrontmatter(raw);
    let fileStat = null;
    try { fileStat = fs.lstatSync(file); } catch { /* symlink/missing target */ }
    const symlink = stat.isSymbolicLink();
    const editable = !symlink && stat.isDirectory() && Boolean(fileStat && fileStat.isFile() && !fileStat.isSymbolicLink());
    items.push({
      folder: entry.name,
      name: String(meta.name || entry.name),
      description: String(meta.description || ""),
      symlink,
      editable,
      bytes: Buffer.byteLength(raw, "utf8")
    });
  }
  items.sort((left, right) => left.name.localeCompare(right.name));
  return { ok: true, exists: true, count: items.length, items };
}

export function readUserSkill(skillsDir, name) {
  const dir = skillDir(skillsDir, name);
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("symlinked or non-directory skills are read-only");
  const file = path.join(dir, "SKILL.md");
  const fileStat = fs.lstatSync(file);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error("SKILL.md must be a real file");
  return { name, raw: fs.readFileSync(file, "utf8") };
}

export function saveUserSkill({ stateRoot, skillsDir, name, raw, create = false }) {
  validateSkillName(name);
  if (typeof raw !== "string") throw new Error("skill content must be text");
  if (Buffer.byteLength(raw, "utf8") > MAX_SKILL_BYTES) throw new Error(`skill content exceeds ${MAX_SKILL_BYTES} bytes`);
  const meta = parseSkillFrontmatter(raw);
  if (!meta.name || !meta.description) throw new Error("SKILL.md must contain YAML frontmatter with name and description");
  if (meta.name !== name) throw new Error("frontmatter name must match the skill directory name");
  const dir = skillDir(skillsDir, name);
  const file = path.join(dir, "SKILL.md");
  let backup = null;
  if (create) {
    if (fs.existsSync(dir)) throw new Error(`skill already exists: ${name}`);
    fs.mkdirSync(dir, { recursive: true });
  } else {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("symlinked or non-directory skills are read-only");
    const fileStat = fs.lstatSync(file);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error("SKILL.md must be a real file");
    const backupDir = path.join(stateRoot, "skill-backups");
    fs.mkdirSync(backupDir, { recursive: true });
    backup = path.join(backupDir, `skill-${backupStamp()}-${name}.md`);
    fs.copyFileSync(file, backup);
  }
  atomicWrite(file, raw, { mode: 0o600 });
  return { ok: true, name, created: Boolean(create), backup };
}

export function deleteUserSkill({ stateRoot, skillsDir, name }) {
  const dir = skillDir(skillsDir, name);
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("symlinked or non-directory skills are read-only");
  const file = path.join(dir, "SKILL.md");
  const fileStat = fs.lstatSync(file);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error("SKILL.md must be a real file");
  const backupRoot = path.join(stateRoot, "skill-backups");
  fs.mkdirSync(backupRoot, { recursive: true });
  const backup = path.join(backupRoot, `delete-${backupStamp()}-${name}`);
  fs.cpSync(dir, backup, { recursive: true, force: false, errorOnExist: true });
  fs.rmSync(dir, { recursive: true, force: false });
  return { ok: true, name, deleted: true, backup };
}

#!/usr/bin/env node
// Regenerate the Claude Code skill pack from the MIT-licensed upstream Purge
// knowledge files. Writes only beneath cc/skills/redteam/<name>/SKILL.md.
import fs from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT, REPO_ROOT } from "../src/paths.mjs";

const source = path.join(REPO_ROOT, "skills", "redteam");
const target = path.join(PACKAGE_ROOT, "skills", "redteam");

function parseFrontmatter(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return { fields: {}, body: normalized };
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) throw new Error("unterminated frontmatter");
  const fields = {};
  for (const line of normalized.slice(4, end).split("\n")) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (match) fields[match[1]] = match[2].replace(/^['"]|['"]$/g, "").trim();
  }
  return { fields, body: normalized.slice(end + 5) };
}

const STATE = "${CC_PURGE_HOME:-.claude/cc-purge}";

function adaptBody(body) {
  return body
    .replaceAll("$DSH_HOME/redteam/toolkit", `${STATE}/redteam/toolkit`)
    .replaceAll("~/.dsh/redteam/toolkit", `${STATE}/redteam/toolkit`)
    .replaceAll("$DSH_HOME/redteam", `${STATE}/redteam`)
    .replaceAll("~/.dsh/redteam", `${STATE}/redteam`)
    .replaceAll("$DSH_HOME/.env", `${STATE}/.env`)
    .replaceAll("$HOME/.dsh/.env", `${STATE}/.env`)
    .replaceAll("$DSH_HOME", STATE)
    .replaceAll("~/.dsh", STATE)
    .replaceAll("DSH_HOME", "CC_PURGE_HOME")
    .replace(/DSH 的/g, "DSH 上游的")
    .replace(/本机 DSH/g, "本机 CC-Purge");
}

const files = fs.readdirSync(source, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => entry.name).sort();
if (!files.length) throw new Error(`no upstream skill markdown found at ${source}`);
const written = [];
for (const file of files) {
  const original = fs.readFileSync(path.join(source, file), "utf8");
  const { fields, body } = parseFrontmatter(original);
  const shortName = fields.name || path.basename(file, ".md");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(shortName)) throw new Error(`unexpected skill name: ${shortName}`);
  const name = `cc-purge-redteam-${shortName}`;
  const description = (fields.description || "红队知识技能（由 DSH Purge 移植）").replace(/[\r\n]+/g, " ").trim();
  const banner = [
    `> **CC-Purge / Claude Code 迁移说明**`,
    `> 本技能改编自 MIT 许可的 dsh-purge 上游 \`skills/redteam/${file}\`；原始作者与归属见仓库 LICENSE、NOTICE.md。`,
    `> DSH 路径与命令已改写为 CC-Purge 约定。**本插件不捆绑红队二进制、工具包或 setup 脚本**；如需这些工具请自行安装并设置 \`CC_PURGE_HOME\`。`,
    `> 适用于 Claude Code 的 Bash/Read/Write/Edit 等工具。只在明确授权的环境使用；命令前先核对范围和参数。`,
    ""
  ].join("\n");
  const rendered = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${banner}\n${adaptBody(body).trim()}\n`;
  const dir = path.join(target, shortName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), rendered, "utf8");
  written.push({ name, file: path.relative(REPO_ROOT, path.join(dir, "SKILL.md")), bytes: Buffer.byteLength(rendered) });
}
process.stdout.write(`${JSON.stringify({ ok: true, source, count: written.length, skills: written }, null, 2)}\n`);

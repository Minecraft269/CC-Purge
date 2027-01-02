#!/usr/bin/env node
// Docs/version consistency check. Run before committing or releasing:
//   npm --prefix cc run check:docs
// After changing README.md, update README.en.md / README.ru.md and record the
// section fingerprints with:
//   node cc/scripts/check-docs.mjs --record-translations
// Also executed by cc/tests/unit.test.mjs in CI.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { REPO_ROOT } from "../src/paths.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
const version = JSON.parse(read("cc/package.json")).version;
const problems = [];
const cmp = (a, b) => {
  const A = a.split(".").map(Number);
  const B = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (A[i] !== B[i]) return A[i] - B[i];
  return 0;
};

const readme = read("README.md");
if (!readme.includes(`当前版本 **${version}**`)) problems.push(`README.md 首屏缺少 "当前版本 **${version}**"`);
if (/^- \d+\.\d+\.\d+[ ：]/m.test(readme)) problems.push("README.md 不应再包含 `- x.y.z` 版本记录条目（放到 docs/RELEASE-NOTES.zh-CN.md）");
if (!readme.includes("docs/RELEASE-NOTES.zh-CN.md")) problems.push("README.md 缺少发布记录链接 docs/RELEASE-NOTES.zh-CN.md");
if (!readme.includes("<!-- lang -->")) problems.push("README.md 缺少语言切换行 <!-- lang -->");

const zh = read("README.zh-CN.md");
if (!zh.includes(`当前 \`${version}\``)) problems.push(`README.zh-CN.md 缺少 "当前 \`${version}\`"`);
if (/^- \*\*\d+\.\d+\.\d+/.test(zh)) problems.push("README.zh-CN.md 不应再逐版本堆叠条目（放到 docs/RELEASE-NOTES.zh-CN.md）");
if (!zh.includes("docs/RELEASE-NOTES.zh-CN.md")) problems.push("README.zh-CN.md 缺少发布记录链接");

const verification = read("docs/VERIFICATION.zh-CN.md");
if (!verification.includes(`插件版本：\`cc-purge@${version}\``)) problems.push(`docs/VERIFICATION.zh-CN.md 缺少 "插件版本：\`cc-purge@${version}\`"`);
if (!new RegExp(`最近复验 [0-9-]+（${version.replace(/\./g, "\\.")}，`).test(verification)) problems.push(`docs/VERIFICATION.zh-CN.md 日期行的版本应为 ${version}`);

const notes = read("docs/RELEASE-NOTES.zh-CN.md");
const versions = [...notes.matchAll(/^## (\d+\.\d+\.\d+)(?:[ ：].*)?$/gm)].map((match) => match[1]);
if (!versions.length) {
  problems.push("docs/RELEASE-NOTES.zh-CN.md 缺少版本条目（## x.y.z）");
} else {
  if (versions[0] !== version) problems.push(`docs/RELEASE-NOTES.zh-CN.md 最新条目应为 ${version}，实际是 ${versions[0]}`);
  const duplicates = versions.filter((v, i) => versions.indexOf(v) !== i);
  if (duplicates.length) problems.push(`docs/RELEASE-NOTES.zh-CN.md 存在重复版本：${[...new Set(duplicates)].join(", ")}`);
  for (let i = 1; i < versions.length; i += 1) {
    if (cmp(versions[i - 1], versions[i]) <= 0) problems.push(`docs/RELEASE-NOTES.zh-CN.md 版本顺序不是严格降序：${versions[i - 1]} 在 ${versions[i]} 之前`);
  }
}

// Translated READMEs: version line plus section-by-section sync stamps.
const translations = [
  ["README.en.md", "Current version"],
  ["README.ru.md", "Текущая версия"]
];
const record = process.argv.includes("--record-translations");
const sections = (text) => text.split(/(?=^## )/m);
const sourceSections = sections(readme);
const stampRe = /^<!-- zh-sync: ([a-f0-9]{16}) ([a-f0-9]{16}) -->\r?\n?/m;
function fingerprint(text) {
  const content = text
    .replace(/\r\n/g, "\n")
    .replace(/^<!-- zh-sync: [a-f0-9]{16} [a-f0-9]{16} -->\n?/gm, "")
    .replace(/^.*<!-- lang -->.*\n?/gm, "")
    .split(version).join("{version}")
    .trim();
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}
const writes = new Map();
for (const [file, label] of translations) {
  const text = read(file);
  if (!text.includes(`${label} **${version}**`)) problems.push(`${file} 首屏缺少 "${label} **${version}**"`);
  if (!text.includes("<!-- lang -->")) problems.push(`${file} 缺少语言切换行 <!-- lang -->`);
  const parts = sections(text);
  if (parts.length !== sourceSections.length) {
    problems.push(`${file} 的二级章节数（${parts.length - 1}）与 README.md（${sourceSections.length - 1}）不一致，请对照 README.md 检查增删和顺序`);
    continue;
  }
  const updatedParts = parts.map((part, i) => {
    const title = i ? sourceSections[i].split("\n", 1)[0] : "首屏";
    const previous = part.match(stampRe);
    const body = part.replace(stampRe, "");
    const zhHash = fingerprint(sourceSections[i]);
    const localHash = fingerprint(body);
    if (/^<!-- zh-sync:/m.test(body) || !body.trim() || zhHash === localHash) {
      problems.push(`${file}「${title}」缺少译文或同步标记异常`);
      return part;
    }
    if (previous && previous[1] === zhHash && previous[2] === localHash) return part;
    if (!record || (previous && previous[2] === localHash)) {
      problems.push(`${file}「${title}」${previous && previous[2] === localHash ? "中文已改，译文未更新" : "请核对译文并记录同步"}`);
      return part;
    }
    const eol = part.includes("\r\n") ? "\r\n" : "\n";
    return body.replace(/^(#{1,2} .+)$/m, `$1${eol}<!-- zh-sync: ${zhHash} ${localHash} -->`);
  });
  const updated = updatedParts.join("");
  if (record && updated !== text) writes.set(file, updated);
}

if (problems.length) {
  console.error("docs check failed:");
  for (const problem of problems) console.error("  - " + problem);
  process.exit(1);
}
for (const [file, contents] of writes) fs.writeFileSync(path.join(REPO_ROOT, file), contents, "utf8");
console.log(`✓ 文档版本一致：${version}（README / README.zh-CN / README.en / README.ru / VERIFICATION / RELEASE-NOTES 共 ${versions.length} 条按版本降序，译文 ${translations.length} 份分节同步${writes.size ? "，已记录同步标记" : ""}）`);

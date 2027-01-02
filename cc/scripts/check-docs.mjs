#!/usr/bin/env node
// Docs/version consistency check. Run before committing or releasing:
//   npm --prefix cc run check:docs
// Also executed by cc/tests/cli.test.mjs in CI.
import fs from "node:fs";
import path from "node:path";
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

if (problems.length) {
  console.error("docs check failed:");
  for (const problem of problems) console.error("  - " + problem);
  process.exit(1);
}
console.log(`✓ 文档版本一致：${version}（README / README.zh-CN / VERIFICATION / RELEASE-NOTES 共 ${versions.length} 条按版本降序）`);

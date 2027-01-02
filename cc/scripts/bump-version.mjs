#!/usr/bin/env node
// Bump the CC-Purge version in every pinned place at once.
// Usage: node cc/scripts/bump-version.mjs <x.y.z> [--dry-run] [--force]
// After bumping, add the `## <x.y.z>` entry to docs/RELEASE-NOTES.zh-CN.md (newest
// first), update the docs/VERIFICATION.zh-CN.md date line and run
// `npm --prefix cc run check:docs`; this script only syncs numbers.
import fs from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT, REPO_ROOT } from "../src/paths.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");
const next = args.find((arg) => !arg.startsWith("--"));
if (!next || !/^\d+\.\d+\.\d+$/.test(next)) {
  console.error("用法: node cc/scripts/bump-version.mjs <x.y.z> [--dry-run] [--force]");
  process.exit(1);
}

const constantsPath = path.join(PACKAGE_ROOT, "src", "constants.mjs");
const current = /export const VERSION = "([^"]+)";/.exec(fs.readFileSync(constantsPath, "utf8"))?.[1];
if (!current) { console.error("cannot read VERSION from cc/src/constants.mjs"); process.exit(1); }
if (current === next) { console.error(`version is already ${current}`); process.exit(1); }
const cmp = (a, b) => {
  const A = a.split(".").map(Number); const B = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (A[i] !== B[i]) return A[i] - B[i];
  return 0;
};
if (cmp(next, current) < 0 && !force) { console.error(`refusing to go backwards: ${current} -> ${next} (use --force)`); process.exit(1); }

// [relative file, text to replace, expected occurrences]
const edits = [
  [".claude-plugin/plugin.json", `"version": "${current}"`, 1],
  [".claude-plugin/marketplace.json", `"version": "${current}"`, 1],
  ["cc/package.json", `"version": "${current}"`, 1],
  ["cc/src/constants.mjs", `export const VERSION = "${current}";`, 1],
  ["cc/hooks/mod/register.js", `const MOD_VERSION = "${current}";`, 1],
  ["cc/scripts/integration-smoke.mjs", `"${current}"`, 1],
  ["cc/scripts/integration-smoke.mjs", `CC-Purge Mod ${current}`, 1],
  ["cc/tests/cli.test.mjs", `version: "${current}"`, 1],
  ["README.md", `当前版本 **${current}**`, 1],
  ["README.zh-CN.md", `当前 \`${current}\``, 1],
  ["README.en.md", `Current version **${current}**`, 1],
  ["README.ru.md", `Текущая версия **${current}**`, 1],
  ["docs/VERIFICATION.zh-CN.md", `插件版本：\`cc-purge@${current}\``, 1]
];

const pending = new Map();
for (const [rel, find, expected] of edits) {
  const file = path.join(REPO_ROOT, rel);
  const text = pending.get(file) ?? fs.readFileSync(file, "utf8");
  const count = text.split(find).length - 1;
  if (count !== expected) {
    console.error(`drift: ${rel} has ${count} of ${JSON.stringify(find)} (expected ${expected}); fix it by hand first`);
    process.exit(1);
  }
  pending.set(file, text.split(find).join(find.replace(current, next)));
}

for (const [file, text] of pending) {
  if (!dryRun) fs.writeFileSync(file, text, "utf8");
  console.log(`${dryRun ? "would update" : "updated"} ${path.relative(REPO_ROOT, file)}`);
}
console.log(`${dryRun ? "would bump" : "bumped"} ${current} -> ${next}`);
console.log("next: add the `## " + next + "` entry to docs/RELEASE-NOTES.zh-CN.md, update the docs/VERIFICATION.zh-CN.md date line, run npm --prefix cc run check:docs and npm --prefix cc test");

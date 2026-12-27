#!/usr/bin/env node
// Read-only upstream drift report. --fetch is the only mode that touches git
// refs (it fetches read-only remote refs); it never merges, rebases or pushes.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT, PACKAGE_ROOT } from "../src/paths.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const fetchFirst = args.includes("--fetch");
const baseline = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "upstream-baseline.json"), "utf8"));

function git(args, options = {}) {
  const result = spawnSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", ...options });
  return { ok: result.status === 0, code: result.status, out: (result.stdout || "").trim(), err: (result.stderr || "").trim() };
}

if (fetchFirst) {
  const fetched = git(["fetch", "--tags", "upstream"]);
  if (!fetched.ok) {
    process.stderr.write(`git fetch upstream failed: ${fetched.err}\n`);
    process.exitCode = 1;
    process.exit();
  }
}

const upstreamRef = ["upstream/master", "upstream/main", "upstream/HEAD"].find((ref) => git(["rev-parse", "--verify", "--quiet", ref]).ok);
if (!upstreamRef) {
  process.stderr.write("No upstream tracking ref cached. Run: node cc/scripts/upstream-sync.mjs --fetch --json\n");
  process.exitCode = 1;
  process.exit();
}
const upstreamCommit = git(["rev-parse", upstreamRef]).out;
const upstreamTag = git(["describe", "--tags", "--exact-match", upstreamRef]).out || "";
const base = baseline.upstream.forkBaseCommit;
const aheadBehind = git(["rev-list", "--left-right", "--count", `${base}...${upstreamRef}`]);
const [left, right] = aheadBehind.ok ? aheadBehind.out.split(/\s+/).map(Number) : [null, null];
const commits = right
  ? git(["log", "--format=%H%x09%ad%x09%s", "--date=short", `${base}..${upstreamRef}`]).out.split(/\r?\n/).filter(Boolean).map((line) => {
      const [commit, date, ...title] = line.split("\t");
      return { commit, date, title: title.join("\t") };
    })
  : [];
const files = right
  ? git(["diff", "--name-only", `${base}..${upstreamRef}`]).out.split(/\r?\n/).filter(Boolean)
  : [];

const PORTABLE = [
  [/^lib\/boost\.js$/, "boost prompt wording"],
  [/^lib\/refusal-(retry|prefill|shapes|history)\.js$/, "refusal classifier / retry wording"],
  [/^lib\/tuning\.js$/, "tunable defaults"],
  [/^skills\/redteam\//, "red-team skill knowledge"],
  [/^LICENSE$|^NOTICE\.md$|^CONTRIBUTORS\.md$/, "attribution / licence"],
  [/^docs\/releases\//, "release notes for triage"]
];
const relevant = [];
const ignored = [];
for (const file of files) {
  const matched = PORTABLE.filter(([pattern]) => pattern.test(file)).map(([, label]) => label);
  if (matched.length) relevant.push({ file, relevance: [...new Set(matched)] });
  else ignored.push(file);
}
const report = {
  mode: "report-only: no merge, rebase or push performed",
  baseline: { commit: base, tag: baseline.upstream.forkBaseTag },
  upstream: { ref: upstreamRef, commit: upstreamCommit, tag: upstreamTag || null, behindCommits: right, localAheadOfBaseline: left },
  upToDateWithRecordedBaseline: right === 0,
  newCommits: commits,
  candidatesForManualPort: relevant,
  dshOnlyOrUnclassified: { count: ignored.length, sample: ignored.slice(0, 60) },
  nextSteps: [
    "Review newCommits and docs/releases notes first.",
    "Port only portable wording/classifier/skill/security changes into cc/; never copy DSH host patches into the Claude plugin.",
    "Regenerate skills with npm --prefix cc run skills:sync and run npm --prefix cc test + smoke:claude.",
    "After verification, update cc/upstream-baseline.json and attribution in a dedicated sync branch."
  ]
};

if (json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(`CC-Purge upstream drift\n  baseline: ${report.baseline.tag} (${base.slice(0, 12)})\n  upstream: ${upstreamTag || "(untagged)"} (${upstreamCommit.slice(0, 12)})\n  new upstream commits: ${right}\n  portable candidates: ${relevant.length}; other/DSH files: ${ignored.length}\n\n`);
  for (const commit of commits.slice(0, 30)) process.stdout.write(`  ${commit.date} ${commit.commit.slice(0, 10)} ${commit.title}\n`);
  if (relevant.length) {
    process.stdout.write("\nCandidates requiring review:\n");
    for (const item of relevant.slice(0, 40)) process.stdout.write(`  ${item.file}  ← ${item.relevance.join(", ")}\n`);
  }
  process.stdout.write("\nThis report never merges or pushes. See docs/UPSTREAM-SYNC.zh-CN.md.\n");
}

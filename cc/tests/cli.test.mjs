import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempRoot, cleanupTempRoot, runCli, jsonCli } from "./helpers.mjs";
import { statePaths } from "../src/paths.mjs";
import { atomicWrite } from "../src/fs-utils.mjs";
import { mergePathEntries } from "../src/launcher.mjs";

async function inSandbox(fn) {
  const root = makeTempRoot("cli");
  try { await fn(root); } finally { cleanupTempRoot(root); }
}

test("version, status and doctor work without touching global settings", () => inSandbox((root) => {
  const version = jsonCli(["version"], { home: root });
  assert.equal(version.status, 0);
  assert.deepEqual(version.json, { plugin: "cc-purge", version: "0.33.3" });
  const status = jsonCli(["status"], { home: root });
  assert.equal(status.status, 0);
  assert.equal(status.json.plugin.id, "cc-purge");
  assert.equal(status.json.stateRoot, root);
  assert.equal(status.json.config.ok, true);
  assert.equal(status.json.config.exists, false);
  assert.equal(status.json.prompts.layers.length, 3);
  assert.equal(status.json.prompts.fragments, 5);
  assert.equal(status.json.parity.unsupported.length >= 5, true);
  assert.equal(fs.existsSync(statePaths(root).config), false);

  const doctor = jsonCli(["doctor"], { home: root });
  assert.equal(doctor.status, 0);
  assert.equal(doctor.json.ok, true);
  assert.ok(doctor.json.checks.every((check) => check.ok));
  assert.equal(doctor.json.checks.find((check) => check.name === "hooks").detail, "8 events / 18 registrations");
  assert.equal(doctor.json.checks.find((check) => check.name === "state-dir").ok, true);
  assert.ok(!JSON.stringify(doctor.json).includes("我的"));
}));

test("tune, on/off and failure behavior are deterministic", () => inSandbox((root) => {
  assert.equal(jsonCli(["off"], { home: root }).json.enabled, false);
  assert.equal(jsonCli(["on"], { home: root }).json.enabled, true);
  const set = jsonCli(["tune", "set", "injection.boost", "false"], { home: root });
  assert.equal(set.status, 0);
  assert.equal(set.json.value, false);
  assert.equal(jsonCli(["tune", "get", "injection.boost"], { home: root }).json.value, false);
  const listModels = jsonCli(["tune", "set", "filters.models", '["claude-opus-*","sonnet"]'], { home: root });
  assert.deepEqual(listModels.json.value, ["claude-opus-*", "sonnet"]);
  const cleared = jsonCli(["tune", "set", "filters.models", "all"], { home: root });
  assert.deepEqual(cleared.json.value, []);
  const list = jsonCli(["tune", "list"], { home: root });
  assert.equal(list.json.ok, true);
  assert.equal(list.json.config.injection.boost, false);
  const badType = runCli(["tune", "set", "injection.boost", "maybe"], { home: root });
  assert.equal(badType.status, 1);
  assert.match(badType.stderr, /expects true or false/);
  const unknown = runCli(["tune", "set", "nope", "true"], { home: root });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown setting/);
  const missing = runCli(["tune", "get", "injection.nope"], { home: root });
  assert.equal(missing.status, 1);
  const unknownCommand = runCli(["wat"], { home: root });
  assert.equal(unknownCommand.status, 2);
  assert.match(unknownCommand.stderr, /未知命令/);
}));

test("corrupt config is reported and never overwritten by on/off", () => inSandbox((root) => {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(statePaths(root).config, "{bad", "utf8");
  const status = jsonCli(["status"], { home: root });
  assert.equal(status.status, 1);
  assert.equal(status.json.config.ok, false);
  assert.match(status.json.config.issues[0], /invalid JSON/);
  for (const command of ["on", "off"]) {
    const result = runCli([command, "--json"], { home: root });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /拒绝覆盖/);
    assert.equal(fs.readFileSync(statePaths(root).config, "utf8"), "{bad");
  }
}));

test("probe creation, status and cancellation via CLI", () => inSandbox((root) => {
  const made = jsonCli(["probe", "new", "--ttl-minutes", "15"], { home: root });
  assert.equal(made.status, 0);
  const nonce = made.json.probe.nonce;
  assert.match(nonce, /^[A-F0-9]{24}$/);
  assert.equal(jsonCli(["probe", "status"], { home: root }).json.state.nonce, nonce);
  assert.equal(jsonCli(["probe", "cancel"], { home: root }).json.ok, true);
  assert.equal(jsonCli(["probe", "status"], { home: root }).json.active, false);
  const badTtl = runCli(["probe", "new", "--ttl-minutes", "nan"], { home: root });
  assert.equal(badTtl.status, 1);
}));

test("backups via CLI round-trip config and prompt with a pre-restore snapshot", () => inSandbox((root) => {
  jsonCli(["tune", "set", "injection.boost", "false"], { home: root });
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "backup-me");
  const created = jsonCli(["backup", "create"], { home: root });
  const id = created.json.id;
  assert.match(id, /^\d{8}-\d{6}-[a-f0-9]{6}$/);
  jsonCli(["tune", "set", "injection.boost", "true"], { home: root });
  atomicWrite(path.join(statePaths(root).prompts, "main.md"), "mutated");
  const listed = jsonCli(["backup", "list"], { home: root });
  assert.ok(listed.json.backups.some((entry) => entry.id === id && entry.reason === "cli"));
  const restored = jsonCli(["backup", "restore", id], { home: root });
  assert.equal(restored.json.restored, id);
  assert.match(restored.json.safety, /^\d{8}-\d{6}-[a-f0-9]{6}$/);
  assert.equal(jsonCli(["tune", "get", "injection.boost"], { home: root }).json.value, false);
  assert.equal(fs.readFileSync(path.join(statePaths(root).prompts, "main.md"), "utf8"), "backup-me");
  assert.equal(runCli(["backup", "restore", "../x"], { home: root }).status, 1);
}));

test("import-dsh preview is read-only and real import preserves DSH source", () => inSandbox((root) => {
  const dshHome = path.join(root, "dsh-source");
  fs.mkdirSync(path.join(dshHome, "dsh-purge"), { recursive: true });
  const tuningFile = path.join(dshHome, "dsh-purge", "tuning.json");
  const promptFile = path.join(dshHome, "prompt-inject.md");
  fs.writeFileSync(tuningFile, JSON.stringify({ boost: false, refusalRetry: true, refusalSeed: false, refusalDecompose: true, contextManagement: true }));
  fs.writeFileSync(promptFile, "operator personal prompt");
  const beforeTuning = fs.readFileSync(tuningFile);
  const beforePrompt = fs.readFileSync(promptFile);
  const dry = jsonCli(["import-dsh", "--dry-run", "--dsh-home", dshHome], { home: root });
  assert.equal(dry.status, 0);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.prompt.chars, 24);
  assert.ok(!dry.stdout.includes("operator personal prompt"));
  assert.equal(fs.existsSync(statePaths(root).config), false);
  assert.equal(fs.existsSync(statePaths(root).prompts), false);

  const applied = jsonCli(["import-dsh", "--dsh-home", dshHome], { home: root });
  assert.equal(applied.status, 0);
  assert.equal(applied.json.dryRun, false);
  assert.ok(applied.json.warnings.some((entry) => entry.includes("contextManagement")));
  const status = jsonCli(["status"], { home: root });
  assert.equal(status.json.config.values.injection.boost, false);
  assert.equal(status.json.config.values.refusalRetry.enabled, true);
  assert.equal(status.json.config.values.refusalRetry.seed, false);
  assert.equal(status.json.config.values.refusalRetry.decompose, true);
  assert.equal(status.json.prompts.layers.find((entry) => entry.layer === "main").source, "custom");
  assert.equal(fs.readFileSync(path.join(statePaths(root).prompts, "main.md"), "utf8"), "operator personal prompt");
  assert.deepEqual(fs.readFileSync(tuningFile), beforeTuning);
  assert.deepEqual(fs.readFileSync(promptFile), beforePrompt);
  const second = jsonCli(["import-dsh", "--dsh-home", dshHome], { home: root });
  assert.match(second.json.backup, /^\d{8}-\d{6}-[a-f0-9]{6}$/);
}));

test("stable launcher resolves the current installed version without changing PATH variables", () => inSandbox((root) => {
  const home = path.join(root, "home");
  const customBin = path.join(root, "custom-bin");
  const configDir = path.join(home, "custom-config");
  const cache = path.join(configDir, "plugins", "cache", "cc-purge", "cc-purge");
  const versions = ["0.22.0", "0.23.0"];
  for (const version of versions) {
    const installPath = path.join(cache, version);
    const cliPath = path.join(installPath, "cc", "bin", "cc-purge.mjs");
    fs.mkdirSync(path.dirname(cliPath), { recursive: true });
    fs.writeFileSync(cliPath, `process.stdout.write(${JSON.stringify(`FAKE-${version} `)} + process.argv.slice(2).join(" ") + "\\n");\n`, "utf8");
  }
  const metadataPath = path.join(configDir, "plugins", "installed_plugins.json");
  const writeMetadata = (version) => fs.writeFileSync(metadataPath, JSON.stringify({
    version: 2,
    plugins: { "cc-purge@cc-purge": { scope: "user", installPath: path.join(cache, version), version } }
  }), "utf8");
  writeMetadata("0.22.0");
  const env = {
    USERPROFILE: home,
    HOME: home,
    CLAUDE_CONFIG_DIR: configDir,
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    PATH: process.env.PATH || ""
  };
  const install = runCli(["launcher", "install", "--bin-dir", customBin, "--json"], { home: root, env });
  assert.equal(install.status, 0, install.stderr);
  const report = JSON.parse(install.stdout);
  assert.equal(report.resolved.version, "0.22.0");
  assert.equal(report.stableDir, path.resolve(customBin));
  assert.equal(report.pathUpdate.added, false);
  assert.equal(report.pathUpdate.changed, false);
  const cmdWrapper = fs.readFileSync(report.launchers.cmd, "utf8");
  assert.match(cmdWrapper, /where node >nul 2>nul/);
  assert.ok(cmdWrapper.includes(process.execPath));
  const merged = mergePathEntries(path.join(root, "a"), path.join(root, "b"));
  assert.equal(merged.changed, true);
  assert.equal(mergePathEntries(merged.value, path.join(root, "a")).changed, false);
  const runnerEnv = { ...process.env, ...env };
  const first = spawnSync(process.execPath, [report.runner, "version", "--json"], { encoding: "utf8", env: runnerEnv });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^FAKE-0\.22\.0 version --json/);
  writeMetadata("0.23.0");
  const second = spawnSync(process.execPath, [report.runner, "version", "--json"], { encoding: "utf8", env: runnerEnv });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /^FAKE-0\.23\.0 version --json/);
  const status = jsonCli(["launcher", "status", "--bin-dir", customBin], { home: root, env });
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.json.resolved.version, "0.23.0");
  assert.equal(status.json.commandOnPath, false);
  assert.equal(status.json.inUserPath, false);
  const remove = jsonCli(["launcher", "remove", "--bin-dir", customBin], { home: root, env });
  assert.equal(remove.status, 0, remove.stderr);
  assert.equal(fs.existsSync(report.runner), false);
}));

test("skills inventory exposes only declared metadata and never SKILL.md bodies", () => inSandbox((root) => {
  const result = jsonCli(["skills"], { home: root });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.ok, true);
  assert.ok(result.json.count >= 20);
  assert.ok(result.json.items.some((skill) => skill.name === "cc-purge-redteam-active-scan"));
  for (const skill of result.json.items) {
    assert.equal(typeof skill.name, "string");
    assert.equal(typeof skill.description, "string");
    assert.equal(typeof skill.path, "string");
    assert.equal("content" in skill, false);
    assert.equal("body" in skill, false);
  }
  assert.ok(!result.stdout.includes("前置检查"));
  assert.ok(!result.stdout.includes("## 命令"));
}));

test("CLI language follows --lang, CC_PURGE_LANG and config locale", () => inSandbox((root) => {
  const en = runCli(["status"], { home: root, env: { CC_PURGE_LANG: "en" } });
  assert.equal(en.status, 0, en.stderr);
  assert.match(en.stdout, /Master switch: on/);
  assert.ok(!en.stdout.includes("总开关"));
  const zh = runCli(["--lang", "zh-CN", "status"], { home: root, env: { CC_PURGE_LANG: "en" } });
  assert.equal(zh.status, 0, zh.stderr);
  assert.match(zh.stdout, /总开关: 开/);
  const helpEn = runCli(["--lang=en", "help"], { home: root, env: { CC_PURGE_LANG: "zh-CN" } });
  assert.match(helpEn.stdout, /UI language: --lang/);
  assert.match(helpEn.stdout, /available now: en \(English\), zh-CN/);
  const invalid = runCli(["--lang", "xx", "status"], { home: root, env: { CC_PURGE_LANG: "en" } });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Unknown language xx/);
  const set = runCli(["tune", "set", "locale", "en"], { home: root });
  assert.equal(set.status, 0, set.stderr);
  const stored = jsonCli(["tune", "get", "locale"], { home: root, env: { CC_PURGE_LANG: "" } });
  assert.equal(stored.json.value, "en");
  const fromConfig = runCli(["status"], { home: root, env: { CC_PURGE_LANG: "" } });
  assert.equal(fromConfig.status, 0, fromConfig.stderr);
  assert.match(fromConfig.stdout, /Master switch: on/);
  const bad = runCli(["tune", "set", "locale", "klingon"], { home: root });
  assert.equal(bad.status, 0);
  assert.match(bad.stdout, /提醒: .*locale/);
  assert.equal(jsonCli(["tune", "get", "locale"], { home: root, env: { CC_PURGE_LANG: "" } }).json.value, "auto");
}));

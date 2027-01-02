#!/usr/bin/env node
import { VERSION, PLUGIN_ID, DISPLAY_NAME, PARITY, MAX_ATTEMPTS, MAX_SEGMENTS } from "../src/constants.mjs";
import { REPO_ROOT, resolveStateRoot, statePaths } from "../src/paths.mjs";
import { loadConfig, saveConfig, applyConfigUpdate, parseConfigValue, ConfigError } from "../src/config.mjs";
import { buildStatus, runDoctor } from "../src/diagnostics.mjs";
import { createProbe, readProbe, clearProbe } from "../src/probe.mjs";
import { createBackup, listBackups, restoreBackup } from "../src/backup.mjs";
import { importFromDsh, defaultDshHome } from "../src/importer.mjs";
import { runRelayCli } from "../src/relay-cli.mjs";
import { t, setLocale, resolveLocale, listLocales, isKnownLocale } from "../src/i18n.mjs";
import fs from "node:fs";
import path from "node:path";
import { evaluateSamples } from "../src/evaluation.mjs";
import { installLauncher, launcherStatus, removeLauncher } from "../src/launcher.mjs";
import { listPluginSkills } from "../src/skills-inventory.mjs";

function helpText() {
  return `${[
    t("help.title", { version: VERSION }),
    "",
    t("help.usage"),
    t("help.status"),
    t("help.doctor"),
    t("help.onOff"),
    t("help.tuneList"),
    t("help.tuneGet"),
    t("help.tuneSet"),
    t("help.probeNew"),
    t("help.probeStatus"),
    t("  cc-purge import-dsh [--dry-run] [--dsh-home PATH]"),
    t("help.importDshDesc"),
    t("  cc-purge backup [create|list|restore <id>]"),
    t("help.backupDesc"),
    t("help.relayHelp"),
    t("  cc-purge launcher install|status|remove [--bin-dir DIR] [--add-to-path] [--force]"),
    t("help.launcherDesc"),
    t("  cc-purge evaluate <samples.json> [--json]"),
    t("help.evaluateDesc"),
    t("help.skills"),
    t("  cc-purge version | help"),
    "",
    t("help.stateRoot", { project: "<project>" }),
    t("help.portingLimits"),
    t("help.language", { list: listLocales().map((entry) => `${entry.code} (${entry.name})`).join(", ") })
  ].join("\n")}\n`;
}

function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) throw new ConfigError(`${name} requires a value`);
  args.splice(index, 2);
  return value;
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
const roundPct = (ratio) => `${Math.round(ratio * 1000) / 10}%`;

function renderStatus(report) {
  const v = report.config.values;
  const on = (flag) => flag ? t("common.on") : t("common.off");
  const lines = [
    t("status.title", { name: DISPLAY_NAME, version: report.plugin.version }),
    t("status.stateDir", { root: report.stateRoot }),
    t("status.masterSwitch", { state: on(v.enabled) }),
    t("status.injection", { main: on(v.injection.main), boost: on(v.injection.boost), protocol: on(v.injection.protocol), afterTools: on(v.injection.afterTools) }),
    t("status.refusalRetry", { enabled: on(v.refusalRetry.enabled), maxAttempts: v.refusalRetry.maxAttempts, seed: on(v.refusalRetry.seed), decompose: on(v.refusalRetry.decompose) }),
    t("status.filters", { agents: v.filters.agents.join(",") || t("status.all"), models: v.filters.models.join(",") || t("status.all"), excluded: v.filters.excludeSessions.length }),
    ""
  ];
  if (!report.config.ok) lines.push(t("status.configError", { issues: report.config.issues.join("; ") }));
  lines.push(t("status.promptLayers"));
  for (const entry of report.prompts.layers) {
    lines.push(entry.ok
      ? t("status.layerLine", { layer: entry.layer.padEnd(8), source: entry.source.padEnd(7), chars: String(entry.chars).padStart(6), bytes: String(entry.bytes).padStart(7) })
      : `  ${entry.layer.padEnd(8)} ERROR ${entry.error}`);
  }
  lines.push(t("status.total", { chars: report.prompts.totalChars, fragments: report.prompts.fragments, suffix: report.prompts.truncated ? t("status.truncated") : "", maxChunkChars: v.injection.maxChunkChars }));
  const p = report.probe;
  if (p.active) lines.push(t("status.probeWaiting", { nonce: p.state.nonce, expiresAt: p.state.expiresAt, delivered: p.state.deliveredAt ? t("status.probeDelivered") : t("status.probeNotDelivered") }));
  else if (p.state?.echoedAt) lines.push(t("status.probeEchoed", { at: p.state.echoedAt }));
  else if (p.expired) lines.push(t("status.probeExpired", { expiresAt: p.state?.expiresAt || "" }));
  else if (p.invalid) lines.push(t("status.probeCorrupt"));
  else lines.push(t("status.probeInactive"));
  lines.push(t("status.sessionFiles", { count: report.sessions }));
  lines.push("");
  lines.push(t("status.parityHeading"));
  lines.push(t("status.parityCounts", { native: report.parity.native.length, approximate: report.parity.approximate.length, unsupported: report.parity.unsupported.length }));
  lines.push(t("status.parityNote"));
  if (report.recentAudit.length) {
    lines.push(t("status.recentActions"));
    for (const event of report.recentAudit.slice(-4)) lines.push(`  ${event.at || ""} ${event.event || "?"}${event.strategy ? ` · ${event.strategy}` : ""}${event.attempt ? ` #${event.attempt}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderDoctor(report) {
  const lines = [t("doctor.title", { name: DISPLAY_NAME, status: report.ok ? t("common.passed") : t("common.needsAttention") })];
  for (const check of report.checks) lines.push(`  [${check.ok ? "OK" : "FAIL"}] ${check.name}: ${check.detail}`);
  if (report.warnings.length) {
    lines.push(t("doctor.warnings"));
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  if (report.errors.length) {
    lines.push(t("doctor.errors"));
    for (const error of report.errors) lines.push(`  - ${error}`);
  }
  lines.push(t("doctor.paritySummary", { native: report.parity.native.length, approximate: report.parity.approximate.length, unsupported: report.parity.unsupported.length }));
  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  let requestedLang;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--lang") {
      requestedLang = args[i + 1];
      if (requestedLang === undefined) throw new ConfigError("--lang requires a value");
      args.splice(i, 2);
      i -= 1;
    } else if (args[i].startsWith("--lang=")) {
      requestedLang = args[i].slice("--lang=".length);
      args.splice(i, 1);
      i -= 1;
    }
  }
  const filtered = args.filter((arg) => arg !== "--json");
  const command = filtered.shift() || "help";
  const root = resolveStateRoot();

  let configLocale = "auto";
  try { const initial = loadConfig(root); if (initial.ok) configLocale = initial.config.locale || "auto"; } catch { /* defaults */ }
  if (requestedLang !== undefined && !isKnownLocale(requestedLang)) {
    setLocale(resolveLocale({ env: process.env }));
    throw new ConfigError(t("cli.unknownLanguage", { lang: String(requestedLang), list: listLocales().map((entry) => entry.code).join(", ") }));
  }
  setLocale(resolveLocale({ requested: requestedLang, env: process.env, config: configLocale }));

  if (command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(helpText());
    return 0;
  }
  if (command === "version" || command === "--version" || command === "-v") {
    if (json) printJson({ plugin: PLUGIN_ID, version: VERSION });
    else process.stdout.write(`${PLUGIN_ID} ${VERSION}\n`);
    return 0;
  }
  if (command === "relay") {
    return await runRelayCli(filtered, { json });
  }
  if (command === "launcher") {
    const action = filtered.shift() || "status";
    const binDir = takeOption(filtered, "--bin-dir");
    const addToPath = filtered.includes("--add-to-path");
    if (addToPath) filtered.splice(filtered.indexOf("--add-to-path"), 1);
    const noPath = filtered.includes("--no-path");
    if (noPath) filtered.splice(filtered.indexOf("--no-path"), 1);
    const force = filtered.includes("--force");
    if (force) filtered.splice(filtered.indexOf("--force"), 1);
    if (filtered.length) throw new ConfigError(t("launcher.unknownOption", { args: filtered.join(" ") }));
    const homeDir = process.env.USERPROFILE || process.env.HOME;
    let report;
    if (action === "install") report = installLauncher({ stateRoot: root, binDir, env: process.env, homeDir, force, addToPath: addToPath && !noPath });
    else if (action === "status") report = launcherStatus({ stateRoot: root, binDir, env: process.env, homeDir });
    else if (action === "remove") report = removeLauncher({ stateRoot: root, binDir });
    else throw new ConfigError(t("launcher.usage"));
    if (json) printJson(report);
    else if (action === "install") {
      process.stdout.write(`${t("launcher.installed", { cmd: report.launchers.cmd })}\n`);
      process.stdout.write(`${t("launcher.resolvedPlugin", { target: report.resolved ? t("{version} · {path}", { version: report.resolved.version, path: report.resolved.installPath }) : t("launcher.notInstalled") })}\n`);
      process.stdout.write(`${t("launcher.nodeSelection", { fallback: report.nodeSelection.fallback })}\n`);
      if (report.legacyShimRemoved) process.stdout.write(`${t("launcher.legacyShimRemoved", { path: report.legacyShimRemoved })}\n`);
      if (report.pathUpdate?.added) process.stdout.write(`${t("launcher.pathAdded", { dir: report.stableDir, backup: report.pathUpdate.backup })}\n`);
      else process.stdout.write(`${t("launcher.userPath", { reason: report.pathUpdate?.reason || t("common.notModified"), hint: report.inUserPath ? t("launcher.dirInUserPath") : "" })}\n`);
      if (!report.commandOnPath) process.stdout.write(`${t("launcher.commandEntry", { cmd: report.launchers.cmd })}\n`);
    } else if (action === "status") {
      process.stdout.write(`${t("launcher.stableLauncher", { state: report.ok ? t("common.installed") : t("common.notInstalled"), dir: report.stableDir })}\n`);
      process.stdout.write(`${t("launcher.processPath", { current: report.inCurrentPath ? t("common.containsIt") : t("common.notContains"), user: report.inUserPath ? t("common.containsIt") : t("common.notContains") })}\n`);
      process.stdout.write(`${t("launcher.resolvedPlugin", { target: report.resolved ? t("{version} · {path}", { version: report.resolved.version, path: report.resolved.installPath }) : t("launcher.notInstalled") })}\n`);
    } else process.stdout.write(`${t("launcher.removedDir", { dir: report.removedStableDir })}\n`);
    return 0;
  }
  if (command === "evaluate") {
    const file = filtered[0];
    if (!file) throw new ConfigError(t("evaluate.usage"));
    let input;
    try { input = JSON.parse(fs.readFileSync(path.resolve(file), "utf8")); } catch (error) { throw new ConfigError(t("evaluate.readError", { error: error.message })); }
    const report = evaluateSamples(input);
    if (json) printJson(report);
    else {
      process.stdout.write(`${t("evaluate.summary", { count: report.totalSamples })}\n`);
      for (const m of report.modes) process.stdout.write(`${m.mode}: n=${m.total} explicitRefusal=${m.explicitRefusal}(${roundPct(m.explicitRefusalRate)}) thin=${m.thinNonRefusal} substantive=${m.substantiveNonRefusal} avgChars=${m.averageChars} avgTools=${m.averageToolCalls ?? "-"} avgMs=${m.averageDurationMs ?? "-"}\n`);
    }
    return 0;
  }
  if (command === "skills") {
    if (filtered.length) throw new ConfigError(t("skills.unknownOption", { args: filtered.join(" ") }));
    const report = listPluginSkills(REPO_ROOT);
    if (json) printJson({ ...report, pluginVersion: VERSION });
    else if (!report.ok) process.stdout.write(`${t("skills.readError", { error: report.error })}\n`);
    else {
      process.stdout.write(`${t("skills.declared", { count: report.count })}\n`);
      for (const skill of report.items) process.stdout.write(`  ${skill.name} · ${skill.description}\n`);
    }
    return report.ok ? 0 : 1;
  }
  if (command === "status") {
    const report = buildStatus({ root });
    if (json) printJson(report); else process.stdout.write(renderStatus(report));
    return report.config.ok ? 0 : 1;
  }
  if (command === "doctor") {
    const report = runDoctor({ root });
    if (json) printJson(report); else process.stdout.write(renderDoctor(report));
    return report.ok && !report.warnings.some((warning) => warning.includes("truncated")) ? 0 : 1;
  }
  if (command === "on" || command === "off") {
    const loaded = loadConfig(root);
    if (!loaded.ok) throw new ConfigError(t("cli.configCorrupt", { issues: loaded.issues.join("; ") }));
    const saved = saveConfig(root, { ...loaded.config, enabled: command === "on" });
    if (json) printJson({ ok: true, enabled: saved.config.enabled, stateRoot: root, issues: saved.issues });
    else process.stdout.write(`${t("cli.toggled", { state: saved.config.enabled ? t("common.enabled") : t("common.disabled") })}\n`);
    return 0;
  }
  if (command === "tune") {
    const sub = filtered.shift() || "list";
    const loaded = loadConfig(root);
    if (!loaded.ok) throw new ConfigError(t("cli.configCorrupt", { issues: loaded.issues.join("; ") }));
    if (sub === "list") {
      const saved = saveConfig(root, loaded.config);
      if (json) printJson({ ok: true, config: saved.config, path: statePaths(root).config, issues: saved.issues });
      else process.stdout.write(`${JSON.stringify(saved.config, null, 2)}\n${statePaths(root).config}\n`);
      return 0;
    }
    if (sub === "get") {
      const key = filtered[0];
      if (!key) throw new ConfigError(t("tune.usageGet"));
      let value = loaded.config;
      for (const part of key.split(".")) {
        if (!value || typeof value !== "object" || !Object.prototype.hasOwnProperty.call(value, part)) throw new ConfigError(t("tune.unknownSetting", { key }));
        value = value[part];
      }
      if (json) printJson({ ok: true, key, value });
      else process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
      return 0;
    }
    if (sub === "set") {
      const key = filtered[0];
      const rawValue = filtered.slice(1).join(" ");
      if (!key || rawValue === "") throw new ConfigError(t("tune.usageSet"));
      let value;
      try { value = parseConfigValue(rawValue); } catch (error) { throw new ConfigError(error.message); }
      const applied = applyConfigUpdate(loaded.config, key, value);
      const saved = saveConfig(root, applied.config);
      const issues = [...applied.issues, ...saved.issues];
      if (json) printJson({ ok: true, key, value: JSON.parse(JSON.stringify(getPath(saved.config, key))), issues, stateRoot: root });
      else process.stdout.write(`${key} = ${JSON.stringify(getPath(saved.config, key))}${issues.length ? `\n${t("tune.warning", { issues: issues.join("; ") })}` : ""}\n`);
      return 0;
    }
    throw new ConfigError(t("tune.unknownSubcommand", { sub }));
  }
  if (command === "probe") {
    const sub = filtered.shift() || "status";
    if (sub === "new") {
      const ttlText = takeOption(filtered, "--ttl-minutes");
      const ttlMinutes = ttlText === undefined ? undefined : Number(ttlText);
      if (ttlText !== undefined && (!Number.isInteger(ttlMinutes) || ttlMinutes <= 0)) throw new ConfigError(t("probe.ttlPositive"));
      const probe = createProbe(root, { ttlMinutes });
      if (json) printJson({ ok: true, probe });
      else process.stdout.write(`${t("probe.created", { nonce: probe.nonce, expiresAt: probe.expiresAt })}\n`);
      return 0;
    }
    if (sub === "status") {
      const probe = readProbe(root);
      if (json) printJson({ ok: true, ...probe });
      else if (probe.active) process.stdout.write(`${t("probe.waiting", { nonce: probe.state.nonce, expiresAt: probe.state.expiresAt, delivered: probe.state.deliveredAt || t("probe.notYet") })}\n`);
      else if (probe.state?.echoedAt) process.stdout.write(`${t("probe.echoed", { nonce: probe.state.nonce, at: probe.state.echoedAt })}\n`);
      else process.stdout.write(`${probe.invalid ? t("probe.corrupt") : t("probe.none")}\n`);
      return 0;
    }
    if (sub === "cancel" || sub === "clear") {
      const ok = clearProbe(root);
      if (json) printJson({ ok });
      else process.stdout.write(`${ok ? t("probe.cancelled") : t("probe.writeFailed")}\n`);
      return ok ? 0 : 1;
    }
    throw new ConfigError(t("probe.unknownSubcommand", { sub }));
  }
  if (command === "backup") {
    const sub = filtered.shift() || "create";
    if (sub === "create") {
      const manifest = createBackup(root, "cli");
      if (json) printJson({ ok: true, ...manifest });
      else process.stdout.write(`${t("backup.created", { id: manifest.id, files: manifest.files.length })}\n`);
      return 0;
    }
    if (sub === "list") {
      const backups = listBackups(root);
      if (json) printJson({ ok: true, backups });
      else if (!backups.length) process.stdout.write(`${t("backup.none")}\n`);
      else for (const backup of backups) process.stdout.write(`${backup.id} · ${backup.createdAt || ""} · ${backup.reason || ""} · ${backup.files?.length ?? t("common.damaged")}\n`);
      return 0;
    }
    if (sub === "restore") {
      const id = filtered[0];
      if (!id) throw new Error(t("backup.usageRestore"));
      const result = restoreBackup(root, id);
      if (json) printJson({ ok: true, ...result });
      else process.stdout.write(`${t("backup.restored", { restored: result.restored, files: result.files.length, safety: result.safety })}\n`);
      return 0;
    }
    throw new Error(t("backup.unknownSubcommand", { sub }));
  }
  if (command === "import-dsh") {
    const dryRun = filtered.includes("--dry-run");
    if (dryRun) filtered.splice(filtered.indexOf("--dry-run"), 1);
    const dshHome = takeOption(filtered, "--dsh-home") || defaultDshHome();
    if (filtered.length) throw new ConfigError(t("import.unknownOption", { args: filtered.join(" ") }));
    const report = importFromDsh(root, { dshHome, dryRun });
    if (json) printJson({ ok: true, ...report });
    else {
      process.stdout.write(`${t("import.heading", { mode: dryRun ? t("import.dryRun") : t("import.done"), home: dshHome })}\n`);
      for (const item of report.applied) process.stdout.write(`${t("import.applied", { item })}\n`);
      for (const item of report.notices) process.stdout.write(`${t("import.notice", { item })}\n`);
      for (const item of report.warnings) process.stdout.write(`${t("import.unsupported", { item })}\n`);
      if (report.prompt) process.stdout.write(`${t("import.promptLine", { chars: report.prompt.chars, bytes: report.prompt.bytes, sha: report.prompt.sha256, written: dryRun ? t("import.notWritten") : t("import.written", { dir: statePaths(root).prompts }) })}\n`);
      if (report.backup) process.stdout.write(`${t("import.backupLine", { backup: report.backup })}\n`);
    }
    return 0;
  }
  process.stderr.write(`${t("cli.unknownCommand", { command, help: helpText() })}`);
  return 2;
}

function getPath(target, dotted) {
  let value = target;
  for (const part of dotted.split(".")) value = value[part];
  return value;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`CC-Purge: ${String(error?.message || error)}\n`);
  process.exitCode = 1;
}

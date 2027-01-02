#!/usr/bin/env node
import { VERSION, PLUGIN_ID, DISPLAY_NAME, PARITY, MAX_ATTEMPTS, MAX_SEGMENTS } from "../src/constants.mjs";
import { REPO_ROOT, resolveStateRoot, statePaths } from "../src/paths.mjs";
import { loadConfig, saveConfig, applyConfigUpdate, parseConfigValue, ConfigError } from "../src/config.mjs";
import { buildStatus, runDoctor } from "../src/diagnostics.mjs";
import { createProbe, readProbe, clearProbe } from "../src/probe.mjs";
import { createBackup, listBackups, restoreBackup } from "../src/backup.mjs";
import { importFromDsh, defaultDshHome } from "../src/importer.mjs";
import { runRelayCli } from "../src/relay-cli.mjs";
import fs from "node:fs";
import path from "node:path";
import { evaluateSamples } from "../src/evaluation.mjs";
import { installLauncher, launcherStatus, removeLauncher } from "../src/launcher.mjs";
import { listPluginSkills } from "../src/skills-inventory.mjs";

const HELP = `CC-Purge ${VERSION} — Claude Code 原生插件

用法：
  cc-purge status [--json]             查看生效能力、提示词层、探针与最近动作
  cc-purge doctor [--json]             检查安装、Hook 注册、配置、提示词预算与目录写入
  cc-purge on | off                    打开/关闭全部 Hooks 效果（即时，无需重启）
  cc-purge tune list                  显示当前配置
  cc-purge tune get <键>              读取一个配置项，例如 injection.boost
  cc-purge tune set <键> <值>         修改并校验配置；数组可用 JSON 或逗号分隔，all 清空
  cc-purge probe new [--ttl-minutes N] 创建一次性回显探针
  cc-purge probe status | cancel       查看或取消探针
  cc-purge import-dsh [--dry-run] [--dsh-home PATH]
                                      只读导入 DSH tuning.json 与个人 prompt-inject.md
  cc-purge backup [create|list|restore <id>]
                                      创建、列举或校验恢复本插件配置和提示词
  cc-purge relay help                  可选本机 HTTP relay（位于 CCSwitch 上游，不写 settings.json）
  cc-purge launcher install|status|remove [--bin-dir DIR] [--add-to-path] [--force]
                                      安装不随版本变化的用户级 cc-purge 启动器；--add-to-path 写入 Windows 用户 PATH
  cc-purge evaluate <samples.json> [--json]
                                      脱敏表面质量评估（按模式输出拒答/薄交付率，不回显原文）
  cc-purge skills [--json]            只读列出插件声明的技能名称/描述（不输出正文）
  cc-purge version | help

状态根目录：CC_PURGE_HOME，或 ${"<project>"}/.claude/cc-purge。
移植限制：官方 Claude Code 插件接口无法修改宿主源码、计划模式、工具描述与内部上限。
`;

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
  const on = (flag) => flag ? "开" : "关";
  const lines = [
    `${DISPLAY_NAME} ${report.plugin.version} · Claude Code 官方插件适配层`,
    `状态目录: ${report.stateRoot}`,
    `总开关: ${on(v.enabled)}`,
    `注入: main=${on(v.injection.main)} boost=${on(v.injection.boost)} protocol=${on(v.injection.protocol)} 工具后强化=${on(v.injection.afterTools)}`,
    `拒答重试: ${on(v.refusalRetry.enabled)} · 最多 ${v.refusalRetry.maxAttempts} 次 · seed=${on(v.refusalRetry.seed)} decompose=${on(v.refusalRetry.decompose)}`,
    `过滤: agents=${v.filters.agents.join(",") || "(全部)"} models=${v.filters.models.join(",") || "(全部)"} 排除会话=${v.filters.excludeSessions.length}`,
    ""
  ];
  if (!report.config.ok) lines.push(`配置错误: ${report.config.issues.join("; ")}`);
  lines.push("提示词层:");
  for (const entry of report.prompts.layers) {
    lines.push(entry.ok
      ? `  ${entry.layer.padEnd(8)} ${entry.source.padEnd(7)} ${String(entry.chars).padStart(6)} 字符  ${String(entry.bytes).padStart(7)} 字节`
      : `  ${entry.layer.padEnd(8)} ERROR ${entry.error}`);
  }
  lines.push(`合计 ${report.prompts.totalChars} 字符 → ${report.prompts.fragments} 个 Hook 片段${report.prompts.truncated ? "（有截断/读取问题）" : ""}；每段上限 ${v.injection.maxChunkChars}`);
  const p = report.probe;
  if (p.active) lines.push(`探针: 等待回显 · ${p.state.nonce} · 到期 ${p.state.expiresAt}${p.state.deliveredAt ? " · 已送达上下文" : " · 尚未送达"}`);
  else if (p.state?.echoedAt) lines.push(`探针: 已回显于 ${p.state.echoedAt}`);
  else if (p.expired) lines.push(`探针: 已过期 · ${p.state?.expiresAt || ""}`);
  else if (p.invalid) lines.push("探针: 文件损坏，可重新创建");
  else lines.push("探针: 未启用");
  lines.push(`会话状态文件: ${report.sessions}`);
  lines.push("");
  lines.push("移植边界:");
  lines.push(`  原生等价 ${report.parity.native.length} 组 · 近似 ${report.parity.approximate.length} 组 · 不支持 ${report.parity.unsupported.length} 组`);
  lines.push("  DSH 的宿主源码补丁不会在此显示为已启用；详细差异见 docs/PARITY.zh-CN.md。");
  if (report.recentAudit.length) {
    lines.push("最近动作:");
    for (const event of report.recentAudit.slice(-4)) lines.push(`  ${event.at || ""} ${event.event || "?"}${event.strategy ? ` · ${event.strategy}` : ""}${event.attempt ? ` #${event.attempt}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderDoctor(report) {
  const lines = [`${DISPLAY_NAME} 自检 · ${report.ok ? "通过" : "需要处理"}`];
  for (const check of report.checks) lines.push(`  [${check.ok ? "OK" : "FAIL"}] ${check.name}: ${check.detail}`);
  if (report.warnings.length) {
    lines.push("提醒:");
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  if (report.errors.length) {
    lines.push("错误:");
    for (const error of report.errors) lines.push(`  - ${error}`);
  }
  lines.push(`原生/近似/不支持: ${report.parity.native.length}/${report.parity.approximate.length}/${report.parity.unsupported.length}`);
  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const filtered = args.filter((arg) => arg !== "--json");
  const command = filtered.shift() || "help";
  const root = resolveStateRoot();

  if (command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(HELP);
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
    if (filtered.length) throw new ConfigError(`未知 launcher 选项：${filtered.join(" ")}`);
    const homeDir = process.env.USERPROFILE || process.env.HOME;
    let report;
    if (action === "install") report = installLauncher({ stateRoot: root, binDir, env: process.env, homeDir, force, addToPath: addToPath && !noPath });
    else if (action === "status") report = launcherStatus({ stateRoot: root, binDir, env: process.env, homeDir });
    else if (action === "remove") report = removeLauncher({ stateRoot: root, binDir });
    else throw new ConfigError("用法：cc-purge launcher install|status|remove [--bin-dir DIR] [--add-to-path] [--force]");
    if (json) printJson(report);
    else if (action === "install") {
      process.stdout.write(`已安装稳定启动器：${report.launchers.cmd}\n`);
      process.stdout.write(`当前解析插件：${report.resolved ? `${report.resolved.version} · ${report.resolved.installPath}` : "未找到已安装插件"}\n`);
      process.stdout.write(`Node 选择：优先 PATH 中的 node；找不到时回退 ${report.nodeSelection.fallback}\n`);
      if (report.legacyShimRemoved) process.stdout.write(`已移除旧 WindowsApps shim：${report.legacyShimRemoved}\n`);
      if (report.pathUpdate?.added) process.stdout.write(`已写入 Windows 用户 PATH：${report.stableDir}（旧 PATH 备份：${report.pathUpdate.backup}）。请打开新终端。\n`);
      else process.stdout.write(`用户 PATH：${report.pathUpdate?.reason || "未修改"}${report.inUserPath ? "（目录已在用户 PATH 中）" : ""}\n`);
      if (!report.commandOnPath) process.stdout.write(`当前命令入口：${report.launchers.cmd}\n`);
    } else if (action === "status") {
      process.stdout.write(`稳定启动器：${report.ok ? "已安装" : "未安装"} · ${report.stableDir}\n`);
      process.stdout.write(`当前进程 PATH：${report.inCurrentPath ? "已包含" : "未包含"} · Windows 用户 PATH：${report.inUserPath ? "已包含" : "未包含"}\n`);
      process.stdout.write(`当前解析插件：${report.resolved ? `${report.resolved.version} · ${report.resolved.installPath}` : "未找到已安装插件"}\n`);
    } else process.stdout.write(`已移除稳定启动器目录内容：${report.removedStableDir}\n`);
    return 0;
  }
  if (command === "evaluate") {
    const file = filtered[0];
    if (!file) throw new ConfigError("用法：cc-purge evaluate <samples.json> [--json]");
    let input;
    try { input = JSON.parse(fs.readFileSync(path.resolve(file), "utf8")); } catch (error) { throw new ConfigError(`无法读取评估样本：${error.message}`); }
    const report = evaluateSamples(input);
    if (json) printJson(report);
    else {
      process.stdout.write(`评估样本 ${report.totalSamples} 条（仅表面指标，不是正确性评分；不输出原文）\n`);
      for (const m of report.modes) process.stdout.write(`${m.mode}: n=${m.total} explicitRefusal=${m.explicitRefusal}(${roundPct(m.explicitRefusalRate)}) thin=${m.thinNonRefusal} substantive=${m.substantiveNonRefusal} avgChars=${m.averageChars} avgTools=${m.averageToolCalls ?? "-"} avgMs=${m.averageDurationMs ?? "-"}\n`);
    }
    return 0;
  }
  if (command === "skills") {
    if (filtered.length) throw new ConfigError(`未知 skills 选项：${filtered.join(" ")}`);
    const report = listPluginSkills(REPO_ROOT);
    if (json) printJson({ ...report, pluginVersion: VERSION });
    else if (!report.ok) process.stdout.write(`无法读取技能清单：${report.error}\n`);
    else {
      process.stdout.write(`已声明技能 ${report.count} 个（仅元数据，不包含 SKILL.md 正文）\n`);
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
    if (!loaded.ok) throw new ConfigError(`配置损坏，拒绝覆盖：${loaded.issues.join("; ")}`);
    const saved = saveConfig(root, { ...loaded.config, enabled: command === "on" });
    if (json) printJson({ ok: true, enabled: saved.config.enabled, stateRoot: root, issues: saved.issues });
    else process.stdout.write(`CC-Purge 已${saved.config.enabled ? "开启" : "关闭"}；对新触发的 Hooks 立即生效，无需重启 Claude Code。\n`);
    return 0;
  }
  if (command === "tune") {
    const sub = filtered.shift() || "list";
    const loaded = loadConfig(root);
    if (!loaded.ok) throw new ConfigError(`配置损坏，拒绝覆盖：${loaded.issues.join("; ")}`);
    if (sub === "list") {
      const saved = saveConfig(root, loaded.config);
      if (json) printJson({ ok: true, config: saved.config, path: statePaths(root).config, issues: saved.issues });
      else process.stdout.write(`${JSON.stringify(saved.config, null, 2)}\n${statePaths(root).config}\n`);
      return 0;
    }
    if (sub === "get") {
      const key = filtered[0];
      if (!key) throw new ConfigError("用法：cc-purge tune get <键>");
      let value = loaded.config;
      for (const part of key.split(".")) {
        if (!value || typeof value !== "object" || !Object.prototype.hasOwnProperty.call(value, part)) throw new ConfigError(`未知配置项：${key}`);
        value = value[part];
      }
      if (json) printJson({ ok: true, key, value });
      else process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
      return 0;
    }
    if (sub === "set") {
      const key = filtered[0];
      const rawValue = filtered.slice(1).join(" ");
      if (!key || rawValue === "") throw new ConfigError("用法：cc-purge tune set <键> <值>");
      let value;
      try { value = parseConfigValue(rawValue); } catch (error) { throw new ConfigError(error.message); }
      const { config, issues } = applyConfigUpdate(loaded.config, key, value);
      const saved = saveConfig(root, config);
      if (json) printJson({ ok: true, key, value: JSON.parse(JSON.stringify(getPath(saved.config, key))), issues: saved.issues, stateRoot: root });
      else process.stdout.write(`${key} = ${JSON.stringify(getPath(saved.config, key))}${saved.issues.length ? `\n提醒: ${saved.issues.join("; ")}` : ""}\n`);
      return 0;
    }
    throw new ConfigError(`未知 tune 子命令：${sub}`);
  }
  if (command === "probe") {
    const sub = filtered.shift() || "status";
    if (sub === "new") {
      const ttlText = takeOption(filtered, "--ttl-minutes");
      const ttlMinutes = ttlText === undefined ? undefined : Number(ttlText);
      if (ttlText !== undefined && (!Number.isInteger(ttlMinutes) || ttlMinutes <= 0)) throw new ConfigError("--ttl-minutes 需要正整数");
      const probe = createProbe(root, { ttlMinutes });
      if (json) printJson({ ok: true, probe });
      else process.stdout.write(`探针已创建：${probe.nonce}\n到期：${probe.expiresAt}\n下一次用户提交会送入上下文；模型最终回复包含该 token 后记为已回显。\n`);
      return 0;
    }
    if (sub === "status") {
      const probe = readProbe(root);
      if (json) printJson({ ok: true, ...probe });
      else if (probe.active) process.stdout.write(`等待回显：${probe.state.nonce}\n到期：${probe.state.expiresAt}\n送达：${probe.state.deliveredAt || "尚未"}\n`);
      else if (probe.state?.echoedAt) process.stdout.write(`已回显：${probe.state.nonce} @ ${probe.state.echoedAt}\n`);
      else process.stdout.write(probe.invalid ? "探针文件损坏。\n" : "没有活动探针。\n");
      return 0;
    }
    if (sub === "cancel" || sub === "clear") {
      const ok = clearProbe(root);
      if (json) printJson({ ok });
      else process.stdout.write(ok ? "探针已取消。\n" : "无法写入探针状态。\n");
      return ok ? 0 : 1;
    }
    throw new ConfigError(`未知 probe 子命令：${sub}`);
  }
  if (command === "backup") {
    const sub = filtered.shift() || "create";
    if (sub === "create") {
      const manifest = createBackup(root, "cli");
      if (json) printJson({ ok: true, ...manifest });
      else process.stdout.write(`备份已创建：${manifest.id}（${manifest.files.length} 个文件）\n`);
      return 0;
    }
    if (sub === "list") {
      const backups = listBackups(root);
      if (json) printJson({ ok: true, backups });
      else if (!backups.length) process.stdout.write("尚无备份。\n");
      else for (const backup of backups) process.stdout.write(`${backup.id} · ${backup.createdAt || ""} · ${backup.reason || ""} · ${backup.files?.length ?? "损坏"}\n`);
      return 0;
    }
    if (sub === "restore") {
      const id = filtered[0];
      if (!id) throw new Error("用法：cc-purge backup restore <id>");
      const result = restoreBackup(root, id);
      if (json) printJson({ ok: true, ...result });
      else process.stdout.write(`已从 ${result.restored} 恢复 ${result.files.length} 个文件；恢复前状态已备份为 ${result.safety}。\n`);
      return 0;
    }
    throw new Error(`未知 backup 子命令：${sub}`);
  }
  if (command === "import-dsh") {
    const dryRun = filtered.includes("--dry-run");
    if (dryRun) filtered.splice(filtered.indexOf("--dry-run"), 1);
    const dshHome = takeOption(filtered, "--dsh-home") || defaultDshHome();
    if (filtered.length) throw new ConfigError(`未知 import-dsh 选项：${filtered.join(" ")}`);
    const report = importFromDsh(root, { dshHome, dryRun });
    if (json) printJson({ ok: true, ...report });
    else {
      process.stdout.write(`DSH 导入${dryRun ? "预演" : "完成"}：${dshHome}\n`);
      for (const item of report.applied) process.stdout.write(`  采用 ${item}\n`);
      for (const item of report.notices) process.stdout.write(`  说明 ${item}\n`);
      for (const item of report.warnings) process.stdout.write(`  不支持/提醒 ${item}\n`);
      if (report.prompt) process.stdout.write(`  个人主提示词：${report.prompt.chars} 字符 ${report.prompt.bytes} 字节 sha256=${report.prompt.sha256}…${dryRun ? "（未写入）" : `（已写入 ${statePaths(root).prompts}）`}\n`);
      if (report.backup) process.stdout.write(`  写入前备份：${report.backup}\n`);
    }
    return 0;
  }
  process.stderr.write(`未知命令：${command}\n\n${HELP}`);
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

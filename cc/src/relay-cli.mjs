import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { VERSION } from "./constants.mjs";
import { createRelayServer, defaultRelayConfigPath, loadRelayConfig, normalizeRelayConfig, relayHealth, saveRelayConfig, RelayConfigError } from "./relay.mjs";
import { DASHBOARD_PATH } from "./dashboard.mjs";
import { readAdminToken, rotateAdminToken } from "./dashboard-auth.mjs";
import { appendDashboardAudit } from "./dashboard-admin.mjs";
import { resolveStateRoot } from "./paths.mjs";

const HELP = `cc-purge relay ${VERSION} — opt-in local loopback relay for provider switchers

  cc-purge relay init --upstream <URL> [--route <name>] [--port 15731]
                      [--append-system-file <file>] [--shadow [--reasoning-prefix-chars N]]
                      [--early-retry]
                      [--config <file>] [--force]
      生成 relay 配置，并输出要填进 CCSwitch 等供应商管理器的 Base URL。
      不修改 settings.json、CCSwitch 数据库或任何真实 provider 密钥。
  cc-purge relay status [--config <file>]
      校验配置并探测本机 relay /__cc_purge/health。
  cc-purge relay route list|add <name>|remove <name> [options]
      管理多个 provider route（add 支持 --upstream/--format/--append-system-file/--shadow/--early-retry/--force）。
  cc-purge relay doctor [--config <file>] [--json]
      自检配置/健康/PID/日志/上游 loopback/自启包装是否指向当前安装版本。
  cc-purge relay dashboard [--open] [--show-token|--rotate-token] [--config <file>]
      显示或打开本机浏览器控制台；--show-token 打印管理员密钥，--rotate-token 轮换密钥并立即使旧会话失效。
  cc-purge relay serve [--config <file>]
      前台运行，仅监听 127.0.0.1；Ctrl+C 停止。默认透明转发流式响应；显式 --early-retry 时才缓冲并重试，不记录请求体/认证头。
  cc-purge relay start | stop | restart [--if-updated] [--config <file>]
      后台启动/停止/重启独立子进程（PID 与无敏感日志在配置目录）。
  cc-purge relay logs [--tail N] [--config <file>]
      查看后台日志最后 N 行（默认40；仅访问摘要，不记 header/body/token）。
  cc-purge relay autostart on|off|status
      Windows 当前用户 Startup 文件夹隐藏 VBS（无需管理员，不改系统全局设置）。
  cc-purge relay help

URL 拓扑：Claude -> CCSwitch -> 本 relay -> 真实 provider。
在 CCSwitch UI 将该 provider 的 Base URL 指向 init 输出的 /r/<route> URL。
请求改写仅支持 Anthropic 格式的可选 system 末尾追加；第一版不改写流式响应、不内置早停重试。`;

function take(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new RelayConfigError(`${name} requires a value`);
  args.splice(i, 2);
  return value;
}

const out = (text) => process.stdout.write(`${text}\n`);
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "cc-purge.mjs");
const STARTUP_NAME = "CC-Purge Relay.vbs";

const pidPath = (configPath) => `${configPath}.pid.json`;
const logPath = (configPath) => `${configPath}.log`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function readPid(configPath) {
  try { return JSON.parse(fs.readFileSync(pidPath(configPath), "utf8")); } catch { return null; }
}
function rotateLog(file) {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < 5 * 1024 * 1024) return;
    const old = `${file}.1`;
    if (fs.existsSync(old)) fs.unlinkSync(old);
    fs.renameSync(file, old);
  } catch { /* logging must not prevent start */ }
}
async function waitHealth(config, up) {
  for (let i = 0; i < 40; i += 1) {
    const h = await relayHealth(config, 500);
    if (h.running === up) return true;
    await sleep(150);
  }
  return false;
}

async function startBackground(configPath, config, json, env = process.env) {
  if (config.listen.port === 0) throw new RelayConfigError("background start requires a fixed non-zero listen.port");
  const current = await relayHealth(config, 800);
  if (current.running) {
    const report = { ok: true, alreadyRunning: true, configPath, listen: config.listen };
    if (json) out(JSON.stringify(report, null, 2)); else out("CC-Purge relay 已在运行。");
    return 0;
  }
  const existing = readPid(configPath);
  if (existing?.pid && alive(existing.pid)) throw new RelayConfigError(`relay pid file points to live process ${existing.pid}, but health check failed; inspect or stop it before starting`);
  const file = logPath(configPath);
  rotateLog(file);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const fd = fs.openSync(file, "a");
  let child;
  try {
    child = spawn(process.execPath, [BIN, "relay", "serve", "--config", configPath], {
      detached: true, windowsHide: true, stdio: ["ignore", fd, fd], env: { ...process.env, CC_PURGE_RELAY_LOG: "1" }
    });
  } finally { fs.closeSync(fd); }
  child.unref();
  fs.writeFileSync(pidPath(configPath), JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), configPath, host: config.listen.host, port: config.listen.port }, null, 2) + "\n");
  if (!(await waitHealth(config, true))) {
    try { process.kill(child.pid, "SIGTERM"); } catch { /* already gone */ }
    const tail = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split(/\r?\n/).slice(-4).join("\n") : "";
    throw new RelayConfigError(`relay failed health check after background start${tail ? `: ${tail}` : ""}`);
  }
  // Refresh a registered Startup wrapper so future logons launch this exact CLI.
  try { if (fs.existsSync(startupFile(env))) startupAction(configPath, env); } catch { /* optional autostart refresh */ }
  const report = { ok: true, started: true, pid: child.pid, configPath, listen: config.listen, log: file };
  if (json) out(JSON.stringify(report, null, 2));
  else { out(`Relay 已在后台启动（PID ${child.pid}）`); out(`日志：${file}`); }
  return 0;
}

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn(process.env.ComSpec || "cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
    return true;
  } catch { return false; }
}

async function stopBackground(configPath, config, json, emit = true) {
  const pinfo = readPid(configPath);
  if (!pinfo?.pid) {
    const health = await relayHealth(config, 800);
    if (health.running) throw new RelayConfigError("relay is running but has no CC-Purge pid file (was it started in foreground?); stop that terminal with Ctrl+C");
    if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: false, reason: "not running" }, null, 2)); else out("Relay 未在后台运行。"); }
    return 0;
  }
  if (!alive(pinfo.pid)) {
    try { fs.unlinkSync(pidPath(configPath)); } catch { /* stale file */ }
    if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: false, stalePid: pinfo.pid }, null, 2)); else out("Relay 已不在运行，已清理过期 PID 文件。"); }
    return 0;
  }
  process.kill(pinfo.pid, "SIGTERM");
  if (!(await waitHealth(config, false))) throw new RelayConfigError(`relay PID ${pinfo.pid} did not stop in time; no force kill was attempted`);
  // The health endpoint is gone, so this instance no longer serves traffic.
  // Remove our PID record even if a just-terminated detached child is still
  // being reaped and process.kill(pid, 0) briefly reports it as alive.
  try { fs.unlinkSync(pidPath(configPath)); } catch { /* already gone */ }
  if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: true, pid: pinfo.pid }, null, 2)); else out(`Relay 已停止（PID ${pinfo.pid}）。`); }
  return 0;
}

function startupFile(env) {
  const appData = env.APPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, "AppData", "Roaming") : "");
  if (!appData) throw new RelayConfigError("cannot locate Windows current-user Startup folder: APPDATA/USERPROFILE is unset");
  return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", STARTUP_NAME);
}
function startupAction(configPath, env) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const startup = startupFile(env);
  // Keep wrapper and generated startup script beside the user's CC-Purge state.
  const wrapper = path.join(dir, "relay-service.cmd");
  fs.mkdirSync(path.dirname(startup), { recursive: true });
  fs.writeFileSync(wrapper, `@echo off\r\nset CC_PURGE_RELAY_LOG=1\r\ncd /d "${dir}"\r\n"${process.execPath}" "${BIN}" relay serve --config "${configPath}"\r\n`, "utf8");
  const runLine = `"${wrapper}"`.replaceAll('"', '""');
  fs.writeFileSync(startup, `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "${runLine}", 0, False\r\n`, "utf8");
  return { wrapper, startup, startupDir: path.dirname(startup) };
}

async function relayDoctor(configPath, env) {
  const checks = [];
  const warnings = [];
  const add = (name, ok, detail, level = "fail") => {
    const warning = !ok && level === "warn";
    checks.push({ name, ok: Boolean(ok) || warning, detail, ...(warning ? { warning: true } : {}) });
    if (warning) warnings.push(detail);
  };
  let config;
  try {
    config = loadRelayConfig(configPath);
    add("config", true, `${Object.keys(config.routes).length} route(s), ${config.listen.host}:${config.listen.port}`);
  } catch (error) {
    add("config", false, error.message);
    return { ok: false, checks, warnings, configPath };
  }
  const health = await relayHealth(config, 1000);
  const pinfo = readPid(configPath);
  add("health", health.running, health.running ? "GET /__cc_purge/health ok" : "relay not responding on configured loopback port");
  if (pinfo?.pid) add("pid-record", alive(pinfo.pid), `pid file points to process ${pinfo.pid}`);
  else add("pid-record", !health.running, health.running ? "foreground relay (no PID file) or started outside CLI" : "no background process (will start at logon or via relay start)", "warn");
  if (health.running) {
    add("health-version", health.payload?.version === 1, `health version=${health.payload?.version ?? "missing"} routes=${(health.payload?.routes || []).join(",")}`);
    add("shadow-stats", Boolean(health.payload?.stats), `observed=${health.payload?.stats?.observedStreams ?? 0} completed=${health.payload?.stats?.completedStreams ?? 0} reasoning_refusal=${health.payload?.stats?.reasoningRefusalMatches ?? 0} text_refusal=${health.payload?.stats?.textRefusalMatches ?? 0} tool=${health.payload?.stats?.toolUseStreams ?? 0}`);
  }
  const log = logPath(configPath);
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.appendFileSync(log, "");
    add("log-writable", true, log);
  } catch (error) { add("log-writable", false, `cannot write ${log}: ${error.code || error.message}`); }
  for (const [name, route] of Object.entries(config.routes)) {
    const up = new URL(route.upstream);
    if (up.hostname === config.listen.host && Number(up.port || (up.protocol === "https:" ? 443 : 80)) === config.listen.port) add(`upstream-loop:${name}`, false, "upstream points directly at this relay");
    else if (["127.0.0.1", "localhost", "::1"].includes(up.hostname)) add(`upstream-loop:${name}`, true, `upstream is loopback ${up.host}; ensure it is not CCSwitch (usually 15721)`, "warn");
    else add(`upstream:${name}`, true, `${up.origin}${up.pathname}`);
  }
  const startup = startupFile(env);
  const wrapper = path.join(path.dirname(configPath), "relay-service.cmd");
  const startupExists = fs.existsSync(startup);
  const wrapperExists = fs.existsSync(wrapper);
  if (startupExists) {
    const content = wrapperExists ? fs.readFileSync(wrapper, "utf8") : "";
    const expected = `"${process.execPath}" "${BIN}" relay serve --config "${configPath}"`;
    add("autostart-wrapper", wrapperExists && content.includes(expected), wrapperExists && content.includes(expected) ? `Startup -> ${wrapper} -> current ${VERSION} CLI` : `Startup file exists but wrapper is stale/missing; run relay autostart on with ${VERSION}`);
  } else {
    add("autostart", false, "not enabled (optional; relay autostart on)", "warn");
  }
  return { ok: checks.every((check) => check.ok), version: VERSION, configPath, checks, warnings, health: health.payload ?? null };
}

async function routeCommand(args, configPath, json) {
  const action = args.shift() || "list";
  const config = loadRelayConfig(configPath);
  if (action === "list") {
    if (args.length) throw new RelayConfigError("usage: relay route list [--config FILE]");
    const routes = Object.entries(config.routes).map(([name, route]) => ({ name, upstream: route.upstream, format: route.format, rewrite: Boolean(route.rewrite), shadow: Boolean(route.shadow?.enabled), earlyRetry: Boolean(route.earlyRetry), providerBaseUrl: `http://${config.listen.host}:${config.listen.port}/r/${name}` }));
    if (json) out(JSON.stringify({ ok: true, configPath, listen: config.listen, routes }, null, 2));
    else for (const r of routes) out(`${r.name} · ${r.format} · ${r.upstream} · rewrite=${r.rewrite} shadow=${r.shadow} earlyRetry=${r.earlyRetry}\n  CCSwitch Base URL: ${r.providerBaseUrl}`);
    return 0;
  }
  if (action === "remove" || action === "rm") {
    const name = args.shift();
    if (!name) throw new RelayConfigError("usage: relay route remove <name>");
    if (args.length) throw new RelayConfigError(`unknown route remove options: ${args.join(" ")}`);
    if (!Object.prototype.hasOwnProperty.call(config.routes, name)) throw new RelayConfigError(`route not found: ${name}`);
    if (Object.keys(config.routes).length === 1) throw new RelayConfigError("cannot remove the last route; edit/init a replacement first");
    delete config.routes[name];
    saveRelayConfig(configPath, config);
    const running = (await relayHealth(config, 500)).running;
    const report = { ok: true, removed: name, configPath, routes: Object.keys(config.routes), hotReload: running, restartRequired: false };
    if (json) out(JSON.stringify(report, null, 2)); else out(`已移除 route ${name}${running ? "；运行中的 relay 将自动热重载" : ""}。`);
    return 0;
  }
  if (action === "add") {
    const name = args.shift();
    const upstream = take(args, "--upstream");
    const format = take(args, "--format") || "anthropic";
    const appendFile = take(args, "--append-system-file");
    const shadow = args.includes("--shadow");
    if (shadow) args.splice(args.indexOf("--shadow"), 1);
    const earlyRetry = args.includes("--early-retry");
    if (earlyRetry) args.splice(args.indexOf("--early-retry"), 1);
    const prefixText = take(args, "--reasoning-prefix-chars");
    const force = args.includes("--force");
    if (force) args.splice(args.indexOf("--force"), 1);
    if (!name || !upstream || args.length) throw new RelayConfigError("usage: relay route add <name> --upstream <URL> [--format anthropic|openai] [--append-system-file FILE] [--shadow] [--early-retry] [--reasoning-prefix-chars N] [--force]");
    if (Object.prototype.hasOwnProperty.call(config.routes, name) && !force) throw new RelayConfigError(`route already exists: ${name}; pass --force to replace it`);
    const rewrite = appendFile ? { appendSystemText: fs.readFileSync(path.resolve(appendFile), "utf8") } : undefined;
    const shadowConfig = shadow ? { enabled: true, ...(prefixText !== undefined ? { reasoningPrefixChars: Number(prefixText) } : {}) } : undefined;
    config.routes[name] = { upstream, format, ...(rewrite ? { rewrite } : {}), ...(shadowConfig ? { shadow: shadowConfig } : {}), ...(earlyRetry ? { earlyRetry: true } : {}) };
    saveRelayConfig(configPath, config);
    const running = (await relayHealth(config, 500)).running;
    const providerBaseUrl = `http://${config.listen.host}:${config.listen.port}/r/${name}`;
    const report = { ok: true, added: name, upstream: config.routes[name].upstream, format, rewrite: Boolean(rewrite), shadow: Boolean(shadow), earlyRetry, providerBaseUrl, configPath, hotReload: running, restartRequired: false };
    if (json) out(JSON.stringify(report, null, 2)); else out(`已${force ? "更新" : "添加"} route ${name}\nCCSwitch Base URL: ${providerBaseUrl}${running ? "\n运行中的 relay 将自动热重载。" : "\n启动 relay 后生效。"}`);
    return 0;
  }
  throw new RelayConfigError(`unknown route action: ${action}; use list|add|remove`);
}

export async function runRelayCli(args, { json = false, env = process.env, homeDir } = {}) {
  const sub = args.shift() || "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    out(HELP);
    return 0;
  }
  if (sub === "init") {
    const upstream = take(args, "--upstream");
    const routeName = take(args, "--route") || "default";
    const portText = take(args, "--port") || "15731";
    const format = take(args, "--format") || "anthropic";
    const appendFile = take(args, "--append-system-file");
    const shadowEnabled = args.includes("--shadow");
    if (shadowEnabled) args.splice(args.indexOf("--shadow"), 1);
    const earlyRetry = args.includes("--early-retry");
    if (earlyRetry) args.splice(args.indexOf("--early-retry"), 1);
    const prefixText = take(args, "--reasoning-prefix-chars");
    const shadow = shadowEnabled ? { enabled: true, ...(prefixText !== undefined ? { reasoningPrefixChars: Number(prefixText) } : {}) } : undefined;
    const explicitConfig = take(args, "--config");
    const force = args.includes("--force");
    if (force) args.splice(args.indexOf("--force"), 1);
    if (args.length) throw new RelayConfigError(`unknown relay init options: ${args.join(" ")}`);
    if (!upstream) throw new RelayConfigError("relay init requires --upstream <real provider Base URL>");
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RelayConfigError("--port must be an integer 1..65535");
    const configPath = explicitConfig ? path.resolve(explicitConfig) : defaultRelayConfigPath({ env, homeDir });
    if (fs.existsSync(configPath) && !force) throw new RelayConfigError(`relay config already exists: ${configPath}; pass --force to replace it`);
    let rewrite;
    if (appendFile) {
      const text = fs.readFileSync(path.resolve(appendFile), "utf8");
      rewrite = { appendSystemText: text };
    }
    const config = normalizeRelayConfig({ schemaVersion: 1, listen: { host: "127.0.0.1", port }, routes: { [routeName]: { upstream, format, ...(rewrite ? { rewrite } : {}), ...(shadow ? { shadow } : {}), ...(earlyRetry ? { earlyRetry: true } : {}) } } });
    saveRelayConfig(configPath, config);
    const providerBaseUrl = `http://${config.listen.host}:${port}/r/${routeName}`;
    const report = { ok: true, configPath, providerBaseUrl, port, route: routeName, upstream: config.routes[routeName].upstream, rewrite: Boolean(rewrite), shadow: Boolean(shadow), earlyRetry, note: "Do not edit settings.json or CCSwitch DB. Enter providerBaseUrl as this provider's Base URL in CCSwitch UI; keep the real token there." };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`Relay 配置已写入：${configPath}`);
      out(`1) 前台启动：node <cc-purge.mjs> relay serve`);
      out(`2) 在 CCSwitch UI 编辑/复制需要拦截的供应商，把 Base URL 改为：${providerBaseUrl}`);
      out(`   API 格式：${format}；真实 Token 保持在 CCSwitch 中，relay 不读取或写 CCSwitch DB/settings.json。`);
      if (rewrite) out("   已启用请求改写：向 Anthropic system 末尾追加指定文件文本。");
      else out("   当前为透明转发（可后续 --force --append-system-file 启用请求追加）。");
      if (shadow) out("   已启用 SSE 影子观测：只读统计 thinking/text/tool 与拒答规则命中，不保存原文、不改写响应、不重试。");
      if (earlyRetry) out("   已启用 SSE opt-in 早停重试：仅当 thinking 拒答且尚无可见 text/tool 时中止并重发，默认最多重试 1 次。");
    }
    return 0;
  }
  let effectiveConfig;
  const configFlag = args.indexOf("--config");
  if (configFlag >= 0) {
    const value = args[configFlag + 1];
    if (!value || value.startsWith("--")) throw new RelayConfigError("--config requires a value");
    effectiveConfig = path.resolve(value);
    args.splice(configFlag, 2);
  }
  if (!effectiveConfig) effectiveConfig = defaultRelayConfigPath({ env, homeDir });
  const resolvedStateRoot = resolveStateRoot({ env, ...(homeDir ? { homeDir } : {}) });
  if (sub === "route" || sub === "routes") return await routeCommand(args, effectiveConfig, json);
  let tailCount = 40;
  const tailText = take(args, "--tail");
  if (tailText !== undefined) {
    tailCount = Number(tailText);
    if (!Number.isInteger(tailCount) || tailCount < 1 || tailCount > 500) throw new RelayConfigError("--tail must be an integer 1..500");
  }
  const autostartAction = sub === "autostart" ? args.shift() : undefined;
  const ifUpdated = args.includes("--if-updated");
  if (ifUpdated) args.splice(args.indexOf("--if-updated"), 1);
  if (ifUpdated && sub !== "restart") throw new RelayConfigError("--if-updated is valid only with relay restart");
  const openDashboard = args.includes("--open");
  if (openDashboard) args.splice(args.indexOf("--open"), 1);
  if (openDashboard && sub !== "dashboard") throw new RelayConfigError("--open is valid only with relay dashboard");
  const showToken = args.includes("--show-token");
  if (showToken) args.splice(args.indexOf("--show-token"), 1);
  if (showToken && sub !== "dashboard") throw new RelayConfigError("--show-token is valid only with relay dashboard");
  const rotateToken = args.includes("--rotate-token");
  if (rotateToken) args.splice(args.indexOf("--rotate-token"), 1);
  if (rotateToken && sub !== "dashboard") throw new RelayConfigError("--rotate-token is valid only with relay dashboard");
  if (args.length) throw new RelayConfigError(`unknown relay options: ${args.join(" ")}`);
  if (sub === "dashboard") {
    const config = loadRelayConfig(effectiveConfig);
    const url = `http://${config.listen.host}:${config.listen.port}${DASHBOARD_PATH}`;
    const health = await relayHealth(config, 800);
    if (!health.running) {
      if (json) out(JSON.stringify({ ok: false, url, running: false, readOnly: true }, null, 2));
      else out(`Relay 未运行，无法打开 Dashboard：${url}\n先执行 relay start / relay restart，再运行 relay dashboard。`);
      return 1;
    }
    const opened = openDashboard ? openBrowser(url) : false;
    if (rotateToken) {
      rotateAdminToken(resolvedStateRoot);
      appendDashboardAudit(resolvedStateRoot, { action: "auth.rotate" });
    }
    const adminToken = showToken || rotateToken ? readAdminToken(resolvedStateRoot) : "";
    const report = {
      ok: true, url, running: true, opened, readOnly: true,
      relayVersion: health.payload?.relayVersion ?? null,
      adminWritesAvailable: Boolean(readAdminToken(resolvedStateRoot)),
      ...(rotateToken ? { tokenRotated: true } : {}),
      ...(showToken || rotateToken ? { adminToken: adminToken || null } : {})
    };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`CC-Purge Dashboard：${url}\n默认只读；输入管理员密钥后可编辑插件配置、工具规则、备份和 Relay route 开关。不显示 token、system 追加正文或原始对话内容。${openDashboard && !opened ? "\n未能自动打开浏览器，请手动复制上面的地址。" : ""}`);
      if (rotateToken) out("管理员密钥已轮换；旧管理员会话立即失效。");
      if (showToken || rotateToken) out(adminToken ? `管理员密钥（不要分享或写入日志）：${adminToken}` : "尚未生成管理员密钥；请先启动或重启 relay。");
    }
    return 0;
  }
  if (sub === "start") {
    return await startBackground(effectiveConfig, loadRelayConfig(effectiveConfig), json, env);
  }
  if (sub === "doctor") {
    const report = await relayDoctor(effectiveConfig, env);
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`CC-Purge relay doctor ${VERSION} · ${report.ok ? "通过" : "需要处理"}`);
      for (const check of report.checks) out(`  [${check.ok ? (check.warning ? "WARN" : "OK") : "FAIL"}] ${check.name}: ${check.detail}`);
    }
    return report.ok ? 0 : 1;
  }
  if (sub === "stop") {
    return await stopBackground(effectiveConfig, loadRelayConfig(effectiveConfig), json);
  }
  if (sub === "restart") {
    const config = loadRelayConfig(effectiveConfig);
    if (ifUpdated) {
      const health = await relayHealth(config, 800);
      const startup = process.platform === "win32" ? startupFile(env) : null;
      const wrapper = path.join(path.dirname(effectiveConfig), "relay-service.cmd");
      const expected = `"${process.execPath}" "${BIN}" relay serve --config "${effectiveConfig}"`;
      const wrapperFresh = !fs.existsSync(startup) || (fs.existsSync(wrapper) && fs.readFileSync(wrapper, "utf8").includes(expected));
      if (health.running && health.payload?.relayVersion === VERSION && wrapperFresh) {
        const report = { ok: true, upToDate: true, restarted: false, relayVersion: VERSION, pid: health.payload?.pid ?? null, configPath: effectiveConfig };
        if (json) out(JSON.stringify(report, null, 2)); else out(`Relay 已是 ${VERSION}，无需重启。`);
        return 0;
      }
    }
    await stopBackground(effectiveConfig, config, json, false);
    return await startBackground(effectiveConfig, config, json, env);
  }
  if (sub === "logs") {
    const file = logPath(effectiveConfig);
    if (!fs.existsSync(file)) throw new RelayConfigError(`relay log not found: ${file}`);
    const lines = fs.readFileSync(file, "utf8").trimEnd().split(/\r?\n/);
    const selected = lines.slice(-tailCount);
    if (json) out(JSON.stringify({ ok: true, log: file, lines: selected }, null, 2));
    else out(selected.join("\n"));
    return 0;
  }
  if (sub === "autostart") {
    const action = autostartAction;
    if (action !== "on" && action !== "off" && action !== "status") throw new RelayConfigError("usage: relay autostart on|off|status");
    if (process.platform !== "win32") throw new RelayConfigError("relay autostart is currently implemented for Windows only");
    const startup = startupFile(env);
    if (action === "status") {
      const registered = fs.existsSync(startup);
      const report = { ok: true, method: "startup-folder-vbs", registered, startup };
      if (json) out(JSON.stringify(report, null, 2)); else out(registered ? `当前用户登录自启已启用：${startup}` : "未启用当前用户登录自启。");
      return 0;
    }
    if (action === "off") {
      const existed = fs.existsSync(startup);
      if (existed) fs.unlinkSync(startup);
      const report = { ok: true, method: "startup-folder-vbs", removed: existed, startup };
      if (json) out(JSON.stringify(report, null, 2)); else out(existed ? `已移除当前用户登录自启：${startup}` : "没有已启用的当前用户登录自启。");
      return 0;
    }
    const created = startupAction(effectiveConfig, env);
    const report = { ok: true, method: "startup-folder-vbs", registered: true, ...created, configPath: effectiveConfig, note: "Current-user Startup folder only; runs hidden at future logon. Does not start immediately; run relay start for that." };
    if (json) out(JSON.stringify(report, null, 2)); else { out(`已注册当前用户登录自启（无需管理员）：${created.startup}`); out("立即生效请另外运行 relay start。"); }
    return 0;
  }
  if (sub === "status") {
    const config = loadRelayConfig(effectiveConfig);
    const health = await relayHealth(config);
    const pinfo = readPid(effectiveConfig);
    const report = { ok: true, configured: true, running: health.running, pid: health.running && pinfo?.pid && alive(pinfo.pid) ? pinfo.pid : null, configPath: effectiveConfig, listen: config.listen, routes: Object.keys(config.routes), providerBaseUrls: Object.keys(config.routes).map((name) => `http://${config.listen.host}:${config.listen.port}/r/${name}`), log: logPath(effectiveConfig) };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`Relay 配置：${effectiveConfig}`);
      out(`运行中：${report.running ? "是" : "否"} · 监听 ${config.listen.host}:${config.listen.port}`);
      for (const url of report.providerBaseUrls) out(`  CCSwitch Base URL: ${url}`);
    }
    return report.running ? 0 : 1;
  }
  if (sub === "serve") {
    const config = loadRelayConfig(effectiveConfig);
    const logger = process.env.CC_PURGE_RELAY_LOG === "1" ? (line) => process.stderr.write(`[cc-purge-relay] ${line}\n`) : () => {};
    const server = createRelayServer(config, { logger, stateRoot: resolvedStateRoot, relayConfigPath: effectiveConfig });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(config.listen.port, config.listen.host, resolve); });
    const actualPort = server.address().port;
    out(`CC-Purge relay listening on http://${config.listen.host}:${actualPort} (config ${effectiveConfig})`);
    for (const name of Object.keys(config.routes)) out(`  CCSwitch Base URL: http://${config.listen.host}:${actualPort}/r/${name}`);
    const onConfigChange = (curr, prev) => {
      if (curr.mtimeMs === prev.mtimeMs) return;
      try {
        const next = server.relayUpdateConfig(loadRelayConfig(effectiveConfig));
        logger(`config hot-reloaded routes=${Object.keys(next.routes).join(",")}`);
      } catch (error) {
        logger(`config reload rejected; keeping previous routes: ${String(error?.message || error)}`);
      }
    };
    fs.watchFile(effectiveConfig, { interval: 400, persistent: true }, onConfigChange);
    await new Promise((resolve) => {
      const stop = () => { fs.unwatchFile(effectiveConfig, onConfigChange); server.close(() => resolve()); setTimeout(() => process.exit(0), 1000).unref(); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }
  throw new RelayConfigError(`unknown relay subcommand: ${sub}`);
}

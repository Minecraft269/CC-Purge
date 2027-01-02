import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { VERSION } from "./constants.mjs";
import { createRelayServer, defaultRelayConfigPath, loadRelayConfig, normalizeRelayConfig, relayHealth, saveRelayConfig, RelayConfigError } from "./relay.mjs";
import { DASHBOARD_PATH } from "./dashboard.mjs";
import { ROLE_PERMISSIONS, readAdminToken, readRoleToken, rotateRoleToken } from "./dashboard-auth.mjs";
import { appendDashboardAudit } from "./dashboard-admin.mjs";
import { relayDoctor as runRelayDoctor } from "./relay-doctor.mjs";
import { normalizeRequestTransforms } from "./request-transforms.mjs";
import { resolveStateRoot } from "./paths.mjs";
import { t } from "./i18n.mjs";

function helpText() {
  return `cc-purge relay ${VERSION} — opt-in local loopback relay for provider switchers

  cc-purge relay init --upstream <URL> [--route <name>] [--port 15731]
                      [--append-system-file <file>] [--shadow [--reasoning-prefix-chars N]]
                      [--transforms-file <file>] [--early-retry]
                      [--config <file>] [--force]
      ${t("relayHelp.init")}
      ${t("relayHelp.initNoTouch")}
  cc-purge relay status [--config <file>]
      ${t("relayHelp.status")}
  cc-purge relay route list|add <name>|remove <name> [options]
      ${t("relayHelp.route")}
  cc-purge relay doctor [--config <file>] [--json]
      ${t("relayHelp.doctor")}
  cc-purge relay dashboard [--open] [--show-token|--rotate-token] [--role admin|operator|viewer] [--config <file>]
      ${t("relayHelp.dashboard")}
  cc-purge relay serve [--config <file>]
      ${t("relayHelp.serve")}
  cc-purge relay start | stop | restart [--if-updated] [--config <file>]
      ${t("relayHelp.startStop")}
  cc-purge relay logs [--tail N] [--config <file>]
      ${t("relayHelp.logs")}
  cc-purge relay autostart on|off|status
      ${t("relayHelp.autostart")}
  cc-purge relay help

${t("relayHelp.topology")}
${t("relayHelp.ccswitch")}
${t("relayHelp.rewrites")}`;
}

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
    if (json) out(JSON.stringify(report, null, 2)); else out(t("relay.alreadyRunning"));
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
  else { out(t("relay.started", { pid: child.pid })); out(t("relay.logPath", { file })); }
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

function readTransformsFile(file, format) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(path.resolve(file), "utf8")); }
  catch (error) { throw new RelayConfigError(`cannot read --transforms-file ${file}: ${error.message}`); }
  return normalizeRequestTransforms(parsed, {
    format,
    label: "--transforms-file",
    fail: (message) => { throw new RelayConfigError(message); }
  });
}

async function stopBackground(configPath, config, json, emit = true) {
  const pinfo = readPid(configPath);
  if (!pinfo?.pid) {
    const health = await relayHealth(config, 800);
    if (health.running) throw new RelayConfigError("relay is running but has no CC-Purge pid file (was it started in foreground?); stop that terminal with Ctrl+C");
    if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: false, reason: "not running" }, null, 2)); else out(t("relay.notRunning")); }
    return 0;
  }
  if (!alive(pinfo.pid)) {
    try { fs.unlinkSync(pidPath(configPath)); } catch { /* stale file */ }
    if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: false, stalePid: pinfo.pid }, null, 2)); else out(t("relay.stalePidCleaned")); }
    return 0;
  }
  process.kill(pinfo.pid, "SIGTERM");
  if (!(await waitHealth(config, false))) throw new RelayConfigError(`relay PID ${pinfo.pid} did not stop in time; no force kill was attempted`);
  // The health endpoint is gone, so this instance no longer serves traffic.
  // Remove our PID record even if a just-terminated detached child is still
  // being reaped and process.kill(pid, 0) briefly reports it as alive.
  try { fs.unlinkSync(pidPath(configPath)); } catch { /* already gone */ }
  if (emit) { if (json) out(JSON.stringify({ ok: true, stopped: true, pid: pinfo.pid }, null, 2)); else out(t("relay.stopped", { pid: pinfo.pid })); }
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
  const esc = (value) => String(value).replace(/%/g, "%%");
  fs.writeFileSync(wrapper, `@echo off\r\nchcp 65001 >nul\r\nset CC_PURGE_RELAY_LOG=1\r\ncd /d "${esc(dir)}"\r\n"${esc(process.execPath)}" "${esc(BIN)}" relay serve --config "${esc(configPath)}"\r\n`, "utf8");
  const runLine = `"${wrapper}"`.replaceAll('"', '""');
  fs.writeFileSync(startup, "\uFEFF" + `Set sh = CreateObject("WScript.Shell")\r\nsh.Run "${runLine}", 0, False\r\n`, "utf16le");
  return { wrapper, startup, startupDir: path.dirname(startup) };
}

async function relayDoctor(configPath, env) {
  return await runRelayDoctor(configPath, {
    env,
    loadConfig: loadRelayConfig,
    healthCheck: relayHealth,
    cliPath: BIN,
    nodePath: process.execPath
  });
}

async function routeCommand(args, configPath, json) {
  const action = args.shift() || "list";
  const config = loadRelayConfig(configPath);
  if (action === "list") {
    if (args.length) throw new RelayConfigError("usage: relay route list [--config FILE]");
    const routes = Object.entries(config.routes).map(([name, route]) => ({ name, upstream: route.upstream, format: route.format, rewrite: Boolean(route.rewrite), transforms: Boolean(route.transforms), shadow: Boolean(route.shadow?.enabled), earlyRetry: Boolean(route.earlyRetry), providerBaseUrl: `http://${config.listen.host}:${config.listen.port}/r/${name}` }));
    if (json) out(JSON.stringify({ ok: true, configPath, listen: config.listen, routes }, null, 2));
    else for (const r of routes) out(`${r.name} · ${r.format} · ${r.upstream} · rewrite=${r.rewrite} transforms=${r.transforms} shadow=${r.shadow} earlyRetry=${r.earlyRetry}\n  CCSwitch Base URL: ${r.providerBaseUrl}`);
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
    if (json) out(JSON.stringify(report, null, 2)); else out(t("relay.routeRemoved", { name, hot: running ? t("relay.routeHotReloadSuffix") : "" }));
    return 0;
  }
  if (action === "add") {
    const name = args.shift();
    const upstream = take(args, "--upstream");
    const format = take(args, "--format") || "anthropic";
    const appendFile = take(args, "--append-system-file");
    const transformsFile = take(args, "--transforms-file");
    const shadow = args.includes("--shadow");
    if (shadow) args.splice(args.indexOf("--shadow"), 1);
    const earlyRetry = args.includes("--early-retry");
    if (earlyRetry) args.splice(args.indexOf("--early-retry"), 1);
    const prefixText = take(args, "--reasoning-prefix-chars");
    const force = args.includes("--force");
    if (force) args.splice(args.indexOf("--force"), 1);
    if (!name || !upstream || args.length) throw new RelayConfigError("usage: relay route add <name> --upstream <URL> [--format anthropic|openai] [--append-system-file FILE] [--transforms-file FILE] [--shadow] [--early-retry] [--reasoning-prefix-chars N] [--force]");
    if (Object.prototype.hasOwnProperty.call(config.routes, name) && !force) throw new RelayConfigError(`route already exists: ${name}; pass --force to replace it`);
    const rewrite = appendFile ? { appendSystemText: fs.readFileSync(path.resolve(appendFile), "utf8") } : undefined;
    const transforms = transformsFile ? readTransformsFile(transformsFile, format) : undefined;
    const shadowConfig = shadow ? { enabled: true, ...(prefixText !== undefined ? { reasoningPrefixChars: Number(prefixText) } : {}) } : undefined;
    config.routes[name] = { upstream, format, ...(rewrite ? { rewrite } : {}), ...(transforms ? { transforms } : {}), ...(shadowConfig ? { shadow: shadowConfig } : {}), ...(earlyRetry ? { earlyRetry: true } : {}) };
    saveRelayConfig(configPath, config);
    const running = (await relayHealth(config, 500)).running;
    const providerBaseUrl = `http://${config.listen.host}:${config.listen.port}/r/${name}`;
    const report = { ok: true, added: name, upstream: config.routes[name].upstream, format, rewrite: Boolean(rewrite), transforms: Boolean(transforms), shadow: Boolean(shadow), earlyRetry, providerBaseUrl, configPath, hotReload: running, restartRequired: false };
    if (json) out(JSON.stringify(report, null, 2)); else out(t("relay.routeSaved", { action: force ? t("relay.actionUpdated") : t("relay.actionAdded"), name, url: providerBaseUrl, tail: running ? t("relay.hotReloadNote") : t("relay.startNote") }));
    return 0;
  }
  throw new RelayConfigError(`unknown route action: ${action}; use list|add|remove`);
}

export async function runRelayCli(args, { json = false, env = process.env, homeDir } = {}) {
  const sub = args.shift() || "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    out(helpText());
    return 0;
  }
  if (sub === "init") {
    const upstream = take(args, "--upstream");
    const routeName = take(args, "--route") || "default";
    const portText = take(args, "--port") || "15731";
    const format = take(args, "--format") || "anthropic";
    const appendFile = take(args, "--append-system-file");
    const transformsFile = take(args, "--transforms-file");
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
    const transforms = transformsFile ? readTransformsFile(transformsFile, format) : undefined;
    const config = normalizeRelayConfig({ schemaVersion: 1, listen: { host: "127.0.0.1", port }, routes: { [routeName]: { upstream, format, ...(rewrite ? { rewrite } : {}), ...(transforms ? { transforms } : {}), ...(shadow ? { shadow } : {}), ...(earlyRetry ? { earlyRetry: true } : {}) } } });
    saveRelayConfig(configPath, config);
    const providerBaseUrl = `http://${config.listen.host}:${port}/r/${routeName}`;
    const report = { ok: true, configPath, providerBaseUrl, port, route: routeName, upstream: config.routes[routeName].upstream, rewrite: Boolean(rewrite), transforms: Boolean(transforms), shadow: Boolean(shadow), earlyRetry, note: "Do not edit settings.json or CCSwitch DB. Enter providerBaseUrl as this provider's Base URL in CCSwitch UI; keep the real token there." };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(t("relay.configWritten", { path: configPath }));
      out(t("relay.initStep1"));
      out(t("relay.initStep2", { url: providerBaseUrl }));
      out(t("relay.initFormat", { format }));
      if (rewrite) out(t("relay.rewriteEnabled"));
      else out(t("relay.transparent"));
      if (transforms) out(t("relay.transformsEnabled"));
      if (shadow) out(t("relay.shadowEnabled"));
      if (earlyRetry) out(t("relay.earlyRetryEnabled"));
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
  const role = take(args, "--role") || "admin";
  if (!ROLE_PERMISSIONS[role]) throw new RelayConfigError("--role must be admin, operator, or viewer");
  if (args.length) throw new RelayConfigError(`unknown relay options: ${args.join(" ")}`);
  if (sub === "dashboard") {
    const config = loadRelayConfig(effectiveConfig);
    const url = `http://${config.listen.host}:${config.listen.port}${DASHBOARD_PATH}`;
    const health = await relayHealth(config, 800);
    if (!health.running) {
      if (json) out(JSON.stringify({ ok: false, url, running: false, readOnly: true }, null, 2));
      else out(t("relay.dashboardNotRunning", { url }));
      return 1;
    }
    const opened = openDashboard ? openBrowser(url) : false;
    if (rotateToken) {
      rotateRoleToken(resolvedStateRoot, role);
      appendDashboardAudit(resolvedStateRoot, { action: "auth.rotate", role });
    }
    const adminToken = showToken || rotateToken ? readRoleToken(resolvedStateRoot, role) : "";
    const report = {
      ok: true, url, running: true, opened, readOnly: true,
      relayVersion: health.payload?.relayVersion ?? null,
      adminWritesAvailable: Boolean(readAdminToken(resolvedStateRoot)),
      role,
      permissions: ROLE_PERMISSIONS[role],
      ...(rotateToken ? { tokenRotated: true } : {}),
      ...(showToken || rotateToken ? { adminToken: adminToken || null } : {})
    };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`${t("relay.dashboardInfo", { url })}${openDashboard && !opened ? t("relay.browserOpenFailed") : ""}`);
      if (rotateToken) out(t("relay.adminKeyRotated"));
      if (showToken || rotateToken) out(adminToken ? t("relay.roleKey", { role, token: adminToken }) : t("relay.roleKeyMissing", { role }));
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
      out(t("CC-Purge relay doctor {version} · {status}", { version: VERSION, status: report.ok ? t("common.passed") : t("common.needsAttention") }));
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
        if (json) out(JSON.stringify(report, null, 2)); else out(t("relay.upToDate", { version: VERSION }));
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
      if (json) out(JSON.stringify(report, null, 2)); else out(registered ? t("relay.autostartEnabled", { path: startup }) : t("relay.autostartNotEnabled"));
      return 0;
    }
    if (action === "off") {
      const existed = fs.existsSync(startup);
      if (existed) fs.unlinkSync(startup);
      const report = { ok: true, method: "startup-folder-vbs", removed: existed, startup };
      if (json) out(JSON.stringify(report, null, 2)); else out(existed ? t("relay.autostartRemoved", { path: startup }) : t("relay.autostartNone"));
      return 0;
    }
    const created = startupAction(effectiveConfig, env);
    const report = { ok: true, method: "startup-folder-vbs", registered: true, ...created, configPath: effectiveConfig, note: "Current-user Startup folder only; runs hidden at future logon. Does not start immediately; run relay start for that." };
    if (json) out(JSON.stringify(report, null, 2)); else { out(t("relay.autostartRegistered", { path: created.startup })); out(t("relay.autostartStartNow")); }
    return 0;
  }
  if (sub === "status") {
    const config = loadRelayConfig(effectiveConfig);
    const health = await relayHealth(config);
    const pinfo = readPid(effectiveConfig);
    const report = { ok: true, configured: true, running: health.running, pid: health.running && pinfo?.pid && alive(pinfo.pid) ? pinfo.pid : null, configPath: effectiveConfig, listen: config.listen, routes: Object.keys(config.routes), providerBaseUrls: Object.keys(config.routes).map((name) => `http://${config.listen.host}:${config.listen.port}/r/${name}`), log: logPath(effectiveConfig) };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(t("relay.configPath", { path: effectiveConfig }));
      out(t("relay.running", { state: report.running ? t("common.yes") : t("common.no"), addr: `${config.listen.host}:${config.listen.port}` }));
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

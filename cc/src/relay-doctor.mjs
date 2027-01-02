// Shared relay self-check used by both the CLI and the in-process dashboard.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./constants.mjs";

const DEFAULT_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "cc-purge.mjs");
const STARTUP_NAME = "CC-Purge Relay.vbs";
const pidPath = (configPath) => `${configPath}.pid.json`;
const logPath = (configPath) => `${configPath}.log`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function readPid(configPath) {
  try { return JSON.parse(fs.readFileSync(pidPath(configPath), "utf8")); } catch { return null; }
}
function startupFile(env) {
  const appData = env.APPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, "AppData", "Roaming") : "");
  return appData ? path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", STARTUP_NAME) : "";
}

export async function relayDoctor(configPath, {
  env = process.env,
  loadConfig,
  healthCheck,
  cliPath = DEFAULT_BIN,
  nodePath = process.execPath
} = {}) {
  const checks = [];
  const warnings = [];
  const add = (name, ok, detail, level = "fail") => {
    const warning = !ok && level === "warn";
    checks.push({ name, ok: Boolean(ok) || warning, detail, ...(warning ? { warning: true } : {}) });
    if (warning) warnings.push(detail);
  };
  let config;
  try {
    config = loadConfig(configPath);
    add("config", true, `${Object.keys(config.routes).length} route(s), ${config.listen.host}:${config.listen.port}`);
  } catch (error) {
    add("config", false, error.message);
    return { ok: false, checks, warnings, configPath };
  }
  const health = await healthCheck(config, 1000);
  const pinfo = readPid(configPath);
  add("health", health.running, health.running ? "GET /__cc_purge/health ok" : "relay not responding on configured loopback port");
  if (pinfo?.pid) add("pid-record", alive(pinfo.pid), `pid file points to process ${pinfo.pid}`);
  else add("pid-record", !health.running, health.running ? "foreground relay (no PID file) or started outside CLI" : "no background process (will start at logon or via relay start)", "warn");
  if (health.running) {
    add("health-version", health.payload?.version === 1, `health version=${health.payload?.version ?? "missing"} routes=${(health.payload?.routes || []).join(",")}`);
    add("shadow-stats", Boolean(health.payload?.stats), `observed=${health.payload?.stats?.observedStreams ?? 0} completed=${health.payload?.stats?.completedStreams ?? 0} reasoning_refusal=${health.payload?.stats?.reasoningRefusalMatches ?? 0} text_refusal=${health.payload?.stats?.textRefusalMatches ?? 0} tool=${health.payload?.stats?.toolUseStreams ?? 0}`);
    const upstreamStats = health.payload?.stats?.upstream;
    if (upstreamStats && typeof upstreamStats === "object") {
      for (const [name, u] of Object.entries(upstreamStats).slice(0, 10)) {
        const failures = Number.isInteger(u?.consecutiveFailures) ? u.consecutiveFailures : 0;
        add(`upstream-status:${name}`, failures === 0, failures > 0 ? `upstream ${name} failing: lastError=${String(u?.lastError || "error")} x${failures} (lastStatus=${u?.lastStatus ?? "-"})` : `upstream ${name} ok (lastStatus=${u?.lastStatus ?? "-"})`, "warn");
      }
    }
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
  if (process.platform !== "win32") {
    add("autostart", false, "Windows current-user Startup check is not applicable on this platform", "warn");
  } else {
    const startup = startupFile(env);
    const wrapper = path.join(path.dirname(configPath), "relay-service.cmd");
    const startupExists = Boolean(startup) && fs.existsSync(startup);
    const wrapperExists = fs.existsSync(wrapper);
    if (startupExists) {
      const content = wrapperExists ? fs.readFileSync(wrapper, "utf8") : "";
      const expected = `"${nodePath}" "${cliPath}" relay serve --config "${configPath}"`;
      const expectedEsc = expected.replace(/%/g, "%%");
      const wrapperOk = wrapperExists && (content.includes(expected) || content.includes(expectedEsc));
      add("autostart-wrapper", wrapperOk, wrapperOk ? `Startup -> ${wrapper} -> current ${VERSION} CLI` : `Startup file exists but wrapper is stale/missing; run relay autostart on with ${VERSION}`);
    } else {
      add("autostart", false, "not enabled (optional; relay autostart on)", "warn");
    }
  }
  return { ok: checks.every((check) => check.ok), version: VERSION, configPath, checks, warnings, health: health.payload ?? null };
}

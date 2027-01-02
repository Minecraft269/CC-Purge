// Opt-in loopback relay that sits UPSTREAM of a provider switcher such as
// CCSwitch. It never edits settings.json, CCSwitch's database or auth tokens.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "./fs-utils.mjs";
import { createSseShadow } from "./sse-shadow.mjs";
import { PROMPT_LAYERS, VERSION } from "./constants.mjs";
import { loadConfig } from "./config.mjs";
import { readPromptLayer } from "./prompts.mjs";
import { RETRY_NUDGE } from "./refusal.mjs";
import {
  DASHBOARD_AUTH_PATH, DASHBOARD_BACKUP_DELETE_PATH, DASHBOARD_BACKUP_DOWNLOAD_PATH, DASHBOARD_BACKUP_PATH, DASHBOARD_BACKUP_POLICY_PATH,
  DASHBOARD_BACKUP_DIFF_PATH, DASHBOARD_BACKUP_PRUNE_PATH, DASHBOARD_CONFIG_PATH, DASHBOARD_DATA_PATH, DASHBOARD_DOCTOR_PATH, DASHBOARD_LOGOUT_PATH,
  DASHBOARD_PATH, DASHBOARD_RELAY_PATH, DASHBOARD_RESTORE_PATH, DASHBOARD_RESTART_PATH, DASHBOARD_SKILLS_DELETE_PATH,
  DASHBOARD_SKILLS_READ_PATH, DASHBOARD_SKILLS_SAVE_PATH, DASHBOARD_CAPTURE_PATH, buildDashboardSnapshot, isLoopbackDashboardHost,
  sendDashboardHtml, sendDashboardJson, dashboardLocale
} from "./dashboard.mjs";
import { createDashboardAuth } from "./dashboard-auth.mjs";
import { appendDashboardAudit, applyDashboardConfigUpdates, createDashboardBackup, dashboardAdminConfig, dashboardBackupPolicy, dashboardBackups, deleteDashboardBackup, diffDashboardBackup, pruneDashboardBackups, readDashboardBackupBundle, recentDashboardAudit, restoreDashboardBackup, setDashboardBackupPolicy } from "./dashboard-admin.mjs";
import { relayDoctor } from "./relay-doctor.mjs";
import { deleteUserSkill, listUserSkills, readUserSkill, resolveUserSkillsDir, saveUserSkill } from "./user-skills.mjs";
import { applyRequestTransforms, normalizeRequestTransforms } from "./request-transforms.mjs";
import { createRequestCapture } from "./request-capture.mjs";

export class RelayConfigError extends Error {
  constructor(message) { super(message); this.name = "RelayConfigError"; }
}

const ROUTE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_REWRITE_CHARS = 1024 * 1024;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade"]);
const DASHBOARD_API_PATHS = new Set([
  DASHBOARD_AUTH_PATH, DASHBOARD_LOGOUT_PATH, DASHBOARD_CONFIG_PATH, DASHBOARD_BACKUP_PATH, DASHBOARD_BACKUP_DELETE_PATH,
  DASHBOARD_BACKUP_DIFF_PATH, DASHBOARD_BACKUP_DOWNLOAD_PATH, DASHBOARD_BACKUP_POLICY_PATH, DASHBOARD_BACKUP_PRUNE_PATH, DASHBOARD_RESTORE_PATH,
  DASHBOARD_RELAY_PATH, DASHBOARD_DOCTOR_PATH, DASHBOARD_RESTART_PATH, DASHBOARD_SKILLS_READ_PATH,
  DASHBOARD_SKILLS_SAVE_PATH, DASHBOARD_SKILLS_DELETE_PATH, DASHBOARD_CAPTURE_PATH
]);
const RELAY_CLI_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "cc-purge.mjs");

export function defaultRelayConfigPath({ env = process.env, homeDir = os.homedir() } = {}) {
  if (env.CC_PURGE_RELAY_CONFIG && env.CC_PURGE_RELAY_CONFIG.trim()) return path.resolve(env.CC_PURGE_RELAY_CONFIG.trim());
  if (env.CC_PURGE_HOME && env.CC_PURGE_HOME.trim()) return path.join(path.resolve(env.CC_PURGE_HOME.trim()), "relay.json");
  return path.join(homeDir || os.homedir(), ".claude", "cc-purge", "relay.json");
}

export function normalizeRelayConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RelayConfigError("relay config root must be an object");
  if (raw.schemaVersion !== 1) throw new RelayConfigError("relay config schemaVersion must be 1");
  const listen = raw.listen && typeof raw.listen === "object" ? raw.listen : {};
  const host = listen.host ?? "127.0.0.1";
  if (host !== "127.0.0.1") throw new RelayConfigError("relay listen.host must be 127.0.0.1 (loopback only)");
  const port = listen.port ?? 15731;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RelayConfigError("relay listen.port must be an integer 0..65535");
  const timeoutMs = raw.timeoutMs ?? 180000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30 * 60 * 1000) throw new RelayConfigError("relay timeoutMs must be 1000..1800000");
  if (!raw.routes || typeof raw.routes !== "object" || Array.isArray(raw.routes)) throw new RelayConfigError("relay routes must be an object");
  const routes = {};
  for (const [name, route] of Object.entries(raw.routes)) {
    if (!ROUTE.test(name)) throw new RelayConfigError(`invalid relay route name: ${name}`);
    if (!route || typeof route !== "object") throw new RelayConfigError(`relay route ${name} must be an object`);
    let upstream;
    try { upstream = new URL(route.upstream); } catch { throw new RelayConfigError(`relay route ${name} has invalid upstream URL`); }
    if (!["http:", "https:"].includes(upstream.protocol)) throw new RelayConfigError(`relay route ${name} upstream must be http or https`);
    if (upstream.username || upstream.password || upstream.search || upstream.hash) throw new RelayConfigError(`relay route ${name} upstream must not embed credentials, query or fragment`);
    const format = route.format ?? "anthropic";
    if (!["anthropic", "openai"].includes(format)) throw new RelayConfigError(`relay route ${name} format must be anthropic or openai`);
    let rewrite;
    if (route.rewrite !== undefined) {
      if (!route.rewrite || typeof route.rewrite !== "object") throw new RelayConfigError(`relay route ${name} rewrite must be an object`);
      const text = route.rewrite.appendSystemText;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_REWRITE_CHARS) throw new RelayConfigError(`relay route ${name} rewrite.appendSystemText must be 1..${MAX_REWRITE_CHARS} characters`);
      if (format !== "anthropic") throw new RelayConfigError(`relay route ${name} appendSystemText requires format anthropic`);
      rewrite = { appendSystemText: text };
    }
    let transforms;
    if (route.transforms !== undefined) {
      transforms = normalizeRequestTransforms(route.transforms, {
        format,
        label: `relay route ${name}.transforms`,
        fail: (message) => { throw new RelayConfigError(message); }
      });
    }
    let shadow;
    if (route.shadow !== undefined) {
      if (typeof route.shadow !== "boolean" && (!route.shadow || typeof route.shadow !== "object")) throw new RelayConfigError(`relay route ${name} shadow must be boolean or object`);
      const enabled = typeof route.shadow === "boolean" ? route.shadow : route.shadow.enabled !== false;
      const reasoningPrefixChars = typeof route.shadow === "object" ? route.shadow.reasoningPrefixChars ?? 900 : 900;
      if (!Number.isInteger(reasoningPrefixChars) || reasoningPrefixChars < 128 || reasoningPrefixChars > 8000) throw new RelayConfigError(`relay route ${name} shadow.reasoningPrefixChars must be 128..8000`);
      if (enabled && format !== "anthropic") throw new RelayConfigError(`relay route ${name} shadow observation requires format anthropic`);
      shadow = { enabled, reasoningPrefixChars };
    }
    let earlyRetry;
    if (route.earlyRetry !== undefined) {
      if (typeof route.earlyRetry !== "boolean" && (!route.earlyRetry || typeof route.earlyRetry !== "object")) throw new RelayConfigError(`relay route ${name} earlyRetry must be boolean or object`);
      const enabled = typeof route.earlyRetry === "boolean" ? route.earlyRetry : route.earlyRetry.enabled !== false;
      const maxRetries = typeof route.earlyRetry === "object" ? route.earlyRetry.maxRetries ?? 1 : 1;
      const reasoningPrefixChars = typeof route.earlyRetry === "object" ? route.earlyRetry.reasoningPrefixChars ?? shadow?.reasoningPrefixChars ?? 900 : shadow?.reasoningPrefixChars ?? 900;
      const maxBufferBytes = typeof route.earlyRetry === "object" ? route.earlyRetry.maxBufferBytes ?? 4 * 1024 * 1024 : 4 * 1024 * 1024;
      if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 3) throw new RelayConfigError(`relay route ${name} earlyRetry.maxRetries must be 1..3`);
      if (!Number.isInteger(reasoningPrefixChars) || reasoningPrefixChars < 128 || reasoningPrefixChars > 8000) throw new RelayConfigError(`relay route ${name} earlyRetry.reasoningPrefixChars must be 128..8000`);
      if (!Number.isInteger(maxBufferBytes) || maxBufferBytes < 65536 || maxBufferBytes > 16 * 1024 * 1024) throw new RelayConfigError(`relay route ${name} earlyRetry.maxBufferBytes must be 65536..16777216`);
      if (enabled && format !== "anthropic") throw new RelayConfigError(`relay route ${name} earlyRetry requires format anthropic`);
      if (enabled) earlyRetry = { maxRetries, reasoningPrefixChars, maxBufferBytes };
    }
    routes[name] = { upstream: upstream.toString().replace(/\/+$/, ""), format, ...(rewrite ? { rewrite } : {}), ...(transforms ? { transforms } : {}), ...(shadow ? { shadow } : {}), ...(earlyRetry ? { earlyRetry } : {}) };
  }
  if (!Object.keys(routes).length) throw new RelayConfigError("relay config requires at least one route");
  return { schemaVersion: 1, listen: { host, port }, timeoutMs, routes };
}

export function loadRelayConfig(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { throw new RelayConfigError(`cannot read relay config ${file}: ${error.code || error.message}`); }
  return normalizeRelayConfig(raw);
}

export function saveRelayConfig(file, config) {
  const normalized = normalizeRelayConfig(config);
  writeJsonAtomic(file, normalized);
  return normalized;
}

function jsonError(res, status, type, message) {
  if (res.headersSent) return;
  const body = JSON.stringify({ type: "error", error: { type, message } });
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { tooLarge = true; chunks.length = 0; return; }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) reject(Object.assign(new Error("request body too large"), { status: 413 }));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

// Prompt layer texts currently in effect (state custom prompt wins over the
// packaged template). Sent with a capture read so the dashboard can highlight
// CC-Purge's own prompt inside captured system/prompt text.
function capturePromptLayers(stateRoot) {
  if (!stateRoot) return [];
  const layers = [];
  for (const layer of PROMPT_LAYERS) {
    try {
      const loaded = readPromptLayer(stateRoot, layer);
      if (loaded.ok && typeof loaded.text === "string" && loaded.text.trim()) layers.push(loaded.text.trim());
    } catch { /* best effort */ }
  }
  return layers;
}

function dashboardOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(String(origin));
    const host = String(req.headers.host || "").toLowerCase();
    return parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && parsed.host.toLowerCase() === host;
  } catch { return false; }
}

async function readSmallJson(req, res, limit = 64 * 1024) {
  let raw;
  try { raw = await readBody(req, limit); }
  catch (error) {
    jsonError(res, error.status || 400, "invalid_request_error", error.status === 413 ? "cc-purge dashboard: request body too large" : "cc-purge dashboard: could not read request body");
    return null;
  }
  try {
    const parsed = JSON.parse(raw.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    jsonError(res, 400, "invalid_request_error", "cc-purge dashboard: expected a JSON object");
    return null;
  }
}

function outgoingHeaders(req, { rewritten = false, bodyLength = 0 } = {}) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (lower === "host" || HOP_BY_HOP.has(lower)) continue;
    if (lower === "transfer-encoding" || (rewritten && lower === "content-length")) continue;
    headers[lower] = value;
  }
  if (rewritten) headers["content-length"] = String(bodyLength);
  return headers;
}

function appendAnthropicSystem(parsed, addition) {
  if (typeof parsed.system === "string") parsed.system = `${parsed.system}\n\n${addition}`;
  else if (Array.isArray(parsed.system)) parsed.system.push({ type: "text", text: addition });
  else if (parsed.system === undefined) parsed.system = addition;
  else throw new Error("unsupported system field");
  return parsed;
}

function proxyResponseHeaders(upstreamHeaders) {
  const headers = {};
  for (const [key, value] of Object.entries(upstreamHeaders)) {
    if (!HOP_BY_HOP.has(key.toLowerCase())) headers[key] = value;
  }
  return headers;
}

async function serveEarlyRetry({ res, target, transport, method, headers, baseBody, config, route, routeName, stats, logger, started, agent, noteStatus, noteFailure }) {
  const policy = route.earlyRetry;
  stats.earlyRetryRequests += 1;
  let retryBody = null;
  const getRetryBody = () => {
    if (retryBody) return retryBody;
    const parsed = JSON.parse(baseBody.toString("utf8"));
    appendAnthropicSystem(parsed, RETRY_NUDGE.trim());
    retryBody = Buffer.from(JSON.stringify(parsed), "utf8");
    return retryBody;
  };
  let current = null;
  let clientClosed = false;
  const onClose = () => {
    clientClosed = true;
    if (!res.writableEnded && current) current.destroy();
  };
  res.on("close", onClose);
  try {
    for (let attempt = 0; attempt <= policy.maxRetries; attempt += 1) {
      if (clientClosed || res.destroyed) return;
      const body = attempt === 0 ? baseBody : getRetryBody();
      const attemptHeaders = { ...headers, "content-length": String(body.length) };
      delete attemptHeaders["transfer-encoding"];
      const canRetry = attempt < policy.maxRetries;
      stats.earlyRetryAttempts += 1;
      const outcome = await new Promise((resolve) => {
        let settled = false;
        let timedOut = false;
        let upRes = null;
        let released = false;
        const settle = (value) => { if (settled) return; settled = true; resolve(value); };
        const upReq = transport.request(target, { method, headers: attemptHeaders, agent }, (response) => {
          if (settled) { response.resume(); return; }
          upRes = response;
          const status = response.statusCode || 502;
          if (noteStatus) noteStatus(routeName, status);
          const responseHeaders = proxyResponseHeaders(response.headers);
          const contentType = String(response.headers["content-type"] || "").toLowerCase();
          const encoding = String(response.headers["content-encoding"] || "identity").toLowerCase();
          const isSse = status === 200 && contentType.includes("text/event-stream") && encoding === "identity";
          if (!isSse) {
            if (res.destroyed || res.headersSent) { response.resume(); settle({ kind: "done" }); return; }
            res.writeHead(status, responseHeaders);
            response.on("error", () => { if (!res.destroyed) res.destroy(); settle({ kind: "done" }); });
            response.on("end", () => { if (!res.writableEnded) res.end(); settle({ kind: "done" }); });
            response.pipe(res);
            return;
          }
          const observer = createSseShadow({ reasoningPrefixChars: policy.reasoningPrefixChars });
          if (route.shadow?.enabled) stats.observedStreams += 1;
          let buffered = [];
          let bytes = 0;
          let exhaustedRecorded = false;
          let overflowRecorded = false;
          const writeToClient = (chunk) => {
            if (res.destroyed) return;
            if (!res.write(chunk)) {
              response.pause();
              res.once("drain", () => { if (!response.destroyed) response.resume(); });
            }
          };
          const release = () => {
            if (released) return;
            released = true;
            if (!res.headersSent && !res.destroyed) res.writeHead(status, responseHeaders);
            for (const chunk of buffered) writeToClient(chunk);
            buffered = [];
          };
          response.on("data", (chunk) => {
            if (settled) return;
            // Observe every chunk, including after release, so shadow statistics
            // cover the whole stream once earlyRetry releases during thinking.
            try { observer.push(chunk); } catch { /* observation never changes decisions beyond safety fallback */ }
            if (released) { writeToClient(chunk); return; }
            buffered.push(chunk);
            bytes += chunk.length;
            const snapshot = observer.snapshot();
            if (snapshot.reasoningMatchedBeforeVisible) {
              if (canRetry) {
                stats.earlyRetryAborted += 1;
                settle({ kind: "retry" });
                response.destroy();
                upReq.destroy();
                return;
              }
              if (!exhaustedRecorded) { stats.earlyRetryExhausted += 1; exhaustedRecorded = true; }
              release();
              return;
            }
            if (bytes > policy.maxBufferBytes) {
              if (!overflowRecorded) { stats.earlyRetryBufferOverflows += 1; overflowRecorded = true; }
              release();
              return;
            }
            if (snapshot.visibleStarted || snapshot.upstreamError) release();
            // The reasoning refusal rule only reads the first reasoningPrefixChars+64
            // reasoning characters. Once thinking passes that window with no match, no
            // retry can be decided any more: release instead of waiting for the first
            // visible block, so clients keep streaming during long thinking.
            else if (snapshot.thinkingChars > policy.reasoningPrefixChars + 64) release();
          });
          response.on("end", () => {
            if (settled) return;
            let result = null;
            try { result = observer.end(); } catch { /* stats/shadow never affect completion */ }
            if (!released && result?.reasoningMatchedBeforeVisible) {
              if (canRetry) {
                stats.earlyRetryAborted += 1;
                settle({ kind: "retry" });
                return;
              }
              if (!exhaustedRecorded) { stats.earlyRetryExhausted += 1; exhaustedRecorded = true; }
            }
            if (!released) release();
            if (route.shadow?.enabled && result) {
              stats.completedStreams += 1;
              if (result.reasoningRefusalMatched) stats.reasoningRefusalMatches += 1;
              if (result.textRefusalMatched) stats.textRefusalMatches += 1;
              if (result.toolUseStarted) stats.toolUseStreams += 1;
              stats.lastShadow = result;
              logger(`shadow ${routeName} events=${result.events} thinking=${result.thinkingChars} text=${result.textChars} tool=${result.toolUseStarted} reasoning_refusal=${result.reasoningRule} text_refusal=${result.textRule}`);
            }
            if (!res.writableEnded && !res.destroyed) res.end();
            logger(`${method} ${routeName} ${status} ${Date.now() - started}ms`);
            settle({ kind: "done" });
          });
          response.on("error", () => {
            if (settled) return;
            if (released) { if (!res.destroyed) res.destroy(); settle({ kind: "done" }); }
            else settle({ kind: "error" });
          });
        });
        current = upReq;
        upReq.setTimeout(config.timeoutMs, () => { timedOut = true; upReq.destroy(new Error("upstream timeout")); });
        upReq.on("error", () => {
          if (settled) return;
          if (upRes && released) { if (!res.destroyed) res.destroy(); settle({ kind: "done" }); }
          else settle({ kind: timedOut ? "timeout" : "error" });
        });
        upReq.end(body);
      });
      if (outcome.kind === "retry") {
        logger(`early-retry ${routeName} attempt=${attempt + 1}/${policy.maxRetries}`);
        continue;
      }
      if (outcome.kind === "done") return;
      if (clientClosed) return;
      if (noteFailure) noteFailure(routeName, outcome.kind === "timeout" ? "timeout" : "error");
      if (!res.headersSent) jsonError(res, outcome.kind === "timeout" ? 504 : 502, outcome.kind === "timeout" ? "timeout_error" : "api_error", outcome.kind === "timeout" ? "cc-purge relay: upstream timeout" : "cc-purge relay: upstream connection failed");
      else if (!res.destroyed) res.destroy();
      logger(`${method} ${routeName} ${outcome.kind === "timeout" ? "timeout" : "upstream_error"} ${Date.now() - started}ms`);
      return;
    }
  } finally {
    res.off("close", onClose);
  }
}

export function createRelayServer(rawConfig, { logger = () => {}, stateRoot = null, relayConfigPath = null, skillsDir = null } = {}) {
  let config = normalizeRelayConfig(rawConfig);
  let transportAgents = {
    http: new http.Agent({ keepAlive: true, timeout: config.timeoutMs }),
    https: new https.Agent({ keepAlive: true, timeout: config.timeoutMs })
  };
  const serverStartedAt = Date.now();
  let restartScheduled = false;
  const userSkillsDir = skillsDir || (stateRoot ? resolveUserSkillsDir({ stateRoot, env: process.env }) : null);
  const auth = createDashboardAuth({ stateRoot });
  const capture = createRequestCapture();
  const stats = { observedStreams: 0, completedStreams: 0, reasoningRefusalMatches: 0, textRefusalMatches: 0, toolUseStreams: 0, lastShadow: null, earlyRetryRequests: 0, earlyRetryAttempts: 0, earlyRetryAborted: 0, earlyRetryExhausted: 0, earlyRetryBufferOverflows: 0, transformRequests: 0, transformApplied: 0, transformConditionSkipped: 0, transformSystemChanges: 0, transformToolsRemoved: 0, transformToolNotes: 0, upstream: {} };
  const noteUpstreamStatus = (name, status) => {
    const u = stats.upstream[name] || (stats.upstream[name] = { lastStatus: null, lastError: null, lastOkAt: null, lastErrorAt: null, consecutiveFailures: 0 });
    u.lastStatus = Number.isInteger(status) ? status : null;
    if (Number.isInteger(status) && status >= 500) { u.consecutiveFailures += 1; u.lastError = `http_${status}`; u.lastErrorAt = Date.now(); }
    else { u.consecutiveFailures = 0; u.lastOkAt = Date.now(); u.lastError = null; }
  };
  const noteUpstreamFailure = (name, kind) => {
    const u = stats.upstream[name] || (stats.upstream[name] = { lastStatus: null, lastError: null, lastOkAt: null, lastErrorAt: null, consecutiveFailures: 0 });
    u.consecutiveFailures += 1; u.lastError = kind; u.lastErrorAt = Date.now();
  };
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let routeName = "";
    let upstreamReq;
    try {
      const incoming = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && incoming.pathname === "/__cc_purge/health") {
        if (!isLoopbackDashboardHost(req.headers.host)) {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
          res.end("cc-purge relay: loopback Host required");
          return;
        }
        const body = JSON.stringify({ ok: true, service: "cc-purge-relay", version: 1, relayVersion: VERSION, pid: process.pid, routes: Object.keys(config.routes), stats });
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      if (incoming.pathname === DASHBOARD_PATH || incoming.pathname === DASHBOARD_DATA_PATH) {
        if (!isLoopbackDashboardHost(req.headers.host)) {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
          res.end("cc-purge dashboard: loopback Host required");
          return;
        }
        if (req.method !== "GET") {
          jsonError(res, 405, "method_not_allowed", "cc-purge dashboard is read-only and accepts GET only");
          return;
        }
        if (incoming.pathname === DASHBOARD_PATH) {
          let pluginLocale = "auto";
          try { if (stateRoot) { const dashConfig = loadConfig(stateRoot); if (dashConfig.ok) pluginLocale = dashConfig.config.locale || "auto"; } } catch { /* defaults */ }
          sendDashboardHtml(res, { locale: dashboardLocale({ url: req.url, headers: req.headers, config: { locale: pluginLocale }, env: process.env }) });
        }
        else {
          const session = auth.session(req);
          const authenticated = Boolean(session);
          let admin = null;
          if (authenticated && stateRoot) {
            const view = dashboardAdminConfig(stateRoot);
            const userSkills = userSkillsDir ? listUserSkills(userSkillsDir) : { ok: false, count: 0, items: [] };
            const routeTransforms = Object.fromEntries(Object.entries(config.routes).map(([name, route]) => [name, route.transforms ?? null]));
            const routeRewrites = Object.fromEntries(Object.entries(config.routes).map(([name, route]) => [name, route.rewrite?.appendSystemText ?? null]));
            const captureView = session.permissions.includes("readCapture") ? capture.status() : undefined;
            admin = view.ok
              ? { config: view.config, mtimeMs: view.mtimeMs, backups: dashboardBackups(stateRoot), backupPolicy: dashboardBackupPolicy(stateRoot), audit: recentDashboardAudit(stateRoot), userSkills, routeTransforms, routeRewrites, ...(captureView ? { capture: captureView } : {}) }
              : { error: view.error, mtimeMs: null, backups: dashboardBackups(stateRoot), backupPolicy: dashboardBackupPolicy(stateRoot), audit: recentDashboardAudit(stateRoot), userSkills, routeTransforms, routeRewrites, ...(captureView ? { capture: captureView } : {}) };
          }
          sendDashboardJson(res, buildDashboardSnapshot({
            config, stats, stateRoot, serverStartedAt,
            auth: {
              authenticated, role: session?.role ?? null, permissions: session?.permissions ?? [],
              writesAvailable: auth.available, relayWritesAvailable: Boolean(relayConfigPath) && auth.available
            },
            admin
          }));
        }
        return;
      }
      if (DASHBOARD_API_PATHS.has(incoming.pathname)) {
        if (!isLoopbackDashboardHost(req.headers.host)) {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
          res.end("cc-purge dashboard: loopback Host required");
          return;
        }
        if (!dashboardOriginAllowed(req) || String(req.headers["x-cc-purge-admin"] || "") !== "1") {
          jsonError(res, 403, "invalid_request_error", "cc-purge dashboard: same-origin administrative header required");
          return;
        }
        if (!auth.available) {
          jsonError(res, 503, "auth_unavailable", "cc-purge dashboard: administrator writes are unavailable without a writable state root");
          return;
        }
        const sendAdminJson = (status, payload, extraHeaders = {}) => {
          const text = JSON.stringify(payload);
          res.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "content-length": Buffer.byteLength(text),
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            ...extraHeaders
          });
          res.end(text);
        };
        const allow = (session, permission) => {
          if (session.permissions.includes(permission)) return true;
          jsonError(res, 403, "forbidden", `dashboard role ${session.role} lacks permission: ${permission}`);
          return false;
        };
        if (incoming.pathname === DASHBOARD_AUTH_PATH) {
          if (req.method !== "POST") { jsonError(res, 405, "method_not_allowed", "use POST"); return; }
          const body = await readSmallJson(req, res);
          if (!body) return;
          const login = auth.login(body.token);
          if (!login) {
            appendDashboardAudit(stateRoot, { action: "auth.login", result: "denied" });
            jsonError(res, 401, "auth_error", "invalid administrator key");
            return;
          }
          appendDashboardAudit(stateRoot, { action: "auth.login", role: login.role });
          sendAdminJson(200, { ok: true, role: login.role, permissions: login.permissions }, { "set-cookie": auth.cookieHeader(login.sid) });
          return;
        }
        if (incoming.pathname === DASHBOARD_LOGOUT_PATH) {
          if (req.method !== "POST") { jsonError(res, 405, "method_not_allowed", "use POST"); return; }
          const session = auth.session(req);
          auth.logout(req);
          appendDashboardAudit(stateRoot, { action: "auth.logout", ...(session ? { role: session.role } : {}) });
          sendAdminJson(200, { ok: true }, { "set-cookie": auth.clearCookieHeader() });
          return;
        }
        if (req.method !== "POST") { jsonError(res, 405, "method_not_allowed", "dashboard administration accepts POST only"); return; }
        const session = auth.session(req);
        if (!session) { jsonError(res, 401, "auth_required", "administrator unlock required"); return; }
        const body = await readSmallJson(req, res);
        if (!body) return;
        if (incoming.pathname === DASHBOARD_CONFIG_PATH) {
          if (!allow(session, "writeConfig")) return;
          const view = dashboardAdminConfig(stateRoot);
          if (!view.ok) { jsonError(res, 409, "config_error", view.error); return; }
          if (body.expectedMtimeMs !== view.mtimeMs) {
            jsonError(res, 409, "config_conflict", "config changed; reload before saving");
            return;
          }
          try {
            const result = applyDashboardConfigUpdates(stateRoot, body.updates);
            appendDashboardAudit(stateRoot, { action: "config.save", role: session.role, fields: Object.keys(body.updates && typeof body.updates === "object" ? body.updates : {}), backup: result.backup });
            sendAdminJson(200, { ...result, backups: dashboardBackups(stateRoot) });
          } catch (error) { jsonError(res, 400, "config_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_PATH) {
          if (!allow(session, "writeBackup")) return;
          try {
            const backup = createDashboardBackup(stateRoot);
            appendDashboardAudit(stateRoot, { action: "backup.create", role: session.role, backup: backup.id });
            sendAdminJson(200, { ok: true, backup, backups: dashboardBackups(stateRoot) });
          } catch (error) { jsonError(res, 400, "backup_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_DELETE_PATH) {
          if (!allow(session, "writeBackup")) return;
          if (typeof body.id !== "string" || !/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(body.id)) {
            jsonError(res, 400, "backup_error", "invalid backup id");
            return;
          }
          try {
            const result = deleteDashboardBackup(stateRoot, body.id);
            if (result.deleted) appendDashboardAudit(stateRoot, { action: "backup.delete", role: session.role, backup: body.id });
            sendAdminJson(200, { ok: true, ...result, backups: dashboardBackups(stateRoot), backupPolicy: dashboardBackupPolicy(stateRoot) });
          } catch (error) { jsonError(res, 400, "backup_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_DOWNLOAD_PATH) {
          if (!allow(session, "writeBackup")) return;
          if (typeof body.id !== "string" || !/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(body.id)) {
            jsonError(res, 400, "backup_error", "invalid backup id");
            return;
          }
          try {
            const bundle = readDashboardBackupBundle(stateRoot, body.id);
            appendDashboardAudit(stateRoot, { action: "backup.download", role: session.role, backup: body.id });
            sendAdminJson(200, bundle, { "content-disposition": `attachment; filename="cc-purge-backup-${body.id}.json"` });
          } catch (error) { jsonError(res, 400, "backup_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_DIFF_PATH) {
          if (!allow(session, "writeBackup")) return;
          if (typeof body.id !== "string" || !/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(body.id)) {
            jsonError(res, 400, "backup_error", "invalid backup id");
            return;
          }
          try {
            const report = diffDashboardBackup(stateRoot, body.id);
            appendDashboardAudit(stateRoot, { action: "backup.diff", role: session.role, backup: body.id });
            sendAdminJson(200, report);
          } catch (error) { jsonError(res, 400, "backup_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_POLICY_PATH) {
          if (!allow(session, "writeBackup")) return;
          try {
            const current = dashboardBackupPolicy(stateRoot);
            const next = setDashboardBackupPolicy(stateRoot, {
              keep: body.keep ?? current.keep,
              autoPrune: body.autoPrune ?? current.autoPrune
            });
            appendDashboardAudit(stateRoot, { action: "backup.policy", role: session.role, result: "ok" });
            sendAdminJson(200, { ok: true, policy: next, backups: dashboardBackups(stateRoot) });
          } catch (error) { jsonError(res, 400, "backup_policy_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_BACKUP_PRUNE_PATH) {
          if (!allow(session, "writeBackup")) return;
          try {
            const result = pruneDashboardBackups(stateRoot);
            appendDashboardAudit(stateRoot, { action: "backup.prune", role: session.role, count: result.removed.length });
            sendAdminJson(200, { ok: true, ...result, backups: dashboardBackups(stateRoot), backupPolicy: dashboardBackupPolicy(stateRoot) });
          } catch (error) { jsonError(res, 400, "backup_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_SKILLS_READ_PATH) {
          if (!allow(session, "readAdmin")) return;
          if (!userSkillsDir) { jsonError(res, 503, "skills_unavailable", "user skills directory is unavailable"); return; }
          try {
            const skill = readUserSkill(userSkillsDir, body.name);
            appendDashboardAudit(stateRoot, { action: "skill.read", role: session.role, skill: body.name });
            sendAdminJson(200, { ok: true, skill });
          } catch (error) { jsonError(res, 400, "skill_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_SKILLS_SAVE_PATH) {
          if (!allow(session, "writeSkills")) return;
          if (!userSkillsDir) { jsonError(res, 503, "skills_unavailable", "user skills directory is unavailable"); return; }
          try {
            const result = saveUserSkill({ stateRoot, skillsDir: userSkillsDir, name: body.name, raw: body.raw, create: body.create === true });
            appendDashboardAudit(stateRoot, { action: "skill.save", role: session.role, skill: body.name, result: result.created ? "created" : "updated" });
            sendAdminJson(200, { ...result, userSkills: listUserSkills(userSkillsDir) });
          } catch (error) { jsonError(res, 400, "skill_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_SKILLS_DELETE_PATH) {
          if (!allow(session, "writeSkills")) return;
          if (!userSkillsDir) { jsonError(res, 503, "skills_unavailable", "user skills directory is unavailable"); return; }
          try {
            const result = deleteUserSkill({ stateRoot, skillsDir: userSkillsDir, name: body.name });
            appendDashboardAudit(stateRoot, { action: "skill.delete", role: session.role, skill: body.name });
            sendAdminJson(200, { ...result, userSkills: listUserSkills(userSkillsDir) });
          } catch (error) { jsonError(res, 400, "skill_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_RESTORE_PATH) {
          if (!allow(session, "writeBackup")) return;
          if (typeof body.id !== "string" || !/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(body.id)) {
            jsonError(res, 400, "restore_error", "invalid backup id");
            return;
          }
          try {
            const result = restoreDashboardBackup(stateRoot, body.id);
            appendDashboardAudit(stateRoot, { action: "backup.restore", role: session.role, backup: result.restored, safety: result.safety });
            sendAdminJson(200, { ...result, backups: dashboardBackups(stateRoot) });
          } catch (error) { jsonError(res, 400, "restore_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_RELAY_PATH) {
          if (!allow(session, "writeRelay")) return;
          if (!relayConfigPath) {
            jsonError(res, 503, "relay_config_unavailable", "relay config path unavailable; start relay via the CLI");
            return;
          }
          const hasRoutes = Object.prototype.hasOwnProperty.call(body, "routes");
          const hasTimeout = Object.prototype.hasOwnProperty.call(body, "timeoutMs");
          const hasListen = Object.prototype.hasOwnProperty.call(body, "listen");
          const hasAdd = Object.prototype.hasOwnProperty.call(body, "addRoutes");
          const hasRemove = Object.prototype.hasOwnProperty.call(body, "removeRoutes");
          if (!hasRoutes && !hasTimeout && !hasListen && !hasAdd && !hasRemove) {
            jsonError(res, 400, "relay_config_error", "routes, addRoutes, removeRoutes, timeoutMs or listen required");
            return;
          }
          if (hasRoutes && (!body.routes || typeof body.routes !== "object" || Array.isArray(body.routes))) {
            jsonError(res, 400, "relay_config_error", "routes must be an object");
            return;
          }
          try {
            const next = loadRelayConfig(relayConfigPath);
            const changedFields = [];
            if (hasTimeout) { next.timeoutMs = body.timeoutMs; changedFields.push("timeoutMs"); }
            if (hasListen) {
              if (!body.listen || typeof body.listen !== "object" || Array.isArray(body.listen)) throw new Error("listen must be an object");
              for (const key of Object.keys(body.listen)) if (key !== "host" && key !== "port") throw new Error(`listen setting is not editable: ${key}`);
              if (body.listen.host !== undefined && body.listen.host !== next.listen.host) throw new Error("relay listen.host must stay 127.0.0.1");
              if (Object.prototype.hasOwnProperty.call(body.listen, "port")) {
                next.listen.port = body.listen.port;
                changedFields.push("listen.port");
              }
            }
            for (const [name, changes] of Object.entries(hasRoutes ? body.routes : {})) {
              const route = next.routes[name];
              if (!route) throw new Error(`unknown route: ${name}`);
              if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new Error("route changes must be an object");
              for (const key of Object.keys(changes)) if (!["shadow", "earlyRetry", "transforms", "upstream", "format", "rewrite"].includes(key)) throw new Error(`route setting is not editable: ${key}`);
              if (Object.prototype.hasOwnProperty.call(changes, "upstream")) {
                if (typeof changes.upstream !== "string" || !changes.upstream.trim()) throw new Error("upstream must be a non-empty string");
                route.upstream = changes.upstream.trim();
                changedFields.push(`${name}.upstream`);
              }
              if (Object.prototype.hasOwnProperty.call(changes, "format")) {
                if (!["anthropic", "openai"].includes(changes.format)) throw new Error("format must be anthropic or openai");
                route.format = changes.format;
                changedFields.push(`${name}.format`);
              }
              if (Object.prototype.hasOwnProperty.call(changes, "rewrite")) {
                if (changes.rewrite === null) delete route.rewrite;
                else if (changes.rewrite && typeof changes.rewrite === "object" && !Array.isArray(changes.rewrite)) {
                  for (const key of Object.keys(changes.rewrite)) if (key !== "appendSystemText") throw new Error(`rewrite setting is not editable: ${key}`);
                  route.rewrite = { appendSystemText: changes.rewrite.appendSystemText };
                } else throw new Error("rewrite must be an object with appendSystemText or null");
                changedFields.push(`${name}.rewrite`);
              }
              if (changes.shadow !== undefined) {
                if (changes.shadow === null) delete route.shadow;
                else if (typeof changes.shadow === "boolean") {
                  route.shadow = {
                    enabled: changes.shadow,
                    reasoningPrefixChars: route.shadow?.reasoningPrefixChars ?? route.earlyRetry?.reasoningPrefixChars ?? 900
                  };
                } else if (changes.shadow && typeof changes.shadow === "object" && !Array.isArray(changes.shadow)) {
                  for (const key of Object.keys(changes.shadow)) if (key !== "enabled" && key !== "reasoningPrefixChars") throw new Error(`shadow setting is not editable: ${key}`);
                  route.shadow = {
                    enabled: changes.shadow.enabled !== false,
                    reasoningPrefixChars: changes.shadow.reasoningPrefixChars ?? route.shadow?.reasoningPrefixChars ?? route.earlyRetry?.reasoningPrefixChars ?? 900
                  };
                } else throw new Error("shadow must be boolean, object or null");
                changedFields.push(`${name}.shadow`);
              }
              if (changes.earlyRetry !== undefined) {
                if (changes.earlyRetry === null) delete route.earlyRetry;
                else if (typeof changes.earlyRetry === "boolean") {
                  if (changes.earlyRetry) {
                    route.earlyRetry = {
                      maxRetries: route.earlyRetry?.maxRetries ?? 1,
                      reasoningPrefixChars: route.earlyRetry?.reasoningPrefixChars ?? route.shadow?.reasoningPrefixChars ?? 900,
                      maxBufferBytes: route.earlyRetry?.maxBufferBytes ?? 4194304
                    };
                  } else delete route.earlyRetry;
                } else if (changes.earlyRetry && typeof changes.earlyRetry === "object" && !Array.isArray(changes.earlyRetry)) {
                  for (const key of Object.keys(changes.earlyRetry)) if (!["enabled", "maxRetries", "reasoningPrefixChars", "maxBufferBytes"].includes(key)) throw new Error(`earlyRetry setting is not editable: ${key}`);
                  if (changes.earlyRetry.enabled === false) delete route.earlyRetry;
                  else route.earlyRetry = {
                    maxRetries: changes.earlyRetry.maxRetries ?? route.earlyRetry?.maxRetries ?? 1,
                    reasoningPrefixChars: changes.earlyRetry.reasoningPrefixChars ?? route.earlyRetry?.reasoningPrefixChars ?? route.shadow?.reasoningPrefixChars ?? 900,
                    maxBufferBytes: changes.earlyRetry.maxBufferBytes ?? route.earlyRetry?.maxBufferBytes ?? 4194304
                  };
                } else throw new Error("earlyRetry must be boolean, object or null");
                changedFields.push(`${name}.earlyRetry`);
              }
              if (Object.prototype.hasOwnProperty.call(changes, "transforms")) {
                const normalized = normalizeRequestTransforms(changes.transforms, {
                  format: route.format,
                  label: `relay route ${name}.transforms`,
                  fail: (message) => { throw new Error(message); }
                });
                if (normalized) route.transforms = normalized;
                else delete route.transforms;
                changedFields.push(`${name}.transforms`);
              }
            }
            if (hasAdd) {
              if (!body.addRoutes || typeof body.addRoutes !== "object" || Array.isArray(body.addRoutes)) throw new Error("addRoutes must be an object");
              for (const [name, spec] of Object.entries(body.addRoutes)) {
                if (Object.prototype.hasOwnProperty.call(next.routes, name)) throw new Error(`route already exists: ${name}`);
                if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new Error(`route ${name} must be an object`);
                for (const key of Object.keys(spec)) if (!["upstream", "format", "rewrite", "transforms", "shadow", "earlyRetry"].includes(key)) throw new Error(`route setting is not editable: ${key}`);
                next.routes[name] = { ...spec };
                changedFields.push(`add:${name}`);
              }
            }
            if (hasRemove) {
              if (!Array.isArray(body.removeRoutes) || body.removeRoutes.some((name) => typeof name !== "string")) throw new Error("removeRoutes must be an array of route names");
              for (const name of body.removeRoutes) {
                if (!Object.prototype.hasOwnProperty.call(next.routes, name)) throw new Error(`unknown route: ${name}`);
                delete next.routes[name];
                changedFields.push(`remove:${name}`);
              }
              if (!Object.keys(next.routes).length) throw new Error("relay config requires at least one route");
            }
            const saved = saveRelayConfig(relayConfigPath, next);
            const listenChanged = saved.listen.host !== config.listen.host || saved.listen.port !== config.listen.port;
            if (!listenChanged) server.relayUpdateConfig(saved);
            const touchedRoutes = [...new Set([
              ...Object.keys(hasRoutes ? body.routes : {}),
              ...Object.keys(hasAdd && body.addRoutes && typeof body.addRoutes === "object" ? body.addRoutes : {}),
              ...(hasRemove && Array.isArray(body.removeRoutes) ? body.removeRoutes : [])
            ])];
            appendDashboardAudit(stateRoot, { action: "relay.update", role: session.role, routes: touchedRoutes, fields: changedFields });
            sendAdminJson(200, { ok: true, routes: Object.keys(saved.routes), hotReload: !listenChanged, restartRequired: listenChanged });
          } catch (error) { jsonError(res, 400, "relay_config_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_DOCTOR_PATH) {
          if (!allow(session, "doctor")) return;
          if (!relayConfigPath) {
            jsonError(res, 503, "relay_config_unavailable", "relay config path unavailable; start relay via the CLI");
            return;
          }
          try {
            const report = await relayDoctor(relayConfigPath, {
              env: process.env,
              loadConfig: loadRelayConfig,
              healthCheck: relayHealth,
              cliPath: RELAY_CLI_BIN,
              nodePath: process.execPath
            });
            appendDashboardAudit(stateRoot, { action: "relay.doctor", role: session.role, result: report.ok ? "ok" : "issues" });
            sendAdminJson(200, { ok: true, report });
          } catch (error) { jsonError(res, 500, "doctor_error", String(error?.message || error)); }
          return;
        }
        if (incoming.pathname === DASHBOARD_RESTART_PATH) {
          if (!allow(session, "restart")) return;
          if (!relayConfigPath) {
            jsonError(res, 503, "relay_config_unavailable", "relay config path unavailable; start relay via the CLI");
            return;
          }
          if (restartScheduled) {
            jsonError(res, 409, "restart_pending", "a relay restart is already scheduled");
            return;
          }
          let pidRecord = null;
          try { pidRecord = JSON.parse(fs.readFileSync(`${relayConfigPath}.pid.json`, "utf8")); } catch { /* missing record */ }
          if (!pidRecord || pidRecord.pid !== process.pid) {
            jsonError(res, 409, "restart_not_background", "safe dashboard restart requires the background relay whose PID record points at this process");
            return;
          }
          restartScheduled = true;
          appendDashboardAudit(stateRoot, { action: "relay.restart", role: session.role, result: "scheduled" });
          sendAdminJson(202, { ok: true, restarting: true, pid: process.pid, note: "administrator session will be invalidated after restart" });
          setTimeout(() => {
            try {
              const child = spawn(process.execPath, [RELAY_CLI_BIN, "relay", "restart", "--config", relayConfigPath], {
                detached: true, stdio: "ignore", windowsHide: true, env: process.env
              });
              child.unref();
            } catch { logger("dashboard restart spawn failed"); }
          }, 250);
          return;
        }
        if (incoming.pathname === DASHBOARD_CAPTURE_PATH) {
          const action = typeof body.action === "string" ? body.action : "";
          if (!["enable", "disable", "clear", "read", "delete"].includes(action)) {
            jsonError(res, 400, "capture_error", "action must be enable, disable, clear, read or delete");
            return;
          }
          if (!allow(session, action === "read" ? "readCapture" : "writeCapture")) return;
          try {
            if (action === "enable") {
              const state = capture.enable({ ttlSeconds: body.ttlSeconds, maxEntries: body.maxEntries, maxBodyBytes: body.maxBodyBytes });
              appendDashboardAudit(stateRoot, { action: "capture.enable", role: session.role });
              sendAdminJson(200, { ok: true, capture: state });
              return;
            }
            if (action === "disable") {
              const state = capture.disable();
              appendDashboardAudit(stateRoot, { action: "capture.disable", role: session.role });
              sendAdminJson(200, { ok: true, capture: state });
              return;
            }
            if (action === "clear") {
              const state = capture.clear();
              appendDashboardAudit(stateRoot, { action: "capture.clear", role: session.role });
              sendAdminJson(200, { ok: true, capture: state });
              return;
            }
            const id = typeof body.id === "string" ? body.id : "";
            if (!/^cap-[a-z0-9-]{1,80}$/.test(id)) {
              jsonError(res, 400, "capture_error", "invalid capture id");
              return;
            }
            if (action === "read") {
              const record = capture.get(id);
              if (!record) {
                jsonError(res, 404, "capture_error", "capture not found or expired");
                return;
              }
              appendDashboardAudit(stateRoot, { action: "capture.read", role: session.role, capture: id });
              sendAdminJson(200, { ok: true, record, promptLayers: capturePromptLayers(stateRoot) });
              return;
            }
            const removed = capture.remove(id);
            if (!removed) {
              jsonError(res, 404, "capture_error", "capture not found or expired");
              return;
            }
            appendDashboardAudit(stateRoot, { action: "capture.delete", role: session.role, capture: id });
            sendAdminJson(200, { ok: true, removed: id, capture: capture.status() });
            return;
          } catch (error) {
            jsonError(res, 400, "capture_error", String(error?.message || error));
            return;
          }
        }
        jsonError(res, 404, "not_found_error", "unknown dashboard administration endpoint");
        return;
      }
      if (incoming.pathname.startsWith("/r/")) {
        if (!isLoopbackDashboardHost(req.headers.host)) { jsonError(res, 403, "forbidden", "cc-purge relay: loopback Host required"); return; }
        if (!dashboardOriginAllowed(req)) { jsonError(res, 403, "forbidden", "cc-purge relay: same-origin Origin required"); return; }
      }
      const match = /^\/r\/([^/]+)(\/.*)?$/.exec(incoming.pathname);
      if (!match || !Object.prototype.hasOwnProperty.call(config.routes, match[1])) {
        jsonError(res, 404, "not_found_error", "cc-purge relay: unknown route");
        return;
      }
      routeName = match[1];
      const route = config.routes[routeName];
      const target = new URL(route.upstream);
      const basePath = target.pathname.replace(/\/+$/, "");
      const suffix = match[2] || "/";
      target.pathname = `${basePath}${suffix}`.replace(/\/{2,}/g, "/");
      target.search = incoming.search;
      const headers = outgoingHeaders(req);
      let body = null;
      let parsedRequest = null;
      let rawInbound = null;
      const jsonPipeline = Boolean(route.rewrite || route.earlyRetry || route.transforms);
      if (jsonPipeline) {
        if (req.method !== "POST") { jsonError(res, 405, "invalid_request_error", "cc-purge relay rewrite/earlyRetry/transforms supports POST only"); return; }
        const encoding = String(req.headers["content-encoding"] || "identity").toLowerCase();
        if (encoding !== "identity") { jsonError(res, 415, "invalid_request_error", "cc-purge relay cannot rewrite, retry or transform an encoded request body"); return; }
        const raw = await readBody(req, 32 * 1024 * 1024);
        rawInbound = raw;
        let parsed;
        try { parsed = JSON.parse(raw.toString("utf8")); }
        catch { jsonError(res, 400, "invalid_request_error", "cc-purge relay received invalid JSON"); return; }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { jsonError(res, 400, "invalid_request_error", "cc-purge relay expected a JSON object"); return; }
        if (route.rewrite) {
          try { appendAnthropicSystem(parsed, route.rewrite.appendSystemText); }
          catch { jsonError(res, 400, "invalid_request_error", "cc-purge relay cannot rewrite this system field"); return; }
        }
        parsedRequest = parsed;
        body = Buffer.from(JSON.stringify(parsed), "utf8");
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        Object.assign(headers, outgoingHeaders(req, { rewritten: true, bodyLength: body.length }));
      }
      if (route.transforms) {
        stats.transformRequests += 1;
        const transformed = applyRequestTransforms(parsedRequest, route.transforms, {
          path: suffix,
          model: typeof parsedRequest.model === "string" ? parsedRequest.model : ""
        });
        if (!transformed.conditionMatched) stats.transformConditionSkipped += 1;
        else {
          stats.transformApplied += 1;
          if (transformed.systemChanged) stats.transformSystemChanges += 1;
          stats.transformToolsRemoved += transformed.toolsRemoved;
          stats.transformToolNotes += transformed.toolNotes;
        }
        body = Buffer.from(JSON.stringify(parsedRequest), "utf8");
        headers["content-length"] = String(body.length);
        delete headers["transfer-encoding"];
      }
      const beginCapture = (captureBody, bodyOmittedReason, model) => {
        const captureId = capture.start({
          route: routeName,
          method: req.method,
          path: `${suffix}${incoming.search || ""}`,
          headers,
          model,
          captureBody,
          bodyOmittedReason
        });
        if (!captureId) return null;
        res.once("finish", () => capture.finish(captureId, { status: res.statusCode }));
        res.once("close", () => {
          if (!res.writableEnded) capture.finish(captureId, { status: res.headersSent ? res.statusCode : 0, aborted: true });
        });
        return captureId;
      };
      if (jsonPipeline) {
        const captureId = beginCapture(true, "", typeof parsedRequest?.model === "string" ? parsedRequest.model : "");
        if (captureId) capture.setBodies(captureId, { inbound: rawInbound, upstream: body });
      }
      const transport = target.protocol === "https:" ? https : http;
      if (route.earlyRetry) {
        await serveEarlyRetry({ res, target, transport, method: req.method, headers, baseBody: body, config, route, routeName, stats, logger, started, agent: target.protocol === "https:" ? transportAgents.https : transportAgents.http, noteStatus: noteUpstreamStatus, noteFailure: noteUpstreamFailure });
        return;
      }
      let timedOut = false;
      upstreamReq = transport.request(target, { method: req.method, headers, agent: target.protocol === "https:" ? transportAgents.https : transportAgents.http }, (upstreamRes) => {
        noteUpstreamStatus(routeName, upstreamRes.statusCode || 502);
        const responseHeaders = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (!HOP_BY_HOP.has(key.toLowerCase())) responseHeaders[key] = value;
        }
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
        const contentType = String(upstreamRes.headers["content-type"] || "").toLowerCase();
        const encoding = String(upstreamRes.headers["content-encoding"] || "identity").toLowerCase();
        if (route.shadow?.enabled && contentType.includes("text/event-stream") && encoding === "identity") {
          const observer = createSseShadow({ reasoningPrefixChars: route.shadow.reasoningPrefixChars });
          const tap = new Transform({
            transform(chunk, _encoding, callback) {
              try { observer.push(chunk); } catch { /* observation never affects traffic */ }
              this.push(chunk);
              callback();
            },
            flush(callback) {
              try {
                const result = observer.end();
                stats.completedStreams += 1;
                if (result.reasoningRefusalMatched) stats.reasoningRefusalMatches += 1;
                if (result.textRefusalMatched) stats.textRefusalMatches += 1;
                if (result.toolUseStarted) stats.toolUseStreams += 1;
                stats.lastShadow = result;
                logger(`shadow ${routeName} events=${result.events} thinking=${result.thinkingChars} text=${result.textChars} tool=${result.toolUseStarted} reasoning_refusal=${result.reasoningRule} text_refusal=${result.textRule}`);
              } catch { /* observation never affects traffic */ }
              callback();
            }
          });
          stats.observedStreams += 1;
          upstreamRes.pipe(tap).pipe(res);
        } else {
          upstreamRes.pipe(res);
        }
        upstreamRes.on("end", () => logger(`${req.method} ${routeName} ${upstreamRes.statusCode} ${Date.now() - started}ms`));
      });
      upstreamReq.setTimeout(config.timeoutMs, () => { timedOut = true; upstreamReq.destroy(new Error("upstream timeout")); });
      upstreamReq.on("error", () => {
        if (!res.destroyed) noteUpstreamFailure(routeName, timedOut ? "timeout" : "error");
        if (res.headersSent) { res.destroy(); return; }
        jsonError(res, timedOut ? 504 : 502, timedOut ? "timeout_error" : "api_error", timedOut ? "cc-purge relay: upstream timeout" : "cc-purge relay: upstream connection failed");
        logger(`${req.method} ${routeName} ${timedOut ? "timeout" : "upstream_error"} ${Date.now() - started}ms`);
      });
      res.on("close", () => { if (!res.writableEnded && upstreamReq) upstreamReq.destroy(); });
      req.on("aborted", () => { if (upstreamReq) upstreamReq.destroy(); });
      if (!jsonPipeline) {
        const encoding = String(req.headers["content-encoding"] || "identity").toLowerCase();
        const contentType = String(req.headers["content-type"] || "").toLowerCase();
        const hasBodyMethod = !["GET", "HEAD"].includes(String(req.method || "").toUpperCase());
        const supportedType = !contentType || /(json|text\/|x-www-form-urlencoded|xml|javascript)/.test(contentType);
        const captureBody = encoding === "identity" && hasBodyMethod && supportedType;
        const bodyOmittedReason = !hasBodyMethod ? "" : encoding !== "identity" ? `content-encoding: ${encoding}` : !supportedType ? `content-type: ${contentType}` : "";
        const captureId = beginCapture(captureBody, bodyOmittedReason, "");
        if (captureId) req.on("data", (chunk) => capture.appendInbound(captureId, chunk));
      }
      if (body) upstreamReq.end(body); else req.pipe(upstreamReq);
    } catch (error) {
      if (upstreamReq) upstreamReq.destroy();
      if (!res.headersSent) jsonError(res, error.status || 500, "api_error", error.status === 413 ? "cc-purge relay: request body too large" : "cc-purge relay internal error");
      logger(`${req.method} ${routeName || "-"} error ${Date.now() - started}ms`);
    }
  });
  server.requestTimeout = 0;
  server.relayStats = stats;
  server.on("close", () => capture.disable());
  // Validate and atomically swap routes/settings for future requests. Listen
  // address/port cannot change without a real process restart.
  server.relayUpdateConfig = (rawNext) => {
    const next = normalizeRelayConfig(rawNext);
    if (next.listen.host !== config.listen.host || next.listen.port !== config.listen.port) throw new RelayConfigError("hot reload cannot change listen.host/listen.port; use relay restart");
    config = next;
    transportAgents = {
      http: new http.Agent({ keepAlive: true, timeout: config.timeoutMs }),
      https: new https.Agent({ keepAlive: true, timeout: config.timeoutMs })
    };
    return config;
  };
  return server;
}

export function relayHealth(config, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get({ host: config.listen.host, port: config.listen.port, path: "/__cc_purge/health", timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolve({ running: res.statusCode === 200 && Boolean(payload.ok), payload });
        }
        catch { resolve({ running: false }); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ running: false }));
  });
}

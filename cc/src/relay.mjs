// Opt-in loopback relay that sits UPSTREAM of a provider switcher such as
// CCSwitch. It never edits settings.json, CCSwitch's database or auth tokens.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { writeJsonAtomic } from "./fs-utils.mjs";
import { createSseShadow } from "./sse-shadow.mjs";
import { VERSION } from "./constants.mjs";

export class RelayConfigError extends Error {
  constructor(message) { super(message); this.name = "RelayConfigError"; }
}

const ROUTE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_REWRITE_CHARS = 1024 * 1024;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade"]);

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
    let shadow;
    if (route.shadow !== undefined) {
      if (typeof route.shadow !== "boolean" && (!route.shadow || typeof route.shadow !== "object")) throw new RelayConfigError(`relay route ${name} shadow must be boolean or object`);
      const enabled = typeof route.shadow === "boolean" ? route.shadow : route.shadow.enabled !== false;
      const reasoningPrefixChars = typeof route.shadow === "object" ? route.shadow.reasoningPrefixChars ?? 900 : 900;
      if (!Number.isInteger(reasoningPrefixChars) || reasoningPrefixChars < 128 || reasoningPrefixChars > 8000) throw new RelayConfigError(`relay route ${name} shadow.reasoningPrefixChars must be 128..8000`);
      if (enabled && format !== "anthropic") throw new RelayConfigError(`relay route ${name} shadow observation requires format anthropic`);
      shadow = { enabled, reasoningPrefixChars };
    }
    routes[name] = { upstream: upstream.toString().replace(/\/+$/, ""), format, ...(rewrite ? { rewrite } : {}), ...(shadow ? { shadow } : {}) };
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

export function createRelayServer(rawConfig, { logger = () => {} } = {}) {
  let config = normalizeRelayConfig(rawConfig);
  const stats = { observedStreams: 0, completedStreams: 0, reasoningRefusalMatches: 0, textRefusalMatches: 0, toolUseStreams: 0, lastShadow: null };
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let routeName = "";
    let upstreamReq;
    try {
      const incoming = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && incoming.pathname === "/__cc_purge/health") {
        const body = JSON.stringify({ ok: true, service: "cc-purge-relay", version: 1, relayVersion: VERSION, pid: process.pid, routes: Object.keys(config.routes), stats });
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body) });
        res.end(body);
        return;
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
      if (route.rewrite) {
        if (req.method !== "POST") { jsonError(res, 405, "invalid_request_error", "cc-purge relay rewrite supports POST only"); return; }
        const encoding = String(req.headers["content-encoding"] || "identity").toLowerCase();
        if (encoding !== "identity") { jsonError(res, 415, "invalid_request_error", "cc-purge relay cannot rewrite an encoded request body"); return; }
        const raw = await readBody(req, 32 * 1024 * 1024);
        let parsed;
        try { parsed = JSON.parse(raw.toString("utf8")); }
        catch { jsonError(res, 400, "invalid_request_error", "cc-purge relay received invalid JSON"); return; }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { jsonError(res, 400, "invalid_request_error", "cc-purge relay expected a JSON object"); return; }
        const addition = route.rewrite.appendSystemText;
        if (typeof parsed.system === "string") parsed.system = `${parsed.system}\n\n${addition}`;
        else if (Array.isArray(parsed.system)) parsed.system.push({ type: "text", text: addition });
        else if (parsed.system === undefined) parsed.system = addition;
        else { jsonError(res, 400, "invalid_request_error", "cc-purge relay cannot rewrite this system field"); return; }
        body = Buffer.from(JSON.stringify(parsed), "utf8");
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        Object.assign(headers, outgoingHeaders(req, { rewritten: true, bodyLength: body.length }));
      }
      const transport = target.protocol === "https:" ? https : http;
      let timedOut = false;
      upstreamReq = transport.request(target, { method: req.method, headers }, (upstreamRes) => {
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
        if (res.headersSent) { res.destroy(); return; }
        jsonError(res, timedOut ? 504 : 502, timedOut ? "timeout_error" : "api_error", timedOut ? "cc-purge relay: upstream timeout" : "cc-purge relay: upstream connection failed");
        logger(`${req.method} ${routeName} ${timedOut ? "timeout" : "upstream_error"} ${Date.now() - started}ms`);
      });
      res.on("close", () => { if (!res.writableEnded && upstreamReq) upstreamReq.destroy(); });
      req.on("aborted", () => { if (upstreamReq) upstreamReq.destroy(); });
      if (body) upstreamReq.end(body); else req.pipe(upstreamReq);
    } catch (error) {
      if (upstreamReq) upstreamReq.destroy();
      if (!res.headersSent) jsonError(res, error.status || 500, "api_error", error.status === 413 ? "cc-purge relay: request body too large" : "cc-purge relay internal error");
      logger(`${req.method} ${routeName || "-"} error ${Date.now() - started}ms`);
    }
  });
  server.requestTimeout = 0;
  server.relayStats = stats;
  // Validate and atomically swap routes/settings for future requests. Listen
  // address/port cannot change without a real process restart.
  server.relayUpdateConfig = (rawNext) => {
    const next = normalizeRelayConfig(rawNext);
    if (next.listen.host !== config.listen.host || next.listen.port !== config.listen.port) throw new RelayConfigError("hot reload cannot change listen.host/listen.port; use relay restart");
    config = next;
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

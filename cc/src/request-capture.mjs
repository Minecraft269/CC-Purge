// Opt-in, in-memory debugging capture for real Relay requests. Captured
// content never leaves the current Relay process except through the
// administrator-only API. Authentication headers are always redacted; bodies
// can still contain sensitive conversation data, so capture is off by default
// and is cleared on disable, expiry or Relay restart.
import { randomBytes } from "node:crypto";

export const CAPTURE_DEFAULTS = Object.freeze({
  ttlSeconds: 600,
  maxEntries: 20,
  maxBodyBytes: 8 * 1024 * 1024
});

export const CAPTURE_LIMITS = Object.freeze({
  ttlSeconds: Object.freeze({ min: 60, max: 3600 }),
  maxEntries: Object.freeze({ min: 1, max: 50 }),
  maxBodyBytes: Object.freeze({ min: 4096, max: 32 * 1024 * 1024 }),
  totalBytes: 512 * 1024 * 1024
});

const SENSITIVE_HEADER = /(authorization|proxy-authorization|api[-_]?key|token|cookie|secret|password|credential)/i;
const SENSITIVE_QUERY = /(token|key|secret|auth|signature|sig|password|passwd|cookie|session|jwt|credential)/i;
const REDACTED = "[REDACTED]";

function integerInRange(value, fallback, limits, label) {
  const number = value === undefined || value === null ? fallback : value;
  if (!Number.isInteger(number) || number < limits.min || number > limits.max) {
    throw new Error(`${label} must be an integer ${limits.min}..${limits.max}`);
  }
  return number;
}

export function normalizeCaptureOptions(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("capture options must be an object");
  for (const key of Object.keys(raw)) {
    if (!["ttlSeconds", "maxEntries", "maxBodyBytes"].includes(key)) throw new Error(`unknown capture option: ${key}`);
  }
  const ttlSeconds = integerInRange(raw.ttlSeconds, CAPTURE_DEFAULTS.ttlSeconds, CAPTURE_LIMITS.ttlSeconds, "ttlSeconds");
  const maxEntries = integerInRange(raw.maxEntries, CAPTURE_DEFAULTS.maxEntries, CAPTURE_LIMITS.maxEntries, "maxEntries");
  const maxBodyBytes = integerInRange(raw.maxBodyBytes, CAPTURE_DEFAULTS.maxBodyBytes, CAPTURE_LIMITS.maxBodyBytes, "maxBodyBytes");
  if (maxEntries * maxBodyBytes * 2 > CAPTURE_LIMITS.totalBytes) {
    throw new Error(`capture memory budget exceeds ${CAPTURE_LIMITS.totalBytes} bytes; reduce maxEntries or maxBodyBytes`);
  }
  return { ttlSeconds, maxEntries, maxBodyBytes };
}

export function redactCaptureHeaders(headers) {
  const output = {};
  for (const [key, value] of Object.entries(headers && typeof headers === "object" ? headers : {})) {
    const name = String(key).toLowerCase().slice(0, 128);
    if (!name) continue;
    const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    output[name] = SENSITIVE_HEADER.test(name) ? REDACTED : text.slice(0, 4096);
  }
  return output;
}

export function sanitizeCapturePath(rawPath) {
  const text = String(rawPath || "/");
  try {
    const url = new URL(text, "http://capture.invalid");
    for (const key of [...new Set(url.searchParams.keys())]) {
      if (SENSITIVE_QUERY.test(key)) url.searchParams.set(key, "REDACTED");
    }
    return `${url.pathname}${url.search}`.slice(0, 2048);
  } catch {
    return text.split("?")[0].slice(0, 2048);
  }
}

function previewBuffer(buffer, limit) {
  const truncated = buffer.length > limit;
  let text = buffer.subarray(0, limit).toString("utf8");
  if (truncated) text = text.replace(/\uFFFD$/, "");
  return { body: text || null, truncated };
}

function metadata(record) {
  return {
    id: record.id,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    route: record.route,
    method: record.method,
    path: record.path,
    model: record.model,
    status: record.status,
    durationMs: record.durationMs,
    aborted: record.aborted,
    inboundBytes: record.inboundBytes,
    inboundTruncated: record.inboundTruncated,
    bodyOmittedReason: record.bodyOmittedReason,
    upstreamBytes: record.upstream ? record.upstream.bytes : null,
    upstreamTruncated: record.upstream ? record.upstream.truncated : false,
    upstreamChanged: record.upstream ? record.upstream.changed : false
  };
}

function publicRecord(record) {
  return {
    schemaVersion: 1,
    id: record.id,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    route: record.route,
    method: record.method,
    path: record.path,
    model: record.model,
    headers: { ...record.headers },
    inbound: {
      bytes: record.inboundBytes,
      truncated: record.inboundTruncated,
      body: record.inboundBody,
      omittedReason: record.bodyOmittedReason
    },
    upstream: record.upstream ? {
      bytes: record.upstream.bytes,
      truncated: record.upstream.truncated,
      changed: record.upstream.changed,
      body: record.upstream.body
    } : null,
    status: record.status,
    durationMs: record.durationMs,
    aborted: record.aborted
  };
}

export function createRequestCapture({ now = Date.now } = {}) {
  let settings = {
    enabled: false,
    expiresAt: 0,
    ttlSeconds: CAPTURE_DEFAULTS.ttlSeconds,
    maxEntries: CAPTURE_DEFAULTS.maxEntries,
    maxBodyBytes: CAPTURE_DEFAULTS.maxBodyBytes
  };
  const records = new Map();

  function prune() {
    if (settings.enabled && now() >= settings.expiresAt) {
      settings.enabled = false;
      settings.expiresAt = 0;
    }
    if (!settings.enabled && records.size) records.clear();
  }

  function status() {
    prune();
    return {
      enabled: settings.enabled,
      expiresAt: settings.enabled ? new Date(settings.expiresAt).toISOString() : null,
      remainingMs: settings.enabled ? Math.max(0, settings.expiresAt - now()) : 0,
      ttlSeconds: settings.ttlSeconds,
      maxEntries: settings.maxEntries,
      maxBodyBytes: settings.maxBodyBytes,
      count: records.size,
      entries: [...records.values()].reverse().map(metadata)
    };
  }

  return {
    status,
    enable(rawOptions) {
      const options = normalizeCaptureOptions(rawOptions || {});
      prune();
      records.clear();
      settings = {
        enabled: true,
        expiresAt: now() + options.ttlSeconds * 1000,
        ...options
      };
      return status();
    },
    disable() {
      settings = { ...settings, enabled: false, expiresAt: 0 };
      records.clear();
      return status();
    },
    clear() {
      prune();
      records.clear();
      return status();
    },
    start({ route, method, path, headers, model, captureBody = true, bodyOmittedReason = "" } = {}) {
      prune();
      if (!settings.enabled) return null;
      const startedAt = now();
      const id = `cap-${startedAt.toString(36)}-${randomBytes(5).toString("hex")}`;
      const record = {
        id,
        startedAtMs: startedAt,
        startedAt: new Date(startedAt).toISOString(),
        completedAt: null,
        route: String(route || "").slice(0, 64),
        method: String(method || "").slice(0, 16),
        path: sanitizeCapturePath(path),
        headers: redactCaptureHeaders(headers),
        model: typeof model === "string" ? model.slice(0, 128) : "",
        status: null,
        durationMs: null,
        aborted: false,
        bodyOmittedReason: captureBody ? "" : String(bodyOmittedReason || "").slice(0, 160),
        inboundBytes: 0,
        inboundTruncated: false,
        inboundBody: null,
        upstream: null,
        _captureBody: captureBody === true,
        _inboundChunks: [],
        _inboundStored: 0
      };
      records.set(id, record);
      while (records.size > settings.maxEntries) records.delete(records.keys().next().value);
      return id;
    },
    appendInbound(id, chunk) {
      prune();
      const record = records.get(id);
      if (!record || !Buffer.isBuffer(chunk)) return;
      record.inboundBytes += chunk.length;
      if (!record._captureBody) return;
      const remaining = settings.maxBodyBytes - record._inboundStored;
      if (remaining <= 0) {
        if (chunk.length) record.inboundTruncated = true;
        return;
      }
      const part = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      record._inboundChunks.push(part);
      record._inboundStored += part.length;
      if (chunk.length > remaining) record.inboundTruncated = true;
    },
    setBodies(id, { inbound, upstream } = {}) {
      prune();
      const record = records.get(id);
      if (!record || !Buffer.isBuffer(inbound) || !Buffer.isBuffer(upstream)) return;
      const inboundPreview = previewBuffer(inbound, settings.maxBodyBytes);
      const upstreamPreview = previewBuffer(upstream, settings.maxBodyBytes);
      record.inboundBytes = inbound.length;
      record.inboundTruncated = inboundPreview.truncated;
      record.inboundBody = inboundPreview.body;
      record._inboundChunks = [];
      record._inboundStored = 0;
      record.upstream = {
        bytes: upstream.length,
        truncated: upstreamPreview.truncated,
        changed: !inbound.equals(upstream),
        body: upstreamPreview.body
      };
      record.bodyOmittedReason = "";
    },
    finish(id, { status: responseStatus = 0, aborted = false } = {}) {
      prune();
      const record = records.get(id);
      if (!record || record.status !== null) return;
      if (record._inboundChunks.length && record.bodyOmittedReason === "") {
        const preview = previewBuffer(Buffer.concat(record._inboundChunks), settings.maxBodyBytes);
        record.inboundBody = preview.body;
      }
      record._inboundChunks = [];
      record._inboundStored = 0;
      record.completedAt = new Date(now()).toISOString();
      record.durationMs = Math.max(0, now() - record.startedAtMs);
      record.status = Number.isInteger(responseStatus) ? responseStatus : 0;
      record.aborted = aborted === true;
      if (!record.model && record.inboundBody && !record.inboundTruncated) {
        try {
          const parsed = JSON.parse(record.inboundBody);
          if (typeof parsed?.model === "string") record.model = parsed.model.slice(0, 128);
        } catch { /* non-JSON body */ }
      }
    },
    get(id) {
      prune();
      const record = records.get(String(id || ""));
      return record ? publicRecord(record) : null;
    },
    remove(id) {
      prune();
      return records.delete(String(id || ""));
    }
  };
}

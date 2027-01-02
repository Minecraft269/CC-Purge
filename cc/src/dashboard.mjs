// Read-only local dashboard served by the loopback relay. Public views never
// expose credentials, configured prompt text, reasoning, replies or tool
// inputs. The administrator-only opt-in request capture is memory-only and is
// never included in read-only snapshots.
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { VERSION, MAX_SEGMENTS } from "./constants.mjs";
import { REPO_ROOT } from "./paths.mjs";
import { assemblePromptPack, chunkPromptPack } from "./prompts.mjs";
import { listPluginSkills } from "./skills-inventory.mjs";
import { summarizeRequestTransforms } from "./request-transforms.mjs";
import { translator, dictionary, matchLocale, resolveLocale, listLocales } from "./i18n.mjs";

export const DASHBOARD_PATH = "/__cc_purge/dashboard";
export const DASHBOARD_DATA_PATH = "/__cc_purge/dashboard.json";
export const DASHBOARD_AUTH_PATH = "/__cc_purge/api/auth";
export const DASHBOARD_LOGOUT_PATH = "/__cc_purge/api/logout";
export const DASHBOARD_CONFIG_PATH = "/__cc_purge/api/config";
export const DASHBOARD_BACKUP_PATH = "/__cc_purge/api/backup";
export const DASHBOARD_BACKUP_DELETE_PATH = "/__cc_purge/api/backup/delete";
export const DASHBOARD_BACKUP_DOWNLOAD_PATH = "/__cc_purge/api/backup/download";
export const DASHBOARD_BACKUP_POLICY_PATH = "/__cc_purge/api/backup/policy";
export const DASHBOARD_BACKUP_PRUNE_PATH = "/__cc_purge/api/backup/prune";
export const DASHBOARD_RESTORE_PATH = "/__cc_purge/api/restore";
export const DASHBOARD_RELAY_PATH = "/__cc_purge/api/relay";
export const DASHBOARD_DOCTOR_PATH = "/__cc_purge/api/relay/doctor";
export const DASHBOARD_RESTART_PATH = "/__cc_purge/api/relay/restart";
export const DASHBOARD_SKILLS_READ_PATH = "/__cc_purge/api/skills/read";
export const DASHBOARD_SKILLS_SAVE_PATH = "/__cc_purge/api/skills/save";
export const DASHBOARD_SKILLS_DELETE_PATH = "/__cc_purge/api/skills/delete";
export const DASHBOARD_CAPTURE_PATH = "/__cc_purge/api/capture";

const READINESS_TTL_MS = 300000;
const integer = (value, fallback = 0) => Number.isInteger(value) && value >= 0 ? value : fallback;
const boolean = (value) => value === true;

export function isLoopbackDashboardHost(hostHeader) {
  const host = String(hostHeader || "").trim().toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || /^127\.0\.0\.1:\d+$/.test(host) || /^localhost:\d+$/.test(host);
}

function sanitizeModConfig(config) {
  const mod = config.mod || {};
  const toolNotes = mod.toolNotes && typeof mod.toolNotes === "object" && !Array.isArray(mod.toolNotes) ? mod.toolNotes : {};
  return {
    enabled: boolean(mod.enabled),
    nativePrompt: boolean(mod.nativePrompt),
    nativeFallback: boolean(mod.nativeFallback),
    toolAudit: boolean(mod.toolAudit),
    commands: boolean(mod.commands),
    uiStatus: boolean(mod.uiStatus),
    turnShadow: boolean(mod.turnShadow),
    denyTools: Array.isArray(mod.denyTools) ? mod.denyTools.filter((item) => typeof item === "string") : [],
    hideTools: Array.isArray(mod.hideTools) ? mod.hideTools.filter((item) => typeof item === "string") : [],
    toolNotes: Object.entries(toolNotes).filter(([, text]) => typeof text === "string").map(([pattern, text]) => ({ pattern, chars: text.length }))
  };
}

function sanitizePluginConfig(loaded) {
  if (!loaded.ok) return { ok: false, exists: loaded.exists };
  const c = loaded.config;
  return {
    ok: true,
    exists: loaded.exists,
    schemaVersion: c.schemaVersion,
    enabled: boolean(c.enabled),
    injection: {
      main: boolean(c.injection.main),
      boost: boolean(c.injection.boost),
      protocol: boolean(c.injection.protocol),
      afterTools: boolean(c.injection.afterTools),
      reloadOnChange: boolean(c.injection.reloadOnChange),
      maxChunkChars: integer(c.injection.maxChunkChars)
    },
    filters: {
      models: Array.isArray(c.filters.models) ? c.filters.models.slice(0, 64) : [],
      agents: Array.isArray(c.filters.agents) ? c.filters.agents.slice(0, 64) : [],
      excludeSessionsCount: Array.isArray(c.filters.excludeSessions) ? c.filters.excludeSessions.length : 0
    },
    refusalRetry: {
      enabled: boolean(c.refusalRetry.enabled),
      maxAttempts: integer(c.refusalRetry.maxAttempts),
      seed: boolean(c.refusalRetry.seed),
      decompose: boolean(c.refusalRetry.decompose)
    },
    mod: sanitizeModConfig(c),
    diagnostics: { verbose: boolean(c.diagnostics?.verbose) },
    locale: typeof c.locale === "string" ? c.locale : "auto"
  };
}

function readReadiness(stateRoot) {
  if (!stateRoot) return { present: false, fresh: false, lastSeenAt: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(stateRoot, "native-auto-ready.json"), "utf8"));
    const lastSeenAt = Number(parsed?.lastSeenAt);
    if (!Number.isFinite(lastSeenAt)) return { present: true, fresh: false, lastSeenAt: null };
    const ageMs = Date.now() - lastSeenAt;
    return { present: true, fresh: ageMs >= -60000 && ageMs <= READINESS_TTL_MS, lastSeenAt, ageMs };
  } catch {
    return { present: false, fresh: false, lastSeenAt: null };
  }
}

function readModStatus(stateRoot) {
  if (!stateRoot) return { available: false };
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(path.join(stateRoot, "mod-status.json"), "utf8")); }
  catch { return { available: false }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { available: false };
  const counts = parsed.counts && typeof parsed.counts === "object" ? parsed.counts : {};
  const shadow = counts.turnShadow && typeof counts.turnShadow === "object" ? counts.turnShadow : {};
  const compose = parsed.nativeCompose && typeof parsed.nativeCompose === "object" ? parsed.nativeCompose : {};
  const rules = parsed.rules && typeof parsed.rules === "object" ? parsed.rules : {};
  const updatedAt = Number(parsed.updatedAt);
  if (!Number.isFinite(updatedAt)) return { available: false };
  return {
    available: true,
    ageMs: Date.now() - updatedAt,
    data: {
      schemaVersion: integer(parsed.schemaVersion),
      updatedAt,
      pluginVersion: typeof parsed.pluginVersion === "string" ? parsed.pluginVersion.slice(0, 32) : "",
      configOk: boolean(parsed.configOk),
      enabled: boolean(parsed.enabled),
      modEnabled: boolean(parsed.modEnabled),
      nativePrompt: boolean(parsed.nativePrompt),
      nativeFallback: boolean(parsed.nativeFallback),
      turnShadow: boolean(parsed.turnShadow),
      toolAudit: boolean(parsed.toolAudit),
      uiStatus: boolean(parsed.uiStatus),
      nativeCompose: { observed: boolean(compose.observed), injected: boolean(compose.injected) },
      counts: {
        toolCalls: integer(counts.toolCalls),
        turnShadow: {
          steps: integer(shadow.steps),
          thinkingChars: integer(shadow.thinkingChars),
          textChars: integer(shadow.textChars),
          toolBlocks: integer(shadow.toolBlocks),
          inputChars: integer(shadow.inputChars),
          reasoningRefusalHits: integer(shadow.reasoningRefusalHits)
        }
      },
      rules: { deny: integer(rules.deny), hide: integer(rules.hide), toolNotes: integer(rules.toolNotes) }
    }
  };
}

/** Sizes only: never include prompt text in the public snapshot. */
export function buildPromptBudget(stateRoot, config) {
  const pack = assemblePromptPack(stateRoot, config);
  const chunking = pack.text ? chunkPromptPack(pack.text, { maxChunkChars: config.injection.maxChunkChars, maxSegments: MAX_SEGMENTS }) : { chunks: [], total: 0, truncated: false };
  const ceiling = Math.max(512, Math.min(9500, Number(config.injection.maxChunkChars) || 9000));
  const limitChars = Math.max(64, ceiling - 220) * MAX_SEGMENTS;
  const ratio = limitChars > 0 ? pack.chars / limitChars : 0;
  return {
    available: true,
    totalChars: pack.chars,
    totalBytes: pack.bytes,
    limitChars,
    percent: Math.round(ratio * 100),
    fragments: chunking.total,
    maxSegments: MAX_SEGMENTS,
    maxChunkChars: ceiling,
    truncated: Boolean(chunking.truncated),
    state: chunking.truncated ? "over" : ratio >= 0.8 ? "near" : "ok",
    layers: pack.layers.map((entry) => ({ layer: entry.layer, source: entry.source, chars: entry.chars, bytes: entry.bytes }))
  };
}

function pluginSnapshot(stateRoot) {
  const skillReport = listPluginSkills(REPO_ROOT);
  const skills = { ok: skillReport.ok, count: skillReport.count, items: skillReport.items.map((skill) => ({ name: skill.name, description: skill.description, path: skill.path })) };
  const locales = listLocales().map((entry) => ({ code: entry.code, name: entry.name }));
  if (!stateRoot) return { available: false, reason: "state root unavailable", skills, promptBudget: { available: false }, locales };
  let loaded;
  try { loaded = loadConfig(stateRoot); }
  catch { loaded = { ok: false, exists: false, config: null }; }
  const customPromptLayers = loaded.ok ? ["main", "boost", "protocol"].filter((layer) => fs.existsSync(path.join(stateRoot, "prompts", `${layer}.md`))) : [];
  return {
    available: true,
    config: sanitizePluginConfig(loaded),
    customPromptLayers,
    promptBudget: loaded.ok ? buildPromptBudget(stateRoot, loaded.config) : { available: false },
    skills,
    readiness: readReadiness(stateRoot),
    modStatus: readModStatus(stateRoot),
    locales
  };
}

function sanitizeShadow(shadow) {
  if (!shadow || typeof shadow !== "object") return null;
  return {
    events: integer(shadow.events),
    malformedEvents: integer(shadow.malformedEvents),
    thinkingChars: integer(shadow.thinkingChars),
    textChars: integer(shadow.textChars),
    visibleStarted: boolean(shadow.visibleStarted),
    reasoningMatchedBeforeVisible: boolean(shadow.reasoningMatchedBeforeVisible),
    toolUseStarted: boolean(shadow.toolUseStarted),
    toolInputChars: integer(shadow.toolInputChars),
    reasoningRefusalMatched: boolean(shadow.reasoningRefusalMatched),
    reasoningRule: integer(shadow.reasoningRule),
    textRefusalMatched: boolean(shadow.textRefusalMatched),
    textRule: integer(shadow.textRule),
    upstreamError: boolean(shadow.upstreamError),
    stopReason: typeof shadow.stopReason === "string" ? shadow.stopReason.slice(0, 64) : null,
    outputTokens: Number.isFinite(shadow.outputTokens) ? shadow.outputTokens : null
  };
}

function sanitizeRelayConfig(config) {
  return {
    schemaVersion: config.schemaVersion,
    listen: { host: config.listen.host, port: config.listen.port },
    timeoutMs: config.timeoutMs,
    routes: Object.entries(config.routes).map(([name, route]) => ({
      name,
      upstream: route.upstream,
      format: route.format,
      rewrite: { enabled: Boolean(route.rewrite), chars: route.rewrite ? [...route.rewrite.appendSystemText].length : 0 },
      transforms: summarizeRequestTransforms(route.transforms),
      shadow: route.shadow ? { enabled: boolean(route.shadow.enabled), reasoningPrefixChars: integer(route.shadow.reasoningPrefixChars) } : null,
      earlyRetry: route.earlyRetry ? {
        maxRetries: integer(route.earlyRetry.maxRetries),
        reasoningPrefixChars: integer(route.earlyRetry.reasoningPrefixChars),
        maxBufferBytes: integer(route.earlyRetry.maxBufferBytes)
      } : null
    }))
  };
}

function sanitizeStats(stats) {
  return {
    observedStreams: integer(stats.observedStreams),
    completedStreams: integer(stats.completedStreams),
    reasoningRefusalMatches: integer(stats.reasoningRefusalMatches),
    textRefusalMatches: integer(stats.textRefusalMatches),
    toolUseStreams: integer(stats.toolUseStreams),
    earlyRetryRequests: integer(stats.earlyRetryRequests),
    earlyRetryAttempts: integer(stats.earlyRetryAttempts),
    earlyRetryAborted: integer(stats.earlyRetryAborted),
    earlyRetryExhausted: integer(stats.earlyRetryExhausted),
    earlyRetryBufferOverflows: integer(stats.earlyRetryBufferOverflows),
    transformRequests: integer(stats.transformRequests),
    transformApplied: integer(stats.transformApplied),
    transformConditionSkipped: integer(stats.transformConditionSkipped),
    transformSystemChanges: integer(stats.transformSystemChanges),
    transformToolsRemoved: integer(stats.transformToolsRemoved),
    transformToolNotes: integer(stats.transformToolNotes),
    lastShadow: sanitizeShadow(stats.lastShadow),
    upstream: sanitizeUpstream(stats.upstream)
  };
}

function sanitizeUpstream(upstream) {
  const out = {};
  if (!upstream || typeof upstream !== "object") return out;
  for (const [name, value] of Object.entries(upstream).slice(0, 20)) {
    if (!value || typeof value !== "object") continue;
    out[String(name)] = {
      lastStatus: Number.isInteger(value.lastStatus) ? value.lastStatus : null,
      lastError: typeof value.lastError === "string" ? value.lastError.slice(0, 40) : null,
      consecutiveFailures: integer(value.consecutiveFailures),
      lastOkAt: Number.isFinite(value.lastOkAt) ? value.lastOkAt : null,
      lastErrorAt: Number.isFinite(value.lastErrorAt) ? value.lastErrorAt : null
    };
  }
  return out;
}

export function buildDashboardSnapshot({ config, stats, stateRoot = null, serverStartedAt = null, now = Date.now(), auth = null, admin = null }) {
  const snapshot = {
    schemaVersion: 1,
    generatedAt: now,
    version: VERSION,
    readOnly: !(auth && Array.isArray(auth.permissions) && auth.permissions.some((permission) => String(permission).startsWith("write"))),
    auth: auth || { authenticated: false, writesAvailable: false, relayWritesAvailable: false },
    relay: {
      version: VERSION,
      pid: process.pid,
      uptimeMs: serverStartedAt ? Math.max(0, now - serverStartedAt) : null,
      config: sanitizeRelayConfig(config),
      stats: sanitizeStats(stats)
    },
    plugin: pluginSnapshot(stateRoot)
  };
  if (admin) snapshot.admin = admin;
  return snapshot;
}

export function sendDashboardJson(res, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  });
  res.end(body);
}

/** Pick the UI language for one request: ?lang= -> config.locale -> Accept-Language -> env/OS -> fallback. */
export function dashboardLocale({ url = "", headers = {}, config = null, env = process.env } = {}) {
  let queryLang = "";
  try { queryLang = new URL(String(url || ""), "http://127.0.0.1").searchParams.get("lang") || ""; } catch { queryLang = ""; }
  const configLocale = config && typeof config.locale === "string" && config.locale !== "auto" ? config.locale : "";
  const accept = headers && typeof headers["accept-language"] === "string" ? headers["accept-language"].split(",")[0].trim() : "";
  return matchLocale(queryLang) || matchLocale(configLocale) || matchLocale(accept) || resolveLocale({ env });
}

export function sendDashboardHtml(res, { locale, dir } = {}) {
  const info = dictionary(locale, dir);
  const t = translator(locale, dir ? { dir } : undefined);
  const client = { locale: info.locale, source: info.source, pack: info.pack, fallback: info.fallback };
  const body = Buffer.from(dashboardHtml({ t, client, locale: info.locale }), "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  });
  res.end(body);
}

function dashboardHtml({ t, client, locale }) {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CC-Purge Dashboard</title>
<style>
:root { color-scheme: light dark; --bg:#f4f6f9; --card:#ffffff; --text:#172033; --muted:#637083; --line:#dfe4ec; --ok:#137a4b; --warn:#9a6700; --bad:#b42318; --accent:#2457d6; }
@media (prefers-color-scheme: dark) { :root { --bg:#10141c; --card:#171d28; --text:#e8edf6; --muted:#9aa7ba; --line:#2a3342; --ok:#54d495; --warn:#e6b450; --bad:#ff887c; --accent:#7aa7ff; } }
* { box-sizing: border-box; }
body { margin:0; background: radial-gradient(1100px 500px at 8% -12%, color-mix(in srgb, var(--accent) 15%, transparent), transparent 68%), radial-gradient(900px 420px at 100% 0%, color-mix(in srgb, var(--ok) 10%, transparent), transparent 62%), var(--bg); background-attachment:fixed; color:var(--text); font-family: "Segoe UI", system-ui, -apple-system, sans-serif; line-height:1.5; }
main { max-width: 1280px; margin: 0 auto; padding: 28px 18px 48px; }
header { position:relative; overflow:hidden; margin-bottom:18px; padding:22px 24px 18px; border:1px solid var(--line); border-radius:18px; background: color-mix(in srgb, var(--card) 86%, transparent); box-shadow:0 14px 40px rgb(0 0 0 / 7%); backdrop-filter: blur(12px); }
header::before { content:""; position:absolute; inset:0 0 auto 0; height:3px; background:linear-gradient(90deg, var(--accent), var(--ok)); opacity:.9; }
.hero-title { display:flex; align-items:center; gap:14px; }
.mark { display:grid; place-items:center; width:46px; height:46px; flex:0 0 46px; border-radius:13px; background:linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 55%, var(--ok))); color:#fff; font-weight:800; font-size:16px; letter-spacing:.03em; box-shadow:0 7px 18px color-mix(in srgb, var(--accent) 35%, transparent); }
header h1 { margin:0 0 4px; font-size: 28px; letter-spacing:-0.03em; }
.muted { color:var(--muted); }
.bar { display:flex; flex-wrap:wrap; align-items:center; gap:12px; margin-top:14px; }
.bar label { display:flex; align-items:center; gap:6px; color:var(--muted); }
button { background:linear-gradient(135deg, var(--accent), color-mix(in srgb, var(--accent) 72%, var(--ok))); color:#fff; border:0; border-radius:9px; padding:8px 15px; cursor:pointer; font:inherit; box-shadow:0 5px 14px color-mix(in srgb, var(--accent) 26%, transparent); }
button:hover { filter:brightness(1.08); transform:translateY(-1px); }
button:active { transform:translateY(0); }
.bar input[type="checkbox"] { accent-color:var(--accent); }
.pill { border:1px solid var(--line); border-radius:999px; padding:3px 10px; font-size:13px; background:var(--card); }
.pill.ok { color:var(--ok); border-color:color-mix(in srgb, var(--ok) 45%, var(--line)); background:color-mix(in srgb, var(--ok) 7%, var(--card)); }
.pill.warn { color:var(--warn); border-color:color-mix(in srgb, var(--warn) 45%, var(--line)); background:color-mix(in srgb, var(--warn) 7%, var(--card)); }
.pill.bad { color:var(--bad); border-color:color-mix(in srgb, var(--bad) 45%, var(--line)); background:color-mix(in srgb, var(--bad) 7%, var(--card)); }
.pill.ok::before, .pill.bad::before { content:""; display:inline-block; width:6px; height:6px; margin-right:6px; border-radius:50%; background:currentColor; box-shadow:0 0 0 3px color-mix(in srgb, currentColor 16%, transparent); }
.grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(270px, 1fr)); gap:16px; margin:18px 0; }
.card { background:linear-gradient(180deg, color-mix(in srgb, var(--card) 95%, var(--accent) 5%), var(--card) 45%); border:1px solid var(--line); border-radius:14px; padding:17px 19px; box-shadow:0 6px 22px rgb(0 0 0 / 5%); overflow:hidden; transition:transform .18s ease, box-shadow .18s ease, border-color .18s ease; }
.card:hover { transform:translateY(-2px); border-color:color-mix(in srgb, var(--accent) 28%, var(--line)); box-shadow:0 10px 28px rgb(0 0 0 / 8%); }
.card h2 { margin:0 0 12px; font-size:16px; letter-spacing:-0.01em; }
dl { display:grid; grid-template-columns:minmax(110px, 40%) 1fr; gap:7px 12px; margin:0; font-size:14px; }
dt { color:var(--muted); }
dd { margin:0; overflow-wrap:anywhere; }
.badges { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px; }
.stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; }
.stat { border:1px solid var(--line); border-radius:10px; padding:11px 13px; background:color-mix(in srgb, var(--card) 84%, var(--bg)); }
.stat .label { color:var(--muted); font-size:12px; }
.stat .value { font-size:20px; font-weight:600; margin-top:2px; overflow-wrap:anywhere; }
.meter { height:8px; border-radius:999px; background:var(--line); overflow:hidden; margin:4px 0 10px; }
.meter > div { height:100%; width:0; background:var(--ok); transition:width .2s; }
.meter.near > div { background:var(--warn); }
.meter.over > div { background:var(--bad); }
details { margin-top:12px; }
summary { cursor:pointer; font-weight:600; }
pre { background:color-mix(in srgb, var(--bg) 70%, var(--card)); border:1px solid var(--line); border-radius:8px; padding:12px; overflow:auto; max-height:440px; font-size:12px; line-height:1.45; }
.capture-pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:520px; }
footer { margin-top:18px; font-size:13px; color:var(--muted); }
.loading { opacity:0.5; }
[hidden] { display:none !important; }
input[type="text"], input[type="password"], input[type="number"], select, textarea { width:100%; border:1px solid var(--line); border-radius:9px; padding:8px 10px; background:color-mix(in srgb, var(--card) 70%, var(--bg)); color:var(--text); font:inherit; font-size:13px; outline:none; }
input:focus, select:focus, textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
input[type="checkbox"] { accent-color:var(--accent); }
select { cursor:pointer; }
textarea { min-height:86px; resize:vertical; font-family:ui-monospace, SFMono-Regular, Consolas, monospace; }
.form-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:12px 16px; margin-top:10px; }
.form-field { display:flex; flex-direction:column; gap:5px; font-size:13px; }
.form-field > label { color:var(--muted); font-weight:600; }
.form-field.check { flex-direction:row; align-items:center; gap:8px; padding-top:20px; }
.form-field.check > label { color:var(--text); order:-1; }
.form-field.wide { grid-column:1 / -1; }
.button-row { display:flex; flex-wrap:wrap; align-items:center; gap:12px; margin-top:12px; }
button.secondary { background:transparent; color:var(--text); border:1px solid var(--line); box-shadow:none; }
button.secondary:hover { border-color:var(--accent); }
.notice { font-size:13px; color:var(--muted); min-height:20px; margin-top:8px; }
.notice.ok { color:var(--ok); }
.notice.warn { color:var(--warn); }
.notice.bad { color:var(--bad); }
.route-row, .backup-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; padding:10px 12px; margin-top:8px; border:1px solid var(--line); border-radius:9px; background:color-mix(in srgb, var(--card) 84%, var(--bg)); }
.route-row label { display:flex; align-items:center; gap:6px; font-size:13px; }
.backup-meta { display:flex; flex-direction:column; gap:2px; font-size:13px; }
.backup-meta span { color:var(--muted); font-size:12px; }
.diff-box { margin-top:12px; padding:10px 12px; border:1px dashed var(--line); border-radius:9px; background:color-mix(in srgb, var(--bg) 65%, var(--card)); color:var(--muted); font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:12px; white-space:pre-wrap; max-height:220px; overflow:auto; }
.diff-box.changed { border-color:color-mix(in srgb, var(--accent) 40%, var(--line)); color:var(--text); }
code { background:color-mix(in srgb, var(--bg) 70%, var(--card)); padding:1px 5px; border-radius:5px; font-size:12px; }
#adminCard:hover { transform:none; border-color:var(--line); box-shadow:0 6px 22px rgb(0 0 0 / 5%); }
#adminCard > h2 { display:flex; align-items:center; gap:9px; }
#adminCard > h2::before { content:""; width:8px; height:8px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
.admin-gate { display:flex; flex-direction:column; gap:13px; padding:16px 16px 14px; border:1px solid var(--line); border-radius:12px; background:color-mix(in srgb, var(--bg) 50%, var(--card)); }
.admin-gate-row { display:flex; flex-wrap:wrap; align-items:flex-end; gap:10px; }
.admin-gate-row .form-field { flex:1 1 280px; }
.admin-gate-row button { padding:10px 18px; }
.admin-gate .notice { margin:0; }
.admin-hint { font-size:12.5px; line-height:1.7; color:var(--muted); border:1px dashed var(--line); border-radius:9px; padding:9px 12px; background:color-mix(in srgb, var(--card) 55%, var(--bg)); }
.admin-toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding:9px 12px; margin-bottom:6px; border:1px solid var(--line); border-radius:11px; background:color-mix(in srgb, var(--bg) 45%, var(--card)); position:sticky; top:10px; z-index:5; backdrop-filter:blur(8px); }
.admin-toolbar .spacer { flex:1 1 auto; }
details.admin-section { margin-top:10px; border:1px solid var(--line); border-radius:12px; background:var(--card); overflow:hidden; transition:border-color .16s ease, box-shadow .16s ease; }
details.admin-section[open] { border-color:color-mix(in srgb, var(--accent) 32%, var(--line)); box-shadow:0 6px 18px rgb(0 0 0 / 5%); }
details.admin-section > summary { display:flex; align-items:center; gap:9px; padding:11px 14px; font-size:14px; list-style:none; background:color-mix(in srgb, var(--bg) 32%, var(--card)); transition:background .15s ease; }
details.admin-section > summary::-webkit-details-marker { display:none; }
details.admin-section > summary::before { content:""; flex:0 0 auto; width:7px; height:7px; margin:0 2px 0 1px; border-right:2px solid var(--muted); border-bottom:2px solid var(--muted); transform:rotate(-45deg); transition:transform .16s ease, border-color .16s ease; }
details.admin-section[open] > summary::before { transform:rotate(45deg); border-color:var(--accent); }
details.admin-section > summary:hover { background:color-mix(in srgb, var(--accent) 8%, var(--bg)); }
details.admin-section[open] > summary { border-bottom:1px solid var(--line); }
details.admin-section > :not(summary) { margin-left:14px; margin-right:14px; }
details.admin-section > summary + :not(summary) { margin-top:12px; }
details.admin-section > :not(summary):last-child { margin-bottom:14px; }
.hint { color:var(--muted); font-size:12.5px; line-height:1.65; margin-top:9px; }
@media (max-width: 640px) { main { padding:18px 12px 36px; } header h1 { font-size:23px; } .admin-toolbar { position:static; } details.admin-section > :not(summary) { margin-left:11px; margin-right:11px; } }
</style>
</head>
<body>
<main>
<header>
  <div class="hero-title">
    <div class="mark" aria-hidden="true">CP</div>
    <div>
      <h1>CC-Purge <span id="ver" class="muted"></span></h1>
      <div class="muted">${t("dash.localDashboardReadOnlyByDefaultRelayStatusPluginConfigAndLiveModSnapshot")}</div>
    </div>
  </div>
  <div class="bar">
    <span id="conn" class="pill">${t("dash.connecting")}</span>
    <span id="modePill" class="pill">${t("dash.readOnlyLocalView2")}</span>
    <span id="updated" class="muted"></span>
    <label><input id="auto" type="checkbox" checked> ${t("dash.refreshEvery2S")}</label>
    <button id="refresh" type="button">${t("dash.refreshNow")}</button>
  </div>
</header>
<section class="grid">
  <article class="card"><h2>${t("dash.pluginStatus")}</h2><div id="pluginBadges" class="badges"></div><dl id="pluginKv"></dl><div id="promptBudget" class="meter" hidden title="${t("dash.promptInjectionBudget")}"><div id="promptBudgetFill"></div></div><details><summary id="skillSummary">${t("dash.skillsReadOnly2")}</summary><div id="skillList"></div></details></article>
  <article class="card"><h2>${t("dash.relayStatus")}</h2><div id="relayBadges" class="badges"></div><dl id="relayKv"></dl></article>
  <article class="card"><h2>Native / Fallback</h2><dl id="nativeKv"></dl></article>
  <article class="card"><h2>${t("dash.liveModSnapshot")}</h2><dl id="modKv"></dl></article>
</section>
<section class="card">
  <h2>${t("dash.relayCounters")}</h2>
  <div id="stats" class="stats"></div>
</section>
<section id="adminCard" class="card">
  <h2>${t("dash.adminControls")}</h2>
  <div id="adminLocked">
    <div class="admin-gate">
      <div class="muted">${t("dash.readOnlyViewEnterAnAdminKeyToEditPluginConfigToolRulesRelaySettingsAndBackups")}</div>
      <div class="admin-gate-row">
        <div class="form-field">
          <label for="adminToken">${t("dash.adminKey")}</label>
          <input id="adminToken" type="password" autocomplete="off" spellcheck="false" placeholder="${t("dash.enterKey")}">
        </div>
        <button id="unlockBtn" type="button">${t("dash.unlockEditing")}</button>
      </div>
      <div class="admin-hint">${t("dash.getAKey")}<code>cc-purge relay dashboard --show-token</code>${t("dash.adminByDefaultOptionallyAdd")} <code>--role operator|viewer</code>${t("dash.neverStoredInLocalstorageOrShownInTheUrl")}</div>
      <div id="unlockMessage" class="notice"></div>
    </div>
  </div>
  <div id="adminUnlocked" hidden>
    <div class="admin-toolbar">
      <span id="adminRolePill" class="pill ok">${t("dash.adminUnlocked")}</span>
      <span class="spacer"></span>
      <button id="lockBtn" class="secondary" type="button">${t("dash.lock")}</button>
    </div>
    <div id="adminMessage" class="notice"></div>
    <details open class="admin-section">
      <summary>${t("dash.pluginConfigEditable")}</summary>
      <div id="configForm" class="form-grid"></div>
      <div id="configDiff" class="diff-box">${t("dash.noChangesYet2")}</div>
      <div class="button-row">
        <button id="saveConfigBtn" type="button">${t("dash.saveConfig")}</button>
        <span class="muted" style="font-size:13px">${t("dash.aBackupIsCreatedBeforeSavingFieldsAreValidatedByTheExistingSchemaAndRejectedOnFailure")}</span>
      </div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.relaySettingsRoutesTimeoutListen")}</summary>
      <div class="hint">${t("dash.savedToRelayJsonAndHotReloadedAListenPortChangeNeedsARelayRestartUpstreamChangesAffectLaterRequestsEarlyretryMayAddUpstreamRequestsAndCost")}</div>
      <div id="relayForm"></div>
      <div class="button-row">
        <button id="saveRelayBtn" type="button">${t("dash.applyRelaySettings")}</button>
      </div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.requestTransformsSystemToolsAdminJson")}</summary>
      <div class="hint">${t("dash.anthropicRoutesOnlyConfigureSystemPrependAppendReplacesectionsToolsRemoveDescriptionnotesAndWhenModelsPathsHotReloadedAfterSavingLeaveEmptyToDisableTransformsForThatRoute")}</div>
      <div id="transformForm"></div>
    </details>
    <details id="captureSection" class="admin-section" hidden>
      <summary>${t("dash.realRequestCaptureAdminOnlyOffByDefaultMemoryOnly")}</summary>
      <div class="hint">${t("dash.whenEnabledRealRequestsAuthLikeHeadersRedactedAndBodyPreviewsAreKeptOnlyInTheCurrentRelayMemoryDisablingExpiryOrRelayRestartClearsThemImmediatelyNothingIsWrittenToLogsOrDiskBodiesMayContainSensitiveConversationDataAndKeyPasswordLikeTextIsNotAutoRedactedKeepItOnBrieflyForDebuggingOnly")}</div>
      <div class="form-grid" style="margin-top:10px">
        <div class="form-field"><label for="captureTtl">${t("dash.ttlSeconds603600")}</label><input id="captureTtl" type="number" min="60" max="3600" step="60" value="600"></div>
        <div class="form-field"><label for="captureMaxEntries">${t("dash.maxEntries150")}</label><input id="captureMaxEntries" type="number" min="1" max="50" step="1" value="20"></div>
        <div class="form-field"><label for="captureMaxBodyBytes">${t("dash.maxBodySizePerEntryBytes40961048576")}</label><input id="captureMaxBodyBytes" type="number" min="4096" max="1048576" step="1024" value="524288"></div>
      </div>
      <div class="hint" style="font-size:12px">${t("dash.memoryBudgetIs64MbAnOversizedEntriesXBodySizeCombinationIsRejectedBodiesAboveThePerEntryLimitAreTruncatedAndMarked")}</div>
      <div class="button-row">
        <button id="enableCaptureBtn" type="button">${t("dash.enableCapture")}</button>
        <button id="disableCaptureBtn" type="button" class="secondary">${t("dash.disableAndClear")}</button>
        <button id="clearCaptureBtn" type="button" class="secondary">${t("dash.clearEntries")}</button>
        <button id="refreshCaptureBtn" type="button" class="secondary">${t("dash.refresh")}</button>
      </div>
      <div id="captureStatus" class="notice"></div>
      <div id="captureList" class="backup-list"></div>
      <div id="captureViewer" hidden style="margin-top:12px">
        <div class="bar">
          <strong id="captureViewerTitle">${t("dash.captureDetail")}</strong>
          <button id="downloadCaptureBtn" type="button" class="secondary">${t("dash.downloadJson")}</button>
          <button id="closeCaptureViewerBtn" type="button" class="secondary">${t("dash.closeDetail")}</button>
        </div>
        <div id="captureBody"></div>
      </div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.backupsAndRestore")}</summary>
      <div id="backupList"></div>
      <div class="button-row" style="align-items:flex-end">
        <div class="form-field" style="max-width:170px">
          <label for="backupKeep">${t("dash.keepTheNewestNBackups")}</label>
          <input id="backupKeep" type="number" min="1" max="500" step="1" value="30">
        </div>
        <label style="display:flex;align-items:center;gap:6px;color:var(--muted);font-size:13px;padding-bottom:9px"><input id="backupAuto" type="checkbox" checked> ${t("dash.autoPrune2")}</label>
        <button id="saveBackupPolicyBtn" class="secondary" type="button">${t("dash.saveRetentionPolicy")}</button>
        <button id="pruneBackupsBtn" class="secondary" type="button">${t("dash.pruneNow")}</button>
      </div>
      <div class="button-row">
        <button id="createBackupBtn" type="button">${t("dash.createBackup")}</button>
        <span class="muted" style="font-size:13px">${t("dash.aSafetyBackupIsCreatedAutomaticallyBeforeRestoring2")}</span>
      </div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.adminActionAudit")}</summary>
      <div class="bar"><input id="auditFilter" type="text" placeholder="${t("dash.filterByActionRoleFieldBackupId")}" style="max-width:380px"></div>
      <div id="auditList"></div>
      <div class="muted" style="font-size:13px;margin-top:8px">${t("dash.recordsOnlyTimeActionFieldNamesAndResultNeverConfigValuesKeysOrRequestContent")}</div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.relayMaintenance")}</summary>
      <div class="button-row">
        <button id="runDoctorBtn" type="button" class="secondary">${t("dash.runRelayDoctor")}</button>
        <button id="restartRelayBtn" type="button">${t("dash.safelyRestartRelay")}</button>
      </div>
      <div id="doctorResult" class="backup-list"></div>
    </details>
    <details class="admin-section">
      <summary>${t("dash.userSkillManagement")}<span id="userSkillCount">0</span>${t("dash.closingParen")}</summary>
      <div class="hint">${t("dash.manage")} <code>CLAUDE_CONFIG_DIR/skills</code> ${t("dash.topLevelSkillsSymlinkedSkillsAreReadOnlyEditsDeletesAreBackedUpToTheCcPurgeStateDirectoryFirst")}</div>
      <div id="userSkillList"></div>
      <div class="button-row">
        <button id="newSkillBtn" type="button">${t("dash.newSkill")}</button>
      </div>
      <div id="skillEditor" hidden>
        <div class="form-grid">
          <div class="form-field">
            <label for="skillNameInput">${t("dash.skillFolderNameLettersDigits164")}</label>
            <input id="skillNameInput" type="text" autocomplete="off" spellcheck="false" placeholder="my-skill">
          </div>
        </div>
        <div class="form-field wide" style="margin-top:12px">
          <label for="skillRawInput">${t("dash.skillMdMustHaveYamlFrontmatterNameMustEqualTheFolderName")}</label>
          <textarea id="skillRawInput" rows="14" spellcheck="false"></textarea>
        </div>
        <div class="button-row">
          <button id="saveSkillBtn" type="button">${t("dash.saveSkill")}</button>
          <button id="cancelSkillBtn" class="secondary" type="button">${t("dash.cancel")}</button>
          <span id="skillEditorMode" class="muted" style="font-size:13px"></span>
        </div>
      </div>
    </details>
  </div>
</section>
<section class="card">
  <h2>${t("dash.readOnlyConfigPreviewRedacted")}</h2>
  <div class="hint">${t("dash.showsOnlyStructureSwitchesRuleNamesAndLengthsNeverSystemAppendTextToolnotesTextTokensOrSessionIds")}</div>
  <details open><summary>${t("dash.pluginConfigRedacted")}</summary><pre id="pluginConfig"></pre></details>
  <details open><summary>${t("dash.relayRouteConfigRedacted")}</summary><pre id="relayConfig"></pre></details>
</section>
<details class="card"><summary>${t("dash.rawJsonRedacted")}</summary><pre id="raw"></pre></details>
<footer>
  ${t("dash.binds127001OnlyTheReadOnlyPageNeedsNoKeyAndWritesAreAvailableOnlyAfterUnlockingWithAnAdminKeyDataComesFromTheCurrentRelayProcessThePluginConfigFileAndTheCountsOnlySnapshotWrittenByTheMod")}<br>
  ${t("dash.theReadOnlySnapshotNeverIncludesTokensSystemAppendTextReasoningModelRepliesToolArgumentsOrRawRequestResponseContentOnlyAnAdminSessionCanReadEditableConfigAndBackupMetadataAdminsCanExplicitlyEnableMemoryOnlyRealRequestCaptureBodiesAreReadOneEntryAtATimeViaTheAdminDetailEndpoint")}
</footer>
</main>
<script>
var I18N = ${JSON.stringify(client).replace(/</g, "\\u003c")};
function T(key, params) { var v = Object.prototype.hasOwnProperty.call(I18N.pack, key) ? I18N.pack[key] : (Object.prototype.hasOwnProperty.call(I18N.fallback, key) ? I18N.fallback[key] : key); if (!params) return v; return v.replace(/\{(\w+)\}/g, function (m, n) { return Object.prototype.hasOwnProperty.call(params, n) ? String(params[n]) : m; }); }
(function () {
  "use strict";
  var auto = document.getElementById("auto");
  var timer = null;
  var adminLoaded = false;
  var adminMtime = null;
  var lastData = null;
  var saving = false;
  var adminBaseline = null;
  var adminPermissions = [];
  var adminAuditEntries = [];
  var auditFilterValue = "";
  var skillEditingCreate = false;
  var adminRouteTransforms = {};
  var adminRouteRewrites = {};
  var captureState = null;
  var captureViewId = null;
  var captureViewerData = null;
  function E(id) { return document.getElementById(id); }
  function val(v) {
    if (v === true) return "ON";
    if (v === false) return "OFF";
    if (v === null || v === undefined || v === "") return "—";
    return String(v);
  }
  function fmtAge(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return "—";
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + T("dash.sAgo");
    var m = Math.floor(s / 60);
    if (m < 60) return m + T("dash.mAgo");
    return Math.floor(m / 60) + T("dash.hAgo");
  }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function localTime(value) {
    if (!value) return "—";
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    var offset = -date.getTimezoneOffset();
    var sign = offset >= 0 ? "+" : "-";
    var hours = Math.floor(Math.abs(offset) / 60);
    var minutes = Math.abs(offset) % 60;
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds()) + " (UTC" + sign + pad2(hours) + ":" + pad2(minutes) + ")";
  }
  function addKv(dl, label, value) {
    var dt = document.createElement("dt");
    var dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = val(value);
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  function renderKv(id, rows) {
    var dl = E(id);
    dl.textContent = "";
    rows.forEach(function (row) { addKv(dl, row[0], row[1]); });
  }
  function badge(parentId, text, kind) {
    var b = document.createElement("span");
    b.className = "pill" + (kind ? " " + kind : "");
    b.textContent = text;
    E(parentId).appendChild(b);
  }
  function renderBadges(id, rows) {
    var el = E(id);
    el.textContent = "";
    rows.forEach(function (row) { badge(id, row[0], row[1]); });
  }
  function addStat(label, value) {
    var box = document.createElement("div");
    box.className = "stat";
    var lab = document.createElement("div");
    lab.className = "label";
    lab.textContent = label;
    var v = document.createElement("div");
    v.className = "value";
    v.textContent = val(value);
    box.appendChild(lab);
    box.appendChild(v);
    E("stats").appendChild(box);
  }
  function setNotice(id, text, kind) {
    var node = E(id);
    node.textContent = text || "";
    node.className = "notice" + (kind ? " " + kind : "");
  }
  async function apiPost(path, body) {
    var response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CC-Purge-Admin": "1" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(body || {})
    });
    var data = {};
    try { data = await response.json(); } catch (error) { /* non-JSON error */ }
    if (!response.ok) {
      var message = data && data.error && data.error.message ? data.error.message : "HTTP " + response.status;
      throw new Error(message);
    }
    return data;
  }
  function getPath(object, path) {
    var current = object;
    var parts = path.split(".");
    for (var i = 0; i < parts.length; i += 1) {
      if (current === null || current === undefined) return undefined;
      current = current[parts[i]];
    }
    return current;
  }
  function splitList(text) {
    return String(text || "").split(/[,，\\n]/).map(function (item) { return item.trim(); }).filter(Boolean);
  }
  function can(permission) {
    return adminPermissions.indexOf(permission) !== -1;
  }
  var CONFIG_FIELDS = [
    ["enabled", T("dash.pluginEnabled"), "bool"],
    ["injection.main", T("dash.injectMainLayer"), "bool"],
    ["injection.boost", T("dash.injectBoostLayer"), "bool"],
    ["injection.protocol", T("dash.injectProtocolLayer"), "bool"],
    ["injection.afterTools", T("dash.postToolReinforcement"), "bool"],
    ["injection.reloadOnChange", T("dash.promptHotReload"), "bool"],
    ["injection.maxChunkChars", T("dash.maxCharsPerFragment"), "number"],
    ["refusalRetry.enabled", T("dash.refusalRetry"), "bool"],
    ["refusalRetry.maxAttempts", T("dash.maxRetryAttempts"), "number"],
    ["refusalRetry.seed", T("dash.seedPromptStrategy"), "bool"],
    ["refusalRetry.decompose", T("dash.decomposeStrategy"), "bool"],
    ["mod.enabled", T("dash.modEnabled"), "bool"],
    ["mod.nativePrompt", "native system prompt", "bool"],
    ["mod.nativeFallback", T("dash.nativeAutoFallback"), "bool"],
    ["mod.toolAudit", T("dash.observeToolCalls"), "bool"],
    ["mod.commands", T("dash.registerModCommands"), "bool"],
    ["mod.uiStatus", T("dash.showStatusLine"), "bool"],
    ["mod.turnShadow", "turn.step shadow", "bool"],
    ["mod.denyTools", T("dash.denytoolsCommaSeparated"), "list"],
    ["mod.hideTools", T("dash.hidetoolsCommaSeparated"), "list"],
    ["filters.models", T("dash.modelFilterCommaSeparated"), "list"],
    ["filters.agents", T("dash.agentFilterCommaSeparated"), "list"],
    ["filters.excludeSessions", T("dash.excludedSessionsCommaSeparated"), "list"],
    ["mod.toolNotes", T("dash.toolnotesJsonPatternAppendedText"), "json"],
    ["diagnostics.verbose", T("dash.diagnosticsVerbose"), "bool"],
    ["locale", T("dash.interfaceLanguage"), "locale"]
  ];
  function buildConfigForm(config) {
    var form = E("configForm");
    form.textContent = "";
    CONFIG_FIELDS.forEach(function (definition) {
      var key = definition[0];
      var labelText = definition[1];
      var type = definition[2];
      var value = getPath(config, key);
      var wrap = document.createElement("div");
      wrap.className = "form-field" + (type === "bool" ? " check" : "") + (type === "json" ? " wide" : "");
      var label = document.createElement("label");
      label.textContent = labelText;
      var input;
      if (type === "bool") {
        input = document.createElement("input");
        input.type = "checkbox";
        input.checked = value === true;
        wrap.appendChild(input);
        wrap.appendChild(label);
      } else {
        if (type === "json") {
          input = document.createElement("textarea");
          input.value = JSON.stringify(value || {}, null, 2);
        } else if (type === "locale") {
          input = document.createElement("select");
          var autoOption = document.createElement("option");
          autoOption.value = "auto";
          autoOption.textContent = T("dash.localeAuto");
          input.appendChild(autoOption);
          ((lastData && lastData.plugin && lastData.plugin.locales) || []).forEach(function (entry) {
            var option = document.createElement("option");
            option.value = entry.code;
            option.textContent = entry.name + " (" + entry.code + ")";
            input.appendChild(option);
          });
          input.value = value === null || value === undefined || value === "" ? "auto" : String(value);
          if (!input.value) input.value = "auto";
          input.title = T("dash.localeHint");
          label.title = T("dash.localeHint");
        } else {
          input = document.createElement("input");
          input.type = type === "number" ? "number" : "text";
          input.value = type === "list" ? (Array.isArray(value) ? value.join(", ") : "") : (value === null || value === undefined ? "" : String(value));
        }
        wrap.appendChild(label);
        wrap.appendChild(input);
      }
      input.setAttribute("data-config-key", key);
      input.setAttribute("data-config-type", type);
      input.disabled = !can("writeConfig");
      input.addEventListener("input", updateConfigDiff);
      input.addEventListener("change", updateConfigDiff);
      form.appendChild(wrap);
    });
  }
  function collectConfigForm() {
    var updates = {};
    var inputs = E("configForm").querySelectorAll("[data-config-key]");
    for (var i = 0; i < inputs.length; i += 1) {
      var input = inputs[i];
      var key = input.getAttribute("data-config-key");
      var type = input.getAttribute("data-config-type");
      if (type === "bool") updates[key] = input.checked;
      else if (type === "number") {
        var number = Number(input.value);
        if (!isFinite(number)) throw new Error(key + T("dash.mustBeANumber"));
        updates[key] = number;
      } else if (type === "list") updates[key] = splitList(input.value);
      else if (type === "locale") updates[key] = input.value || "auto";
      else if (type === "json") {
        var parsed;
        try { parsed = JSON.parse(input.value); } catch (error) { throw new Error(key + T("dash.isNotValidJson")); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(key + T("dash.mustBeAJsonObject"));
        updates[key] = parsed;
      }
    }
    return updates;
  }
  function collectChangedConfig() {
    var all = collectConfigForm();
    var changed = {};
    var diffs = [];
    CONFIG_FIELDS.forEach(function (definition) {
      var key = definition[0];
      var oldValue = getPath(adminBaseline || {}, key);
      var newValue = all[key];
      if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return;
      changed[key] = newValue;
      var oldText = JSON.stringify(oldValue);
      var newText = JSON.stringify(newValue);
      if (oldText === undefined) oldText = "—";
      if (oldText.length > 220) oldText = oldText.slice(0, 217) + "…";
      if (newText.length > 220) newText = newText.slice(0, 217) + "…";
      diffs.push(key + ": " + oldText + " → " + newText);
    });
    return { changed: changed, diffs: diffs };
  }
  function updateConfigDiff() {
    var box = E("configDiff");
    if (!box) return;
    try {
      var result = collectChangedConfig();
      if (!result.diffs.length) {
        box.textContent = T("dash.noChangesYet");
        box.className = "diff-box";
      } else {
        box.textContent = result.diffs.join("\\n");
        box.className = "diff-box changed";
      }
    } catch (error) {
      box.textContent = T("dash.previewError") + error.message;
      box.className = "diff-box changed";
    }
  }
  function renderRelayForm() {
    var form = E("relayForm");
    form.textContent = "";
    var rc = (lastData && lastData.relay && lastData.relay.config) || {};
    var routes = rc.routes || [];
    var locked = !can("writeRelay");
    function addField(parent, labelText, input, options) {
      options = options || {};
      var wrap = document.createElement("div");
      wrap.className = "form-field" + (options.check ? " check" : "") + (options.wide ? " wide" : "");
      var label = document.createElement("label");
      label.textContent = labelText;
      if (options.check) { wrap.appendChild(input); wrap.appendChild(label); }
      else { wrap.appendChild(label); wrap.appendChild(input); }
      input.disabled = locked;
      parent.appendChild(wrap);
    }
    function inputOf(type, value, attrs) {
      var input;
      if (type === "textarea") input = document.createElement("textarea");
      else if (type === "select") input = document.createElement("select");
      else input = document.createElement("input");
      if (type === "checkbox") input.checked = value === true;
      else if (type === "select") {
        ["anthropic", "openai"].forEach(function (item) { var option = document.createElement("option"); option.value = item; option.textContent = item; input.appendChild(option); });
        input.value = value || "anthropic";
      } else {
        if (type === "number") input.type = "number";
        if (type === "textarea") { input.rows = 2; input.spellcheck = false; }
        input.value = value === null || value === undefined ? "" : String(value);
      }
      Object.keys(attrs).forEach(function (key) { input.setAttribute(key, attrs[key]); });
      return input;
    }
    var globals = document.createElement("div");
    globals.className = "form-grid";
    addField(globals, T("dash.requestTimeoutTimeoutms10001800000"), inputOf("number", rc.timeoutMs, { "data-relay-global": "timeoutMs" }));
    addField(globals, T("dash.listenPortListenPortHostFixedTo127001ChangingThePortRequiresARelayRestart"), inputOf("number", rc.listen ? rc.listen.port : "", { "data-relay-global": "listen.port" }));
    form.appendChild(globals);
    if (!routes.length) {
      var empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = T("dash.noEditableRoute");
      form.appendChild(empty);
      return;
    }
    routes.forEach(function (route) {
      function attrs(field) { return { "data-relay-route": route.name, "data-relay-field": field }; }
      var box = document.createElement("div");
      box.className = "route-row";
      var title = document.createElement("strong");
      title.textContent = "route: " + route.name;
      box.appendChild(title);
      var grid = document.createElement("div");
      grid.className = "form-grid";
      addField(grid, T("dash.upstreamHttpHttpsNoCredentialsOrQuery"), inputOf("text", route.upstream, attrs("upstream")), { wide: true });
      addField(grid, "format", inputOf("select", route.format, attrs("format")));
      addField(grid, T("dash.rewriteAppendsystemtextAnthropicOnlyEmptyOff"), inputOf("textarea", adminRouteRewrites[route.name] || "", attrs("rewrite")), { wide: true });
      addField(grid, T("dash.shadowObservation"), inputOf("checkbox", Boolean(route.shadow && route.shadow.enabled), attrs("shadow.enabled")), { check: true });
      addField(grid, T("dash.shadowReasoningPrefixCharsRange"), inputOf("number", route.shadow ? route.shadow.reasoningPrefixChars : 900, attrs("shadow.reasoningPrefixChars")));
      addField(grid, T("dash.earlyretryEarlyStopRetry"), inputOf("checkbox", Boolean(route.earlyRetry), attrs("earlyRetry.enabled")), { check: true });
      addField(grid, T("dash.earlyRetryMaxRetriesRange"), inputOf("number", route.earlyRetry ? route.earlyRetry.maxRetries : 1, attrs("earlyRetry.maxRetries")));
      addField(grid, T("dash.earlyRetryReasoningPrefixCharsRange"), inputOf("number", route.earlyRetry ? route.earlyRetry.reasoningPrefixChars : (route.shadow ? route.shadow.reasoningPrefixChars : 900), attrs("earlyRetry.reasoningPrefixChars")));
      addField(grid, T("dash.earlyRetryMaxBufferBytesRange"), inputOf("number", route.earlyRetry ? route.earlyRetry.maxBufferBytes : 4194304, attrs("earlyRetry.maxBufferBytes")));
      box.appendChild(grid);
      form.appendChild(box);
    });
  }
  function collectRelayForm() {
    var payload = { listen: {}, routes: {} };
    var inputs = E("relayForm").querySelectorAll("[data-relay-field], [data-relay-global]");
    for (var i = 0; i < inputs.length; i += 1) {
      var input = inputs[i];
      var globalKey = input.getAttribute("data-relay-global");
      if (globalKey === "timeoutMs") { payload.timeoutMs = Number(input.value); continue; }
      if (globalKey === "listen.port") { payload.listen.port = Number(input.value); continue; }
      var route = input.getAttribute("data-relay-route");
      var field = input.getAttribute("data-relay-field");
      if (!payload.routes[route]) payload.routes[route] = { shadow: { enabled: false }, earlyRetry: { enabled: false } };
      var target = payload.routes[route];
      if (field === "upstream") { target.upstream = String(input.value || "").trim(); continue; }
      if (field === "format") { target.format = input.value; continue; }
      if (field === "rewrite") {
        var rewriteText = String(input.value || "");
        target.rewrite = rewriteText.trim() ? { appendSystemText: rewriteText } : null;
        continue;
      }
      if (field === "shadow.enabled") { target.shadow.enabled = input.checked; continue; }
      if (field === "shadow.reasoningPrefixChars") { target.shadow.reasoningPrefixChars = Number(input.value); continue; }
      if (field === "earlyRetry.enabled") { target.earlyRetry.enabled = input.checked; continue; }
      if (field === "earlyRetry.maxRetries") { target.earlyRetry.maxRetries = Number(input.value); continue; }
      if (field === "earlyRetry.reasoningPrefixChars") { target.earlyRetry.reasoningPrefixChars = Number(input.value); continue; }
      if (field === "earlyRetry.maxBufferBytes") { target.earlyRetry.maxBufferBytes = Number(input.value); continue; }
    }
    return payload;
  }
  function renderTransformsForm() {
    var form = E("transformForm");
    form.textContent = "";
    var routes = (lastData && lastData.relay && lastData.relay.config && lastData.relay.config.routes) || [];
    if (!routes.length) {
      form.textContent = T("dash.noEditableRoute");
      return;
    }
    routes.forEach(function (route) {
      var wrap = document.createElement("div");
      wrap.className = "form-field wide";
      wrap.style.marginTop = "12px";
      var label = document.createElement("label");
      label.textContent = "route: " + route.name + " · transforms JSON";
      var textarea = document.createElement("textarea");
      textarea.rows = 9;
      textarea.spellcheck = false;
      textarea.value = JSON.stringify(adminRouteTransforms[route.name] || {}, null, 2);
      textarea.disabled = !can("writeRelay");
      var saveButton = document.createElement("button");
      saveButton.type = "button";
      saveButton.textContent = T("dash.saveTransforms") + route.name;
      saveButton.hidden = !can("writeRelay");
      saveButton.addEventListener("click", async function () {
        var raw = String(textarea.value || "").trim();
        var parsed = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch (error) { setNotice("adminMessage", T("dash.transformJsonParseFailed") + error.message, "bad"); return; }
        }
        var payload = {};
        payload[route.name] = { transforms: parsed };
        try {
          await apiPost("/__cc_purge/api/relay", { routes: payload });
          setNotice("adminMessage", T("dash.requestTransformsSaved") + route.name, "ok");
          adminLoaded = false;
          await load();
        } catch (error) { setNotice("adminMessage", T("dash.failedToSaveRequestTransforms") + error.message, "bad"); }
      });
      wrap.appendChild(label);
      wrap.appendChild(textarea);
      wrap.appendChild(saveButton);
      form.appendChild(wrap);
    });
  }
  function prettyMaybe(text) {
    if (text === null || text === undefined) return "";
    try { return JSON.stringify(JSON.parse(String(text)), null, 2); } catch (error) { return String(text); }
  }
  function appendCaptureBlock(parent, title, text) {
    var label = document.createElement("div");
    label.className = "muted";
    label.style.marginTop = "10px";
    label.style.fontWeight = "600";
    label.textContent = title;
    var pre = document.createElement("pre");
    pre.className = "capture-pre";
    pre.textContent = String(text === null || text === undefined ? "" : text);
    parent.appendChild(label);
    parent.appendChild(pre);
  }
  function closeCaptureViewer() {
    captureViewId = null;
    captureViewerData = null;
    E("captureViewer").hidden = true;
    E("captureBody").textContent = "";
  }
  function renderCaptureViewer(record) {
    var body = E("captureBody");
    body.textContent = "";
    E("captureViewer").hidden = false;
    var statusText = record.status === null || record.status === undefined ? T("dash.inProgress") : "HTTP " + record.status;
    E("captureViewerTitle").textContent = localTime(record.startedAt) + " · " + record.method + " " + record.route + " · " + statusText + (record.model ? " · " + record.model : "");
    var inbound = record.inbound || {};
    var upstream = record.upstream || null;
    var bits = [T("dash.path") + record.path, T("dash.duration") + record.durationMs + " ms", T("dash.inbound") + (inbound.bytes || 0) + " B"];
    if (upstream) bits.push(T("dash.upstream") + upstream.bytes + " B" + (upstream.changed ? T("dash.rewrittenByRelay") : ""));
    if (record.aborted) bits.push(T("dash.aborted"));
    if (inbound.truncated || (upstream && upstream.truncated)) bits.push(T("dash.bodyTruncated"));
    var summary = document.createElement("div");
    summary.className = "muted";
    summary.style.fontSize = "12px";
    summary.textContent = bits.join(" · ");
    body.appendChild(summary);
    appendCaptureBlock(body, T("dash.requestHeadersAuthLikeFieldsRedacted"), JSON.stringify(record.headers || {}, null, 2));
    if (inbound.omittedReason) {
      appendCaptureBlock(body, T("dash.inboundRequestBodyNotCaptured"), inbound.omittedReason);
    } else if (inbound.body === null || inbound.body === undefined) {
      appendCaptureBlock(body, T("dash.inboundRequestBody"), T("dash.noBody"));
    } else {
      appendCaptureBlock(body, T("dash.inboundRequestBodySentByClaudeCode") + (inbound.truncated ? T("dash.truncated") : "") + T("dash.closingParen"), prettyMaybe(inbound.body));
    }
    if (upstream && upstream.changed) {
      appendCaptureBlock(body, T("dash.requestBodySentUpstreamAfterRelayRewrite") + (upstream.truncated ? T("dash.truncated") : "") + T("dash.closingParen"), prettyMaybe(upstream.body || ""));
    }
  }
  async function openCapture(id) {
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "read", id: id });
      captureViewId = id;
      captureViewerData = result.record;
      renderCaptureViewer(result.record);
      E("captureViewer").scrollIntoView({ block: "nearest" });
    } catch (error) {
      setNotice("adminMessage", T("dash.failedToReadCapture") + error.message, "bad");
    }
  }
  function renderCapture(state) {
    captureState = state || { enabled: false, entries: [], count: 0, maxEntries: 0, maxBodyBytes: 0 };
    var status = captureState.enabled
      ? T("dash.capturingRemaining") + Math.ceil((captureState.remainingMs || 0) / 1000) + T("dash.sSaved") + (captureState.count || 0) + " / " + captureState.maxEntries + T("dash.entriesPerEntryLimit") + captureState.maxBodyBytes + T("dash.bytes")
      : T("dash.offDefaultOffDisablingExpiryOrRelayRestartClearsItImmediately");
    E("captureStatus").textContent = status;
    var list = E("captureList");
    list.textContent = "";
    var entries = Array.isArray(captureState.entries) ? captureState.entries : [];
    if (!entries.length) {
      list.textContent = captureState.enabled ? T("dash.noCapturedEntriesYetSendOneRealRequestAndItWillShowUpHere") : T("dash.captureIsOff");
    }
    entries.forEach(function (entry) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var title = document.createElement("strong");
      var statusText = entry.status === null || entry.status === undefined ? (entry.aborted ? T("dash.aborted") : T("dash.inProgress")) : "HTTP " + entry.status;
      title.textContent = localTime(entry.startedAt) + " · " + entry.method + " " + entry.route + " · " + statusText;
      var detail = document.createElement("span");
      var bits = [entry.path];
      if (entry.model) bits.push(T("dash.model") + entry.model);
      if (entry.durationMs !== null && entry.durationMs !== undefined) bits.push(entry.durationMs + " ms");
      bits.push(T("dash.inbound") + (entry.inboundBytes || 0) + " B");
      if (entry.upstreamBytes !== null && entry.upstreamBytes !== undefined) bits.push(T("dash.upstream") + entry.upstreamBytes + " B" + (entry.upstreamChanged ? T("dash.rewritten") : ""));
      if (entry.inboundTruncated || entry.upstreamTruncated) bits.push(T("dash.bodyTruncated"));
      if (entry.bodyOmittedReason) bits.push(T("dash.bodyNotStored") + entry.bodyOmittedReason);
      if (entry.aborted) bits.push(T("dash.aborted2"));
      detail.textContent = bits.join(" · ");
      meta.appendChild(title);
      meta.appendChild(detail);
      var actions = document.createElement("div");
      actions.className = "button-row";
      actions.style.marginTop = "0";
      var view = document.createElement("button");
      view.type = "button";
      view.className = "secondary";
      view.textContent = T("dash.view");
      view.addEventListener("click", function () { openCapture(entry.id); });
      var remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary";
      remove.textContent = T("dash.delete");
      remove.addEventListener("click", async function () {
        if (!window.confirm(T("dash.deleteThisCapture"))) return;
        try {
          await apiPost("/__cc_purge/api/capture", { action: "delete", id: entry.id });
          if (captureViewId === entry.id) closeCaptureViewer();
          await load();
        } catch (error) { setNotice("adminMessage", T("dash.failedToDeleteCapture") + error.message, "bad"); }
      });
      actions.appendChild(view);
      actions.appendChild(remove);
      row.appendChild(meta);
      row.appendChild(actions);
      list.appendChild(row);
    });
    if (captureViewId && !entries.some(function (entry) { return entry.id === captureViewId; })) closeCaptureViewer();
  }
  function renderBackups(backups) {
    var list = E("backupList");
    list.textContent = "";
    if (!backups || !backups.length) {
      list.textContent = T("dash.noBackups");
      return;
    }
    backups.forEach(function (backup) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var id = document.createElement("strong");
      id.textContent = backup.id;
      var detail = document.createElement("span");
      detail.textContent = localTime(backup.createdAt) + " · " + String(backup.reason || "") + " · " + (backup.files === null || backup.files === undefined ? T("dash.manifestDamaged") : backup.files + T("dash.files"));
      meta.appendChild(id);
      meta.appendChild(detail);
      row.appendChild(meta);
      var actions = document.createElement("div");
      actions.className = "button-row";
      if (can("writeBackup") && !backup.damaged && backup.files !== null && backup.files !== undefined) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = T("dash.restore");
        button.addEventListener("click", async function () {
          if (!window.confirm(T("dash.restoreBackup") + backup.id + T("dash.aSafetyBackupIsCreatedAutomaticallyBeforeRestoring"))) return;
          try {
            var result = await apiPost("/__cc_purge/api/restore", { id: backup.id });
            setNotice("adminMessage", T("dash.restored") + result.restored + T("dash.safetyBackup") + result.safety, "ok");
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.restoreFailed") + error.message, "bad"); }
        });
        actions.appendChild(button);
        var downloadButton = document.createElement("button");
        downloadButton.type = "button";
        downloadButton.className = "secondary";
        downloadButton.textContent = T("dash.download");
        downloadButton.addEventListener("click", async function () {
          try {
            var bundle = await apiPost("/__cc_purge/api/backup/download", { id: backup.id });
            var blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
            var url = URL.createObjectURL(blob);
            var anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = "cc-purge-backup-" + backup.id + ".json";
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            setNotice("adminMessage", T("dash.backupBundleDownloadStarted") + backup.id, "ok");
          } catch (error) { setNotice("adminMessage", T("dash.downloadFailed") + error.message, "bad"); }
        });
        actions.appendChild(downloadButton);
      }
      if (can("writeBackup")) {
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary";
        deleteButton.textContent = T("dash.delete");
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm(T("dash.deleteBackup") + backup.id + T("dash.thisCannotBeUndone"))) return;
          try {
            await apiPost("/__cc_purge/api/backup/delete", { id: backup.id });
            setNotice("adminMessage", T("dash.backupDeleted") + backup.id, "ok");
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.deleteFailed") + error.message, "bad"); }
        });
        actions.appendChild(deleteButton);
      }
      row.appendChild(actions);
      list.appendChild(row);
    });
  }
  function renderAudit(entries) {
    adminAuditEntries = entries || [];
    var list = E("auditList");
    list.textContent = "";
    var filtered = adminAuditEntries.filter(function (entry) {
      return !auditFilterValue || JSON.stringify(entry).toLowerCase().indexOf(auditFilterValue) !== -1;
    });
    if (!filtered.length) {
      list.textContent = adminAuditEntries.length ? T("dash.noMatchingAuditRecords") : T("dash.noAdminActionsRecordedYet");
      return;
    }
    filtered.forEach(function (entry) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var action = document.createElement("strong");
      action.textContent = String(entry.action || "?") + (entry.role ? " · " + String(entry.role) : "") + " · " + String(entry.result || "");
      var detail = document.createElement("span");
      var parts = [localTime(entry.at)];
      if (entry.fields && entry.fields.length) parts.push(T("dash.fields") + entry.fields.join(", "));
      if (entry.routes && entry.routes.length) parts.push("routes: " + entry.routes.join(", "));
      if (entry.backup) parts.push(T("dash.backup") + entry.backup);
      if (entry.safety) parts.push(T("dash.safetyBackup2") + entry.safety);
      detail.textContent = parts.join(" · ");
      meta.appendChild(action);
      meta.appendChild(detail);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  function renderSkills(skills) {
    var list = E("skillList");
    var items = skills && Array.isArray(skills.items) ? skills.items : [];
    E("skillSummary").textContent = T("dash.skillsReadOnly") + items.length;
    list.textContent = "";
    if (!items.length) {
      list.textContent = T("dash.noSkillsAvailable");
      return;
    }
    items.forEach(function (skill) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var name = document.createElement("strong");
      name.textContent = String(skill.name || "");
      var description = document.createElement("span");
      description.textContent = String(skill.description || "");
      meta.appendChild(name);
      meta.appendChild(description);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  function skillTemplate(name) {
    return "---\\nname: " + name + "\\ndescription: Describe when this skill should be used.\\n---\\n\\n# " + name + "\\n\\nAdd instructions here.\\n";
  }
  function closeSkillEditor() {
    E("skillEditor").hidden = true;
    E("skillNameInput").disabled = false;
    E("skillNameInput").value = "";
    E("skillRawInput").value = "";
    E("skillEditorMode").textContent = "";
    skillEditingCreate = false;
  }
  function renderUserSkills(userSkills) {
    var list = E("userSkillList");
    var items = userSkills && Array.isArray(userSkills.items) ? userSkills.items : [];
    E("userSkillCount").textContent = String(items.length);
    list.textContent = "";
    if (!items.length) {
      list.textContent = T("dash.noUserSkills");
      return;
    }
    items.forEach(function (skill) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var name = document.createElement("strong");
      name.textContent = String(skill.name || skill.folder || "");
      var description = document.createElement("span");
      description.textContent = String(skill.description || "") + (skill.editable ? "" : T("dash.readOnlySymlinkSpecialFile")) + " · " + String(skill.folder || "");
      meta.appendChild(name);
      meta.appendChild(description);
      row.appendChild(meta);
      if (can("writeSkills") && skill.editable) {
        var actions = document.createElement("div");
        actions.className = "button-row";
        var editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "secondary";
        editButton.textContent = T("dash.edit");
        editButton.addEventListener("click", async function () {
          try {
            var data = await apiPost("/__cc_purge/api/skills/read", { name: skill.folder });
            skillEditingCreate = false;
            E("skillNameInput").value = skill.folder;
            E("skillNameInput").disabled = true;
            E("skillRawInput").value = data.skill.raw;
            E("skillEditorMode").textContent = T("dash.editSkill") + skill.folder;
            E("skillEditor").hidden = false;
            E("skillEditor").scrollIntoView({ block: "nearest" });
          } catch (error) { setNotice("adminMessage", T("dash.failedToReadSkill") + error.message, "bad"); }
        });
        actions.appendChild(editButton);
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary";
        deleteButton.textContent = T("dash.delete");
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm(T("dash.deleteUserSkill") + skill.folder + T("dash.itIsBackedUpToTheCcPurgeStateDirectoryFirst"))) return;
          try {
            await apiPost("/__cc_purge/api/skills/delete", { name: skill.folder });
            setNotice("adminMessage", T("dash.skillDeletedAndBackedUp") + skill.folder, "ok");
            closeSkillEditor();
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.failedToDeleteSkill") + error.message, "bad"); }
        });
        actions.appendChild(deleteButton);
        row.appendChild(actions);
      }
      list.appendChild(row);
    });
  }
  function renderDoctor(report) {
    var list = E("doctorResult");
    list.textContent = "";
    if (!report || !Array.isArray(report.checks)) {
      list.textContent = T("dash.doctorReturnedNoResult");
      return;
    }
    report.checks.forEach(function (check) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var title = document.createElement("strong");
      title.textContent = (check.ok ? (check.warning ? "WARN" : "OK") : "FAIL") + " · " + String(check.name || "");
      var detail = document.createElement("span");
      detail.textContent = String(check.detail || "");
      meta.appendChild(title);
      meta.appendChild(detail);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  async function waitForRelayRestart(oldPid) {
    for (var i = 0; i < 40; i += 1) {
      await new Promise(function (resolve) { setTimeout(resolve, 700); });
      try {
        var response = await fetch("/__cc_purge/dashboard.json", { cache: "no-store" });
        if (!response.ok) continue;
        var data = await response.json();
        if (data.relay && data.relay.pid && data.relay.pid !== oldPid) {
          adminLoaded = false;
          await load();
          setNotice("unlockMessage", T("dash.relaySafelyRestartedNewPid") + data.relay.pid + T("dash.adminSessionExpiredUnlockAgain"), "ok");
          return;
        }
      } catch (error) { /* relay is between processes */ }
    }
    setNotice("adminMessage", T("dash.restartWaitTimedOutCheckTheTerminalOrRunCcPurgeRelayStatus"), "bad");
  }
  function renderAdmin(admin, auth) {
    var unlocked = Boolean(auth && auth.authenticated);
    adminPermissions = unlocked && Array.isArray(auth.permissions) ? auth.permissions : [];
    E("adminLocked").hidden = unlocked;
    E("adminUnlocked").hidden = !unlocked;
    E("modePill").textContent = unlocked ? T("dash.adminSession") : T("dash.readOnlyLocalView");
    E("modePill").className = "pill" + (unlocked ? " warn" : "");
    if (!unlocked) {
      adminLoaded = false;
      adminPermissions = [];
      E("captureSection").hidden = true;
      if (captureViewId) closeCaptureViewer();
      return;
    }
    E("adminRolePill").textContent = T("dash.role") + String(auth.role || "admin") + T("dash.permissions") + (adminPermissions.join(", ") || "readAdmin");
    var captureAllowed = can("readCapture") && Boolean(admin && admin.capture);
    E("captureSection").hidden = !captureAllowed;
    if (captureAllowed) renderCapture(admin.capture);
    else if (captureViewId) closeCaptureViewer();
    if (admin && !admin.error) renderAudit(admin.audit || []);
    if (adminLoaded) return;
    if (!admin || admin.error) {
      setNotice("adminMessage", T("dash.configUnavailable") + (admin && admin.error ? admin.error : T("dash.noAdminData")), "bad");
      adminLoaded = true;
      return;
    }
    adminMtime = admin.mtimeMs;
    adminBaseline = admin.config || {};
    adminRouteTransforms = admin.routeTransforms || {};
    adminRouteRewrites = admin.routeRewrites || {};
    buildConfigForm(admin.config || {});
    updateConfigDiff();
    renderRelayForm();
    renderTransformsForm();
    renderBackups(admin.backups || []);
    renderUserSkills(admin.userSkills || { items: [] });
    closeSkillEditor();
    E("saveConfigBtn").hidden = !can("writeConfig");
    E("configDiff").hidden = !can("writeConfig");
    E("saveRelayBtn").hidden = !can("writeRelay");
    E("createBackupBtn").hidden = !can("writeBackup");
    E("saveBackupPolicyBtn").hidden = !can("writeBackup");
    E("pruneBackupsBtn").hidden = !can("writeBackup");
    E("backupKeep").disabled = !can("writeBackup");
    E("backupAuto").disabled = !can("writeBackup");
    E("runDoctorBtn").hidden = !can("doctor");
    E("restartRelayBtn").hidden = !can("restart");
    E("newSkillBtn").hidden = !can("writeSkills");
    if (admin.backupPolicy) {
      E("backupKeep").value = admin.backupPolicy.keep;
      E("backupAuto").checked = admin.backupPolicy.autoPrune !== false;
    }
    adminLoaded = true;
  }
  function render(d) {
    lastData = d;
    var p = d.plugin || {};
    var pc = p.config || {};
    var pm = pc.mod || {};
    var r = d.relay || {};
    var rc = r.config || {};
    var st = p.modStatus || {};
    var data = st.available ? (st.data || {}) : null;
    var pb = p.promptBudget || {};
    var pbReady = pb.available === true;
    var pbKind = pb.state === "over" ? "bad" : pb.state === "near" ? "warn" : "ok";
    var mode = pm.nativePrompt ? (pm.nativeFallback ? "native auto" : "native system prompt") : "settings hooks";
    E("ver").textContent = "v" + (d.version || "");
    E("updated").textContent = T("dash.updated") + new Date(d.generatedAt).toLocaleTimeString() + T("dash.relayUptime") + fmtAge(r.uptimeMs).replace(T("dash.uptimeTrim"), "");
    renderBadges("pluginBadges", [
      [T("dash.plugin") + val(pc.enabled), pc.enabled === true ? "ok" : "warn"],
      ["Mod " + val(pm.enabled), pm.enabled === true ? "ok" : "warn"],
      [mode, pm.nativePrompt ? "ok" : ""],
      [T("dash.config") + (pc.ok === false ? T("dash.error") : T("dash.readable")), pc.ok === false ? "bad" : "ok"],
      [T("dash.promptBudget") + (pbReady ? pb.percent + "%" : "—"), pbReady ? pbKind : ""]
    ]);
    renderKv("pluginKv", [
      [T("dash.configExists"), pc.exists === false ? T("dash.noDefaultsInUse") : T("dash.yes")],
      [T("dash.injectionLayers"), ["main", "boost", "protocol"].filter(function (k) { return pc.injection && pc.injection[k] === true; }).join(", ") || T("dash.none")],
      ["maxChunkChars", pc.injection && pc.injection.maxChunkChars],
      [T("dash.promptBudget2"), pbReady ? pb.totalChars + " / " + pb.limitChars + T("dash.chars") + pb.percent + T("dash.percentClose") + (pb.state === "over" ? T("dash.overLimitTruncated") : pb.state === "near" ? T("dash.nearLimit") : T("dash.plenty")) : T("dash.unavailable")],
      [T("dash.promptFragments"), pbReady ? pb.fragments + " / " + pb.maxSegments + T("dash.fragmentsPerFragmentLimit") + pb.maxChunkChars + T("dash.chars2") : "—"],
      [T("dash.promptLayers"), pbReady ? (pb.layers || []).map(function (l) { return l.layer + " " + l.chars + (l.source === "custom" ? T("dash.custom") : ""); }).join(" · ") || T("dash.none") : "—"],
      [T("dash.refusalRetry"), pc.refusalRetry && pc.refusalRetry.enabled ? "ON · maxAttempts=" + pc.refusalRetry.maxAttempts : "OFF"],
      [T("dash.modelFilterCount"), pc.filters && pc.filters.models ? pc.filters.models.length : 0],
      [T("dash.toolRules"), "deny=" + (pm.denyTools || []).length + " · hide=" + (pm.hideTools || []).length + " · notes=" + (pm.toolNotes || []).length],
      [T("dash.declaredSkills"), p.skills && p.skills.count !== undefined ? p.skills.count : "—"],
      [T("dash.customPromptLayers"), (p.customPromptLayers || []).join(", ") || T("dash.none")]
    ]);
    var meter = E("promptBudget");
    meter.hidden = !pbReady;
    if (pbReady) {
      meter.className = "meter" + (pb.state === "near" ? " near" : pb.state === "over" ? " over" : "");
      E("promptBudgetFill").style.width = Math.min(100, Math.max(0, pb.percent)) + "%";
    }
    renderSkills(p.skills || null);
    renderBadges("relayBadges", [
      ["Relay " + (r.version || "—"), r.version ? "ok" : "bad"],
      [rc.routes ? rc.routes.length + T("dash.routeS") : T("dash.noRoutes"), rc.routes && rc.routes.length ? "" : "warn"]
    ]);
    renderKv("relayKv", [
      ["PID", r.pid],
      [T("dash.listen"), rc.listen ? rc.listen.host + ":" + rc.listen.port : "—"],
      [T("dash.timeout"), rc.timeoutMs ? Math.round(rc.timeoutMs / 1000) + T("dash.s") : "—"],
      ["Routes", (rc.routes || []).map(function (route) { return route.name; }).join(", ")],
      ["Early retry", (rc.routes || []).map(function (route) { return route.name + "=" + (route.earlyRetry ? "ON" : "OFF"); }).join(", ")]
    ]);
    var readiness = p.readiness || {};
    var readyText = readiness.present ? (readiness.fresh ? "fresh" : "stale") : T("dash.noFile");
    renderKv("nativeKv", [
      ["nativePrompt", pm.nativePrompt],
      ["nativeFallback", pm.nativeFallback],
      ["readiness", readyText],
      ["hook observed", data ? data.nativeCompose.observed : null],
      [T("dash.actuallyInjected"), data ? data.nativeCompose.injected : null],
      [T("dash.snapshotVersion"), data ? data.pluginVersion : "—"],
      [T("dash.snapshotTime"), data ? fmtAge(st.ageMs) : T("dash.noModSnapshotYet")]
    ]);
    if (data) {
      var c = data.counts || {};
      var sh = c.turnShadow || {};
      var rules = data.rules || {};
      renderKv("modKv", [
        [T("dash.pluginVersion"), data.pluginVersion],
        [T("dash.configState"), data.configOk ? "ok" : "malformed"],
        [T("dash.toolCalls"), c.toolCalls],
        ["turn.steps", sh.steps],
        ["thinking chars", sh.thinkingChars],
        ["text chars", sh.textChars],
        ["input chars", sh.inputChars],
        [T("dash.reasoningHits"), sh.reasoningRefusalHits],
        [T("dash.toolRuleCounts"), "deny=" + rules.deny + " · hide=" + rules.hide + " · notes=" + rules.toolNotes],
        [T("dash.updated2"), fmtAge(st.ageMs)]
      ]);
    } else {
      renderKv("modKv", [
        [T("dash.status"), T("dash.noSnapshotYet")],
        [T("dash.note"), T("dash.startANewClaudeSessionAfterUpgradingTheModWritesACountsBooleansOnlySnapshot")]
      ]);
    }
    E("stats").textContent = "";
    var s = r.stats || {};
    [
      ["observed streams", s.observedStreams],
      ["completed streams", s.completedStreams],
      ["reasoning refusal", s.reasoningRefusalMatches],
      ["text refusal", s.textRefusalMatches],
      ["tool-use streams", s.toolUseStreams],
      ["earlyRetry requests", s.earlyRetryRequests],
      ["earlyRetry attempts", s.earlyRetryAttempts],
      ["earlyRetry aborted", s.earlyRetryAborted],
      ["earlyRetry exhausted", s.earlyRetryExhausted],
      ["buffer overflows", s.earlyRetryBufferOverflows],
      ["transform requests", s.transformRequests],
      ["transform applied", s.transformApplied],
      ["condition skipped", s.transformConditionSkipped],
      ["system rewrites", s.transformSystemChanges],
      ["tools removed", s.transformToolsRemoved],
      ["tool notes", s.transformToolNotes]
    ].forEach(function (row) { addStat(row[0], row[1]); });
    E("pluginConfig").textContent = JSON.stringify(pc, null, 2);
    E("relayConfig").textContent = JSON.stringify(rc, null, 2);
    E("raw").textContent = JSON.stringify(d, null, 2);
    renderAdmin(d.admin || null, d.auth || {});
  }
  async function load() {
    try {
      var response = await fetch("/__cc_purge/dashboard.json", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      var data = await response.json();
      render(data);
      var conn = E("conn");
      conn.textContent = T("dash.connected");
      conn.className = "pill ok";
    } catch (error) {
      var c = E("conn");
      c.textContent = T("dash.connectionFailed");
      c.className = "pill bad";
    }
  }
  function schedule() {
    if (timer) clearInterval(timer);
    timer = auto.checked ? setInterval(load, 2000) : null;
  }
  E("refresh").addEventListener("click", load);
  auto.addEventListener("change", schedule);
  E("auditFilter").addEventListener("input", function () {
    auditFilterValue = String(E("auditFilter").value || "").trim().toLowerCase();
    renderAudit(adminAuditEntries);
  });
  E("unlockBtn").addEventListener("click", async function () {
    var token = E("adminToken").value;
    if (!token) { setNotice("unlockMessage", T("dash.enterTheAdminKey"), "bad"); return; }
    setNotice("unlockMessage", T("dash.unlocking"), "");
    try {
      await apiPost("/__cc_purge/api/auth", { token: token });
      E("adminToken").value = "";
      adminLoaded = false;
      setNotice("unlockMessage", "", "");
      await load();
    } catch (error) { setNotice("unlockMessage", T("dash.unlockFailed") + error.message, "bad"); }
  });
  E("lockBtn").addEventListener("click", async function () {
    try { await apiPost("/__cc_purge/api/logout", {}); } catch (error) { /* cookie may already be expired */ }
    adminLoaded = false;
    setNotice("adminMessage", "", "");
    await load();
    setNotice("unlockMessage", T("dash.lockedBackToReadOnlyView"), "ok");
  });
  E("saveConfigBtn").addEventListener("click", async function () {
    if (saving) return;
    saving = true;
    try {
      var change = collectChangedConfig();
      if (!Object.keys(change.changed).length) {
        setNotice("adminMessage", T("dash.noChangesToSave"), "");
        return;
      }
      var result = await apiPost("/__cc_purge/api/config", { updates: change.changed, expectedMtimeMs: adminMtime });
      setNotice("adminMessage", T("dash.configSaved") + (result.backup ? T("dash.preWriteBackup") + result.backup : ""), "ok");
      adminMtime = result.mtimeMs;
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.saveFailed") + error.message, "bad"); }
    finally { saving = false; }
  });
  E("saveRelayBtn").addEventListener("click", async function () {
    var payload = collectRelayForm();
    var current = (lastData && lastData.relay && lastData.relay.config && lastData.relay.config.routes) || [];
    var enabling = current.some(function (route) {
      var next = payload.routes[route.name];
      return !route.earlyRetry && next && next.earlyRetry && next.earlyRetry.enabled === true;
    });
    if (enabling && !window.confirm(T("dash.enablingEarlyretryMayAddUpstreamRequestsFirstByteLatencyAndCostContinue"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/relay", payload);
      if (result && result.restartRequired) setNotice("adminMessage", T("dash.relaySettingsSavedAListenPortChangeTakesEffectAfterCcPurgeRelayRestart"), "warn");
      else setNotice("adminMessage", T("dash.relaySettingsAppliedFileHotReloaded"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.relaySettingsFailed") + error.message, "bad"); }
  });
  E("createBackupBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup", {});
      setNotice("adminMessage", T("dash.backupCreated") + result.backup.id, "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.failedToCreateBackup") + error.message, "bad"); }
  });
  E("saveBackupPolicyBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup/policy", { keep: Number(E("backupKeep").value), autoPrune: E("backupAuto").checked });
      setNotice("adminMessage", T("dash.retentionPolicySavedKeepLast") + result.policy.keep + T("dash.autoPrune") + (result.policy.autoPrune ? "ON" : "OFF"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.failedToSaveRetentionPolicy") + error.message, "bad"); }
  });
  E("pruneBackupsBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.pruneOldBackupsUsingTheCurrentRetentionPolicy"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/backup/prune", {});
      setNotice("adminMessage", T("dash.pruneDoneRemoved") + (result.removed ? result.removed.length : 0) + T("dash.oldBackups"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.pruneFailed") + error.message, "bad"); }
  });
  E("newSkillBtn").addEventListener("click", function () {
    skillEditingCreate = true;
    E("skillNameInput").disabled = false;
    E("skillNameInput").value = "new-skill";
    E("skillRawInput").value = skillTemplate("new-skill");
    E("skillEditorMode").textContent = T("dash.newUserSkill");
    E("skillEditor").hidden = false;
    E("skillEditor").scrollIntoView({ block: "nearest" });
  });
  E("cancelSkillBtn").addEventListener("click", closeSkillEditor);
  E("saveSkillBtn").addEventListener("click", async function () {
    var name = String(E("skillNameInput").value || "").trim();
    var raw = String(E("skillRawInput").value || "");
    try {
      var result = await apiPost("/__cc_purge/api/skills/save", { name: name, raw: raw, create: skillEditingCreate });
      setNotice("adminMessage", (result.created ? T("dash.skillCreated") : T("dash.skillUpdated")) + name, "ok");
      closeSkillEditor();
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.failedToSaveSkill") + error.message, "bad"); }
  });
  E("runDoctorBtn").addEventListener("click", async function () {
    setNotice("adminMessage", T("dash.runningRelayDoctor"), "");
    try {
      var result = await apiPost("/__cc_purge/api/relay/doctor", {});
      renderDoctor(result.report);
      setNotice("adminMessage", result.report && result.report.ok ? T("dash.relayDoctorPassed") : T("dash.relayDoctorFoundIssuesSeeTheResults"), result.report && result.report.ok ? "ok" : "bad");
    } catch (error) { setNotice("adminMessage", T("dash.relayDoctorFailed") + error.message, "bad"); }
  });
  E("restartRelayBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.safelyRestartTheRelayConnectionsDropBrieflyAndTheCurrentAdminSessionExpires"))) return;
    var oldPid = lastData && lastData.relay ? lastData.relay.pid : null;
    setNotice("adminMessage", T("dash.restartRequestedWaitingForTheNewProcess"), "");
    try {
      await apiPost("/__cc_purge/api/relay/restart", {});
      await waitForRelayRestart(oldPid);
    } catch (error) { setNotice("adminMessage", T("dash.relayRestartFailed") + error.message, "bad"); }
  });
  E("enableCaptureBtn").addEventListener("click", async function () {
    var ttlSeconds = Number(E("captureTtl").value);
    var maxEntries = Number(E("captureMaxEntries").value);
    var maxBodyBytes = Number(E("captureMaxBodyBytes").value);
    if (!window.confirm(T("dash.enableRealRequestCaptureItStaysInTheCurrentRelayMemoryOnlyAuthLikeHeadersAreRedactedButBodiesMayContainSensitiveConversationDisablingExpiryOrRestartClearsIt"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "enable", ttlSeconds: ttlSeconds, maxEntries: maxEntries, maxBodyBytes: maxBodyBytes });
      setNotice("adminMessage", T("dash.realRequestCaptureEnabledStoredInCurrentRelayMemoryOnly"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToEnableCapture") + error.message, "bad"); }
  });
  E("disableCaptureBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "disable" });
      closeCaptureViewer();
      setNotice("adminMessage", T("dash.realRequestCaptureDisabledAndCleared"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToDisableCapture") + error.message, "bad"); }
  });
  E("clearCaptureBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.clearAllCapturedRealRequests"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "clear" });
      closeCaptureViewer();
      setNotice("adminMessage", T("dash.capturedEntriesCleared"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToClearCapture") + error.message, "bad"); }
  });
  E("refreshCaptureBtn").addEventListener("click", load);
  E("closeCaptureViewerBtn").addEventListener("click", closeCaptureViewer);
  E("downloadCaptureBtn").addEventListener("click", function () {
    if (!captureViewerData) return;
    var blob = new Blob([JSON.stringify(captureViewerData, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = String(captureViewerData.id || "cc-purge-capture") + ".json";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });
  schedule();
  load();
})();
</script>
</body>
</html>`;
}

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
    diagnostics: { verbose: boolean(c.diagnostics?.verbose) }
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
  if (!stateRoot) return { available: false, reason: "state root unavailable", skills, promptBudget: { available: false } };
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
    modStatus: readModStatus(stateRoot)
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

export function sendDashboardHtml(res) {
  const body = Buffer.from(DASHBOARD_HTML, "utf8");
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

const DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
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
input[type="text"], input[type="password"], input[type="number"], textarea { width:100%; border:1px solid var(--line); border-radius:9px; padding:8px 10px; background:color-mix(in srgb, var(--card) 70%, var(--bg)); color:var(--text); font:inherit; font-size:13px; outline:none; }
input:focus, textarea:focus { border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent); }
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
.admin-lock { display:flex; flex-wrap:wrap; align-items:flex-end; gap:10px; margin-top:10px; }
.admin-lock .form-field { flex:1 1 280px; }
@media (max-width: 640px) { main { padding:18px 12px 36px; } header h1 { font-size:23px; } }
</style>
</head>
<body>
<main>
<header>
  <div class="hero-title">
    <div class="mark" aria-hidden="true">CP</div>
    <div>
      <h1>CC-Purge <span id="ver" class="muted"></span></h1>
      <div class="muted">本地 Dashboard · 默认只读 · Relay 状态、插件配置与 Mod 运行快照</div>
    </div>
  </div>
  <div class="bar">
    <span id="conn" class="pill">连接中</span>
    <span id="modePill" class="pill">只读本地视图</span>
    <span id="updated" class="muted"></span>
    <label><input id="auto" type="checkbox" checked> 每 2 秒刷新</label>
    <button id="refresh" type="button">立即刷新</button>
  </div>
</header>
<section class="grid">
  <article class="card"><h2>插件状态</h2><div id="pluginBadges" class="badges"></div><dl id="pluginKv"></dl><div id="promptBudget" class="meter" hidden title="提示词注入预算"><div id="promptBudgetFill"></div></div><details><summary id="skillSummary">技能清单（只读）</summary><div id="skillList"></div></details></article>
  <article class="card"><h2>Relay 状态</h2><div id="relayBadges" class="badges"></div><dl id="relayKv"></dl></article>
  <article class="card"><h2>Native / Fallback</h2><dl id="nativeKv"></dl></article>
  <article class="card"><h2>Mod 实时快照</h2><dl id="modKv"></dl></article>
</section>
<section class="card">
  <h2>Relay 计数</h2>
  <div id="stats" class="stats"></div>
</section>
<section id="adminCard" class="card">
  <h2>管理员控制</h2>
  <div id="adminLocked">
    <div class="muted">当前为只读视图。输入管理员密钥后可编辑插件配置、工具规则、Relay route 开关及备份恢复。</div>
    <div class="admin-lock">
      <div class="form-field">
        <label for="adminToken">管理员密钥</label>
        <input id="adminToken" type="password" autocomplete="off" spellcheck="false" placeholder="输入密钥">
      </div>
      <button id="unlockBtn" type="button">解锁编辑</button>
    </div>
    <div class="muted" style="font-size:13px">密钥获取：<code>cc-purge relay dashboard --show-token</code>（默认 admin，可加 <code>--role operator|viewer</code>）；不会保存到 localStorage，也不会出现在 URL 中。</div>
    <div id="unlockMessage" class="notice"></div>
  </div>
  <div id="adminUnlocked" hidden>
    <div class="bar">
      <span id="adminRolePill" class="pill ok">管理员已解锁</span>
      <button id="lockBtn" class="secondary" type="button">锁定</button>
    </div>
    <div id="adminMessage" class="notice"></div>
    <details open>
      <summary>插件配置（可编辑）</summary>
      <div id="configForm" class="form-grid"></div>
      <div id="configDiff" class="diff-box">尚未修改</div>
      <div class="button-row">
        <button id="saveConfigBtn" type="button">保存配置</button>
        <span class="muted" style="font-size:13px">保存前自动创建备份；字段经过现有 schema 校验，失败不会写入。</span>
      </div>
    </details>
    <details>
      <summary>Relay 设置（路由 / 超时 / 监听）</summary>
      <div class="muted" style="font-size:13px">保存后写入 relay.json 并热重载；修改监听端口需重启 relay 生效。upstream 变更影响后续请求；earlyRetry 可能增加上游请求和计费。</div>
      <div id="relayForm"></div>
      <div class="button-row">
        <button id="saveRelayBtn" type="button">应用 Relay 设置</button>
      </div>
    </details>
    <details>
      <summary>请求变换（system / tools，管理员 JSON）</summary>
      <div class="muted" style="font-size:13px">仅 Anthropic 路由；配置 system prepend/append/replaceSections、tools remove/descriptionNotes 与 when.models/paths。保存后热重载；留空表示关闭该 route 变换。</div>
      <div id="transformForm"></div>
    </details>
    <details id="captureSection" hidden>
      <summary>真实请求捕获（仅 admin · 默认关闭 · 仅内存）</summary>
      <div class="muted" style="font-size:13px">开启后仅在当前 Relay 内存保存真实请求（认证类请求头脱敏）与正文预览；关闭、到期或 Relay 重启立即清空，不写入日志或磁盘。正文可能包含对话中的敏感信息，密钥/密码类正文不会自动脱敏，请只在调试时短暂开启。</div>
      <div class="form-grid" style="margin-top:10px">
        <div class="form-field"><label for="captureTtl">有效期（秒，60-3600）</label><input id="captureTtl" type="number" min="60" max="3600" step="60" value="600"></div>
        <div class="form-field"><label for="captureMaxEntries">最多保留条数（1-50）</label><input id="captureMaxEntries" type="number" min="1" max="50" step="1" value="20"></div>
        <div class="form-field"><label for="captureMaxBodyBytes">单条正文上限（字节，4096-1048576）</label><input id="captureMaxBodyBytes" type="number" min="4096" max="1048576" step="1024" value="524288"></div>
      </div>
      <div class="muted" style="font-size:12px;margin-top:6px">内存预算上限 64 MB，过大的“条数 × 正文上限”组合会被拒绝；超出单条上限的正文会截断并标注。</div>
      <div class="button-row">
        <button id="enableCaptureBtn" type="button">开启捕获</button>
        <button id="disableCaptureBtn" type="button" class="secondary">关闭并清空</button>
        <button id="clearCaptureBtn" type="button" class="secondary">清空条目</button>
        <button id="refreshCaptureBtn" type="button" class="secondary">刷新</button>
      </div>
      <div id="captureStatus" class="notice"></div>
      <div id="captureList" class="backup-list"></div>
      <div id="captureViewer" hidden style="margin-top:12px">
        <div class="bar">
          <strong id="captureViewerTitle">捕获详情</strong>
          <button id="downloadCaptureBtn" type="button" class="secondary">下载 JSON</button>
          <button id="closeCaptureViewerBtn" type="button" class="secondary">关闭详情</button>
        </div>
        <div id="captureBody"></div>
      </div>
    </details>
    <details>
      <summary>备份与恢复</summary>
      <div id="backupList"></div>
      <div class="button-row" style="align-items:flex-end">
        <div class="form-field" style="max-width:170px">
          <label for="backupKeep">保留最近 N 份</label>
          <input id="backupKeep" type="number" min="1" max="500" step="1" value="30">
        </div>
        <label style="display:flex;align-items:center;gap:6px;color:var(--muted);font-size:13px;padding-bottom:9px"><input id="backupAuto" type="checkbox" checked> 自动清理</label>
        <button id="saveBackupPolicyBtn" class="secondary" type="button">保存保留策略</button>
        <button id="pruneBackupsBtn" class="secondary" type="button">立即清理</button>
      </div>
      <div class="button-row">
        <button id="createBackupBtn" type="button">创建备份</button>
        <span class="muted" style="font-size:13px">恢复前会自动再创建一份安全备份。</span>
      </div>
    </details>
    <details>
      <summary>管理员操作审计</summary>
      <div class="bar"><input id="auditFilter" type="text" placeholder="筛选动作 / 角色 / 字段 / 备份 ID" style="max-width:380px"></div>
      <div id="auditList"></div>
      <div class="muted" style="font-size:13px;margin-top:8px">仅记录时间、动作、字段名和结果，不记录配置值、密钥或请求内容。</div>
    </details>
    <details>
      <summary>Relay 维护</summary>
      <div class="button-row">
        <button id="runDoctorBtn" type="button" class="secondary">运行 Relay 自检</button>
        <button id="restartRelayBtn" type="button">安全重启 Relay</button>
      </div>
      <div id="doctorResult" class="backup-list"></div>
    </details>
    <details>
      <summary>用户技能管理（<span id="userSkillCount">0</span>）</summary>
      <div class="muted" style="font-size:13px">管理 <code>CLAUDE_CONFIG_DIR/skills</code> 顶层技能；符号链接技能只读。编辑/删除会先备份到 CC-Purge 状态目录。</div>
      <div id="userSkillList"></div>
      <div class="button-row">
        <button id="newSkillBtn" type="button">新建技能</button>
      </div>
      <div id="skillEditor" hidden>
        <div class="form-grid">
          <div class="form-field">
            <label for="skillNameInput">技能目录名（字母/数字/._-，1-64）</label>
            <input id="skillNameInput" type="text" autocomplete="off" spellcheck="false" placeholder="my-skill">
          </div>
        </div>
        <div class="form-field wide" style="margin-top:12px">
          <label for="skillRawInput">SKILL.md（必须包含 YAML frontmatter，name 与目录名一致）</label>
          <textarea id="skillRawInput" rows="14" spellcheck="false"></textarea>
        </div>
        <div class="button-row">
          <button id="saveSkillBtn" type="button">保存技能</button>
          <button id="cancelSkillBtn" class="secondary" type="button">取消</button>
          <span id="skillEditorMode" class="muted" style="font-size:13px"></span>
        </div>
      </div>
    </details>
  </div>
</section>
<section class="card">
  <h2>配置只读预览（脱敏）</h2>
  <div class="muted" style="font-size:13px">只显示结构、开关、规则名和长度；不显示 system 追加正文、toolNotes 文本、token 或会话标识。</div>
  <details open><summary>插件配置（脱敏）</summary><pre id="pluginConfig"></pre></details>
  <details open><summary>Relay / route 配置（脱敏）</summary><pre id="relayConfig"></pre></details>
</section>
<details class="card"><summary>原始 JSON ✅ 已脱敏</summary><pre id="raw"></pre></details>
<footer>
  仅绑定 127.0.0.1；只读页面无需密钥，写入操作仅在管理员密钥解锁后可用。数据来自当前 relay 进程、插件配置文件和 Mod 写入的计数型快照文件。<br>
  只读快照不会包含 token、system 追加正文、reasoning、模型回复、工具参数或原始请求/响应内容；管理员会话才可读取可编辑配置与备份元数据。管理员可显式开启仅内存的真实请求捕获，正文仅通过管理员详情接口按条读取。
</footer>
</main>
<script>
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
    if (s < 60) return s + " 秒前";
    var m = Math.floor(s / 60);
    if (m < 60) return m + " 分钟前";
    return Math.floor(m / 60) + " 小时前";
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
    ["enabled", "插件启用", "bool"],
    ["injection.main", "注入主层", "bool"],
    ["injection.boost", "注入 Boost 层", "bool"],
    ["injection.protocol", "注入协议层", "bool"],
    ["injection.afterTools", "工具后短强化", "bool"],
    ["injection.reloadOnChange", "提示词热重载", "bool"],
    ["injection.maxChunkChars", "分片最大字符", "number"],
    ["refusalRetry.enabled", "拒答重试", "bool"],
    ["refusalRetry.maxAttempts", "重试最大次数", "number"],
    ["refusalRetry.seed", "种子提示策略", "bool"],
    ["refusalRetry.decompose", "拆解策略", "bool"],
    ["mod.enabled", "Mod 启用", "bool"],
    ["mod.nativePrompt", "native system prompt", "bool"],
    ["mod.nativeFallback", "native 自动回退", "bool"],
    ["mod.toolAudit", "观察工具调用", "bool"],
    ["mod.commands", "注册 Mod 命令", "bool"],
    ["mod.uiStatus", "显示状态行", "bool"],
    ["mod.turnShadow", "turn.step shadow", "bool"],
    ["mod.denyTools", "denyTools（逗号分隔）", "list"],
    ["mod.hideTools", "hideTools（逗号分隔）", "list"],
    ["filters.models", "模型过滤（逗号分隔）", "list"],
    ["filters.agents", "代理过滤（逗号分隔）", "list"],
    ["filters.excludeSessions", "排除会话（逗号分隔）", "list"],
    ["mod.toolNotes", "toolNotes（JSON：pattern → 追加文本）", "json"],
    ["diagnostics.verbose", "诊断 verbose", "bool"]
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
        if (!isFinite(number)) throw new Error(key + " 需要数字");
        updates[key] = number;
      } else if (type === "list") updates[key] = splitList(input.value);
      else if (type === "json") {
        var parsed;
        try { parsed = JSON.parse(input.value); } catch (error) { throw new Error(key + " 不是合法 JSON"); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(key + " 必须是 JSON 对象");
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
        box.textContent = "尚未修改";
        box.className = "diff-box";
      } else {
        box.textContent = result.diffs.join("\\n");
        box.className = "diff-box changed";
      }
    } catch (error) {
      box.textContent = "预览错误：" + error.message;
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
    addField(globals, "请求超时 timeoutMs（1000..1800000）", inputOf("number", rc.timeoutMs, { "data-relay-global": "timeoutMs" }));
    addField(globals, "监听端口 listen.port（host 固定 127.0.0.1；改端口需重启 relay）", inputOf("number", rc.listen ? rc.listen.port : "", { "data-relay-global": "listen.port" }));
    form.appendChild(globals);
    if (!routes.length) {
      var empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = "没有可编辑的 route";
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
      addField(grid, "upstream（http/https，不含凭据/query）", inputOf("text", route.upstream, attrs("upstream")), { wide: true });
      addField(grid, "format", inputOf("select", route.format, attrs("format")));
      addField(grid, "rewrite.appendSystemText（仅 anthropic；留空 = 关闭）", inputOf("textarea", adminRouteRewrites[route.name] || "", attrs("rewrite")), { wide: true });
      addField(grid, "Shadow 观察", inputOf("checkbox", Boolean(route.shadow && route.shadow.enabled), attrs("shadow.enabled")), { check: true });
      addField(grid, "shadow.reasoningPrefixChars（128..8000）", inputOf("number", route.shadow ? route.shadow.reasoningPrefixChars : 900, attrs("shadow.reasoningPrefixChars")));
      addField(grid, "earlyRetry 早停重试", inputOf("checkbox", Boolean(route.earlyRetry), attrs("earlyRetry.enabled")), { check: true });
      addField(grid, "earlyRetry.maxRetries（1..3）", inputOf("number", route.earlyRetry ? route.earlyRetry.maxRetries : 1, attrs("earlyRetry.maxRetries")));
      addField(grid, "earlyRetry.reasoningPrefixChars（128..8000）", inputOf("number", route.earlyRetry ? route.earlyRetry.reasoningPrefixChars : (route.shadow ? route.shadow.reasoningPrefixChars : 900), attrs("earlyRetry.reasoningPrefixChars")));
      addField(grid, "earlyRetry.maxBufferBytes（65536..16777216）", inputOf("number", route.earlyRetry ? route.earlyRetry.maxBufferBytes : 4194304, attrs("earlyRetry.maxBufferBytes")));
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
      form.textContent = "没有可编辑的 route";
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
      saveButton.textContent = "保存变换：" + route.name;
      saveButton.hidden = !can("writeRelay");
      saveButton.addEventListener("click", async function () {
        var raw = String(textarea.value || "").trim();
        var parsed = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch (error) { setNotice("adminMessage", "变换 JSON 解析失败：" + error.message, "bad"); return; }
        }
        var payload = {};
        payload[route.name] = { transforms: parsed };
        try {
          await apiPost("/__cc_purge/api/relay", { routes: payload });
          setNotice("adminMessage", "请求变换已保存：" + route.name, "ok");
          adminLoaded = false;
          await load();
        } catch (error) { setNotice("adminMessage", "保存请求变换失败：" + error.message, "bad"); }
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
    var statusText = record.status === null || record.status === undefined ? "进行中" : "HTTP " + record.status;
    E("captureViewerTitle").textContent = localTime(record.startedAt) + " · " + record.method + " " + record.route + " · " + statusText + (record.model ? " · " + record.model : "");
    var inbound = record.inbound || {};
    var upstream = record.upstream || null;
    var bits = ["路径 " + record.path, "耗时 " + record.durationMs + " ms", "原始 " + (inbound.bytes || 0) + " B"];
    if (upstream) bits.push("上游 " + upstream.bytes + " B" + (upstream.changed ? "（Relay 已改写）" : ""));
    if (record.aborted) bits.push("已中断");
    if (inbound.truncated || (upstream && upstream.truncated)) bits.push("正文已截断");
    var summary = document.createElement("div");
    summary.className = "muted";
    summary.style.fontSize = "12px";
    summary.textContent = bits.join(" · ");
    body.appendChild(summary);
    appendCaptureBlock(body, "请求头（认证类字段已脱敏）", JSON.stringify(record.headers || {}, null, 2));
    if (inbound.omittedReason) {
      appendCaptureBlock(body, "原始请求正文未捕获", inbound.omittedReason);
    } else if (inbound.body === null || inbound.body === undefined) {
      appendCaptureBlock(body, "原始请求正文", "（无请求体）");
    } else {
      appendCaptureBlock(body, "原始请求正文（Claude Code 发出" + (inbound.truncated ? " · 已截断" : "") + "）", prettyMaybe(inbound.body));
    }
    if (upstream && upstream.changed) {
      appendCaptureBlock(body, "发往上游的请求正文（Relay 改写后" + (upstream.truncated ? " · 已截断" : "") + "）", prettyMaybe(upstream.body || ""));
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
      setNotice("adminMessage", "读取捕获失败：" + error.message, "bad");
    }
  }
  function renderCapture(state) {
    captureState = state || { enabled: false, entries: [], count: 0, maxEntries: 0, maxBodyBytes: 0 };
    var status = captureState.enabled
      ? "捕获中 · 剩余 " + Math.ceil((captureState.remainingMs || 0) / 1000) + " 秒 · 已保存 " + (captureState.count || 0) + " / " + captureState.maxEntries + " 条 · 单条上限 " + captureState.maxBodyBytes + " 字节"
      : "未开启（默认关闭；关闭、到期或 Relay 重启立即清空）";
    E("captureStatus").textContent = status;
    var list = E("captureList");
    list.textContent = "";
    var entries = Array.isArray(captureState.entries) ? captureState.entries : [];
    if (!entries.length) {
      list.textContent = captureState.enabled ? "暂无捕获条目；发送一次真实请求后会出现在这里。" : "捕获未开启";
    }
    entries.forEach(function (entry) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var title = document.createElement("strong");
      var statusText = entry.status === null || entry.status === undefined ? (entry.aborted ? "已中断" : "进行中") : "HTTP " + entry.status;
      title.textContent = localTime(entry.startedAt) + " · " + entry.method + " " + entry.route + " · " + statusText;
      var detail = document.createElement("span");
      var bits = [entry.path];
      if (entry.model) bits.push("模型 " + entry.model);
      if (entry.durationMs !== null && entry.durationMs !== undefined) bits.push(entry.durationMs + " ms");
      bits.push("原始 " + (entry.inboundBytes || 0) + " B");
      if (entry.upstreamBytes !== null && entry.upstreamBytes !== undefined) bits.push("上游 " + entry.upstreamBytes + " B" + (entry.upstreamChanged ? "（已改写）" : ""));
      if (entry.inboundTruncated || entry.upstreamTruncated) bits.push("正文已截断");
      if (entry.bodyOmittedReason) bits.push("未存正文：" + entry.bodyOmittedReason);
      if (entry.aborted) bits.push("中断");
      detail.textContent = bits.join(" · ");
      meta.appendChild(title);
      meta.appendChild(detail);
      var actions = document.createElement("div");
      actions.className = "button-row";
      actions.style.marginTop = "0";
      var view = document.createElement("button");
      view.type = "button";
      view.className = "secondary";
      view.textContent = "查看";
      view.addEventListener("click", function () { openCapture(entry.id); });
      var remove = document.createElement("button");
      remove.type = "button";
      remove.className = "secondary";
      remove.textContent = "删除";
      remove.addEventListener("click", async function () {
        if (!window.confirm("删除这条捕获？")) return;
        try {
          await apiPost("/__cc_purge/api/capture", { action: "delete", id: entry.id });
          if (captureViewId === entry.id) closeCaptureViewer();
          await load();
        } catch (error) { setNotice("adminMessage", "删除捕获失败：" + error.message, "bad"); }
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
      list.textContent = "暂无备份";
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
      detail.textContent = localTime(backup.createdAt) + " · " + String(backup.reason || "") + " · " + (backup.files === null || backup.files === undefined ? "manifest 损坏" : backup.files + " 个文件");
      meta.appendChild(id);
      meta.appendChild(detail);
      row.appendChild(meta);
      var actions = document.createElement("div");
      actions.className = "button-row";
      if (can("writeBackup") && !backup.damaged && backup.files !== null && backup.files !== undefined) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = "恢复";
        button.addEventListener("click", async function () {
          if (!window.confirm("恢复备份 " + backup.id + "？恢复前会自动再创建安全备份。")) return;
          try {
            var result = await apiPost("/__cc_purge/api/restore", { id: backup.id });
            setNotice("adminMessage", "已恢复 " + result.restored + "；安全备份 " + result.safety, "ok");
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", "恢复失败：" + error.message, "bad"); }
        });
        actions.appendChild(button);
        var downloadButton = document.createElement("button");
        downloadButton.type = "button";
        downloadButton.className = "secondary";
        downloadButton.textContent = "下载";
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
            setNotice("adminMessage", "备份包已开始下载：" + backup.id, "ok");
          } catch (error) { setNotice("adminMessage", "下载失败：" + error.message, "bad"); }
        });
        actions.appendChild(downloadButton);
      }
      if (can("writeBackup")) {
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary";
        deleteButton.textContent = "删除";
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm("删除备份 " + backup.id + "？此操作不可撤销。")) return;
          try {
            await apiPost("/__cc_purge/api/backup/delete", { id: backup.id });
            setNotice("adminMessage", "备份已删除：" + backup.id, "ok");
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", "删除失败：" + error.message, "bad"); }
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
      list.textContent = adminAuditEntries.length ? "没有匹配的审计记录" : "暂无管理员操作记录";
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
      if (entry.fields && entry.fields.length) parts.push("字段: " + entry.fields.join(", "));
      if (entry.routes && entry.routes.length) parts.push("routes: " + entry.routes.join(", "));
      if (entry.backup) parts.push("备份: " + entry.backup);
      if (entry.safety) parts.push("安全备份: " + entry.safety);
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
    E("skillSummary").textContent = "技能清单（只读）· " + items.length;
    list.textContent = "";
    if (!items.length) {
      list.textContent = "没有可用技能";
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
      list.textContent = "没有用户技能";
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
      description.textContent = String(skill.description || "") + (skill.editable ? "" : " · 只读（符号链接/特殊文件）") + " · " + String(skill.folder || "");
      meta.appendChild(name);
      meta.appendChild(description);
      row.appendChild(meta);
      if (can("writeSkills") && skill.editable) {
        var actions = document.createElement("div");
        actions.className = "button-row";
        var editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "secondary";
        editButton.textContent = "编辑";
        editButton.addEventListener("click", async function () {
          try {
            var data = await apiPost("/__cc_purge/api/skills/read", { name: skill.folder });
            skillEditingCreate = false;
            E("skillNameInput").value = skill.folder;
            E("skillNameInput").disabled = true;
            E("skillRawInput").value = data.skill.raw;
            E("skillEditorMode").textContent = "编辑技能：" + skill.folder;
            E("skillEditor").hidden = false;
            E("skillEditor").scrollIntoView({ block: "nearest" });
          } catch (error) { setNotice("adminMessage", "读取技能失败：" + error.message, "bad"); }
        });
        actions.appendChild(editButton);
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary";
        deleteButton.textContent = "删除";
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm("删除用户技能 " + skill.folder + "？删除前会备份到 CC-Purge 状态目录。")) return;
          try {
            await apiPost("/__cc_purge/api/skills/delete", { name: skill.folder });
            setNotice("adminMessage", "技能已删除并备份：" + skill.folder, "ok");
            closeSkillEditor();
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", "删除技能失败：" + error.message, "bad"); }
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
      list.textContent = "自检没有返回结果";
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
          setNotice("unlockMessage", "Relay 已安全重启（新 PID " + data.relay.pid + "），管理员会话已失效，请重新解锁。", "ok");
          return;
        }
      } catch (error) { /* relay is between processes */ }
    }
    setNotice("adminMessage", "重启等待超时，请检查终端或执行 cc-purge relay status。", "bad");
  }
  function renderAdmin(admin, auth) {
    var unlocked = Boolean(auth && auth.authenticated);
    adminPermissions = unlocked && Array.isArray(auth.permissions) ? auth.permissions : [];
    E("adminLocked").hidden = unlocked;
    E("adminUnlocked").hidden = !unlocked;
    E("modePill").textContent = unlocked ? "管理员会话" : "只读本地视图";
    E("modePill").className = "pill" + (unlocked ? " warn" : "");
    if (!unlocked) {
      adminLoaded = false;
      adminPermissions = [];
      E("captureSection").hidden = true;
      if (captureViewId) closeCaptureViewer();
      return;
    }
    E("adminRolePill").textContent = "角色：" + String(auth.role || "admin") + " · 权限：" + (adminPermissions.join(", ") || "readAdmin");
    var captureAllowed = can("readCapture") && Boolean(admin && admin.capture);
    E("captureSection").hidden = !captureAllowed;
    if (captureAllowed) renderCapture(admin.capture);
    else if (captureViewId) closeCaptureViewer();
    if (admin && !admin.error) renderAudit(admin.audit || []);
    if (adminLoaded) return;
    if (!admin || admin.error) {
      setNotice("adminMessage", "配置不可用：" + (admin && admin.error ? admin.error : "无管理员数据"), "bad");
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
    E("updated").textContent = "页面更新：" + new Date(d.generatedAt).toLocaleTimeString() + " · Relay 已运行 " + fmtAge(r.uptimeMs).replace("前", "");
    renderBadges("pluginBadges", [
      ["插件 " + val(pc.enabled), pc.enabled === true ? "ok" : "warn"],
      ["Mod " + val(pm.enabled), pm.enabled === true ? "ok" : "warn"],
      [mode, pm.nativePrompt ? "ok" : ""],
      ["配置 " + (pc.ok === false ? "异常" : "可读"), pc.ok === false ? "bad" : "ok"],
      ["提示词预算 " + (pbReady ? pb.percent + "%" : "—"), pbReady ? pbKind : ""]
    ]);
    renderKv("pluginKv", [
      ["配置存在", pc.exists === false ? "否（使用默认值）" : "是"],
      ["注入层", ["main", "boost", "protocol"].filter(function (k) { return pc.injection && pc.injection[k] === true; }).join(", ") || "无"],
      ["maxChunkChars", pc.injection && pc.injection.maxChunkChars],
      ["提示词预算", pbReady ? pb.totalChars + " / " + pb.limitChars + " 字符（" + pb.percent + "%）· " + (pb.state === "over" ? "超限，已截断" : pb.state === "near" ? "接近上限" : "充足") : "不可用"],
      ["提示词分片", pbReady ? pb.fragments + " / " + pb.maxSegments + " 片（每片上限 " + pb.maxChunkChars + " 字符）" : "—"],
      ["提示词各层", pbReady ? (pb.layers || []).map(function (l) { return l.layer + " " + l.chars + (l.source === "custom" ? "（自定义）" : ""); }).join(" · ") || "无" : "—"],
      ["拒答重试", pc.refusalRetry && pc.refusalRetry.enabled ? "ON · maxAttempts=" + pc.refusalRetry.maxAttempts : "OFF"],
      ["模型过滤数", pc.filters && pc.filters.models ? pc.filters.models.length : 0],
      ["工具规则", "deny=" + (pm.denyTools || []).length + " · hide=" + (pm.hideTools || []).length + " · notes=" + (pm.toolNotes || []).length],
      ["已声明技能", p.skills && p.skills.count !== undefined ? p.skills.count : "—"],
      ["自定义提示词层", (p.customPromptLayers || []).join(", ") || "无"]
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
      [rc.routes ? rc.routes.length + " 条 route" : "无 route", rc.routes && rc.routes.length ? "" : "warn"]
    ]);
    renderKv("relayKv", [
      ["PID", r.pid],
      ["监听", rc.listen ? rc.listen.host + ":" + rc.listen.port : "—"],
      ["超时", rc.timeoutMs ? Math.round(rc.timeoutMs / 1000) + " 秒" : "—"],
      ["Routes", (rc.routes || []).map(function (route) { return route.name; }).join(", ")],
      ["Early retry", (rc.routes || []).map(function (route) { return route.name + "=" + (route.earlyRetry ? "ON" : "OFF"); }).join(", ")]
    ]);
    var readiness = p.readiness || {};
    var readyText = readiness.present ? (readiness.fresh ? "fresh" : "stale") : "无文件";
    renderKv("nativeKv", [
      ["nativePrompt", pm.nativePrompt],
      ["nativeFallback", pm.nativeFallback],
      ["readiness", readyText],
      ["hook observed", data ? data.nativeCompose.observed : null],
      ["实际注入", data ? data.nativeCompose.injected : null],
      ["快照版本", data ? data.pluginVersion : "—"],
      ["快照时间", data ? fmtAge(st.ageMs) : "尚无 Mod 快照"]
    ]);
    if (data) {
      var c = data.counts || {};
      var sh = c.turnShadow || {};
      var rules = data.rules || {};
      renderKv("modKv", [
        ["插件版本", data.pluginVersion],
        ["配置状态", data.configOk ? "ok" : "malformed"],
        ["工具调用", c.toolCalls],
        ["turn.steps", sh.steps],
        ["thinking chars", sh.thinkingChars],
        ["text chars", sh.textChars],
        ["input chars", sh.inputChars],
        ["reasoning 命中", sh.reasoningRefusalHits],
        ["工具规则计数", "deny=" + rules.deny + " · hide=" + rules.hide + " · notes=" + rules.toolNotes],
        ["更新时间", fmtAge(st.ageMs)]
      ]);
    } else {
      renderKv("modKv", [
        ["状态", "暂无快照"],
        ["说明", "升级后开始一个新的 Claude 会话，Mod 会写入只含计数/布尔的快照"]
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
      conn.textContent = "已连接";
      conn.className = "pill ok";
    } catch (error) {
      var c = E("conn");
      c.textContent = "连接失败";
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
    if (!token) { setNotice("unlockMessage", "请输入管理员密钥", "bad"); return; }
    setNotice("unlockMessage", "正在解锁…", "");
    try {
      await apiPost("/__cc_purge/api/auth", { token: token });
      E("adminToken").value = "";
      adminLoaded = false;
      setNotice("unlockMessage", "", "");
      await load();
    } catch (error) { setNotice("unlockMessage", "解锁失败：" + error.message, "bad"); }
  });
  E("lockBtn").addEventListener("click", async function () {
    try { await apiPost("/__cc_purge/api/logout", {}); } catch (error) { /* cookie may already be expired */ }
    adminLoaded = false;
    setNotice("adminMessage", "", "");
    await load();
    setNotice("unlockMessage", "已锁定，恢复到只读视图。", "ok");
  });
  E("saveConfigBtn").addEventListener("click", async function () {
    if (saving) return;
    saving = true;
    try {
      var change = collectChangedConfig();
      if (!Object.keys(change.changed).length) {
        setNotice("adminMessage", "没有改动可保存。", "");
        return;
      }
      var result = await apiPost("/__cc_purge/api/config", { updates: change.changed, expectedMtimeMs: adminMtime });
      setNotice("adminMessage", "配置已保存" + (result.backup ? "，写入前备份 " + result.backup : ""), "ok");
      adminMtime = result.mtimeMs;
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "保存失败：" + error.message, "bad"); }
    finally { saving = false; }
  });
  E("saveRelayBtn").addEventListener("click", async function () {
    var payload = collectRelayForm();
    var current = (lastData && lastData.relay && lastData.relay.config && lastData.relay.config.routes) || [];
    var enabling = current.some(function (route) {
      var next = payload.routes[route.name];
      return !route.earlyRetry && next && next.earlyRetry && next.earlyRetry.enabled === true;
    });
    if (enabling && !window.confirm("启用 earlyRetry 可能增加上游请求、首字节延迟和计费，继续？")) return;
    try {
      var result = await apiPost("/__cc_purge/api/relay", payload);
      if (result && result.restartRequired) setNotice("adminMessage", "Relay 设置已保存；监听端口变更需执行 cc-purge relay restart 后生效。", "warn");
      else setNotice("adminMessage", "Relay 设置已应用，文件热重载生效。", "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "Relay 设置失败：" + error.message, "bad"); }
  });
  E("createBackupBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup", {});
      setNotice("adminMessage", "备份已创建：" + result.backup.id, "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "创建备份失败：" + error.message, "bad"); }
  });
  E("saveBackupPolicyBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup/policy", { keep: Number(E("backupKeep").value), autoPrune: E("backupAuto").checked });
      setNotice("adminMessage", "保留策略已保存：最近 " + result.policy.keep + " 份 · 自动清理=" + (result.policy.autoPrune ? "ON" : "OFF"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "保存保留策略失败：" + error.message, "bad"); }
  });
  E("pruneBackupsBtn").addEventListener("click", async function () {
    if (!window.confirm("按当前保留策略清理旧备份？")) return;
    try {
      var result = await apiPost("/__cc_purge/api/backup/prune", {});
      setNotice("adminMessage", "清理完成，已删除 " + (result.removed ? result.removed.length : 0) + " 份旧备份。", "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "清理失败：" + error.message, "bad"); }
  });
  E("newSkillBtn").addEventListener("click", function () {
    skillEditingCreate = true;
    E("skillNameInput").disabled = false;
    E("skillNameInput").value = "new-skill";
    E("skillRawInput").value = skillTemplate("new-skill");
    E("skillEditorMode").textContent = "新建用户技能";
    E("skillEditor").hidden = false;
    E("skillEditor").scrollIntoView({ block: "nearest" });
  });
  E("cancelSkillBtn").addEventListener("click", closeSkillEditor);
  E("saveSkillBtn").addEventListener("click", async function () {
    var name = String(E("skillNameInput").value || "").trim();
    var raw = String(E("skillRawInput").value || "");
    try {
      var result = await apiPost("/__cc_purge/api/skills/save", { name: name, raw: raw, create: skillEditingCreate });
      setNotice("adminMessage", (result.created ? "技能已创建：" : "技能已更新：") + name, "ok");
      closeSkillEditor();
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", "保存技能失败：" + error.message, "bad"); }
  });
  E("runDoctorBtn").addEventListener("click", async function () {
    setNotice("adminMessage", "正在运行 Relay 自检…", "");
    try {
      var result = await apiPost("/__cc_purge/api/relay/doctor", {});
      renderDoctor(result.report);
      setNotice("adminMessage", result.report && result.report.ok ? "Relay 自检通过。" : "Relay 自检发现问题，请查看结果。", result.report && result.report.ok ? "ok" : "bad");
    } catch (error) { setNotice("adminMessage", "Relay 自检失败：" + error.message, "bad"); }
  });
  E("restartRelayBtn").addEventListener("click", async function () {
    if (!window.confirm("安全重启 Relay？重启期间连接会短暂中断，当前管理员会话会失效。")) return;
    var oldPid = lastData && lastData.relay ? lastData.relay.pid : null;
    setNotice("adminMessage", "已请求重启，等待新进程启动…", "");
    try {
      await apiPost("/__cc_purge/api/relay/restart", {});
      await waitForRelayRestart(oldPid);
    } catch (error) { setNotice("adminMessage", "Relay 重启失败：" + error.message, "bad"); }
  });
  E("enableCaptureBtn").addEventListener("click", async function () {
    var ttlSeconds = Number(E("captureTtl").value);
    var maxEntries = Number(E("captureMaxEntries").value);
    var maxBodyBytes = Number(E("captureMaxBodyBytes").value);
    if (!window.confirm("开启真实请求捕获？仅在当前 Relay 内存保存，认证类请求头会脱敏，但正文可能包含敏感对话；关闭、到期或重启即清空。")) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "enable", ttlSeconds: ttlSeconds, maxEntries: maxEntries, maxBodyBytes: maxBodyBytes });
      setNotice("adminMessage", "真实请求捕获已开启，仅保存在当前 Relay 内存。", "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", "开启捕获失败：" + error.message, "bad"); }
  });
  E("disableCaptureBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "disable" });
      closeCaptureViewer();
      setNotice("adminMessage", "真实请求捕获已关闭并清空。", "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", "关闭捕获失败：" + error.message, "bad"); }
  });
  E("clearCaptureBtn").addEventListener("click", async function () {
    if (!window.confirm("清空所有已捕获的真实请求？")) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "clear" });
      closeCaptureViewer();
      setNotice("adminMessage", "已清空捕获条目。", "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", "清空捕获失败：" + error.message, "bad"); }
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

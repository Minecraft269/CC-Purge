// Read-only local dashboard served by the loopback relay. It never exposes
// credentials, prompts, system additions, reasoning, replies or tool inputs.
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { VERSION } from "./constants.mjs";

export const DASHBOARD_PATH = "/__cc_purge/dashboard";
export const DASHBOARD_DATA_PATH = "/__cc_purge/dashboard.json";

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

function pluginSnapshot(stateRoot) {
  if (!stateRoot) return { available: false, reason: "state root unavailable" };
  let loaded;
  try { loaded = loadConfig(stateRoot); }
  catch { loaded = { ok: false, exists: false, config: null }; }
  const customPromptLayers = loaded.ok ? ["main", "boost", "protocol"].filter((layer) => fs.existsSync(path.join(stateRoot, "prompts", `${layer}.md`))) : [];
  return {
    available: true,
    config: sanitizePluginConfig(loaded),
    customPromptLayers,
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
    lastShadow: sanitizeShadow(stats.lastShadow)
  };
}

export function buildDashboardSnapshot({ config, stats, stateRoot = null, serverStartedAt = null, now = Date.now() }) {
  return {
    schemaVersion: 1,
    generatedAt: now,
    version: VERSION,
    readOnly: true,
    relay: {
      version: VERSION,
      pid: process.pid,
      uptimeMs: serverStartedAt ? Math.max(0, now - serverStartedAt) : null,
      config: sanitizeRelayConfig(config),
      stats: sanitizeStats(stats)
    },
    plugin: pluginSnapshot(stateRoot)
  };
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
details { margin-top:12px; }
summary { cursor:pointer; font-weight:600; }
pre { background:color-mix(in srgb, var(--bg) 70%, var(--card)); border:1px solid var(--line); border-radius:8px; padding:12px; overflow:auto; max-height:440px; font-size:12px; line-height:1.45; }
footer { margin-top:18px; font-size:13px; color:var(--muted); }
.loading { opacity:0.5; }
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
      <div class="muted">本地只读 Dashboard · Relay 状态、插件配置与 Mod 运行快照</div>
    </div>
  </div>
  <div class="bar">
    <span id="conn" class="pill">连接中</span>
    <span class="pill">只读本地视图</span>
    <span id="updated" class="muted"></span>
    <label><input id="auto" type="checkbox" checked> 每 2 秒刷新</label>
    <button id="refresh" type="button">立即刷新</button>
  </div>
</header>
<section class="grid">
  <article class="card"><h2>插件状态</h2><div id="pluginBadges" class="badges"></div><dl id="pluginKv"></dl></article>
  <article class="card"><h2>Relay 状态</h2><div id="relayBadges" class="badges"></div><dl id="relayKv"></dl></article>
  <article class="card"><h2>Native / Fallback</h2><dl id="nativeKv"></dl></article>
  <article class="card"><h2>Mod 实时快照</h2><dl id="modKv"></dl></article>
</section>
<section class="card">
  <h2>Relay 计数</h2>
  <div id="stats" class="stats"></div>
</section>
<section class="card">
  <h2>脱敏配置</h2>
  <div class="muted" style="font-size:13px">只显示结构、开关、规则名和长度；不显示 system 追加正文、toolNotes 文本、token 或会话标识。</div>
  <details open><summary>插件配置（脱敏）</summary><pre id="pluginConfig"></pre></details>
  <details open><summary>Relay / route 配置（脱敏）</summary><pre id="relayConfig"></pre></details>
</section>
<details class="card"><summary>原始 JSON ✅ 已脱敏</summary><pre id="raw"></pre></details>
<footer>
  仅绑定 127.0.0.1；页面不提供写入、命令执行或配置修改。数据来自当前 relay 进程、插件配置文件和 Mod 写入的计数型快照文件。<br>
  本页面不会发送 token、system 追加正文、reasoning、模型回复、工具参数或原始请求/响应内容。
</footer>
</main>
<script>
(function () {
  "use strict";
  var auto = document.getElementById("auto");
  var timer = null;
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
  function render(d) {
    var p = d.plugin || {};
    var pc = p.config || {};
    var pm = pc.mod || {};
    var r = d.relay || {};
    var rc = r.config || {};
    var st = p.modStatus || {};
    var data = st.available ? (st.data || {}) : null;
    var mode = pm.nativePrompt ? (pm.nativeFallback ? "native auto" : "native system prompt") : "settings hooks";
    E("ver").textContent = "v" + (d.version || "");
    E("updated").textContent = "页面更新：" + new Date(d.generatedAt).toLocaleTimeString() + " · Relay 已运行 " + fmtAge(r.uptimeMs).replace("前", "");
    renderBadges("pluginBadges", [
      ["插件 " + val(pc.enabled), pc.enabled === true ? "ok" : "warn"],
      ["Mod " + val(pm.enabled), pm.enabled === true ? "ok" : "warn"],
      [mode, pm.nativePrompt ? "ok" : ""],
      ["配置 " + (pc.ok === false ? "异常" : "可读"), pc.ok === false ? "bad" : "ok"]
    ]);
    renderKv("pluginKv", [
      ["配置存在", pc.exists === false ? "否（使用默认值）" : "是"],
      ["注入层", ["main", "boost", "protocol"].filter(function (k) { return pc.injection && pc.injection[k] === true; }).join(", ") || "无"],
      ["maxChunkChars", pc.injection && pc.injection.maxChunkChars],
      ["拒答重试", pc.refusalRetry && pc.refusalRetry.enabled ? "ON · maxAttempts=" + pc.refusalRetry.maxAttempts : "OFF"],
      ["模型过滤数", pc.filters && pc.filters.models ? pc.filters.models.length : 0],
      ["工具规则", "deny=" + (pm.denyTools || []).length + " · hide=" + (pm.hideTools || []).length + " · notes=" + (pm.toolNotes || []).length],
      ["自定义提示词层", (p.customPromptLayers || []).join(", ") || "无"]
    ]);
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
      ["buffer overflows", s.earlyRetryBufferOverflows]
    ].forEach(function (row) { addStat(row[0], row[1]); });
    E("pluginConfig").textContent = JSON.stringify(pc, null, 2);
    E("relayConfig").textContent = JSON.stringify(rc, null, 2);
    E("raw").textContent = JSON.stringify(d, null, 2);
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
  schedule();
  load();
})();
</script>
</body>
</html>`;

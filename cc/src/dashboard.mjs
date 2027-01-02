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
import { fileURLToPath } from "node:url";

const ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "dashboard-assets");
const DASHBOARD_CSS = fs.readFileSync(path.join(ASSET_DIR, "dashboard.css"), "utf8");
const DASHBOARD_JS = fs.readFileSync(path.join(ASSET_DIR, "dashboard.js"), "utf8");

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
  const locales = listLocales().map((entry) => ({ code: entry.code, name: entry.name }));
  const body = Buffer.from(dashboardHtml({ t, client, locale: info.locale, locales }), "utf8");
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

function dashboardHtml({ t, client, locale, locales }) {
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CC-Purge Dashboard</title>
<style>${DASHBOARD_CSS}</style>
</head>
<body>
<main>
<header>
  <div class="hero-title">
    <div class="mark" aria-hidden="true">CP</div>
    <div>
      <h1>CC-Purge <span id="ver" class="muted"></span></h1>
      <div class="muted">${t("dash.header.subtitle")}</div>
    </div>
  </div>
  <div class="bar">
    <span id="conn" class="pill">${t("dash.connecting")}</span>
    <span id="modePill" class="pill">${t("dash.readOnlyLocalView2")}</span>
    <span id="updated" class="muted"></span>
    <label><input id="auto" type="checkbox" checked> ${t("dash.refreshEvery2S")}</label>
    <button id="refresh" type="button">${t("dash.refreshNow")}</button>
    <label class="lang-switch">${t("dash.language")}
      <select id="langSelect">
        <option value="">${t("dash.langDefault")}</option>
        ${locales.map((entry) => '<option value="' + entry.code + '">' + entry.name + " (" + entry.code + ")</option>").join("")}
      </select>
    </label>
  </div>
</header>
<nav class="tabs" id="tabs" role="tablist">
  <button type="button" class="tab" data-tab="overview" role="tab">${t("dash.tab.overview")}</button>
  <button type="button" class="tab" data-tab="config" role="tab">${t("dash.tab.config")}</button>
  <button type="button" class="tab" data-tab="relay" role="tab">${t("dash.tab.relay")}</button>
  <button type="button" class="tab" data-tab="backups" role="tab">${t("dash.tab.backups")}</button>
  <button type="button" class="tab" data-tab="skills" role="tab">${t("dash.tab.skills")}</button>
  <button type="button" class="tab" data-tab="audit" role="tab">${t("dash.tab.audit")}</button>
  <button type="button" class="tab" data-tab="maintenance" role="tab">${t("dash.tab.maintenance")}</button>
  <button type="button" class="tab" id="tabCapture" data-tab="capture" role="tab" hidden>${t("dash.tab.capture")}</button>
  <button type="button" class="tab" data-tab="admin" role="tab">${t("dash.tab.admin")}</button>
</nav>
<section class="pane" id="paneOverview" data-pane="overview">
  <div class="grid">
    <article class="card"><h2>${t("dash.pluginStatus")}</h2><div id="pluginBadges" class="badges"></div><dl id="pluginKv"></dl><div id="promptBudget" class="meter" hidden title="${t("dash.promptInjectionBudget")}"><div id="promptBudgetFill"></div></div><details><summary id="skillSummary">${t("dash.skillsReadOnly2")}</summary><div id="skillList"></div></details></article>
    <article class="card"><h2>${t("dash.relayStatus")}</h2><div id="relayBadges" class="badges"></div><dl id="relayKv"></dl></article>
    <article class="card"><h2>Native / Fallback</h2><dl id="nativeKv"></dl></article>
    <article class="card"><h2>${t("dash.liveModSnapshot")}</h2><dl id="modKv"></dl></article>
  </div>
  <section class="card">
    <h2>${t("dash.relayCounters")}</h2>
    <div id="stats" class="stats"></div>
  </section>
  <section class="card">
    <h2>${t("dash.readOnlyConfigPreviewRedacted")}</h2>
    <div class="hint">${t("dash.preview.hint")}</div>
    <details open><summary>${t("dash.pluginConfigRedacted")}</summary><pre id="pluginConfig"></pre></details>
    <details open><summary>${t("dash.relayRouteConfigRedacted")}</summary><pre id="relayConfig"></pre></details>
  </section>
  <details class="card"><summary>${t("dash.rawJsonRedacted")}</summary><pre id="raw"></pre></details>
</section>

<section class="pane" id="paneConfig" data-pane="config" hidden>
  <div id="configLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <section id="configEditor" class="card" hidden>
    <h2>${t("dash.pluginConfigEditable")}</h2>
    <div class="hint">${t("dash.cfg.saveHint")}</div>
    <div id="configForm" class="form-grid"></div>
    <div id="configDiff" class="diff-box">${t("dash.noChangesYet2")}</div>
    <div class="button-row">
      <button id="saveConfigBtn" type="button">${t("dash.saveConfig")}</button>
    </div>
  </section>
</section>

<section class="pane" id="paneRelay" data-pane="relay" hidden>
  <div id="relayLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <div id="relayEditor" hidden>
    <section class="card">
      <h2>${t("dash.relay.settingsTitle")}</h2>
      <div class="hint">${t("dash.relay.settingsHint")}</div>
      <div id="relayForm"></div>
      <div class="route-add">
        <h3>${t("dash.route.addTitle")}</h3>
        <div class="hint">${t("dash.route.addHint")}</div>
        <div class="form-grid">
          <div class="form-field"><label for="newRouteName">${t("dash.route.nameLabel")}</label><input id="newRouteName" type="text" autocomplete="off" spellcheck="false" placeholder="${t("dash.route.namePlaceholder")}"></div>
          <div class="form-field"><label for="newRouteUpstream">${t("dash.relay.upstreamLabel")}</label><input id="newRouteUpstream" type="text" autocomplete="off" spellcheck="false" placeholder="https://example.com"></div>
          <div class="form-field"><label for="newRouteFormat">format</label><select id="newRouteFormat"><option value="anthropic">anthropic</option><option value="openai">openai</option></select></div>
        </div>
        <div class="button-row">
          <button id="addRouteBtn" type="button">${t("dash.route.addButton")}</button>
        </div>
      </div>
      <div class="button-row">
        <button id="saveRelayBtn" type="button">${t("dash.applyRelaySettings")}</button>
      </div>
    </section>
    <section class="card">
      <h2>${t("dash.transforms.title")}</h2>
      <div class="hint">${t("dash.transforms.hint")}</div>
      <div id="transformForm"></div>
    </section>
  </div>
</section>

<section class="pane" id="paneBackups" data-pane="backups" hidden>
  <div id="backupsLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <section id="backupsEditor" class="card" hidden>
    <h2>${t("dash.backupsAndRestore")}</h2>
    <div id="backupList"></div>
    <div class="button-row align-end">
      <div class="form-field" style="max-width:170px">
        <label for="backupKeep">${t("dash.keepTheNewestNBackups")}</label>
        <input id="backupKeep" type="number" min="1" max="500" step="1" value="30">
      </div>
      <label class="check-inline"><input id="backupAuto" type="checkbox" checked> ${t("dash.autoPrune2")}</label>
      <button id="saveBackupPolicyBtn" class="secondary" type="button">${t("dash.saveRetentionPolicy")}</button>
      <button id="pruneBackupsBtn" class="secondary" type="button">${t("dash.pruneNow")}</button>
    </div>
    <div class="button-row">
      <button id="createBackupBtn" type="button">${t("dash.createBackup")}</button>
      <span class="hint inline">${t("dash.backup.safetyNote")}</span>
    </div>
  </section>
</section>

<section class="pane" id="paneSkills" data-pane="skills" hidden>
  <div id="skillsLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <section id="skillsEditor" class="card" hidden>
    <h2>${t("dash.userSkillManagement")}<span id="userSkillCount">0</span>${t("dash.closingParen")}</h2>
    <div class="hint">${t("dash.manage")} <code>CLAUDE_CONFIG_DIR/skills</code> ${t("dash.skills.hint")}</div>
    <div id="userSkillList"></div>
    <div class="button-row">
      <button id="newSkillBtn" type="button">${t("dash.newSkill")}</button>
    </div>
    <div id="skillEditor" hidden>
      <div class="form-grid">
        <div class="form-field">
          <label for="skillNameInput">${t("dash.skills.nameLabel")}</label>
          <input id="skillNameInput" type="text" autocomplete="off" spellcheck="false" placeholder="my-skill">
        </div>
      </div>
      <div class="form-field wide" style="margin-top:12px">
        <label for="skillRawInput">${t("dash.skills.rawLabel")}</label>
        <textarea id="skillRawInput" rows="14" spellcheck="false"></textarea>
      </div>
      <div class="button-row">
        <button id="saveSkillBtn" type="button">${t("dash.saveSkill")}</button>
        <button id="cancelSkillBtn" class="secondary" type="button">${t("dash.cancel")}</button>
        <span id="skillEditorMode" class="muted" style="font-size:13px"></span>
      </div>
    </div>
  </section>
</section>

<section class="pane" id="paneAudit" data-pane="audit" hidden>
  <div id="auditLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <section id="auditEditor" class="card" hidden>
    <h2>${t("dash.adminActionAudit")}</h2>
    <div class="bar"><input id="auditFilter" type="text" placeholder="${t("dash.audit.filterPlaceholder")}" style="max-width:380px"></div>
    <div id="auditList"></div>
    <div class="hint">${t("dash.audit.hint")}</div>
  </section>
</section>

<section class="pane" id="paneMaintenance" data-pane="maintenance" hidden>
  <div id="maintenanceLocked" class="card locked-note">${t("dash.admin.needUnlock")} <button type="button" class="secondary small" data-goto="admin">${t("dash.admin.openAdmin")}</button></div>
  <section id="maintenanceEditor" class="card" hidden>
    <h2>${t("dash.relayMaintenance")}</h2>
    <div class="button-row">
      <button id="runDoctorBtn" type="button" class="secondary">${t("dash.runRelayDoctor")}</button>
      <button id="restartRelayBtn" type="button">${t("dash.safelyRestartRelay")}</button>
    </div>
    <div id="doctorResult" class="backup-list"></div>
  </section>
</section>

<section class="pane" id="paneCapture" data-pane="capture" hidden>
  <section id="captureSection" class="card" hidden>
    <h2>${t("dash.capture.title")}</h2>
    <div class="hint">${t("dash.capture.intro")}</div>
    <div class="form-grid" style="margin-top:10px">
      <div class="form-field"><label for="captureTtl">${t("dash.ttlSeconds603600")}</label><input id="captureTtl" type="number" min="60" max="3600" step="60" value="600"></div>
      <div class="form-field"><label for="captureMaxEntries">${t("dash.maxEntries150")}</label><input id="captureMaxEntries" type="number" min="1" max="50" step="1" value="20"></div>
      <div class="form-field"><label for="captureMaxBodyBytes">${t("dash.capture.maxBodyLabel")}</label><input id="captureMaxBodyBytes" type="number" min="4096" max="1048576" step="1024" value="524288"></div>
    </div>
    <div class="hint" style="font-size:12px">${t("dash.capture.budgetHint")}</div>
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
  </section>
</section>

<section class="pane" id="paneAdmin" data-pane="admin" hidden>
  <section id="adminCard" class="card">
    <h2>${t("dash.adminControls")}</h2>
    <div id="adminLocked">
      <div class="admin-gate">
        <div class="muted">${t("dash.admin.lockedIntro")}</div>
        <div class="admin-gate-row">
          <div class="form-field">
            <label for="adminToken">${t("dash.adminKey")}</label>
            <input id="adminToken" type="password" autocomplete="off" spellcheck="false" placeholder="${t("dash.enterKey")}">
          </div>
          <button id="unlockBtn" type="button">${t("dash.unlockEditing")}</button>
        </div>
        <div class="admin-hint">${t("dash.getAKey")}<code>cc-purge relay dashboard --show-token</code>${t("dash.adminByDefaultOptionallyAdd")} <code>--role operator|viewer</code>${t("dash.admin.keyHintTail")}</div>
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
      <div class="hint">${t("dash.admin.sessionHint")}</div>
    </div>
  </section>
</section>
<footer>
  ${t("dash.footer.bindNote")}<br>
  ${t("dash.footer.redactionNote")}
</footer>
<div id="toast" class="toast" hidden></div>
</main>
<script>
var I18N = ${JSON.stringify(client).replace(/</g, "\\u003c")};
${DASHBOARD_JS}
</script>
</body>
</html>`;
}

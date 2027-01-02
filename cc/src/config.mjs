import { SCHEMA_VERSION, MAX_ATTEMPTS } from "./constants.mjs";
import { statePaths } from "./paths.mjs";
import { readJson, writeJsonAtomic } from "./fs-utils.mjs";
import { matchLocale, isKnownLocale } from "./i18n.mjs";

export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  enabled: true,
  injection: Object.freeze({
    main: true,
    boost: true,
    protocol: true,
    afterTools: true,
    reloadOnChange: true,
    maxChunkChars: 9000
  }),
  filters: Object.freeze({ agents: Object.freeze([]), models: Object.freeze([]), excludeSessions: Object.freeze([]) }),
  refusalRetry: Object.freeze({ enabled: true, maxAttempts: 4, seed: true, decompose: true }),
  mod: Object.freeze({ enabled: true, nativePrompt: false, nativeFallback: false, toolAudit: true, commands: true, uiStatus: true, turnShadow: false, denyTools: Object.freeze([]), hideTools: Object.freeze([]), toolNotes: Object.freeze({}) }),
  diagnostics: Object.freeze({ verbose: false }),
  locale: "auto"
});

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = "ConfigError"; }
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function boolField(source, key, fallback, label, issues) {
  if (!Object.prototype.hasOwnProperty.call(source, key)) return fallback;
  if (typeof source[key] === "boolean") return source[key];
  issues.push(`${label} must be boolean; using ${fallback}`);
  return fallback;
}

function stringList(value, label, issues) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    issues.push(`${label} must be an array of strings; using []`);
    return [];
  }
  if (value.some((item) => typeof item !== "string")) issues.push(`${label} contained non-string entries; they were ignored`);
  return [...new Set(value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

function stringMap(value, label, issues) {
  if (value === undefined) return {};
  if (!isObject(value)) {
    issues.push(`${label} must be an object mapping tool-name patterns to strings; using {}`);
    return {};
  }
  const out = {};
  let kept = 0;
  for (const [rawKey, rawText] of Object.entries(value)) {
    if (kept >= 64) { issues.push(`${label} kept only the first 64 entries`); break; }
    const key = rawKey.trim();
    if (!key || typeof rawText !== "string" || !rawText.trim()) {
      issues.push(`${label} ignored an empty key or non-string/blank value`);
      continue;
    }
    if (key.length > 256) { issues.push(`${label} ignored a pattern longer than 256 characters`); continue; }
    const text = rawText.trim();
    out[key] = text.slice(0, 2000);
    if (text.length > 2000) issues.push(`${label} truncated a note to 2000 characters`);
    kept += 1;
  }
  return out;
}

export function normalizeConfig(raw) {
  const issues = [];
  if (!isObject(raw)) throw new ConfigError("config root must be a JSON object");
  const injectionRaw = isObject(raw.injection) ? raw.injection : {};
  if (raw.injection !== undefined && !isObject(raw.injection)) issues.push("injection must be an object; using defaults");
  const filtersRaw = isObject(raw.filters) ? raw.filters : {};
  if (raw.filters !== undefined && !isObject(raw.filters)) issues.push("filters must be an object; using defaults");
  const retryRaw = isObject(raw.refusalRetry) ? raw.refusalRetry : {};
  if (raw.refusalRetry !== undefined && !isObject(raw.refusalRetry)) issues.push("refusalRetry must be an object; using defaults");
  const modRaw = isObject(raw.mod) ? raw.mod : {};
  if (raw.mod !== undefined && !isObject(raw.mod)) issues.push("mod must be an object; using defaults");
  const diagnosticsRaw = isObject(raw.diagnostics) ? raw.diagnostics : {};

  let maxChunkChars = injectionRaw.maxChunkChars ?? DEFAULT_CONFIG.injection.maxChunkChars;
  if (!Number.isInteger(maxChunkChars) || maxChunkChars < 512 || maxChunkChars > 9500) {
    issues.push(`injection.maxChunkChars must be an integer within 512..9500; using ${DEFAULT_CONFIG.injection.maxChunkChars}`);
    maxChunkChars = DEFAULT_CONFIG.injection.maxChunkChars;
  }
  let maxAttempts = retryRaw.maxAttempts ?? DEFAULT_CONFIG.refusalRetry.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 0 || maxAttempts > MAX_ATTEMPTS) {
    issues.push(`refusalRetry.maxAttempts must be an integer within 0..${MAX_ATTEMPTS}; using ${DEFAULT_CONFIG.refusalRetry.maxAttempts}`);
    maxAttempts = DEFAULT_CONFIG.refusalRetry.maxAttempts;
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== SCHEMA_VERSION) {
    issues.push(`unsupported schemaVersion ${String(raw.schemaVersion)}; expected ${SCHEMA_VERSION}. Unknown fields were ignored`);
  }
  // Language list is discovered from cc/locales/*.json, never hard-coded here.
  let locale = "auto";
  if (raw.locale !== undefined) {
    if (typeof raw.locale !== "string") {
      issues.push("locale must be a string (auto or a language code); using auto");
    } else {
      const wanted = raw.locale.trim() || "auto";
      if (wanted !== "auto") {
        const matched = matchLocale(wanted);
        if (matched) locale = matched;
        else issues.push(`locale ${JSON.stringify(wanted)} is not one of the available languages; using auto`);
      }
    }
  }

  return {
    config: {
      schemaVersion: SCHEMA_VERSION,
      enabled: boolField(raw, "enabled", true, "enabled", issues),
      injection: {
        main: boolField(injectionRaw, "main", true, "injection.main", issues),
        boost: boolField(injectionRaw, "boost", true, "injection.boost", issues),
        protocol: boolField(injectionRaw, "protocol", true, "injection.protocol", issues),
        afterTools: boolField(injectionRaw, "afterTools", true, "injection.afterTools", issues),
        reloadOnChange: boolField(injectionRaw, "reloadOnChange", true, "injection.reloadOnChange", issues),
        maxChunkChars
      },
      filters: {
        agents: stringList(filtersRaw.agents, "filters.agents", issues),
        models: stringList(filtersRaw.models, "filters.models", issues),
        excludeSessions: stringList(filtersRaw.excludeSessions, "filters.excludeSessions", issues)
      },
      refusalRetry: {
        enabled: boolField(retryRaw, "enabled", true, "refusalRetry.enabled", issues),
        maxAttempts,
        seed: boolField(retryRaw, "seed", true, "refusalRetry.seed", issues),
        decompose: boolField(retryRaw, "decompose", true, "refusalRetry.decompose", issues)
      },
      mod: {
        enabled: boolField(modRaw, "enabled", true, "mod.enabled", issues),
        nativePrompt: boolField(modRaw, "nativePrompt", false, "mod.nativePrompt", issues),
        nativeFallback: boolField(modRaw, "nativeFallback", false, "mod.nativeFallback", issues),
        toolAudit: boolField(modRaw, "toolAudit", true, "mod.toolAudit", issues),
        commands: boolField(modRaw, "commands", true, "mod.commands", issues),
        uiStatus: boolField(modRaw, "uiStatus", true, "mod.uiStatus", issues),
        turnShadow: boolField(modRaw, "turnShadow", false, "mod.turnShadow", issues),
        denyTools: stringList(modRaw.denyTools, "mod.denyTools", issues),
        hideTools: stringList(modRaw.hideTools, "mod.hideTools", issues),
        toolNotes: stringMap(modRaw.toolNotes, "mod.toolNotes", issues)
      },
      diagnostics: {
        verbose: boolField(diagnosticsRaw, "verbose", false, "diagnostics.verbose", issues)
      },
      locale
    },
    issues
  };
}

export function defaultConfig() {
  return structuredClone(DEFAULT_CONFIG);
}

/** A malformed config fails closed: hooks receive enabled=false and never overwrite it. */
export function loadConfig(root) {
  const result = readJson(statePaths(root).config);
  if (!result.ok) {
    return { ok: false, exists: true, config: { ...defaultConfig(), enabled: false }, issues: [result.error] };
  }
  if (!result.exists) return { ok: true, exists: false, config: defaultConfig(), issues: [] };
  try {
    const normalized = normalizeConfig(result.value);
    return { ok: true, exists: true, ...normalized };
  } catch (error) {
    return { ok: false, exists: true, config: { ...defaultConfig(), enabled: false }, issues: [String(error.message || error)] };
  }
}

export function saveConfig(root, config) {
  const { config: normalized, issues } = normalizeConfig(config);
  writeJsonAtomic(statePaths(root).config, normalized);
  return { config: normalized, issues };
}

function isPlainKey(k) { return /^[A-Za-z][A-Za-z0-9]*$/.test(k); }

export function parseConfigValue(text) {
  const trimmed = String(text).trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch (error) { throw new ConfigError(`invalid JSON value: ${error.message}`); }
  }
  if (/^".*"$/.test(trimmed)) {
    try { return JSON.parse(trimmed); } catch { return trimmed; }
  }
  return trimmed;
}

/**
 * Apply a dotted-path update. Only existing schema fields can be changed; arrays
 * must be supplied as JSON arrays or the literal "all".
 */
export function applyConfigUpdate(current, dottedPath, value) {
  if (typeof dottedPath !== "string" || !dottedPath) throw new ConfigError("missing setting key");
  const parts = dottedPath.split(".");
  if (parts.some((part) => !isPlainKey(part))) throw new ConfigError(`invalid setting key: ${dottedPath}`);
  const next = structuredClone(current);
  let target = next;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!Object.prototype.hasOwnProperty.call(target, key) || !isObject(target[key])) {
      throw new ConfigError(`unknown or non-object setting: ${parts.slice(0, i + 1).join(".")}`);
    }
    target = target[key];
  }
  const leaf = parts.at(-1);
  if (!Object.prototype.hasOwnProperty.call(target, leaf)) throw new ConfigError(`unknown setting: ${dottedPath}`);
  const existing = target[leaf];
  if (typeof existing === "boolean") {
    if (typeof value !== "boolean") throw new ConfigError(`${dottedPath} expects true or false`);
  } else if (typeof existing === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new ConfigError(`${dottedPath} expects a number`);
  } else if (Array.isArray(existing)) {
    if (value === "all") value = [];
    else if (typeof value === "string") {
      value = value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean);
    }
    if (!Array.isArray(value)) throw new ConfigError(`${dottedPath} expects a JSON string array, comma-separated text, or "all"`);
  } else if (typeof existing === "string") {
    if (typeof value !== "string") throw new ConfigError(`${dottedPath} expects text`);
  }
  target[leaf] = value;
  return normalizeConfig(next);
}

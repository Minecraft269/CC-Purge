// Lightweight message catalog. Languages are discovered from ../locales/*.json,
// so adding a language is just adding one file: nothing here counts or lists
// the available languages. Messages are addressed by stable symbolic keys
// (e.g. "relay.stopped"); each pack maps a key to its translated text. A key
// missing from the selected pack falls back to the pack marked `_meta.fallback`,
// then to the key itself.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LOCALES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "locales");
const KEY_FALLBACK = "zh-CN";
const cache = new Map();

function readCatalog(dir) {
  if (cache.has(dir)) return cache.get(dir);
  const locales = [];
  const packs = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".json")).sort(); } catch { files = []; }
  for (const file of files) {
    const code = file.slice(0, -".json".length);
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const meta = parsed._meta && typeof parsed._meta === "object" && !Array.isArray(parsed._meta) ? parsed._meta : {};
      const pack = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (key !== "_meta" && typeof value === "string") pack[key] = value;
      }
      locales.push({
        code,
        name: typeof meta.name === "string" && meta.name ? meta.name : code,
        source: meta.source === true,
        fallback: meta.fallback === true
      });
      packs.set(code, pack);
    } catch { /* ignore one broken locale file; other languages still load */ }
  }
  const catalog = { locales, packs };
  cache.set(dir, catalog);
  return catalog;
}

export function listLocales(dir = LOCALES_DIR) {
  return readCatalog(dir).locales.map((entry) => ({ ...entry }));
}

function normalizeTag(tag) {
  return String(tag || "").trim().replace(/_/g, "-").toLowerCase();
}

/** Exact code match first, then same primary language (zh / zh-TW -> zh-CN, en-US -> en). */
export function matchLocale(tag, dir = LOCALES_DIR) {
  const wanted = normalizeTag(tag);
  if (!wanted) return null;
  const { locales } = readCatalog(dir);
  const exact = locales.find((entry) => normalizeTag(entry.code) === wanted);
  if (exact) return exact.code;
  const primary = wanted.split("-")[0];
  const sameLanguage = locales.find((entry) => normalizeTag(entry.code).split("-")[0] === primary);
  return sameLanguage ? sameLanguage.code : null;
}

export function isKnownLocale(tag, dir = LOCALES_DIR) {
  return matchLocale(tag, dir) !== null;
}

export function defaultLocale(dir = LOCALES_DIR) {
  const { locales } = readCatalog(dir);
  const fallback = locales.find((entry) => entry.fallback);
  if (fallback) return fallback.code;
  const source = locales.find((entry) => entry.source);
  return (source || locales[0])?.code || KEY_FALLBACK;
}

function systemLocale() {
  try { return Intl.DateTimeFormat().resolvedOptions().locale || ""; } catch { return ""; }
}

/**
 * Priority: explicit request (--lang / ?lang=) -> CC_PURGE_LANG -> config.locale
 * -> LC_ALL/LC_MESSAGES/LANG -> OS locale. First available match wins; when
 * nothing matches the pack marked `_meta.fallback` is used.
 */
export function resolveLocale({ requested, env = process.env, config = "", dir = LOCALES_DIR, system = systemLocale() } = {}) {
  const configLocale = typeof config === "string" && config && config !== "auto" ? config : "";
  const candidates = [requested, env.CC_PURGE_LANG, configLocale, env.LC_ALL, env.LC_MESSAGES, env.LANG, system];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const matched = matchLocale(candidate, dir);
    if (matched) return matched;
  }
  return defaultLocale(dir);
}

/** Raw dictionaries for one locale, also used to build the client-side map. */
export function dictionary(locale, dir = LOCALES_DIR) {
  const { locales, packs } = readCatalog(dir);
  const code = matchLocale(locale, dir) || defaultLocale(dir);
  const meta = locales.find((entry) => entry.code === code);
  const fallbackCode = defaultLocale(dir);
  const pack = packs.get(code) || {};
  const fallback = fallbackCode === code ? {} : (packs.get(fallbackCode) || {});
  return { locale: code, source: meta?.source === true, pack, fallback };
}

export function translator(locale, { dir = LOCALES_DIR } = {}) {
  const info = dictionary(locale, dir);
  const t = (key, params) => {
    const id = String(key);
    let template = Object.prototype.hasOwnProperty.call(info.pack, id) ? info.pack[id] : null;
    if (template === null && Object.prototype.hasOwnProperty.call(info.fallback, id)) template = info.fallback[id];
    if (template === null) template = id;
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
  };
  t.locale = info.locale;
  return t;
}

let active = null;

/** Set the process-wide translator (CLI, hooks). Relay/Dashboard use translator(locale) per request. */
export function setLocale(locale, options = {}) {
  active = translator(locale, options);
  return active.locale;
}

export function currentLocale() {
  if (!active) active = translator(resolveLocale());
  return active.locale;
}

export function t(msgid, params) {
  if (!active) active = translator(resolveLocale());
  return active(msgid, params);
}

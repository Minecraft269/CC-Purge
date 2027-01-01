// Locate the currently installed CC-Purge CLI without a versioned path in the
// command line. Reads Claude's installed-plugin metadata first, then falls
// back to the version cache.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export function compareVersions(left, right) {
  const parse = (value) => String(value || "").replace(/^v/i, "").split("-")[0].split(".").map((part) => {
    const number = Number.parseInt(part, 10);
    return Number.isFinite(number) ? number : 0;
  });
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(left || "").localeCompare(String(right || ""));
}

function candidate(installPath, version, source) {
  if (typeof installPath !== "string" || !installPath) return null;
  const cliPath = path.join(installPath, "cc", "bin", "cc-purge.mjs");
  if (!fs.existsSync(cliPath)) return null;
  return { cliPath, installPath, version: String(version || path.basename(installPath)), source };
}

function claudeConfigDir(env, homeDir) {
  if (env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR.trim()) return path.resolve(env.CLAUDE_CONFIG_DIR.trim());
  const home = homeDir || env.USERPROFILE || env.HOME || os.homedir();
  return path.join(home, ".claude");
}

export function readInstalledPluginCli({ env = process.env, homeDir } = {}) {
  const metadataPath = path.join(claudeConfigDir(env, homeDir), "plugins", "installed_plugins.json");
  let metadata;
  try { metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8")); }
  catch { return null; }
  const plugins = metadata?.plugins;
  if (!plugins || typeof plugins !== "object") return null;
  const entries = Array.isArray(plugins)
    ? plugins.map((value, index) => ({ key: String(value?.key || index), value }))
    : Object.entries(plugins).map(([key, value]) => ({ key, value }));
  const found = [];
  for (const { key, value } of entries) {
    if (!String(key).includes("cc-purge")) continue;
    if (!value || typeof value !== "object") continue;
    const item = candidate(value.installPath, value.version, "installed_plugins.json");
    if (item) found.push(item);
  }
  found.sort((left, right) => compareVersions(right.version, left.version));
  return found[0] || null;
}

export function scanPluginCache({ env = process.env, homeDir } = {}) {
  const cache = path.join(claudeConfigDir(env, homeDir), "plugins", "cache", "cc-purge", "cc-purge");
  let entries;
  try { entries = fs.readdirSync(cache, { withFileTypes: true }); }
  catch { return null; }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const item = candidate(path.join(cache, entry.name), entry.name, "plugin-cache");
    if (item) found.push(item);
  }
  found.sort((left, right) => compareVersions(right.version, left.version));
  return found[0] || null;
}

export function resolveInstalledCli(options = {}) {
  return readInstalledPluginCli(options) || scanPluginCache(options);
}

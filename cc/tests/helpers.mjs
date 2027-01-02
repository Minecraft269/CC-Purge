import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PACKAGE_ROOT } from "../src/paths.mjs";

const BASE = path.join(PACKAGE_ROOT, ".tmp");
const PREFIX = "cc-purge-test-";

/** Create an isolated state root only under cc/.tmp. Never used outside this repository. */
export function makeTempRoot(label = "unit") {
  fs.mkdirSync(BASE, { recursive: true });
  const safeLabel = String(label).replace(/[^a-z0-9-]/gi, "").slice(0, 20) || "case";
  return fs.mkdtempSync(path.join(BASE, `${PREFIX}${safeLabel}-`));
}

/**
 * Strict cleanup: only direct child directories of cc/.tmp with our prefix and
 * no reparse point. Callers only ever pass paths returned by makeTempRoot().
 */
export function cleanupTempRoot(dir) {
  const baseReal = fs.realpathSync(BASE);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("refusing cleanup: not a real directory");
  const real = fs.realpathSync(dir);
  if (path.dirname(real) !== baseReal || !path.basename(real).startsWith(PREFIX)) {
    throw new Error(`refusing cleanup outside test sandbox: ${real}`);
  }
  fs.rmSync(real, { recursive: true, force: false });
}

export function runHook(event, input, { home, segment } = {}) {
  const args = [path.join(PACKAGE_ROOT, "hooks", "dispatch.mjs"), event];
  if (segment !== undefined) args.push(String(segment));
  const env = { ...process.env, CC_PURGE_HOME: home, CC_PURGE_DEBUG: "1", CC_PURGE_LANG: "zh-CN" };
  const result = spawnSync(process.execPath, args, { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env });
  if (result.stderr && result.stderr.trim()) throw new Error(`hook ${event} wrote to stderr: ${result.stderr.slice(0, 2000)}`);
  let json = null;
  if (result.stdout.trim()) json = JSON.parse(result.stdout);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

export function runCli(args, { home, env: extraEnv = {} } = {}) {
  const env = { ...process.env, CC_PURGE_HOME: home, CC_PURGE_LANG: "zh-CN", ...extraEnv };
  return spawnSync(process.execPath, [path.join(PACKAGE_ROOT, "bin", "cc-purge.mjs"), ...args], { encoding: "utf8", env });
}

export function jsonCli(args, options) {
  const result = runCli([...args, "--json"], options);
  if (result.status !== 0 && result.stdout.trim() === "") throw new Error(`CLI failed (${result.status}): ${result.stderr}`);
  return { ...result, json: JSON.parse(result.stdout) };
}

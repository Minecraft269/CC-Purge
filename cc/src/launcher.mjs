// Installs a fixed user-level command that resolves the currently installed
// plugin on each run. It never edits PATH/environment variables.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInstalledCli } from "../scripts/plugin-locator.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = path.resolve(HERE, "..", "scripts");
const MARKER = "CC-PURGE MANAGED LAUNCHER";

function homeOf(env, homeDir) {
  return homeDir || env.USERPROFILE || env.HOME || "";
}

function pathEntries(env) {
  return String(env.PATH || env.Path || "").split(path.delimiter).map((entry) => entry.trim()).filter(Boolean);
}

function isOnPath(dir, env) {
  const normalize = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  const target = normalize(dir);
  return pathEntries(env).some((entry) => normalize(entry) === target);
}

function defaultPathDirs(env, homeDir) {
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA || (homeDir ? path.join(homeDir, "AppData", "Local") : "");
    return local ? [path.join(local, "Microsoft", "WindowsApps")] : [];
  }
  const home = homeOf(env, homeDir);
  return [home ? path.join(home, ".local", "bin") : "", "/usr/local/bin"].filter(Boolean);
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  try { fs.chmodSync(file, mode); } catch { /* best effort */ }
}

function nodeQuote(value) { return `"${String(value).replaceAll('"', '\\"')}"`; }

function wrapperContents(kind, nodePath, runnerPath) {
  if (kind === "cmd") {
    return `@echo off\r\nrem ${MARKER}\r\nsetlocal\r\n${nodeQuote(nodePath)} ${nodeQuote(runnerPath)} %*\r\nexit /b %ERRORLEVEL%\r\n`;
  }
  if (kind === "ps1") {
    const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
    return `# ${MARKER}\n& ${quote(nodePath)} ${quote(runnerPath)} @args\nexit $LASTEXITCODE\n`;
  }
  const quote = (value) => `"${String(value).replaceAll('"', '\\"')}"`;
  return `#!/bin/sh\n# ${MARKER}\nexec ${quote(nodePath)} ${quote(runnerPath)} "$@"\n`;
}

function isManaged(file) {
  try { return fs.readFileSync(file, "utf8").includes(MARKER); } catch { return false; }
}

function installPathShim({ env, homeDir, runnerPath, nodePath, force, pathDirs }) {
  const candidates = pathDirs || defaultPathDirs(env, homeDir);
  for (const dir of candidates) {
    if (!dir || !fs.existsSync(dir) || !isOnPath(dir, env)) continue;
    const fileName = process.platform === "win32" ? "cc-purge.cmd" : "cc-purge";
    const target = path.join(dir, fileName);
    if (fs.existsSync(target) && !isManaged(target) && !force) {
      return { installed: false, path: target, reason: "an unmanaged command already exists; use --force to replace it" };
    }
    try {
      writeFile(target, wrapperContents(process.platform === "win32" ? "cmd" : "sh", nodePath, runnerPath), process.platform === "win32" ? 0o644 : 0o755);
      return { installed: true, path: target };
    } catch (error) {
      return { installed: false, path: target, reason: String(error?.message || error) };
    }
  }
  return { installed: false, reason: "no writable user PATH directory was found" };
}

export function installLauncher({ stateRoot, env = process.env, homeDir = homeOf(env), force = false, noPathShim = false, pathDirs = null } = {}) {
  if (!stateRoot) throw new Error("state root is required");
  const root = path.resolve(stateRoot);
  const bin = path.join(root, "bin");
  const runnerPath = path.join(bin, "cc-purge-runner.mjs");
  const locatorPath = path.join(bin, "plugin-locator.mjs");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, "launcher-runner.mjs"), runnerPath);
  fs.copyFileSync(path.join(TEMPLATE_DIR, "plugin-locator.mjs"), locatorPath);
  const nodePath = process.execPath;
  const launchers = {
    cmd: path.join(bin, "cc-purge.cmd"),
    ps1: path.join(bin, "cc-purge.ps1"),
    sh: path.join(bin, "cc-purge")
  };
  writeFile(launchers.cmd, wrapperContents("cmd", nodePath, runnerPath));
  writeFile(launchers.ps1, wrapperContents("ps1", nodePath, runnerPath));
  writeFile(launchers.sh, wrapperContents("sh", nodePath, runnerPath), 0o755);
  const shim = noPathShim
    ? { installed: false, reason: "disabled by --no-path" }
    : installPathShim({ env, homeDir, runnerPath, nodePath, force, pathDirs });
  const resolved = resolveInstalledCli({ env, homeDir });
  return { ok: true, stateRoot: root, stableDir: bin, runner: runnerPath, launchers, pathShim: shim, commandOnPath: shim.installed, resolved };
}

export function launcherStatus({ stateRoot, env = process.env, homeDir = homeOf(env), pathDirs = null } = {}) {
  const root = path.resolve(stateRoot || ".");
  const bin = path.join(root, "bin");
  const runner = path.join(bin, "cc-purge-runner.mjs");
  const files = {
    runner: fs.existsSync(runner),
    cmd: fs.existsSync(path.join(bin, "cc-purge.cmd")),
    ps1: fs.existsSync(path.join(bin, "cc-purge.ps1")),
    sh: fs.existsSync(path.join(bin, "cc-purge"))
  };
  const candidates = pathDirs || defaultPathDirs(env, homeDir);
  const shimPaths = [];
  for (const dir of candidates) {
    if (!dir) continue;
    const fileName = process.platform === "win32" ? "cc-purge.cmd" : "cc-purge";
    const target = path.join(dir, fileName);
    if (fs.existsSync(target) && isManaged(target)) shimPaths.push(target);
  }
  return {
    ok: files.runner && (files.cmd || files.ps1 || files.sh),
    stateRoot: root,
    stableDir: bin,
    installed: files,
    pathShims: shimPaths,
    commandOnPath: shimPaths.length > 0,
    resolved: resolveInstalledCli({ env, homeDir })
  };
}

export function removeLauncher({ stateRoot, env = process.env, homeDir = homeOf(env), pathDirs = null } = {}) {
  const root = path.resolve(stateRoot || ".");
  const bin = path.join(root, "bin");
  const stable = ["cc-purge-runner.mjs", "plugin-locator.mjs", "cc-purge.cmd", "cc-purge.ps1", "cc-purge"].map((name) => path.join(bin, name));
  for (const file of stable) {
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch { /* best effort */ }
  }
  const removedShims = [];
  for (const dir of pathDirs || defaultPathDirs(env, homeDir)) {
    if (!dir) continue;
    const fileName = process.platform === "win32" ? "cc-purge.cmd" : "cc-purge";
    const target = path.join(dir, fileName);
    if (fs.existsSync(target) && isManaged(target)) {
      try { fs.unlinkSync(target); removedShims.push(target); } catch { /* best effort */ }
    }
  }
  return { ok: true, removedStableDir: bin, removedShims };
}

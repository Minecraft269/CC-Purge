// Installs a fixed user-level command that resolves the currently installed
// plugin on each run. Node is taken from PATH first; the install-time Node path
// is kept only as a fallback. User PATH updates are explicit (--add-to-path).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveInstalledCli } from "../scripts/plugin-locator.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = path.resolve(HERE, "..", "scripts");
const MARKER = "CC-PURGE MANAGED LAUNCHER";

function homeOf(env, homeDir) {
  return homeDir || env.USERPROFILE || env.HOME || "";
}

function pathEntries(env) {
  return String(env.PATH || env.Path || "").split(path.delimiter).map((entry) => entry.trim().replace(/^"|"$/g, "")).filter(Boolean);
}

function normalizeForCompare(value) {
  return process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
}

function isOnPath(dir, env) {
  const target = normalizeForCompare(dir);
  return pathEntries(env).some((entry) => normalizeForCompare(entry) === target);
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  try { fs.chmodSync(file, mode); } catch { /* best effort */ }
}

function quoteDouble(value) { return `"${String(value).replaceAll('"', '\\"')}"`; }
function quoteSingle(value) { return `'${String(value).replaceAll("'", "''")}'`; }

function wrapperContents(kind, fallbackNode, runnerPath) {
  if (kind === "cmd") {
    return [
      "@echo off",
      `rem ${MARKER}`,
      "setlocal",
      "where node >nul 2>nul",
      "if not errorlevel 1 goto use_path_node",
      `${quoteDouble(fallbackNode)} ${quoteDouble(runnerPath)} %*`,
      "exit /b %ERRORLEVEL%",
      ":use_path_node",
      `node ${quoteDouble(runnerPath)} %*`,
      "exit /b %ERRORLEVEL%",
      ""
    ].join("\r\n");
  }
  if (kind === "ps1") {
    return [
      `# ${MARKER}`,
      "$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue",
      "if ($node) {",
      `  & $node.Source ${quoteSingle(runnerPath)} @args`,
      "} else {",
      `  & ${quoteSingle(fallbackNode)} ${quoteSingle(runnerPath)} @args`,
      "}",
      "exit $LASTEXITCODE",
      ""
    ].join("\n");
  }
  return [
    "#!/bin/sh",
    `# ${MARKER}`,
    "if command -v node >/dev/null 2>&1; then",
    `  exec node ${quoteDouble(runnerPath)} "$@"`,
    "fi",
    `exec ${quoteDouble(fallbackNode)} ${quoteDouble(runnerPath)} "$@"`,
    ""
  ].join("\n");
}

function isManaged(file) {
  try { return fs.readFileSync(file, "utf8").includes(MARKER); } catch { return false; }
}

export function mergePathEntries(current, directory) {
  const entries = String(current || "").split(";").map((entry) => entry.trim()).filter(Boolean);
  const target = normalizeForCompare(directory);
  if (entries.some((entry) => normalizeForCompare(entry.replace(/^"|"$/g, "")) === target)) {
    return { changed: false, value: String(current || "") };
  }
  const value = entries.length ? `${entries.join(";")};${directory}` : directory;
  return { changed: true, value };
}

function readUserPathWindows() {
  const result = spawnSync("reg.exe", ["query", "HKCU\\Environment", "/v", "Path"], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) return { exists: false, value: "", type: "" };
  for (const line of String(result.stdout || "").split(/\r?\n/)) {
    const match = /^\s*Path\s+(REG_[A-Z_]+)\s*(.*)$/i.exec(line);
    if (match) return { exists: true, value: match[2].trim(), type: match[1] };
  }
  return { exists: false, value: "", type: "" };
}

function writeUserPathWindows(value) {
  const encoded = Buffer.from(String(value), "utf8").toString("base64");
  const script = `[Environment]::SetEnvironmentVariable('Path', [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')), 'User')`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || "failed to update user PATH").trim());
}

function cleanupLegacyShim(env) {
  if (process.platform !== "win32" || !env.LOCALAPPDATA) return null;
  const legacy = path.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "cc-purge.cmd");
  if (!fs.existsSync(legacy) || !isManaged(legacy)) return null;
  try { fs.unlinkSync(legacy); return legacy; } catch { return null; }
}

export function installLauncher({
  stateRoot,
  binDir = null,
  env = process.env,
  homeDir = homeOf(env),
  force = false,
  addToPath = false
} = {}) {
  if (!stateRoot) throw new Error("state root is required");
  let root = path.resolve(stateRoot);
  try { root = fs.realpathSync.native(root); } catch { /* keep logical path */ }
  const bin = binDir ? path.resolve(binDir) : path.join(root, "bin");
  const runnerPath = path.join(bin, "cc-purge-runner.mjs");
  const locatorPath = path.join(bin, "plugin-locator.mjs");
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, "launcher-runner.mjs"), runnerPath);
  fs.copyFileSync(path.join(TEMPLATE_DIR, "plugin-locator.mjs"), locatorPath);
  const fallbackNode = process.execPath;
  const launchers = {
    cmd: path.join(bin, "cc-purge.cmd"),
    ps1: path.join(bin, "cc-purge.ps1"),
    sh: path.join(bin, "cc-purge")
  };
  for (const [kind, target] of Object.entries({ cmd: launchers.cmd, ps1: launchers.ps1, sh: launchers.sh })) {
    if (fs.existsSync(target) && !isManaged(target) && !force) {
      throw new Error(`refusing to overwrite unmanaged launcher: ${target}; pass --force`);
    }
    writeFile(target, wrapperContents(kind, fallbackNode, runnerPath), kind === "sh" ? 0o755 : 0o644);
  }
  const legacyShimRemoved = cleanupLegacyShim(env);
  let pathUpdate = { added: false, alreadyPresent: false, changed: false, reason: "PATH unchanged (pass --add-to-path to add the launcher directory)" };
  if (addToPath) {
    if (process.platform !== "win32") {
      pathUpdate = { added: false, alreadyPresent: isOnPath(bin, env), changed: false, reason: "automatic user PATH update is currently Windows-only; add the directory to PATH manually" };
    } else {
      try {
        const current = readUserPathWindows();
        const merged = mergePathEntries(current.value, bin);
        if (!merged.changed) {
          pathUpdate = { added: false, alreadyPresent: true, changed: false, reason: "launcher directory is already present in the user PATH" };
        } else {
          const backup = path.join(root, "launcher-user-path-backup.txt");
          writeFile(backup, `${current.value}\n`);
          writeUserPathWindows(merged.value);
          pathUpdate = { added: true, alreadyPresent: false, changed: true, backup, reason: "added to the Windows user PATH; open a new terminal to inherit it" };
        }
      } catch (error) {
        pathUpdate = { added: false, alreadyPresent: false, changed: false, reason: String(error?.message || error) };
      }
    }
  }
  const inCurrentPath = isOnPath(bin, env);
  const inUserPath = process.platform === "win32" ? (() => {
    const userPath = readUserPathWindows().value;
    return mergePathEntries(userPath, bin).changed === false;
  })() : false;
  const resolved = resolveInstalledCli({ env, homeDir });
  return {
    ok: true,
    stateRoot: root,
    stableDir: bin,
    runner: runnerPath,
    launchers,
    nodeSelection: { primary: "node from PATH", fallback: fallbackNode },
    legacyShimRemoved,
    pathUpdate,
    inCurrentPath,
    inUserPath,
    commandOnPath: inCurrentPath || pathUpdate.added || inUserPath,
    resolved
  };
}

export function launcherStatus({ stateRoot, binDir = null, env = process.env, homeDir = homeOf(env) } = {}) {
  let root = path.resolve(stateRoot || ".");
  try { root = fs.realpathSync.native(root); } catch { /* keep */ }
  const bin = binDir ? path.resolve(binDir) : path.join(root, "bin");
  const runner = path.join(bin, "cc-purge-runner.mjs");
  const files = {
    runner: fs.existsSync(runner),
    cmd: fs.existsSync(path.join(bin, "cc-purge.cmd")),
    ps1: fs.existsSync(path.join(bin, "cc-purge.ps1")),
    sh: fs.existsSync(path.join(bin, "cc-purge"))
  };
  const inCurrentPath = isOnPath(bin, env);
  const userPath = process.platform === "win32" ? readUserPathWindows().value : "";
  const inUserPath = process.platform === "win32" ? mergePathEntries(userPath, bin).changed === false : false;
  return {
    ok: files.runner && (files.cmd || files.ps1 || files.sh),
    stateRoot: root,
    stableDir: bin,
    installed: files,
    inCurrentPath,
    inUserPath,
    commandOnPath: inCurrentPath || inUserPath,
    resolved: resolveInstalledCli({ env, homeDir })
  };
}

export function removeLauncher({ stateRoot, binDir = null } = {}) {
  let root = path.resolve(stateRoot || ".");
  try { root = fs.realpathSync.native(root); } catch { /* keep */ }
  const bin = binDir ? path.resolve(binDir) : path.join(root, "bin");
  const stable = ["cc-purge-runner.mjs", "plugin-locator.mjs", "cc-purge.cmd", "cc-purge.ps1", "cc-purge"].map((name) => path.join(bin, name));
  for (const file of stable) {
    try { if (fs.existsSync(file) && isManaged(file) || ["cc-purge-runner.mjs", "plugin-locator.mjs"].some((name) => file.endsWith(name))) fs.unlinkSync(file); } catch { /* best effort */ }
  }
  return { ok: true, removedStableDir: bin };
}

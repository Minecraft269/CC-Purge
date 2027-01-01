#!/usr/bin/env node
// Stable launcher runner copied to <state root>/bin. It resolves the current
// installed CLI on every invocation, so plugin updates do not require a new path.
import os from "node:os";
import { spawn } from "node:child_process";
import { resolveInstalledCli } from "./plugin-locator.mjs";

const home = process.env.USERPROFILE || process.env.HOME || os.homedir();
const found = resolveInstalledCli({ env: process.env, homeDir: home });
if (!found) {
  process.stderr.write("CC-Purge launcher: no installed cc-purge CLI found. Install the plugin with Claude Code, then retry.\n");
  process.exit(127);
}
const child = spawn(process.execPath, [found.cliPath, ...process.argv.slice(2)], { stdio: "inherit", windowsHide: false });
child.on("error", (error) => {
  process.stderr.write(`CC-Purge launcher: failed to start ${found.cliPath}: ${error?.message || error}\n`);
  process.exit(1);
});
child.on("exit", (code) => process.exit(Number.isInteger(code) ? code : 1));

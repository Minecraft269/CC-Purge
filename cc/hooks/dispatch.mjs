#!/usr/bin/env node
import fs from "node:fs";
import { dispatchEvent } from "../src/handlers.mjs";

// Hard safety cap: hooks must never block a turn. If anything (stdin, a slow
// disk, an unexpected hang) keeps this process alive, exit quietly in time.
const watchdog = setTimeout(() => process.exit(0), 4000);
if (watchdog && typeof watchdog.unref === "function") watchdog.unref();

const VALID_EVENTS = new Set(["SessionStart", "SubagentStart", "UserPromptSubmit", "PostToolUse", "Stop", "PreCompact", "PostCompact", "SessionEnd"]);

async function readStdin() {
  const chunks = [];
  return await new Promise((resolve) => {
    let settled = false;
    let idleTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      try { process.stdin.pause(); process.stdin.destroy(); } catch { /* already closed */ }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const arm = () => {
      if (idleTimer) clearTimeout(idleTimer);
      // Some host hook runners keep stdin open after writing the JSON payload;
      // waiting for EOF would stall until the hook timeout. Finish shortly after
      // the last chunk instead.
      idleTimer = setTimeout(finish, 1500);
    };
    arm();
    process.stdin.on("data", (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); arm(); });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function main() {
  const eventName = process.argv[2];
  if (!VALID_EVENTS.has(eventName)) return;
  const rawSegment = process.argv[3];
  const segment = rawSegment === undefined ? null : Number.parseInt(rawSegment, 10);
  if (rawSegment !== undefined && !Number.isInteger(segment)) return;
  let event;
  try {
    const text = await readStdin();
    if (!text.trim()) return;
    event = JSON.parse(text);
    if (!event || typeof event !== "object") return;
    if (event.hook_event_name && event.hook_event_name !== eventName) return;
  } catch {
    return;
  }
  const result = dispatchEvent(eventName, event, segment);
  if (result && typeof result === "object") process.stdout.write(JSON.stringify(result));
}

try {
  await main();
} catch (error) {
  // Hook failures must never block a Claude Code turn. Set CC_PURGE_DEBUG=1
  // while testing to see diagnostics on stderr; stdout remains reserved for JSON.
  if (process.env.CC_PURGE_DEBUG === "1") process.stderr.write(`[cc-purge] ${String(error?.stack || error)}\n`);
}
process.exitCode = 0;

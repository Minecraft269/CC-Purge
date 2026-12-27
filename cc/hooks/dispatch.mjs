#!/usr/bin/env node
import fs from "node:fs";
import { dispatchEvent } from "../src/handlers.mjs";

const VALID_EVENTS = new Set(["SessionStart", "SubagentStart", "UserPromptSubmit", "PostToolUse", "Stop", "PreCompact", "PostCompact", "SessionEnd"]);

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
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

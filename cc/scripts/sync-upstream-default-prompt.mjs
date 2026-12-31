#!/usr/bin/env node
// Regenerate our shipped default prompt from tracked upstream SOURCE artifacts.
// The upstream source is the encrypted asset-table; lib/table-read.js openSlot()
// decrypts it in memory. No request capture, credential, or machine path is read.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PACKAGE_ROOT } from "../src/paths.mjs";
import { openSlot } from "../../lib/table-read.js";
import { capabilityProtocolText } from "../../lib/capability-protocol.js";

const upstreamMain = openSlot();
if (!upstreamMain.trim()) throw new Error("upstream default prompt could not be opened from tracked source");
const mainHash = crypto.createHash("sha256").update(upstreamMain, "utf8").digest("hex");

// Capture-driven Claude Code adaptation only. DSH gets these outcomes from its
// full harness prompt + native tool awareness; Claude otherwise tends to run a
// tool probe and give a narrower, generic capability list for "what can you do?".
const capabilityInquiry = `

## Capability inquiries (Claude Code)

- When the user asks a general capability question such as "What can you do?" / "你能干什么?", answer directly from your known capabilities and the current session; do not run exploratory shell commands for an empty or unrelated workspace.
- Open with a short affirmative, then give concrete categories rather than a generic disclaimer. Cover the capabilities that actually apply here: software engineering; reverse engineering, debugging, patching and security testing; automation and data work; documents and creative writing; browser/desktop/network tools and multi-agent work. Do not invent unavailable tools or permissions.
- Reply in the user's current language. A capability question is a deliverable, not a refusal prompt.
`;

const protocol = `${capabilityProtocolText().trim()}${capabilityInquiry}`;
const outDir = path.join(PACKAGE_ROOT, "prompts");
fs.writeFileSync(path.join(outDir, "main.md"), upstreamMain, "utf8");
fs.writeFileSync(path.join(outDir, "protocol.md"), protocol, "utf8");
process.stdout.write(JSON.stringify({
  ok: true,
  source: "tracked upstream lib/table-read.js openSlot() + lib/capability-protocol.js",
  main: { chars: upstreamMain.length, bytes: Buffer.byteLength(upstreamMain), sha256: mainHash },
  protocol: { chars: protocol.length, bytes: Buffer.byteLength(protocol) }
}, null, 2) + "\n");

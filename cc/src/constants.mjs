export const PLUGIN_ID = "cc-purge";
export const DISPLAY_NAME = "CC Purge";
export const VERSION = "0.32.5";
export const SCHEMA_VERSION = 1;
export const PROMPT_LAYERS = Object.freeze(["main", "boost", "protocol"]);
export const MAX_ATTEMPTS = 5;
export const MAX_SEGMENTS = 6;
export const PROBE_DEFAULT_TTL_MINUTES = 1440;
export const PARITY = Object.freeze({
  native: [
    "editable layered prompt pack at session start and after resume/compact",
    "per-project tuning, status, doctor, probe, backup and restore",
    "read-only import of DSH Purge settings and personal prompt",
    "bounded post-turn refusal recovery",
    "red-team skill documents adapted to Claude Code"
  ],
  approximate: [
    "prompt injection is delivered as hook additionalContext rather than system-prompt source",
    "tail reinforcement is delivered after tool calls, not before every internal model call",
    "seed/decompose retries are staged Stop-hook instructions; no real assistant prefill",
    "long prompt edits require a fresh session when the pack exceeds one hook context segment",
    "compaction is observed only; native summarisation remains authoritative"
  ],
  unsupported: [
    "the 61 DSH host-code patches and DSH preset semantics",
    "Claude Code plan-mode bypass or edits to built-in tool descriptions/limits",
    "auto-approval of protected permission decisions or managed policy overrides",
    "mid-stream refusal interception, reasoning-effort rescue and reliable auto-continue",
    "native compaction replacement, DSH GUI/updater/handoff and third-party LiangShen preset",
    "DSH red-team web console, HTTP bridge and SQLite evidence backend"
  ]
});

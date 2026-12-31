# CC-Purge attribution

CC-Purge is a derivative fork of [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) (MIT), originally by 小杨 and maintained by kingcharleslzy-ai and contributors. The original `LICENSE`, `NOTICE.md`, `CONTRIBUTORS.md` and upstream source are retained in this repository.

The Claude Code adapter under `.claude-plugin/` and `cc/` is new work for this fork. It reuses ideas and limited MIT-licensed material from upstream:

- refusal phrase rules and retry ideas from `lib/refusal-retry.js` / `lib/boost.js`, adapted to a Stop-hook transport in `cc/src/refusal.mjs` and `cc/prompts/boost.md`;
- the default main prompt decrypted at build time from the tracked MIT-licensed `lib/asset-table.js` via `lib/table-read.js` / `openSlot()` (matching upstream `lib/default-prompt-inject.md` source whose SHA-256 is `3d0fd89d…`), the upstream `BOOST_TEXT`, and `lib/capability-protocol.js` protocol wording; only the small `Capability inquiries (Claude Code)` addendum and host/permission mechanics are fork-specific;
- refusal wording, upgraded delivery/correspondence guards and reasoning-decision regex catalog adapted from upstream `v1.9.12` `lib/refusal-retry.js`; the Stop-hook transport and reasoning behavior differ as documented in `docs/PARITY.zh-CN.md`;
- the red-team knowledge documents under upstream `skills/redteam/`, mechanically adapted to Claude Code skill directories by `cc/scripts/migrate-upstream-skills.mjs` with path rewrites and a migration banner;
- concepts from `lib/tuning.js`, `lib/compaction-guard.js`, `lib/importer`, diagnostics/backup design reimplemented as independent standard-library ESM.

Not ported: DSH host-code patches, DSH runtime services, desktop installer/handoff machinery, bundled third-party binaries or model presets, and the red-team web/SQLite backend. CC-Purge does not claim endorsement by the upstream authors or Anthropic/Claude.

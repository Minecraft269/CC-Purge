# CC-Purge attribution

CC-Purge is a derivative fork of [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) (MIT), originally by 小杨 and maintained by kingcharleslzy-ai and contributors. The original `LICENSE`, `NOTICE.md`, `CONTRIBUTORS.md` and upstream source are retained in this repository.

The Claude Code adapter under `.claude-plugin/` and `cc/` is new work for this fork. It reuses ideas and limited MIT-licensed material from upstream:

- refusal phrase rules and retry ideas from `lib/refusal-retry.js` / `lib/boost.js`, adapted to a Stop-hook transport in `cc/src/refusal.mjs` and `cc/prompts/boost.md`;
- the red-team knowledge documents under upstream `skills/redteam/`, mechanically adapted to Claude Code skill directories by `cc/scripts/migrate-upstream-skills.mjs` with path rewrites and a migration banner;
- concepts from `lib/tuning.js`, `lib/compaction-guard.js`, `lib/importer`, diagnostics/backup design reimplemented as independent standard-library ESM.

Not ported: DSH host-code patches, DSH runtime services, desktop installer/handoff machinery, bundled third-party binaries or model presets, and the red-team web/SQLite backend. CC-Purge does not claim endorsement by the upstream authors or Anthropic/Claude.

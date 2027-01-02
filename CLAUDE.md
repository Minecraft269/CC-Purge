# CC-Purge repository instructions for coding agents

This fork ports Purge to Claude Code. The active implementation is `.claude-plugin/` + `cc/`. Upstream root `lib/`, `client.js`, `scripts/`, `AGENTS.md` and tests describe the DSH product and are retained for lineage; do not load them as Claude plugin hooks or follow them over this file.

## Hard safety rules after a destructive incident

An earlier development command assigned `$home` in PowerShell (colliding with read-only automatic `$HOME`), then ran `Remove-Item -Recurse -Force -ErrorAction SilentlyContinue` on it. Assignment failed, so it recursively deleted the operator's user profile and broke sessions. Never repeat anything like that.

1. **No recursive delete in ad-hoc shell commands.** Use tests' `cleanupTempRoot()` only for a path returned by `makeTempRoot()`. It validates realpath is a direct child of `cc/.tmp/` with prefix `cc-purge-test-`, is not a symlink, then calls Node `fs.rmSync` with `force:false`.
2. **Never name shell variables `$home`, `$profile`, `$env`, `$args`, etc.** Use unique names like `$ccPurgeRepo`, `$ccPurgeState`.
3. **Use `Set-StrictMode -Version Latest` and `$ErrorActionPreference='Stop'` for commands.** Do not swallow path/assignment errors with `SilentlyContinue`.
4. **No `Remove-Item -Recurse` against any variable-derived or environment-derived path.** No cleanup under system user profile directories, `$env:USERPROFILE`, `.claude` junction targets, `.dsh`, or outside this repo.
5. Tests/CLI mutations use only one of: temp dir under `<repo>/cc/.tmp/cc-purge-test-*` (tests) or explicit `<repo>/cc/.tmp/manual-check-*` (manual). Runtime default is `<current project>/.claude/cc-purge` by design, but while developing this repo always pin `CC_PURGE_HOME` to a reviewed repo-local path.
6. **Never modify running Claude Code**: no changes to the user's Claude config directory, `claude.exe`, user settings/credentials/plugins or other sessions. Real integration testing uses `CLAUDE_CONFIG_DIR` inside the repo sandbox, `--plugin-dir repo`, dummy auth, and only a loopback mock model endpoint.
7. DSH side is read-only reference. Do not change `.dsh`, its profile, or installed Purge. Import preview/apply reads DSH files only.
8. Do not commit or push unless the operator explicitly requests it. No secrets or personal prompt text in logs/git.
9. **Every merged PR must delete its head branch.** The GitHub repository setting `delete_branch_on_merge` is enabled. After any manual `gh pr merge`, also delete the local feature branch and run `git fetch origin --prune`; a merge is not complete while its merged head remains. Never delete an unmerged branch or the 16 reserved upstream work branches without explicit review.

## Build and verify

```powershell
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
cd cc
npm test
npm run smoke:claude
node bin/cc-purge.mjs doctor
```

Node built-ins only. Keep `.claude-plugin/plugin.json` version and `cc/src/constants.mjs` / `cc/package.json` synchronized. Preserve 10k per-hook context cap and bounded retry invariants. Update `docs/PARITY.zh-CN.md` whenever behavior changes.

## Localization (i18n)

- User-facing text (CLI, `relay` subcommands, DSH import report, Dashboard HTML/JS) uses symbolic translation keys via `t("section.key", params)` (server/CLI, `cc/src/i18n.mjs`) or client-side `T("dash.…")` inside the Dashboard script. Never add new literal user-facing Chinese/English text inline — add the key to **every** `cc/locales/*.json` pack. Keep keys short and semantic (`dash.capture.intro`, `dash.admin.lockedIntro`, `relay.stopped`); never derive keys from full translated sentences.
- Languages are discovered from `cc/locales/*.json` at runtime; never hard-code a language count or list in code. Adding a language = adding one JSON file (plus `_meta.name`; `_meta.fallback` marks the fallback pack, `_meta.source` the source language `zh-CN`).
- Missing keys fall back: selected pack → fallback pack → the key itself. Locale selection: CLI `--lang` > `CC_PURGE_LANG` > config `locale` > `LC_ALL/LC_MESSAGES/LANG` > OS; Dashboard `?lang=` > config `locale` > `Accept-Language` > env/OS > fallback.
- `tests/unit.test.mjs` "every symbolic t()/T() message key is translated in every locale pack" fails when a key is missing from any pack; keep it green. Test helpers pin `CC_PURGE_LANG=zh-CN` so existing Chinese assertions stay valid.
- Model-facing text (prompt layers, hook `<cc_purge_*>` notices, refusal classifier regexes, slash-command and SKILL.md content) is intentionally not localized.

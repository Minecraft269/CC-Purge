# CC-Purge repository instructions for coding agents

This fork ports Purge to Claude Code. The active implementation is `.claude-plugin/` + `cc/`. Upstream root `lib/`, `client.js`, `scripts/`, `AGENTS.md` and tests describe the DSH product and are retained for lineage; do not load them as Claude plugin hooks or follow them over this file.

## Hard safety rules after a destructive incident

An earlier development command assigned `$home` in PowerShell (colliding with read-only automatic `$HOME`), then ran `Remove-Item -Recurse -Force -ErrorAction SilentlyContinue` on it. Assignment failed, so it recursively deleted the operator's `C:\Users\mypcme` profile and broke sessions. Never repeat anything like that.

1. **No recursive delete in ad-hoc shell commands.** Use tests' `cleanupTempRoot()` only for a path returned by `makeTempRoot()`. It validates realpath is a direct child of `cc/.tmp/` with prefix `cc-purge-test-`, is not a symlink, then calls Node `fs.rmSync` with `force:false`.
2. **Never name shell variables `$home`, `$profile`, `$env`, `$args`, etc.** Use unique names like `$ccPurgeRepo`, `$ccPurgeState`.
3. **Use `Set-StrictMode -Version Latest` and `$ErrorActionPreference='Stop'` for commands.** Do not swallow path/assignment errors with `SilentlyContinue`.
4. **No `Remove-Item -Recurse` against any variable-derived or environment-derived path.** No cleanup under `C:\Users`, `$env:USERPROFILE`, `.claude` junction targets, `.dsh`, or outside this repo.
5. Tests/CLI mutations use only one of: temp dir under `D:\Test\Dev\CC-Purge-Dev\cc\.tmp\cc-purge-test-*` (tests) or explicit `D:\Test\Dev\CC-Purge-Dev\cc\.tmp\manual-check-*` (manual). Runtime default is `<current project>/.claude/cc-purge` by design, but while developing this repo always pin `CC_PURGE_HOME` to a reviewed repo-local path.
6. **Never modify running Claude Code**: no changes to `C:\Users\mypcme\.claude`, `claude.exe`, user settings/credentials/plugins or other sessions. Real integration testing uses `CLAUDE_CONFIG_DIR` inside the repo sandbox, `--plugin-dir repo`, dummy auth, and only a loopback mock model endpoint.
7. DSH side is read-only reference. Do not change `.dsh`, its profile, or installed Purge. Import preview/apply reads DSH files only.
8. Do not commit or push unless the operator explicitly requests it. No secrets or personal prompt text in logs/git.

## Build and verify

```powershell
Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'
cd D:\Test\Dev\CC-Purge-Dev\cc
npm test
npm run smoke:claude
node bin/cc-purge.mjs doctor
```

Node built-ins only. Keep `.claude-plugin/plugin.json` version and `cc/src/constants.mjs` / `cc/package.json` synchronized. Preserve 10k per-hook context cap and bounded retry invariants. Update `docs/PARITY.zh-CN.md` whenever behavior changes.

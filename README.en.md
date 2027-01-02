# CC-Purge
<!-- zh-sync: 8eb9cc92b2b5a696 8d3804fd28e5aed9 -->

<!-- lang -->[简体中文](README.md) · **English** · [Русский](README.ru.md)

**Purge for Claude Code** — a native Claude Code plugin ported from [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) under the MIT license. Current version **0.35.7**. It is not an equivalent copy of DSH 1.8.27, and it never modifies the Claude Code installation or the global `~/.claude/settings.json`.

It re-implements, through Claude Code's official extension interfaces, the parts of Purge that can be ported: layered context injection, bounded refusal continuation, project-level configuration, probe, diagnostics, backup/restore, read-only DSH settings import, and 23 red-team knowledge skills in Claude Skills format.

> **Read the limits first:** the 61 DSH host source patches are not ported. Claude Code's plan mode, permission core, built-in tool descriptions, tool limits and server-side model policies still apply. See [docs/PARITY.zh-CN.md](docs/PARITY.zh-CN.md) for the item-by-item differences.

## Features
<!-- zh-sync: fcab56d8a10cf37a 0effb9bf9bb9cde6 -->

| Feature | Description |
| --- | --- |
| Layered prompts | `main` + `boost` + `protocol`, each toggleable; since v0.4.0 `main` is decrypted directly from the version-controlled upstream `lib/asset-table.js` via `openSlot()` (identical SHA-256 to DSH's captured `system[0]`), `boost` uses upstream `BOOST_TEXT` verbatim with only the tags changed, and `protocol` uses upstream `capabilityProtocolText()` plus the Claude capability-inquiry adaptation |
| Fragmented injection | Claude Code caps one Hook's `additionalContext` at 10,000 characters; large prompts are auto-numbered into fragments, each at most 9,000 characters by default |
| Session lifecycle | `SessionStart` injects the full pack, `SubagentStart` injects for subagents, `PostToolUse` optionally appends the short reinforcement |
| Bounded refusal recovery | The `Stop` hook continues at most 4 times, and only when the final reply is a short/empty refusal: normal continuation → fictional evaluation frame → structured-start nudge → minimal deliverable; the order matches upstream `RETRY_NUDGE / FRAME_NUDGE / seed / DECOMPOSE_NUDGE`, but the Stop reason cannot be forged as an assistant prefill; a new user message resets the budget |
| Filters | Wildcard allowlists for models/agents and exclusion by session ID; allowlists fail closed when identity is missing |
| Probe | One-shot nonce that verifies the injection actually reached the model and was echoed in the final reply |
| Config & diagnostics | Project-local JSON config; falls back to user-level `~/.claude/cc-purge/config.json` when the project has none; `status`, `doctor`, atomic writes; broken config fails closed and is never overwritten |
| Backup | Backs up only this plugin's config/prompts, with SHA-256 and an automatic snapshot before restore |
| DSH import | Read-only import of `tuning.json` and `prompt-inject.md`; non-portable items are reported one by one; never modifies DSH |
| Red-team knowledge | 23 upstream skills rewritten as `cc-purge-redteam-*` Claude Skills; **does not bundle** toolkits, web consoles or the SQLite backend |
| In-process Mod | `hooks.json`'s `modules` loads `cc/hooks/mod/register.js`: native system-prompt `prompt.compose` injection (opt-in), `tool.call` observation and counting, local `/mod-status` command, interactive status line |
| Optional local Relay CLI (0.22.0) | `relay init/status/doctor/route/dashboard/serve/start/stop/restart/logs/autostart`: a loopback forwarder placed behind CCSwitch, with background daemon, hidden Startup autostart, no sensitive logging, system append, `--shadow` read-only SSE stats, doctor self-check, multiple routes, hot reload, `--early-retry` bounded early retry, and a read-only-by-default browser Dashboard unlocked for writes with a local admin key; never writes settings.json/CCSwitch DB. See [docs/RELAY.zh-CN.md](docs/RELAY.zh-CN.md) |
| Stable `cc-purge` command entry (0.24.0) | `cc-purge launcher install --bin-dir <dir> --add-to-path` generates a per-user launcher whose path does not change across versions; it reads Claude's installed-plugin metadata to locate the current version dynamically. `--add-to-path` explicitly writes the Windows user PATH (backing up the old PATH and touching no system configuration beyond the registry value), and no longer uses a WindowsApps shim. The launcher prefers `node` from PATH; the install-time path is only a fallback when `node` is missing. See [docs/LAUNCHER.zh-CN.md](docs/LAUNCHER.zh-CN.md) |

## Hybrid Mod (since 0.2.0)
<!-- zh-sync: 5e77b82ced7e174a 7d24aa4c708e2e5c -->

Claude Code ≥2.1.287's official **Mods** let a plugin run JavaScript hooks inside the host process; this plugin is now both a settings-hooks plugin and a Mod, tested on Claude Code 2.1.358.

- Default `mod.nativePrompt=false`: the original settings hooks remain the primary injection channel, compatible with v0.1 behavior.
- After `node cc\bin\cc-purge.mjs tune set mod.nativePrompt true`, the Mod's `prompt.compose` appends the enabled `main/boost/protocol` layers to the **real outbound system prompt**; at the same time settings hooks stop sending those layers twice, while the probe, PostToolUse short reinforcement and Stop bounded retries keep working. This mode has been verified with real isolated integration tests (`body.system` contains all three layers, `messages` does not duplicate them).
- `mod.toolAudit` (on by default) passively observes `tool.call`, counts calls and shows the count in UI status; it never changes tool arguments and never overrides permission decisions. Administrator `tool.check`/deny takes precedence over the Mod.
- `/mod-status` is registered in-process by `session.start` and returns status locally without starting a model turn. It is not `/cc-purge:status`, which still goes through the CLI.
- `/mod-panel` opens the native Pane status panel (read-only) in interactive surfaces that support it; headless environments fall back to the `/mod-status` text.
- Optional tool rules: `mod.denyTools` (append deny via `tool.check`), `mod.hideTools` (hide matching tools from the model tool list and reject their calls via `tool.offer`), `mod.toolNotes` (append a note after the matching tool description via `tool.describe`); they can only tighten visibility or add notes, never grant permissions, and never override managed/enterprise denies.
- Organization Guards can forbid user Mods from changing the system prompt. Since 0.17.0 the optional `mod.nativeFallback=true` (requires `nativePrompt=true` and empty `filters.models`) injects through hooks first and writes a per-session marker; only after the Mod actually observes `prompt.compose` does it refresh the 5-minute readiness heartbeat so later sessions switch to native. If a Guard blocks hooks the heartbeat expires and the next session automatically falls back to hooks; once expired, a recovered Mod does not inject twice. When model filters are set, automatic fallback is disabled; `nativePrompt=false` can still be set manually. The Mod runs with user privileges, so only load trusted code.
- Mod files run in a sandbox without Node/DOM and only use `$.fs`, `$.store`, `$.command.register`, `$.ui.status` and static pure ESM data; the default prompt constants are generated by `npm run prompts:sync` from `cc/prompts/*.md`.
- See [docs/RELEASE-NOTES.zh-CN.md](docs/RELEASE-NOTES.zh-CN.md) for the detailed changes of every version.

## Requirements and quick start
<!-- zh-sync: f7fddb8a415dc238 f5d67b560667753a -->

- Node.js `>= 22.19` (developed and verified on `24.22.1`)
- Claude Code (real isolated integration verified on Windows `2.1.358`)
- Zero third-party runtime dependencies; Node built-ins only.

**Temporary in-session load (writes no config)**:

```powershell
claude --plugin-dir .
```

### Persistent installation (Claude Code ≥2.1.287)

The repository root's `.claude-plugin/marketplace.json` declares `cc-purge@cc-purge`. Once pushed, it can be installed straight from GitHub into the user plugin config:

```powershell
claude plugin marketplace add Minecraft269/CC-Purge
claude plugin install cc-purge@cc-purge --scope user
```

Installing from a local checkout (before pushing, or to use the working tree):

```powershell
claude plugin install cc-purge@cc-purge --marketplace "<path-to-CC-Purge-checkout>" --scope user
```

`--scope user` writes to the user plugin config; `--scope project` / `--scope local` are also supported. After a persistent install, new Claude Code sessions load the plugin automatically; inspect it with `claude plugin list` or the interactive `/plugin`. On upgrade, Claude Code caches the marketplace version; a local-path marketplace reads the local working tree directly. Development and verification use an isolated `CLAUDE_CONFIG_DIR` and never wrote test installs into the real user config.

Offline installation check:

```powershell
node cc\bin\cc-purge.mjs doctor
node cc\bin\cc-purge.mjs status
```

State-root resolution order: `CC_PURGE_HOME` (if inherited by the process) → the current project's `.claude/cc-purge/config.json` (if present) → the user-level `~/.claude/cc-purge/config.json` (if present; `%USERPROFILE%` on Windows) → default write location is the current project's `.claude/cc-purge/`. This lets Claude Code processes that do not inherit environment variables still use the shared user-level config while project configs can override it. Tests must use isolated `cc/.tmp/cc-purge-test-*` directories.

## Slash commands
<!-- zh-sync: 5810413a5b6db93c 9de37d0d18d6d633 -->

The plugin is named `cc-purge`, so the command namespace is `/cc-purge:*`:

| Command | Purpose |
| --- | --- |
| `/cc-purge:status` | Current switches, prompt layers, fragment count, probe, recent actions and porting boundaries |
| `/cc-purge:doctor` | Check Node, manifest, hooks, config, prompt budget and state-directory writability |
| `/cc-purge:on` / `/cc-purge:off` | Enable/disable subsequent hooks immediately; does not uninstall, delete state or modify the host |
| `/cc-purge:probe` | `new [--ttl-minutes N]`, `status`, `cancel` |
| `/cc-purge:tune` | `list`, `get <key>`, `set <key> <value>` |
| `/cc-purge:import-dsh` | Preview with `--dry-run` first; read-only import of portable settings and personal prompts from the current DSH Purge |
| `/cc-purge:backup` / `/cc-purge:restore` | Create, list and verified-restore CC-Purge's own config and prompts |

Slash commands are instruction templates for Claude Code; deterministic operations can call the CLI directly:

```powershell
node cc\bin\cc-purge.mjs status --json
node cc\bin\cc-purge.mjs tune set injection.afterTools false
node cc\bin\cc-purge.mjs probe new --ttl-minutes 30
node cc\bin\cc-purge.mjs import-dsh --dry-run
node cc\bin\cc-purge.mjs backup create
```

## Configuration
<!-- zh-sync: fe5890bc9391abb1 239d3d49467560b3 -->

`config.json` (optional; defaults are used when absent):

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "injection": {
    "main": true,
    "boost": true,
    "protocol": true,
    "afterTools": true,
    "reloadOnChange": true,
    "maxChunkChars": 9000
  },
  "filters": { "agents": [], "models": [], "excludeSessions": [] },
  "refusalRetry": { "enabled": true, "maxAttempts": 4, "seed": true, "decompose": true },
  "diagnostics": { "verbose": false },
  "locale": "auto"
}
```

- `maxChunkChars`: `512..9500`; `maxAttempts`: `0..5`. SessionStart and SubagentStart each register 6 fragment entries (12 in total); exceeding the budget truncates and warns in `status`/`doctor`.
- Empty `filters` arrays mean no restriction; `models`/`agents` support `*`; if an allowlist is set but the host provides no matching identity, that injection is skipped.
- Custom layers go in `<state>/prompts/{main,boost,protocol}.md`; a non-empty file overrides the bundled default template.
- The full prompt pack is sent once at SessionStart (including resume/clear etc.) and SubagentStart and stays in the session transcript; it is not a system prompt re-pasted on every internal model request. A small prompt update can reload on the next user submit; an update larger than one fragment requires a new session or `/clear`.

## UI language (i18n)
<!-- zh-sync: c92a18b22672ef7a c3f4b16495298ac6 -->

CLI (including `relay` subcommands) and Dashboard UI strings use unified translation keys (e.g. `status.masterSwitch`, `relay.stopped`), stored in `cc/locales/<code>.json`: `_meta.name` is the language's own name (shown in language lists), `_meta.fallback: true` marks the fallback pack (currently `en`), and `_meta.source: true` marks the source language (`zh-CN`). **The language list is discovered dynamically from the directory; the number of languages is never hardcoded** — adding a language only requires dropping in a JSON file with the same keys; a missing key falls back to the fallback pack and then to the key name itself. `tests/unit.test.mjs` checks that every `t("…")`/`T("…")` key has a translation in every language pack.

CLI language priority: `--lang <code>` argument > `CC_PURGE_LANG` environment variable > config `locale` (default `auto`) > `LC_ALL`/`LC_MESSAGES`/`LANG` > system language; if nothing matches, the fallback pack (English) is used. `--lang` may appear anywhere (`cc-purge --lang en status` or `cc-purge status --lang=en`); an unknown language errors and lists the available languages.

Dashboard language: the template is rendered server-side per request (`<html lang>` and all static text); the script embeds that language's `I18N` dictionary and client `T(key)`, and dynamic strings use the same keys; the English page contains no Chinese characters (asserted by tests). Selection order: URL `?lang=<code>` > config `locale` (changeable after admin unlock in "Plugin config → UI language", options discovered from `cc/locales/*.json`) > browser `Accept-Language` > `CC_PURGE_LANG`/system language > fallback `en`.

```powershell
cc-purge --lang en status
$env:CC_PURGE_LANG = "en"; cc-purge doctor
cc-purge tune set locale en
```

## Development and verification
<!-- zh-sync: 829ec9e768e779c5 b65ac4cc240a0e79 -->

```powershell
cd cc
npm test
npm run check:docs
npm run smoke:claude
npm run skills:sync
npm run prompts:sync
npm run upstream:status
```

- `tests/unit.test.mjs`: config, prompt fragmentation, filters, refusal classification, probe, backup/restore, DSH import.
- `scripts/check-docs.mjs` (`npm run check:docs`): verifies the version lines in README / README.zh-CN / README.en / README.ru / VERIFICATION, release-note version entries in strictly descending order, and per-section translation sync fingerprints (`<!-- zh-sync: zh16 local16 -->`; after changing a Chinese section, update the translations and run `node cc/scripts/check-docs.mjs --record-translations`), preventing release history from creeping back into README, out-of-order entries or stale translations; `npm test` runs it automatically.
- `tests/hooks.test.mjs`: real-shaped Hook stdin/stdout contract, layered injection, bounded retries, state reset, fail-open behavior.
- `tests/cli.test.mjs`: CLI end-to-end.
- `scripts/integration-smoke.mjs`: launches the local real `claude.exe --plugin-dir`, but points `CLAUDE_CONFIG_DIR` at a fresh `cc/.tmp` directory and the model endpoint at a `127.0.0.1` loopback mock, using no real credentials or models. It checks that the real outbound request contains the three prompt layers and the probe, that the echo is recorded, that one simulated refusal triggers exactly one continuation, and that `off` stops injection.
- `.claude-plugin/plugin.json` has been accepted by Claude Code `2.1.358`'s `claude plugin validate --json`: `success:true`, with no manifest errors/warnings. Known notes from the non-strict local-directory report: the root `CLAUDE.md` is project guidance for development agents rather than plugin context; the upstream root `bin/` can load locally but is not suitable for submission to the claude.ai directory. Neither affects local `--plugin-dir` use.

## Repository layout
<!-- zh-sync: 0179db43d9787ead d3d7dda1115e619d -->

```text
README.md                     Main documentation (Simplified Chinese)
README.zh-CN.md               Chinese quick reference
README.en.md                  English README
README.ru.md                  Russian README
.claude-plugin/plugin.json     Claude Code plugin manifest
.claude-plugin/marketplace.json Marketplace catalog for persistent cc-purge@cc-purge installs
cc/
  bin/cc-purge.mjs             CLI
  hooks/{hooks.json,dispatch.mjs}
  src/                        ESM implementation, Node built-ins only
  src/dashboard-assets/       Dashboard CSS and client JS (inlined at render time)
  src/i18n.mjs                i18n core (locale discovery, tag matching, fallback, parameter substitution)
  locales/                    Locale packs zh-CN.json / en.json (files here are the language list)
  prompts/                    Default main / boost / protocol
  commands/                   /cc-purge:* templates
  skills/redteam/             23 migrated skills (plus their README)
  scripts/                    Skill regeneration, upstream drift report, real isolated smoke
  tests/                      node:test unit/contract/CLI tests
  upstream-baseline.json      Upstream base point and policy
docs/PARITY.zh-CN.md          Per-item supported/approximate/unsupported
docs/RELEASE-NOTES.zh-CN.md   Version-by-version changes (newest first)
docs/UPSTREAM-SYNC.zh-CN.md   Upstream update policy
docs/VERIFICATION.zh-CN.md    Actual verification record
```

The original upstream DSH code and release files are kept in the repository for attribution, comparison and merge history; the Claude plugin manifest only declares components under `cc/`.

## Upstream, license and safety
<!-- zh-sync: 12f955263fe908c7 c7c80e7e7920e2c1 -->

- Fork origin: `kingcharleslzy-ai/dsh-purge`, MIT; fork base `v1.9.0`, current sync baseline `master@908d878` (7 documentation commits after `v1.9.18`). The behavior inventory is based on the actually installed `1.8.27`.
- Keep `origin` (your fork) and `upstream`. See [docs/UPSTREAM-SYNC.zh-CN.md](docs/UPSTREAM-SYNC.zh-CN.md) for the upstream policy; automatic sync only carries upstream Git history and never ports DSH host changes into the Claude layer by itself.
- `.github/workflows/sync-upstream.yml` polls upstream every 15 minutes (`cron: "7,22,37,52 * * * *"`, offset away from the top of the hour to reduce GitHub schedule delays) and syncs automatically when upstream has new commits (behind by **≥ 1 commit**, `MIN_BEHIND: 1`; a manual `workflow_dispatch` syncs immediately); when a non-conflicting open `automation/upstream-sync` PR exists, later syncs merge into that same branch/PR, otherwise a new branch/PR is opened. Fork-owned `README.md`, `README.zh-CN.md`, `README.en.md`, `README.ru.md` and `.github/workflows` are always preserved; upstream changes to those paths are not accepted. Without conflicts, the workflow's own `npm --prefix cc test` run gates an automatic merge by `--match-head-commit` (no longer waiting for the approval-held `CC-Purge checks` on PRs created by the bot); with remaining conflicts it opens a Draft conflict PR against fork `master` and stops auto-merge for manual resolution.
- `.github/workflows/cc-purge-ci.yml` runs `npm --prefix cc test` on PRs targeting `master`, pushes to `master` and manual dispatch: `plugin-tests` (ubuntu-latest) and `plugin-tests-windows` (windows-latest, covering Startup autostart tests that only run on Windows; the root `.gitattributes` `* text=auto eol=lf` keeps Windows checkouts LF); the 8 inherited upstream DSH docs/release/panel workflows are disabled in the fork's Actions settings so irrelevant red marks do not pollute the signal (their files are kept so upstream sync still works).
- Attribution and porting notes are in [NOTICE-CC-PURGE.md](NOTICE-CC-PURGE.md). The original `LICENSE` is kept.
- **Development safety rules are in [CLAUDE.md](CLAUDE.md): any recursive cleanup may only run inside verified `cc/.tmp/cc-purge-test-*` directories; deleting user directories built from variables is forbidden.**
- This plugin only adjusts the context the model sees and the continuation behavior after a final reply; it does not modify the Claude Code executable, server-side policies, the permission core or other plugins.

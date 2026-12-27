# CC-Purge red-team knowledge pack

This directory contains 23 Claude Code skills generated from the MIT-licensed upstream `skills/redteam/*.md` files by `cc/scripts/migrate-upstream-skills.mjs`.

- Names are prefixed with `cc-purge-redteam-` to avoid collisions with other installed skill packs.
- `$DSH_HOME` paths were rewritten to `${CC_PURGE_HOME:-.claude/cc-purge}`.
- The upstream DSH red-team web console, SQLite evidence ledger, presets, and toolkit binaries are **not** bundled or ported.
- If a skill calls a tool from `redteam/toolkit`, install and audit that tool separately. A missing binary is a local tooling gap, not a reason to pretend it ran.
- Use these workflows only within the operator's stated scope and applicable authorization.

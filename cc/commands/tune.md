---
description: Read or change validated CC-Purge settings in this project.
argument-hint: "[list | get <key> | set <key> <value>]"
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" tune $ARGUMENTS
```

Examples of keys: `enabled`, `injection.main`, `injection.boost`, `injection.protocol`, `injection.afterTools`, `refusalRetry.enabled`, `refusalRetry.maxAttempts`, `refusalRetry.seed`, `refusalRetry.decompose`, `filters.models`, `filters.agents`, `filters.excludeSessions`.
Report the CLI output. Never hand-edit `~/.claude/settings.json` for a CC-Purge tuning change.

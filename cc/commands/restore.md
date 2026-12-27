---
description: Restore CC-Purge configuration and prompts from a validated backup id.
argument-hint: "<backup-id>"
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" backup restore $ARGUMENTS
```

Report the restored id and the new pre-restore safety snapshot id. Never accept a path in place of a backup id.

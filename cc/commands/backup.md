---
description: Create, list or restore local backups of CC-Purge config and prompts.
argument-hint: "[create | list | restore <id>]"
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" backup $ARGUMENTS
```

Restore is allowed only for an explicit backup id the user asked for. The CLI validates checksums and creates a `pre-restore` snapshot before overwriting CC-Purge state. Do not use shell deletion commands for cleanup.

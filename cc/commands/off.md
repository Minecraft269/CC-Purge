---
description: Disable CC-Purge hooks immediately for new events without uninstalling anything.
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" off
```

Report that CC-Purge is disabled for new hook events. Do not delete state, backups or the plugin.

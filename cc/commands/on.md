---
description: Enable CC-Purge hooks for new events in this project (no Claude Code restart needed).
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" on
```

Report the result. This changes only CC-Purge's project-local config; it does not change host permissions, other hooks or settings.

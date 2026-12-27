---
description: Check the CC-Purge installation, hook registration, prompt budget, config and state directory.
allowed-tools: Bash(node:*)
---

Run:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" doctor
```

Report failed checks and warnings exactly. Do not repair global Claude Code settings, host binaries, permissions or other plugins. If a state directory is not writable, stop and show the diagnostic rather than choosing another arbitrary path.

---
description: Preview or import portable settings and the personal prompt from a DSH Purge installation, without modifying DSH.
argument-hint: "[--dry-run] [--dsh-home <path>]"
allowed-tools: Bash(node:*)
---

By default perform a preview first:

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" import-dsh --dry-run $ARGUMENTS
```

Show applied settings, ignored settings and warnings. Only if the user explicitly asked to import (not merely preview), run the same command without `--dry-run`. The CLI backs up existing CC-Purge state and never writes to the DSH directory. Never print the personal prompt body; report only counts and hash prefix.

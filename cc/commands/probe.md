---
description: Create, inspect or cancel a one-time nonce probe that checks whether injected context reaches the model.
argument-hint: "[new [--ttl-minutes N] | status | cancel]"
allowed-tools: Bash(node:*)
---

Run the CC-Purge CLI with the user's arguments (default to `status` when empty):

```sh
node "${CLAUDE_PLUGIN_ROOT}/cc/bin/cc-purge.mjs" probe $ARGUMENTS
```

For `new`, show the nonce and explain that the next eligible user prompt carries it and the Stop hook marks it echoed only if the final assistant text contains it verbatim. Do not fabricate an echo.

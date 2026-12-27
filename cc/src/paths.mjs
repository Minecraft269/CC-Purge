import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The self-contained Claude Code plugin package directory (`cc/`). */
export const PACKAGE_ROOT = path.resolve(HERE, "..");
/** Repository root that contains `.claude-plugin/` and `cc/`. */
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, "..");

/**
 * State is project-local by default. Hooks run with the session's cwd and an
 * optional CLAUDE_PROJECT_DIR, so unrelated Claude Code jobs are never touched.
 */
export function resolveStateRoot({ env = process.env, cwd = process.cwd() } = {}) {
  if (typeof env.CC_PURGE_HOME === "string" && env.CC_PURGE_HOME.trim()) {
    return path.resolve(env.CC_PURGE_HOME.trim());
  }
  const project = env.CC_PURGE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || cwd;
  return path.resolve(project, ".claude", "cc-purge");
}

export function statePaths(root) {
  return {
    root,
    config: path.join(root, "config.json"),
    prompts: path.join(root, "prompts"),
    sessions: path.join(root, "sessions"),
    backups: path.join(root, "backups"),
    probe: path.join(root, "probe.json"),
    audit: path.join(root, "audit.jsonl"),
    origin: path.join(root, "prompts", "origin.json")
  };
}

export function defaultPromptPath(layer) {
  return path.join(PACKAGE_ROOT, "prompts", `${layer}.md`);
}

export function statePromptPath(root, layer) {
  return path.join(root, "prompts", `${layer}.md`);
}

import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The self-contained Claude Code plugin package directory (`cc/`). */
export const PACKAGE_ROOT = path.resolve(HERE, "..");
/** Repository root that contains `.claude-plugin/` and `cc/`. */
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, "..");

/**
 * State is project-local when the project has its own config. If it does not,
 * a user-level config at ~/.claude/cc-purge/config.json is the default for all
 * projects without one. CC_PURGE_HOME always wins when inherited.
 */
export function resolveStateRoot({ env = process.env, cwd = process.cwd(), homeDir = os.homedir() } = {}) {
  if (typeof env.CC_PURGE_HOME === "string" && env.CC_PURGE_HOME.trim()) {
    return path.resolve(env.CC_PURGE_HOME.trim());
  }
  const project = env.CC_PURGE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || cwd;
  const projectRoot = path.resolve(project, ".claude", "cc-purge");
  if (!homeDir) return projectRoot;
  const userRoot = path.resolve(homeDir, ".claude", "cc-purge");
  try {
    if (projectRoot !== userRoot && !fs.existsSync(path.join(projectRoot, "config.json")) && fs.existsSync(path.join(userRoot, "config.json"))) {
      return userRoot;
    }
  } catch { /* fall back to the project root on inspection errors */ }
  return projectRoot;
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

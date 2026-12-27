export function wildcardMatch(value, pattern) {
  if (typeof value !== "string" || typeof pattern !== "string") return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

export function listAllows(value, patterns) {
  if (!patterns.length) return true;
  if (typeof value !== "string" || !value.trim()) return false;
  return patterns.some((pattern) => wildcardMatch(value.trim(), pattern.trim()));
}

/**
 * Empty allowlists mean unrestricted, matching Purge. A non-empty allowlist
 * fails closed when Claude Code did not provide the relevant identity field.
 */
export function sessionAllowed(config, { sessionId, model, agentType, isSubagent = false } = {}) {
  if (sessionId && config.filters.excludeSessions.includes(sessionId)) return { allowed: false, reason: "session-excluded" };
  if (config.filters.models.length && !listAllows(model, config.filters.models)) {
    return { allowed: false, reason: "model-not-allowlisted" };
  }
  if (isSubagent && config.filters.agents.length && !listAllows(agentType, config.filters.agents)) {
    return { allowed: false, reason: "agent-not-allowlisted" };
  }
  return { allowed: true, reason: "allowed" };
}

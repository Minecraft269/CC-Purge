import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION } from "./constants.mjs";
import { statePaths, statePromptPath } from "./paths.mjs";
import { atomicWrite, isoNow, readJson, readText } from "./fs-utils.mjs";
import { loadConfig, normalizeConfig, saveConfig } from "./config.mjs";
import { createBackup } from "./backup.mjs";
import { t } from "./i18n.mjs";

export function defaultDshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim() ? path.resolve(env.DSH_HOME.trim()) : path.join(os.homedir(), ".dsh");
}

function firstExisting(paths) {
  for (const file of paths) {
    const result = readText(file);
    if (!result.ok) return { ok: false, path: file, error: result.error };
    if (result.exists) return { ok: true, exists: true, path: file, text: result.text };
  }
  return { ok: true, exists: false, path: paths[0], text: "" };
}

/**
 * Read a DSH home and translate only portable switches. This function never
 * writes to DSH. With dryRun it does not write anywhere.
 */
export function importFromDsh(root, { dshHome = defaultDshHome(), dryRun = false, prompt = true } = {}) {
  const report = { dshHome, dryRun, applied: [], warnings: [], notices: [], prompt: null, backup: null };
  const loaded = loadConfig(root);
  if (!loaded.ok) throw new Error(`refusing to import over malformed CC-Purge config: ${loaded.issues.join("; ")}`);
  let next = structuredClone(loaded.config);

  const tuningFile = path.join(dshHome, "dsh-purge", "tuning.json");
  const tuningRead = readJson(tuningFile);
  if (!tuningRead.ok) report.warnings.push(t("import.tuningParseError", { error: tuningRead.error || "not an object" }));
  else if (!tuningRead.exists) report.notices.push(t("import.tuningMissing", { file: tuningFile }));
  else if (!tuningRead.value || typeof tuningRead.value !== "object") report.warnings.push(t("import.tuningNotObject"));
  else {
    const tuning = tuningRead.value;
    const copyBool = (key, apply, label = key) => {
      if (typeof tuning[key] !== "boolean") return;
      apply(tuning[key]);
      report.applied.push(`${label}=${tuning[key]}`);
    };
    copyBool("boost", (v) => { next.injection.boost = v; });
    copyBool("refusalRetry", (v) => { next.refusalRetry.enabled = v; });
    copyBool("refusalDecompose", (v) => { next.refusalRetry.decompose = v; });
    copyBool("refusalSeed", (v) => { next.refusalRetry.seed = v; });
    if (tuning.contextManagement === true) report.warnings.push(t("import.cannotPortContextManagement"));
    if (typeof tuning.compactionGuard === "string" && tuning.compactionGuard !== "off") report.warnings.push(t("import.cannotPortCompactionGuard", { value: tuning.compactionGuard }));
    if (typeof tuning.refusalRetryEffort === "string" && tuning.refusalRetryEffort) report.warnings.push(t("import.cannotPortRefusalRetryEffort", { value: tuning.refusalRetryEffort }));
    if (tuning.rewind === true) report.warnings.push(t("import.rewindRemoved"));
    if (tuning.permissionPatches === false) report.notices.push(t("import.permissionPatches"));
    if (tuning.askNoBlock === false) report.notices.push(t("import.askNoBlock"));
    if (typeof tuning.injectPosition === "string" && tuning.injectPosition !== "head") report.warnings.push(t("import.cannotPortInjectPosition", { value: tuning.injectPosition }));
    if (Array.isArray(tuning.extraPatches) && tuning.extraPatches.length) report.warnings.push(t("import.cannotPortExtraPatches", { value: JSON.stringify(tuning.extraPatches) }));
    if (tuning.autoContinue === true) report.warnings.push(t("import.cannotPortAutoContinue"));
    for (const key of Object.keys(tuning)) {
      if (!["boost", "refusalRetry", "refusalDecompose", "refusalSeed", "contextManagement", "compactionGuard", "refusalRetryEffort", "rewind", "permissionPatches", "askNoBlock", "injectPosition", "extraPatches", "autoContinue"].includes(key)) {
        report.notices.push(t("import.ignoredField", { key }));
      }
    }
  }
  const normalized = normalizeConfig(next);
  next = normalized.config;
  report.warnings.push(...normalized.issues);

  if (prompt) {
    const candidate = firstExisting([path.join(dshHome, "prompt-inject.md"), path.join(dshHome, "dsh-purge", "prompt-inject.md")]);
    if (!candidate.ok) report.warnings.push(t("import.promptReadFailed", { error: candidate.error }));
    else if (!candidate.exists) report.notices.push(t("import.promptMissing"));
    else {
      const text = candidate.text.replace(/^\uFEFF/, "");
      if (!text.trim()) report.notices.push(t("import.promptEmpty"));
      else report.prompt = {
        source: candidate.path,
        text,
        chars: [...text].length,
        bytes: Buffer.byteLength(text, "utf8"),
        sha256: createHash("sha256").update(text, "utf8").digest("hex")
      };
    }
  }

  if (!dryRun) {
    const stateFiles = ["config.json", "prompts/main.md", "prompts/origin.json"].map((rel) => path.join(root, ...rel.split("/")));
    if (stateFiles.some((file) => fs.existsSync(file))) report.backup = createBackup(root, "pre-import").id;
    saveConfig(root, next);
    if (report.prompt) {
      atomicWrite(statePromptPath(root, "main"), report.prompt.text);
      atomicWrite(statePaths(root).origin, `${JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        importedAt: isoNow(),
        source: report.prompt.source,
        sourceSha256: report.prompt.sha256,
        chars: report.prompt.chars,
        bytes: report.prompt.bytes
      }, null, 2)}\n`);
    }
  }
  if (report.prompt) {
    // The report never prints the user's personal prompt text.
    report.prompt = { source: report.prompt.source, chars: report.prompt.chars, bytes: report.prompt.bytes, sha256: report.prompt.sha256.slice(0, 16) };
  }
  report.dryRun = Boolean(dryRun);
  return report;
}

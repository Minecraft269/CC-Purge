import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION } from "./constants.mjs";
import { statePaths, statePromptPath } from "./paths.mjs";
import { atomicWrite, isoNow, readJson, readText } from "./fs-utils.mjs";
import { loadConfig, normalizeConfig, saveConfig } from "./config.mjs";
import { createBackup } from "./backup.mjs";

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
  if (!tuningRead.ok) report.warnings.push(`DSH tuning.json 无法解析，已跳过：${tuningRead.error || "not an object"}`);
  else if (!tuningRead.exists) report.notices.push(`未找到 DSH 调优文件：${tuningFile}；保留当前开关`);
  else if (!tuningRead.value || typeof tuningRead.value !== "object") report.warnings.push(`DSH tuning.json 无法解析，已跳过：not an object`);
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
    if (tuning.contextManagement === true) report.warnings.push("contextManagement=true 无法移植：Claude Code 官方 Hooks 不能关闭内部重复调用守卫或工具结果修剪；保持不启用");
    if (typeof tuning.compactionGuard === "string" && tuning.compactionGuard !== "off") report.warnings.push(`compactionGuard=${tuning.compactionGuard} 无法移植：仅保留原生压缩和本地诊断记录`);
    if (typeof tuning.refusalRetryEffort === "string" && tuning.refusalRetryEffort) report.warnings.push(`refusalRetryEffort=${tuning.refusalRetryEffort} 无法移植：Stop Hook 不能仅对重试切换推理档`);
    if (tuning.rewind === true) report.warnings.push("rewind=true 已无对应功能：该按钮已从 Purge 移除，也未在 Claude 版实现");
    if (tuning.permissionPatches === false) report.notices.push("permissionPatches=false 为 DSH 遗留字段；Claude 版默认不接管权限审批");
    if (tuning.askNoBlock === false) report.notices.push("askNoBlock=false 为 DSH 兼容字段，未移植");
    if (typeof tuning.injectPosition === "string" && tuning.injectPosition !== "head") report.warnings.push(`injectPosition=${tuning.injectPosition} 无法精确对应：Claude Code 的 additionalContext 不支持系统提示词排序`);
    if (Array.isArray(tuning.extraPatches) && tuning.extraPatches.length) report.warnings.push(`extraPatches=${JSON.stringify(tuning.extraPatches)} 属于 DSH 宿主补丁选择，不能映射`);
    if (tuning.autoContinue === true) report.warnings.push("autoContinue=true 无法可靠移植：Claude 版不会自动发送“继续”");
    for (const key of Object.keys(tuning)) {
      if (!["boost", "refusalRetry", "refusalDecompose", "refusalSeed", "contextManagement", "compactionGuard", "refusalRetryEffort", "rewind", "permissionPatches", "askNoBlock", "injectPosition", "extraPatches", "autoContinue"].includes(key)) {
        report.notices.push(`忽略未映射的 DSH 字段：${key}`);
      }
    }
  }
  const normalized = normalizeConfig(next);
  next = normalized.config;
  report.warnings.push(...normalized.issues);

  if (prompt) {
    const candidate = firstExisting([path.join(dshHome, "prompt-inject.md"), path.join(dshHome, "dsh-purge", "prompt-inject.md")]);
    if (!candidate.ok) report.warnings.push(`个人提示词读取失败，未导入：${candidate.error}`);
    else if (!candidate.exists) report.notices.push("未找到 DSH 个人 prompt-inject.md；保持 CC-Purge 的默认主提示");
    else {
      const text = candidate.text.replace(/^\uFEFF/, "");
      if (!text.trim()) report.notices.push("DSH prompt-inject.md 为空，未覆盖 CC-Purge 主提示");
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

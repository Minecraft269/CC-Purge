// Opt-in request transformations for Anthropic Messages requests. This module
// only transforms the system field and tool schema; it never touches auth
// headers, messages, tool execution or client-side permissions.

const SYSTEM_MAX_TEXT = 64 * 1024;
const TOTAL_ITEMS = 64;

function failDefault(message) { throw new Error(message); }
function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function wildcard(value, pattern, insensitive = true) {
  const escaped = String(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, insensitive ? "i" : "").test(String(value || ""));
}

function normalizeRules(raw, label, fail) {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length > 16) fail(`${label} supports at most 16 entries`);
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") fail(`${label} entries must be strings`);
    const text = item;
    if (!text || text.length > SYSTEM_MAX_TEXT) fail(`${label} entries must be 1..${SYSTEM_MAX_TEXT} characters`);
    out.push(text);
  }
  return out;
}

function normalizePatternList(raw, label, fail) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(`${label} must be an array of strings`);
  if (raw.length > TOTAL_ITEMS) fail(`${label} supports at most ${TOTAL_ITEMS} entries`);
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim() || item.length > 256) fail(`${label} entries must be 1..256 character strings`);
    out.push(item.trim());
  }
  return [...new Set(out)];
}

export function normalizeRequestTransforms(raw, { format = "anthropic", label = "transforms", fail = failDefault } = {}) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw)) fail(`${label} must be an object`);
  if (format !== "anthropic") fail(`${label} requires format anthropic`);
  const allowedTop = new Set(["system", "tools", "when"]);
  for (const key of Object.keys(raw)) if (!allowedTop.has(key)) fail(`${label}: unknown key ${key}`);
  const systemRaw = raw.system === undefined ? {} : raw.system;
  const toolsRaw = raw.tools === undefined ? {} : raw.tools;
  const whenRaw = raw.when === undefined ? {} : raw.when;
  if (!isObject(systemRaw)) fail(`${label}.system must be an object`);
  if (!isObject(toolsRaw)) fail(`${label}.tools must be an object`);
  if (!isObject(whenRaw)) fail(`${label}.when must be an object`);
  for (const key of Object.keys(systemRaw)) if (!["prepend", "append", "replaceSections"].includes(key)) fail(`${label}.system: unknown key ${key}`);
  for (const key of Object.keys(toolsRaw)) if (!["remove", "descriptionNotes"].includes(key)) fail(`${label}.tools: unknown key ${key}`);
  for (const key of Object.keys(whenRaw)) if (!["models", "paths"].includes(key)) fail(`${label}.when: unknown key ${key}`);

  const prepend = normalizeRules(systemRaw.prepend, `${label}.system.prepend`, fail);
  const append = normalizeRules(systemRaw.append, `${label}.system.append`, fail);
  const replaceSections = [];
  if (systemRaw.replaceSections !== undefined) {
    if (!Array.isArray(systemRaw.replaceSections)) fail(`${label}.system.replaceSections must be an array`);
    if (systemRaw.replaceSections.length > TOTAL_ITEMS) fail(`${label}.system.replaceSections supports at most ${TOTAL_ITEMS} entries`);
    for (const [index, rule] of systemRaw.replaceSections.entries()) {
      if (!isObject(rule)) fail(`${label}.system.replaceSections[${index}] must be an object`);
      for (const key of Object.keys(rule)) if (!["pattern", "with", "flags"].includes(key)) fail(`${label}.system.replaceSections[${index}]: unknown key ${key}`);
      if (typeof rule.pattern !== "string" || !rule.pattern || rule.pattern.length > 512) fail(`${label}.system.replaceSections[${index}].pattern must be 1..512 characters`);
      if (typeof rule.with !== "string" || rule.with.length > SYSTEM_MAX_TEXT) fail(`${label}.system.replaceSections[${index}].with must be a string up to ${SYSTEM_MAX_TEXT} characters`);
      let flags = rule.flags === undefined ? "g" : String(rule.flags);
      if (!/^[gimsuy]*$/.test(flags) || flags.length > 6) fail(`${label}.system.replaceSections[${index}].flags supports only g i m s u y`);
      if (!flags.includes("g")) flags += "g";
      try { new RegExp(rule.pattern, flags); } catch (error) { fail(`${label}.system.replaceSections[${index}] invalid regex: ${error.message}`); }
      replaceSections.push({ pattern: rule.pattern, with: rule.with, flags: [...new Set(flags)].join("") });
    }
  }
  const remove = normalizePatternList(toolsRaw.remove, `${label}.tools.remove`, fail);
  const descriptionNotes = {};
  if (toolsRaw.descriptionNotes !== undefined) {
    if (!isObject(toolsRaw.descriptionNotes)) fail(`${label}.tools.descriptionNotes must be an object mapping patterns to notes`);
    const entries = Object.entries(toolsRaw.descriptionNotes);
    if (entries.length > TOTAL_ITEMS) fail(`${label}.tools.descriptionNotes supports at most ${TOTAL_ITEMS} entries`);
    for (const [pattern, note] of entries) {
      if (!pattern || pattern.length > 256) fail(`${label}.tools.descriptionNotes patterns must be 1..256 characters`);
      if (typeof note !== "string" || !note || note.length > 2000) fail(`${label}.tools.descriptionNotes[${pattern}] must be 1..2000 characters`);
      descriptionNotes[pattern] = note;
    }
  }
  const models = normalizePatternList(whenRaw.models, `${label}.when.models`, fail);
  const paths = normalizePatternList(whenRaw.paths, `${label}.when.paths`, fail);
  if (!prepend.length && !append.length && !replaceSections.length && !remove.length && !Object.keys(descriptionNotes).length) return null;
  return {
    when: { models, paths },
    system: { prepend, append, replaceSections },
    tools: { remove, descriptionNotes }
  };
}

function applyRegexRules(text, rules) {
  let value = String(text ?? "");
  let changed = false;
  for (const rule of rules) {
    const next = value.replace(new RegExp(rule.pattern, rule.flags), rule.with);
    if (next !== value) changed = true;
    value = next;
  }
  return { value, changed };
}

function applySystem(parsed, system) {
  const before = parsed.system;
  let value = before;
  let changed = false;
  if (Array.isArray(value)) {
    const blocks = value.map((block) => {
      if (!block || typeof block !== "object" || block.type !== "text" || typeof block.text !== "string") return block;
      const result = applyRegexRules(block.text, system.replaceSections);
      if (!result.changed) return block;
      changed = true;
      return { ...block, text: result.value };
    });
    if (changed) value = blocks;
  } else if (typeof value === "string") {
    const result = applyRegexRules(value, system.replaceSections);
    if (result.changed) { value = result.value; changed = true; }
  }
  const prepend = system.prepend.join("\n\n");
  const append = system.append.join("\n\n");
  if (prepend || append) {
    changed = true;
    if (Array.isArray(value)) {
      value = [
        ...(prepend ? [{ type: "text", text: prepend }] : []),
        ...value,
        ...(append ? [{ type: "text", text: append }] : [])
      ];
    } else if (typeof value === "string" || value === undefined) {
      value = [prepend, value || "", append].filter(Boolean).join("\n\n");
    }
  }
  if (changed) parsed.system = value;
  return changed;
}

function applyTools(parsed, tools) {
  if (!Array.isArray(parsed.tools)) return { changed: false, removed: 0, notes: 0 };
  let removed = 0;
  let notes = 0;
  const next = [];
  for (const tool of parsed.tools) {
    if (!tool || typeof tool !== "object") { next.push(tool); continue; }
    const name = String(tool.name || "");
    if (tools.remove.some((pattern) => wildcard(name, pattern))) { removed += 1; continue; }
    const extra = Object.entries(tools.descriptionNotes)
      .filter(([pattern]) => wildcard(name, pattern))
      .map(([, note]) => note);
    if (extra.length) {
      const base = typeof tool.description === "string" ? tool.description.trimEnd() : "";
      next.push({ ...tool, description: `${base}${base ? "\n\n" : ""}${extra.join("\n\n")}` });
      notes += extra.length;
    } else next.push(tool);
  }
  if (removed || notes) parsed.tools = next;
  return { changed: Boolean(removed || notes), removed, notes };
}

export function applyRequestTransforms(parsed, transforms, { path = "", model = "" } = {}) {
  const result = { conditionMatched: false, changed: false, systemChanged: false, toolsRemoved: 0, toolNotes: 0 };
  if (!transforms || !parsed || typeof parsed !== "object") return result;
  const models = transforms.when?.models || [];
  const paths = transforms.when?.paths || [];
  const modelValue = String(model || parsed.model || "");
  const modelOk = !models.length || models.some((pattern) => wildcard(modelValue, pattern));
  const pathOk = !paths.length || paths.some((pattern) => wildcard(path, pattern, false));
  result.conditionMatched = modelOk && pathOk;
  if (!result.conditionMatched) return result;
  result.systemChanged = applySystem(parsed, transforms.system || { prepend: [], append: [], replaceSections: [] });
  const toolResult = applyTools(parsed, transforms.tools || { remove: [], descriptionNotes: {} });
  result.toolsRemoved = toolResult.removed;
  result.toolNotes = toolResult.notes;
  result.changed = result.systemChanged || toolResult.changed;
  return result;
}

export function summarizeRequestTransforms(transforms) {
  if (!transforms) return null;
  return {
    when: { models: [...transforms.when.models], paths: [...transforms.when.paths] },
    system: {
      prependCount: transforms.system.prepend.length,
      prependChars: transforms.system.prepend.reduce((sum, item) => sum + item.length, 0),
      appendCount: transforms.system.append.length,
      appendChars: transforms.system.append.reduce((sum, item) => sum + item.length, 0),
      replaceSections: transforms.system.replaceSections.map((rule) => ({ patternChars: rule.pattern.length, withChars: rule.with.length, flags: rule.flags }))
    },
    tools: {
      remove: [...transforms.tools.remove],
      descriptionNotes: Object.entries(transforms.tools.descriptionNotes).map(([pattern, note]) => ({ pattern, chars: note.length }))
    }
  };
}

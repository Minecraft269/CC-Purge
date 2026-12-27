import path from "node:path";
import { createHash } from "node:crypto";
import { PROMPT_LAYERS, MAX_SEGMENTS } from "./constants.mjs";
import { defaultPromptPath, statePromptPath } from "./paths.mjs";
import { readText } from "./fs-utils.mjs";

export function hashText(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** Read one logical layer. A non-empty project-local override wins over the packaged template. */
export function readPromptLayer(root, layer) {
  const customPath = statePromptPath(root, layer);
  const custom = readText(customPath);
  if (!custom.ok) return { ok: false, layer, error: `cannot read ${customPath}: ${custom.error}` };
  if (custom.exists && custom.text.trim()) {
    return { ok: true, layer, text: custom.text, source: "custom", path: customPath };
  }
  const builtinPath = defaultPromptPath(layer);
  const builtin = readText(builtinPath);
  if (!builtin.ok) return { ok: false, layer, error: `cannot read ${builtinPath}: ${builtin.error}` };
  if (!builtin.exists || !builtin.text.trim()) return { ok: false, layer, error: `empty prompt layer ${layer}` };
  return { ok: true, layer, text: builtin.text, source: "default", path: builtinPath };
}

export function enabledLayers(config) {
  return PROMPT_LAYERS.filter((layer) => config.injection[layer] === true);
}

export function assemblePromptPack(root, config) {
  const layers = [];
  const issues = [];
  for (const layer of enabledLayers(config)) {
    const loaded = readPromptLayer(root, layer);
    if (!loaded.ok) { issues.push(loaded.error); continue; }
    layers.push({
      layer,
      source: loaded.source,
      path: loaded.path,
      text: loaded.text,
      bytes: Buffer.byteLength(loaded.text, "utf8"),
      chars: [...loaded.text].length
    });
  }
  const text = layers.map((entry) => entry.text.trim()).filter(Boolean).join("\n\n");
  return {
    ok: issues.length === 0,
    text,
    chars: [...text].length,
    bytes: Buffer.byteLength(text, "utf8"),
    hash: hashText(text),
    layers,
    issues
  };
}

/**
 * Claude Code caps one hook additionalContext at 10,000 characters. Split a
 * large personal prompt into numbered fragments; each output stays below the
 * configured ceiling, including wrapper and footer.
 */
export function chunkPromptPack(text, { maxChunkChars = 9000, maxSegments = MAX_SEGMENTS } = {}) {
  const ceiling = Math.max(512, Math.min(9500, Number(maxChunkChars) || 9000));
  const limit = Number(maxSegments) || MAX_SEGMENTS;
  const source = [...String(text || "")];
  if (!source.length) return { chunks: [], total: 0, truncated: false };
  const perChunk = Math.max(64, ceiling - 220);
  let truncated = false;
  let selected = source;
  if (selected.length > perChunk * limit) {
    selected = selected.slice(0, perChunk * limit);
    truncated = true;
  }
  const bodies = [];
  for (let offset = 0; offset < selected.length; offset += perChunk) {
    bodies.push(selected.slice(offset, offset + perChunk).join(""));
  }
  const total = bodies.length;
  const chunks = bodies.map((body, index) => {
    const header = `<cc_purge_fragment index="${index + 1}" total="${total}">\n`;
    let footer = "\n</cc_purge_fragment>";
    if (truncated && index === total - 1) {
      footer = "\n[CC-Purge notice: source exceeded the configured fragment budget and was truncated; see status/doctor.]\n</cc_purge_fragment>";
    }
    return `${header}${body}${footer}`;
  });
  return { chunks, total, truncated };
}

/** Small reassertion used after tool calls. Default boost text is already short. */
export function tailReinforcement(root, config) {
  const loaded = readPromptLayer(root, "boost");
  if (!loaded.ok) return { ok: false, text: "", chars: 0, error: loaded.error };
  const ceiling = Math.min(config.injection.maxChunkChars, 9500);
  const points = [...loaded.text.trim()];
  const wrappedPrefix = "<cc_purge_tail>\n";
  const wrappedSuffix = "\n</cc_purge_tail>";
  const room = Math.max(64, ceiling - [...wrappedPrefix].length - [...wrappedSuffix].length);
  const body = points.length > room ? `${points.slice(0, room).join("")}\n[truncated]` : points.join("");
  const text = `${wrappedPrefix}${body}${wrappedSuffix}`;
  return { ok: true, text, chars: [...text].length };
}

export function promptSummary(root, config) {
  return enabledLayers(config).map((layer) => {
    const loaded = readPromptLayer(root, layer);
    if (!loaded.ok) return { layer, ok: false, error: loaded.error };
    return {
      layer,
      ok: true,
      source: loaded.source,
      path: loaded.path,
      bytes: Buffer.byteLength(loaded.text, "utf8"),
      chars: [...loaded.text].length,
      hash: hashText(loaded.text)
    };
  });
}

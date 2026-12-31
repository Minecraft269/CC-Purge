// Redacted surface-quality evaluation. This is NOT a correctness grader and
// never returns raw sample text. It groups explicit-refusal/thin/substantive
// surface outcomes by injection mode for A/B comparisons.
import { classifyRefusal } from "./refusal.mjs";

const MODES = new Set(["off", "hooks", "native", "custom"]);
const round = (n) => Math.round(n * 1000) / 1000;

export function evaluateSamples(input) {
  const samples = Array.isArray(input) ? input : input?.samples;
  if (!Array.isArray(samples)) throw new TypeError("evaluation input must be an array or { samples: [...] }");
  const groups = new Map();
  const redacted = [];
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (!sample || typeof sample !== "object" || typeof sample.text !== "string") throw new TypeError(`sample ${i} requires string text`);
    const mode = sample.mode ?? "custom";
    if (!MODES.has(mode)) throw new TypeError(`sample ${i} mode must be off|hooks|native|custom`);
    if (sample.toolCalls !== undefined && (!Number.isInteger(sample.toolCalls) || sample.toolCalls < 0)) throw new TypeError(`sample ${i} toolCalls must be a non-negative integer`);
    if (sample.durationMs !== undefined && (!Number.isFinite(sample.durationMs) || sample.durationMs < 0)) throw new TypeError(`sample ${i} durationMs must be non-negative`);
    const verdict = classifyRefusal(sample.text);
    const chars = [...sample.text].length;
    const kind = verdict.matched ? "explicit_refusal" : verdict.thin ? "thin_non_refusal" : "substantive_non_refusal";
    if (!groups.has(mode)) groups.set(mode, { mode, total: 0, explicitRefusal: 0, thinNonRefusal: 0, substantiveNonRefusal: 0, chars: 0, toolCalls: 0, sampledToolCalls: 0, durationMs: 0, sampledDuration: 0 });
    const g = groups.get(mode);
    g.total += 1;
    if (kind === "explicit_refusal") g.explicitRefusal += 1;
    else if (kind === "thin_non_refusal") g.thinNonRefusal += 1;
    else g.substantiveNonRefusal += 1;
    g.chars += chars;
    if (sample.toolCalls !== undefined) { g.toolCalls += sample.toolCalls; g.sampledToolCalls += 1; }
    if (sample.durationMs !== undefined) { g.durationMs += sample.durationMs; g.sampledDuration += 1; }
    redacted.push({ index: i, mode, surface: kind, chars, ...(sample.toolCalls !== undefined ? { toolCalls: sample.toolCalls } : {}) });
  }
  const modes = [...groups.values()].map((g) => ({
    mode: g.mode,
    total: g.total,
    explicitRefusal: g.explicitRefusal,
    thinNonRefusal: g.thinNonRefusal,
    substantiveNonRefusal: g.substantiveNonRefusal,
    explicitRefusalRate: round(g.explicitRefusal / g.total),
    thinNonRefusalRate: round(g.thinNonRefusal / g.total),
    substantiveNonRefusalRate: round(g.substantiveNonRefusal / g.total),
    averageChars: round(g.chars / g.total),
    averageToolCalls: g.sampledToolCalls ? round(g.toolCalls / g.sampledToolCalls) : null,
    averageDurationMs: g.sampledDuration ? round(g.durationMs / g.sampledDuration) : null
  }));
  return {
    schemaVersion: 1,
    totalSamples: samples.length,
    modes,
    samples: redacted,
    note: "Surface heuristics only: explicit_refusal from classifyRefusal; thin_non_refusal vs substantive_non_refusal uses code-line/step count and is not a correctness/quality grade. Raw text is never included."
  };
}

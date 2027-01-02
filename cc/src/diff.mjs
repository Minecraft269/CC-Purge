// Bounded line diff used by the admin backup comparison. Never throws on
// large inputs: it trims common prefix/suffix, falls back to a coarse
// remove-all/add-all block when the LCS matrix would be too large, keeps a
// small context window and caps the number of emitted lines.
const CONTEXT = 2;

export function lineDiff(oldText, newText, { maxLines = 3000, maxCells = 1500000, maxOps = 500, maxLineChars = 400 } = {}) {
  const clip = (line) => (line.length > maxLineChars ? `${line.slice(0, maxLineChars)}…` : line);
  const oldLines = String(oldText ?? "").split(/\r?\n/);
  const newLines = String(newText ?? "").split(/\r?\n/);
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1;
  let a = oldLines.slice(prefix, oldLines.length - suffix);
  let b = newLines.slice(prefix, newLines.length - suffix);
  let truncated = false;
  if (a.length > maxLines || b.length > maxLines) {
    a = a.slice(0, maxLines);
    b = b.slice(0, maxLines);
    truncated = true;
  }
  const middle = [];
  if (a.length && b.length && a.length * b.length <= maxCells) {
    const rows = a.length + 1;
    const cols = b.length + 1;
    const table = new Int32Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i * cols + j] = a[i] === b[j]
          ? table[(i + 1) * cols + j + 1] + 1
          : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { middle.push({ op: "same", text: clip(a[i]) }); i += 1; j += 1; }
      else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) { middle.push({ op: "del", text: clip(a[i]) }); i += 1; }
      else { middle.push({ op: "add", text: clip(b[j]) }); j += 1; }
    }
    while (i < a.length) { middle.push({ op: "del", text: clip(a[i]) }); i += 1; }
    while (j < b.length) { middle.push({ op: "add", text: clip(b[j]) }); j += 1; }
  } else if (a.length || b.length) {
    for (const line of a) middle.push({ op: "del", text: clip(line) });
    for (const line of b) middle.push({ op: "add", text: clip(line) });
    if (a.length && b.length) truncated = true;
  }
  const ops = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ op: "same", text: clip(oldLines[i]) });
  for (const entry of middle) ops.push(entry);
  for (let i = 0; i < suffix; i += 1) ops.push({ op: "same", text: clip(oldLines[oldLines.length - suffix + i]) });

  let added = 0;
  let removed = 0;
  for (const entry of ops) { if (entry.op === "add") added += 1; else if (entry.op === "del") removed += 1; }
  if (added === 0 && removed === 0) return { ops: [], added: 0, removed: 0, truncated: false };

  // Keep only the changed lines plus CONTEXT unchanged lines around them;
  // long unchanged runs collapse into one skip marker.
  const keep = new Array(ops.length).fill(false);
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i].op === "same") continue;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k += 1) keep[k] = true;
  }
  const compact = [];
  let skipping = false;
  for (let i = 0; i < ops.length; i += 1) {
    if (keep[i]) { skipping = false; compact.push(ops[i]); continue; }
    if (!skipping) { compact.push({ op: "skip", text: "" }); skipping = true; }
  }
  if (compact.length > maxOps) {
    const head = Math.floor(maxOps / 2);
    const tail = maxOps - head - 1;
    return { ops: [...compact.slice(0, head), { op: "skip", text: "" }, ...compact.slice(compact.length - tail)], added, removed, truncated: true };
  }
  return { ops: compact, added, removed, truncated };
}

// Read-only inventory of skills declared by the plugin manifest. Only public
// metadata is returned; SKILL.md bodies and bundled assets are not exposed.
import fs from "node:fs";
import path from "node:path";

export function parseSkillFrontmatter(text) {
  const fields = {};
  if (!text.startsWith("---")) return fields;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return fields;
  for (const line of text.slice(3, end).split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[match[1]] = value.slice(0, 1000);
  }
  return fields;
}

export function listPluginSkills(pluginRoot) {
  const root = path.resolve(pluginRoot);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")); }
  catch { return { ok: false, count: 0, items: [], error: "plugin manifest unavailable" }; }
  const declared = Array.isArray(manifest.skills) ? manifest.skills : [];
  const items = [];
  for (const relativePath of declared) {
    if (typeof relativePath !== "string") continue;
    const dir = path.resolve(root, relativePath);
    if (dir !== root && !dir.startsWith(`${root}${path.sep}`)) continue;
    let content;
    try { content = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"); }
    catch { continue; }
    const meta = parseSkillFrontmatter(content);
    items.push({
      name: String(meta.name || path.basename(dir)),
      description: String(meta.description || ""),
      path: path.relative(root, dir).replaceAll("\\", "/"),
      bytes: Buffer.byteLength(content, "utf8")
    });
  }
  items.sort((left, right) => left.name.localeCompare(right.name));
  return { ok: true, count: items.length, items };
}

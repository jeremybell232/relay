// Tagging people in comments. A comment's text stays plain ("@Sam Lee can you look?");
// beside it, `mentions` says who each @name is: [{ id, name }], the name as it was
// written, so the text still reads right if they rename themselves later.

export const MAX_MENTIONS = 20; // people tagged in one comment

const lower = (s) => s.toLowerCase();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Splits text into plain strings and { text, id } for each @name. Longer names win
// ("@Sam Lee" isn't Sam), and an @ inside a word (an email address) isn't a tag. Two
// people with the same name are taken in the order given.
export function splitMentions(text, people) {
  const byName = new Map();
  for (const p of people || []) {
    if (!p?.id || !p.name) continue;
    const k = lower(p.name);
    byName.set(k, [...(byName.get(k) || []), p.id]);
  }
  if (!byName.size) return text ? [text] : [];
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
  const re = new RegExp(`(?<![\\p{L}\\p{N}_.+-])@(?:${names})(?![\\p{L}\\p{N}_])`, "giu");
  const out = [];
  let end = 0;
  for (const m of text.matchAll(re)) {
    const ids = byName.get(lower(m[0].slice(1)));
    if (!ids) continue;
    if (m.index > end) out.push(text.slice(end, m.index));
    out.push({ text: m[0], id: ids.length > 1 ? ids.shift() : ids[0] });
    end = m.index + m[0].length;
  }
  if (end < text.length) out.push(text.slice(end));
  return out;
}

// Who a comment being sent tags: the people picked from the list, and anyone whose name
// was typed out in full (when only one person has it).
export function findMentions(text, picked, people) {
  const taken = new Set(picked.map((p) => lower(p.name)));
  const count = {};
  for (const p of people) count[lower(p.name)] = (count[lower(p.name)] || 0) + 1;
  const known = [...picked, ...people.filter((p) => !taken.has(lower(p.name)) && count[lower(p.name)] === 1)];
  const out = new Map();
  for (const part of splitMentions(text, known)) if (part.id && !out.has(part.id)) out.set(part.id, { id: part.id, name: part.text.slice(1) });
  return [...out.values()].slice(0, MAX_MENTIONS);
}

export const validMentions = (v) =>
  Array.isArray(v) && v.length <= MAX_MENTIONS &&
  v.every((m) => m && typeof m === "object" && typeof m.id === "string" && /^[\w-]{1,64}$/.test(m.id) && typeof m.name === "string" && m.name.length > 0 && m.name.length <= 200);

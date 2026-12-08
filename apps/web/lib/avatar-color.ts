// Multiplayer colours: each person gets one of these, picked from their email, so they
// look the same everywhere (account menu, sharing dialogs, team settings) and on every
// device. All of them keep white initials readable (contrast 4.5:1 or more).
const PALETTE = [
  "#0f5c4a", // green
  "#2563eb", // blue
  "#7c3aed", // violet
  "#be185d", // pink
  "#dc2626", // red
  "#b45309", // amber
  "#0f766e", // teal
  "#4f46e5", // indigo
  "#c2410c", // orange
  "#15803d", // leaf
  "#9333ea", // purple
  "#0369a1", // sky
];

export function avatarColor(key: string): string {
  let h = 2166136261; // FNV-1a
  for (const c of key.trim().toLowerCase()) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
  return PALETTE[(h >>> 0) % PALETTE.length];
}

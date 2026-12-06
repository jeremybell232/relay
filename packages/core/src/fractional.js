// Ordering keys (fractional indexing): a string that sorts between two others, so
// reordering one item touches only that item. Keys use base-62 digits and compare
// with plain string comparison (< and >), never localeCompare. A key never ends in
// "0", which keeps there always being room before it.

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const mid = (i, j) => Math.floor((i + j) / 2);

// A key strictly between a and b (either may be null for "open-ended").
export function keyBetween(a = null, b = null) {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);
  // Appending or prepending (the common cases) steps the last digit, so a long run of
  // them grows keys by one character per ~30 steps rather than one per ~6.
  if (a !== null && b === null) {
    const d = DIGITS.indexOf(a.at(-1));
    return d < DIGITS.length - 1 ? a.slice(0, -1) + DIGITS[d + 1] : a + DIGITS[mid(0, DIGITS.length)];
  }
  if (a === null && b !== null) {
    const d = DIGITS.indexOf(b.at(-1));
    return d > 1 ? b.slice(0, -1) + DIGITS[d - 1] : b.slice(0, -1) + "0" + DIGITS[mid(0, DIGITS.length)];
  }
  let out = "";
  for (let i = 0; ; i++) {
    const lo = a !== null && i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const hi = b !== null && i < b.length ? DIGITS.indexOf(b[i]) : DIGITS.length;
    if (lo === hi) {
      out += DIGITS[lo];
      continue;
    }
    const m = mid(lo, hi);
    if (m > lo) return out + DIGITS[m];
    // lo and hi are adjacent: keep a's digit and look for room further along.
    out += DIGITS[lo];
    if (b !== null && i < b.length && hi - lo === 1) b = null; // anything after a's prefix now sorts below b
  }
}

// n keys in order between a and b, spread out (by bisection) so they stay short.
export function keysBetween(a, b, n) {
  if (n <= 0) return [];
  const c = keyBetween(a, b);
  const left = Math.floor((n - 1) / 2);
  return [...keysBetween(a, c, left), c, ...keysBetween(c, b, n - 1 - left)];
}

export const byKey = (x, y) => (x.sortKey < y.sortKey ? -1 : x.sortKey > y.sortKey ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

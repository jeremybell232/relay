// The fontconfig file for cloud pictures: Chromium's own fonts plus ours (fonts/), with
// the font names snapshots usually ask for pointed at the closest one we have.
const ALIASES: [string[], string[]][] = [
  [
    ["sans-serif", "system-ui", "-apple-system", "BlinkMacSystemFont", "ui-sans-serif", "SF Pro", "SF Pro Text", "SF Pro Display", "Segoe UI", "Helvetica Neue", "Helvetica", "Arial", "Roboto", "Ubuntu", "Cantarell", "Geist", "Inter Variable", "InterVariable"],
    ["Inter"],
  ],
  [["monospace", "ui-monospace", "SFMono-Regular", "SF Mono", "Menlo", "Monaco", "Consolas", "Liberation Mono", "Courier New", "Courier", "Geist Mono"], ["JetBrains Mono"]],
  [["serif", "ui-serif", "Georgia", "Times New Roman", "Times", "New York", "Iowan Old Style"], ["Noto Serif"]],
  [["emoji", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"], ["Noto Emoji"]],
];
// Tried after the preferred font for any character it lacks (✓, ★, arrows, emoji…).
const FALLBACKS = ["Noto Sans Symbols 2", "Noto Sans Symbols", "Noto Emoji", "Open Sans"];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export function fontConfig(dirs: string[], cacheDir: string) {
  const aliases = ALIASES.flatMap(([names, prefer]) =>
    names.map(
      (n) =>
        `  <alias binding="same"><family>${esc(n)}</family><prefer>${[...prefer, ...FALLBACKS].map((f) => `<family>${esc(f)}</family>`).join("")}</prefer></alias>`,
    ),
  );
  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
${dirs.map((d) => `  <dir>${esc(d)}</dir>`).join("\n")}
  <cachedir>${esc(cacheDir)}</cachedir>
${aliases.join("\n")}
</fontconfig>
`;
}

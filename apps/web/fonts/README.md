# Fonts for cloud pictures

Headless Chromium on Vercel (`@sparticuz/chromium`) ships only Open Sans, so snapshots
that use the fonts on your computer would be pictured in a fallback font, with symbols
like ✓ missing. `lib/pictures.ts` adds these, and maps common UI font names to them
(see `lib/font-config.ts`): system-ui / SF / Segoe UI → Inter, monospace → JetBrains
Mono, serif → Noto Serif, emoji → Noto Emoji (black and white: the colour one is 24 MB),
plus Noto Sans Symbols 1 and 2 for anything else.

All are under the SIL Open Font License 1.1 (`licenses/`), from
https://github.com/google/fonts (`ofl/inter`, `ofl/jetbrainsmono`, `ofl/notoserif`,
`ofl/notosanssymbols`, `ofl/notosanssymbols2`, `ofl/notoemoji`).

Not covered yet: Chinese, Japanese and Korean (Noto Sans CJK is 16 MB+ per language).

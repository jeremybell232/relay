---
description: "Give relay snapshots descriptive names from what each page shows and what its annotations say. Use when the user types /relay:rename-snapshots (or /rename-snapshots), or asks to rename, name or tidy up the names of their relay snapshots. By default only renames snapshots with generic names; add 'all' to rename every one."
---

# rename-snapshots

Names relay snapshots after what they show, so the canvas's frame list reads like a set of
states ("Employees · Filters open", "Checkout · Card declined") instead of a column of page
titles. `<base directory>` is this skill's folder, shown as "Base directory for this skill" when
it loads. Add `--dir <project>` to both commands if this session isn't opened in the project.

1. **Read the snapshots** (one call):
   ```bash
   node "<base directory>/relay.mjs" snapshots
   ```
   It prints JSON with a compact summary of every snapshot: its current `name`, whether that
   name is `generic` (none, just the page title, a placeholder, or shared with another
   snapshot), its canvas `page`, its `url` path, and what the frozen page shows: `title`,
   `headings`, `active` (selected tabs, nav items, rows), `dialogs` (open drawers, modals,
   menus), `buttons`, `fields` (input values and placeholders), a little `text`, and its
   `annotations` (the notes on it, with the element each is on). Don't open the HTML files.

2. **Choose names.** Rename only snapshots with `generic: true`, unless the user said "all" (or
   names particular ones). Leave names someone wrote by hand alone.
   - Short, about 2 to 5 words, at most about 40 characters. Pattern: `Screen · state`, where
     the screen comes from the main heading or title (drop the app name and separators like
     "· Checklists") and the state is what makes this snapshot different: an open dialog or
     drawer and what's in it, the active tab or filter, the selected row, an error or empty
     state, a filled form, a mobile or tablet `viewport`.
   - Compare snapshots of the same screen and name each by its difference. If two really are
     the same, number them ("· 2").
   - Annotations say what the snapshot is about: if notes discuss a specific problem, the name
     can say so ("Groceries · Badge colour issue").
   - Sentence case, no quotes, no trailing punctuation, no dates or ids.

3. **Apply them** by writing `{ "<id>": "<new name>", ... }` to a temporary JSON file (in the
   scratchpad, if this session has one) and running:
   ```bash
   node "<base directory>/relay.mjs" rename <file>
   ```
   It renames through the running relay, so open canvases update at once (or edits the
   snapshot records if relay isn't running), and prints what it renamed and anything that
   failed. Renaming is undoable on the canvas only if done there; this isn't, so say what
   changed.

4. **Reply** with a short list, `old → new`, one line each, and a count of snapshots left as
   they were. Pass on any failures.

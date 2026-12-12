# relay

Snapshot states of the page you're building on localhost, then lay them out and annotate them on an
infinite canvas. No dependencies, no build step, nothing committed.

```
npm link                      # once, from this folder: puts `relay` on your PATH
cd ~/my-project && relay      # → http://localhost:4400, saves to ./<project>.relay/
```

Add this to the page while developing:

```html
<script src="http://localhost:4400/relay.js" defer></script>
```

A small toolbar appears in the bottom-right corner: a drag grip, the page picker, a name field,
**Snap**, the screen sizes and a button that opens the canvas.
- **Snap** (or **⌥⇧S**) saves the page as it is now, with the optional name you typed.
- The screen-size buttons switch between **desktop** (the page itself), **tablet** (768 × 1024) and
  **mobile** (390 × 664, an iPhone's visible browser area). Tablet and mobile show the page at that size
  in a device frame, and snapshots capture it at that size.
- Drag the grip to move the toolbar; it settles in whichever corner you throw it towards.
- If relay isn't running, the script tag fails quietly.

The page picker at the start of the toolbar chooses which canvas page snapshots go to. It's a
combobox: type to filter your pages, or type a new name and choose **Add "…"** (the add option stays
disabled until you've typed something). It always shows a page: leaving it without choosing puts the current page back,
until you pick one it follows the page open on the canvas, and your pick is remembered.
If the canvas is open, it switches to that page to show the new snapshot.

## Try it on the demo app

```
npm run demo                  # checklist app → http://localhost:5180, relay → http://localhost:4400
```

`example/` is a small checklist app with several lists, filters, a detail drawer and empty states, so
there are plenty of states to snapshot. Its snapshots are saved to `example/example.relay/`. Use
**Reset demo data** in the app's sidebar to start over.

## Claude Code

relay comes as a Claude Code plugin with four commands, **`/relay:relay-on`**, **`/relay:relay-off`**,
**`/relay:rename-snapshots`** and **`/relay:snap-simulator`**. You need Node
18 or newer.

1. **Add relay's marketplace.** In Claude Code, run `/plugin marketplace add jeremybell232/relay`. In the
   Claude app, go to **Settings → Plugins** and add `jeremybell232/relay` as a source.
2. **Install it.** Run `/plugin install relay@relay`, or click **Install** on Relay in the app.
3. **Turn on automatic updates.** Every push to this repo is a new version, and this step means you
   get them without doing anything. It's off by default for plugins from outside Anthropic, and only
   you or your organization admin can turn it on.
   - **Claude app:** open relay's source settings and turn on **Sync automatically**. For an
     organization, this is in **Organization settings → Plugins & skills**.
   - **Claude Code:** `/plugin` → **Marketplaces** → **relay** → **Enable auto-update**. When it says
     the plugin was updated, run `/reload-plugins` or start a new session.

If you skip step 3, `/relay:relay-on` tells you when a newer version is out (it checks GitHub at most once a
day). Update with **Settings → Plugins → Relay → Update**, or `/plugin` → **Installed** → **relay** →
**Update now**.

- `/relay:relay-on` puts the toolbar on your project's pages, starts relay, and replies in a line.
- Ask Claude to "snap" a state and it takes the snapshot for you.
- `/relay:relay-off` removes everything again.
- `/relay:rename-snapshots` names your snapshots after what they show ("Employees · Filters open"),
  from each page's headings, active tab, open dialog and so on, plus its annotations. It only renames
  ones with generic names (just the page title, or none) unless you say "all", and open canvases
  update straight away.
- `/relay:snap-simulator [name]` snaps the iOS Simulator's screen onto the canvas, for apps that
  aren't web pages (Flutter, SwiftUI, React Native). It shows at the phone's size in points, labelled
  with the device, and you can comment on it like any snapshot. macOS with Xcode only.

**Working on relay itself?** Link the skills instead, so edits apply straight away. You also get the
shorter `/relay`, `/relay-off`, `/rename-snapshots` and `/snap-simulator`:

```
ln -s "$PWD/skills/relay-on" ~/.claude/skills/relay
ln -s "$PWD/skills/relay-off" ~/.claude/skills/relay-off
ln -s "$PWD/skills/rename-snapshots" ~/.claude/skills/rename-snapshots
ln -s "$PWD/skills/snap-simulator" ~/.claude/skills/snap-simulator
```

`/relay:relay-on` puts the toolbar on every page of the project with as few edits as possible:

| Project | Where the toolbar goes |
|---|---|
| Next.js | `app/layout` (app router) or `pages/_document` (pages router) |
| Astro | every layout/page in `src/` that renders `<body>` |
| SvelteKit | `src/app.html` |
| Remix / React Router | `app/root` |
| Vite, CRA and other single-page apps | `index.html` |
| Plain HTML sites | every page with a `</body>`, in all folders |

Pages are found with git's file list, so ignored folders are skipped, as are `node_modules`,
build output and HTML fragments. Every insertion is dev-only and wrapped in `relay:start`/`relay:end`
markers. Running `/relay:relay-on` again picks up new pages, and `/relay:relay-off` removes every insertion,
leaving the files exactly as they were. Nuxt has no shared HTML file, so it needs the script added to
`nuxt.config` by hand.

All of this is done by `skills/relay-on/relay.mjs` in one run of about 0.25 seconds, including starting
relay in the background, so `/relay:relay-on` is a single command and a one-line reply. `/relay:relay-off` stops
that background relay again. `off` hides the toolbar on open pages immediately and only touches the
relay that belongs to the current session, so other projects' relays and the demo keep running. You can run it yourself too:

```
node skills/relay-on/relay.mjs add    # insert the dev-only toolbar, start relay
node skills/relay-on/relay.mjs off    # remove it again (just this session's relay)
```

## What a snapshot is

A frozen copy of the page's HTML, not a screenshot:

- live form values, checkboxes, selects, `<canvas>` pixels, open shadow roots and the scroll position
  of scroll boxes inside the page are kept
- window-height units (`vh`, `dvh`, `vmin`, …) are frozen to the pixel sizes they had, so a
  "full-screen" section keeps its height on the full-length card
- every stylesheet is kept as written (a `<style>`'s contents, or the stylesheet file), with `@import`
  inlined and relative `url()`s resolved. Only when a page has changed its styles from script (CSS-in-JS)
  is the browser's view of the rules used instead. (Writing every sheet back out through the browser
  loses declarations such as `background: var(--x); background-clip: padding-box;`, which Chrome
  turns into empty values, so snapshots taken before this fix can be missing some backgrounds.)
- same-origin images, background images and fonts are stored inline as data URIs, so a snapshot still
  renders after the dev server stops
- hover and focus are kept: whatever is under the mouse (`:hover`) or has focus (`:focus`,
  `:focus-visible`, `:focus-within`) when you snap stays that way in the snapshot, so a hovered link
  stays underlined. Snap with **⌥⇧S** while hovering, since clicking **Snap** moves the mouse onto the
  toolbar
- scripts and `on*` handlers are removed, and the server also serves snapshots with `script-src 'none'`

Not captured: `:active` (pressed) states, cross-origin iframe contents (shown as a placeholder), and stylesheets
that can't be read cross-origin (these stay linked, which is how Google Fonts keeps working).

## Canvas

The toolbar at the bottom has the tools (**Move**, **Hand**, **Annotate**), **Tidy up**, the
light/dark switch and the zoom level.

| | |
|---|---|
| Scroll, **H** (Hand) and drag, or hold space and drag | pan |
| ⌘-scroll / pinch | zoom |
| **V** (Move) | select and move snapshots and annotations; drag on empty canvas to select several, Shift-click (or ⌘-click) to add or remove one, and drag any selected snapshot to move them all |
| **Y** | annotate the element you click (only elements inside a snapshot); Enter saves, Shift+Enter adds a line (double-click to edit) |
| double-click a snapshot | scroll inside the frozen page (Esc to leave) |
| **F** | zoom to the selection, or to everything if nothing is selected |
| Esc | clear the selection and go back to Move |
| **Tidy up** (toolbar) or ⌃⌥T | with 2+ snapshots selected: line them up in rows (tops aligned, even spacing with room for annotations), from the selection's top-left; one ⌘Z undoes it |
| ⌫, or right-click → Delete | delete the selected annotation or snapshots, immediately |
| ⌘D (or right-click → Duplicate) | duplicate the selected snapshots with their annotations, right beside them (again to carry on along the row) |
| ⌘C / ⌘X / ⌘V (or right-click → Cut, Copy) | copy or cut the selected snapshots with their annotations; paste into the middle of the view, arrangement kept (again without moving the view nudges each one down and right; the first paste after a cut moves the originals) |
| right-click a snapshot → Rename | rename it (in the sidebar, which opens if hidden) |
| double-click a snapshot's name | rename it in place |
| ⌘. (Ctrl+. on Windows) | hide the sidebar, toolbar and buttons so only the canvas shows; again to bring them back |
| ⌘Z / ⇧⌘Z (or ⌘Y) | undo / redo (Ctrl on Windows): annotations, moves, deletes, pastes and duplicates, renames, tidying, reordering, and pages. Undo only takes away what you did in this tab: changes made meanwhile in another tab (a move, a rename, a new snapshot from the toolbar) stay. |

Annotations work like Figma's. Each one is a card in a column just outside the snapshot, on the side
of the frame its element is closer to, joined to it by a thin dashed grey line. The line ends in a small dot on the
element's edge facing the card. Lines are straight whenever the card can sit level with its element.
When there isn't room, the line turns 90° in the gap beside the snapshot, with rounded corners.
Hovering a card outlines its element in thin blue. Cards scale with the canvas up to 80% zoom, then
hold their size on screen so they never get oversized.
- Cards are placed automatically; they aren't dragged. In each column they sort top to bottom by
  their element and never overlap. The layout redoes itself as you type, move the snapshot, or
  scroll inside it.
- Drag the dot onto another element to re-attach it.
- Right-click an annotation card and choose **Delete**, or select it and press ⌫. ⌘Z brings it back.
- Short notes hug their text; long ones wrap at 280px.

With the Annotate tool, hovering outlines the element and shows its tag (`button#clear`, `li.item`). Deleting a snapshot deletes the annotations attached to it.

The canvas has a light mode (`#F5F5F5`) and a dark mode (`#313131`). Switch with the sun/moon button
in the toolbar. The choice is saved with the canvas, and until you pick one it follows your system
setting. Annotation cards and the canvas controls switch with it.

Each card shows the whole page at full height, including everything you'd have to scroll to.
Scroll boxes inside the page, such as a long list, keep the scroll position they had. Double-click a
card to scroll them.

New snapshots appear immediately. Snapshots of the same URL go in the same row; a new URL starts a
new row.

Several canvas tabs on one project stay in step: a change in one (moving a frame, renaming a
page, adding a note) shows in the others within a moment, and two tabs editing at once keep
both changes. If relay restarts or the laptop sleeps, open canvases catch up when they reconnect.

### Pages

The panel on the left works like Figma's. It shows the project, its **Pages**, and the frames on the
page you're viewing.
- The canvas starts with **Page 1**. **+** adds a page and puts its name straight into edit mode.
  Double-click a page to rename it.
- Each page has its own snapshots, annotations and view. New snapshots land on the page picked in the
  toolbar, which follows the page you're viewing until you pick one.
- Click a frame in the list to select it (the view stays put; press **F** to zoom to it); Shift-click
  or ⌘-click adds or removes one. Hovering a frame outlines its snapshot on the canvas, and hovering a
  snapshot highlights its frame.
- Each frame's chevron shows its HTML underneath, as a tree (in the sidebar's own style): hover a
  line to outline that element on the canvas, and click it to annotate that element (with any tool).
  Annotating works either way round: clicking an element on the canvas with the Annotate tool
  selects its line in the tree, and selecting an annotation selects its element there too. With the
  Annotate tool, just pointing at an element expands its frame and reveals the line.
- The panel button hides the sidebar; the button in the top-left corner brings it back.
- Drag the sidebar's right edge to resize it (200–420px, remembered); double-click the edge to reset it.
- **Links:** `#page=<id>` opens a page and `#snap=<id>` opens a snapshot's page and zooms to it
  (right-click a page or snapshot → **Copy link**, or the link button at the top of the sidebar: the selected
  snapshot, or the current page if none is selected). The address follows the page you're on, so back
  and forward step between pages. A `localhost` link works on a machine running relay for the
  project; to share, send `canvas.html` with the same `#…` on the end (it opens there, or hands the
  link on to the live canvas if relay is running).
- Drag a page or a frame to reorder the list (a blue line shows where it lands; ⌘Z undoes it).
  Reordering frames changes only the list, saved per page; the snapshots stay put on the canvas.
- Right-click a page or a frame for **Rename** and **Delete**, or double-click either to rename it. Deleting a page deletes its snapshots
  (to the trash) and annotations; ⌘Z brings it all back. The last page can't be deleted.
- Canvases from before pages open with everything on Page 1.

## Performance

A snapshot is a whole page, and a canvas of dozens of live pages lags. So the canvas shows a
picture of each snapshot and only turns the ones you're looking at closely into live pages:
- **Live:** on screen at 50% zoom or more (up to 6, nearest the middle first), the one you're
  scrolling inside, and the one under the pointer with the Annotate tool. Everything else is a
  picture, and snapshots off screen aren't drawn at all.
- **Switching:** while you pan or zoom, the canvas moves as one image. Once it stops, pictures and
  live pages swap, and text is redrawn sharp. A live page replaces its picture only once it has
  loaded, so nothing flashes.
- **Pictures:** relay takes them with the Chrome already on your machine, in the background
  (headless, in a throwaway profile, closed when idle). A new snapshot gets its picture within a
  second or two, and older snapshots get theirs the first time relay starts after updating. Chrome,
  Chromium, Edge or Brave are found automatically; set `RELAY_CHROME` to use another. Without one
  (or on Node older than 22), there are no pictures and snapshots stay live pages, as before.
- **Annotations:** each remembers its element's position, so it draws correctly over a picture.

Measured with 50 snapshots of a large data table (1710px wide, ~170KB each), compared with every
snapshot live: zooming at 10% went from 25fps with 230ms hitches to a steady 60fps, panning lost its
220ms hitches, and the canvas went from 58 live pages to none when zoomed out (3 at 100%).

## Files

Relay saves into a folder named after the project it runs in, in that project's root, so
`~/code/checklists` gets `~/code/checklists/checklists.relay/`. Older `.relay/` folders are moved
over automatically.
- **Opening the canvas:** open **`canvas.html`** in that folder.
  - If relay is running for the project, it switches to the live, editable canvas.
  - If it isn't, the file still shows every snapshot and annotation, view only, with the command to
    start relay.
  - Relay rewrites the file whenever the canvas changes, and it's self-contained, so you can send it
    to someone.
- **Not outside a project:** relay won't run from your home folder, Desktop, Documents or Downloads,
  so it never leaves a canvas folder there.
- **Port:** each project keeps its own. `relay` uses the port in the project's toolbar snippet, and
  `/relay:relay-on` picks the first free one.

```
<project>.relay/canvas.html       open this: live canvas if relay is running, otherwise view only
<project>.relay/.gitignore        "*": the folder ignores itself, and no tracked file is touched
<project>.relay/canvas.json       theme and pages; each page has its camera, card positions, list order and annotations
<project>.relay/snaps/<id>.html   frozen page
<project>.relay/snaps/<id>.json   url, title, label, viewport, scroll position, time, page height
<project>.relay/snaps/<id>.webp   picture of the page, shown when zoomed out (see Performance)
<project>.relay/trash/           deleted snapshots, kept a week so undo can bring them back
<project>.relay/relay.log         when and why each snapshot went to the trash (undo, delete, cut, page deleted)
```

Options: `relay --port 4401 --dir ../other-project --open`.

A running relay restarts itself when its own code changes (a plugin update, a `git pull`), on the same
port and folder, so it never serves old server code next to new page and canvas code. Open canvases
and toolbars reconnect by themselves.

## Relay cloud (in progress)

Team projects live in relay cloud (`apps/web`): a shared canvas that updates live for everyone on it. To use it from this computer:

```bash
relay login      # opens your browser; approve, and the CLI is signed in
relay whoami     # who you're signed in as
relay projects   # your teams and their projects
relay logout     # sign out; the token stops working
```

The token is kept in `~/.config/relay/auth.json` (Windows: `%APPDATA%\relay\auth.json`), readable only by you. `relay login --cloud <url>` signs in to another relay cloud, such as a local `npm run dev` in `apps/web`.

### Snapping into a team project

```bash
cd checklists
relay link            # pick a project (or: relay link <project-id>)
relay unlink          # back to checklists.relay/
```

Once a folder is linked, its toolbar works as before, but snapshots go to the cloud project: the page uploads straight to storage, appears on everyone's canvas, and its picture follows a moment later (taken by your Chrome, as locally). The toolbar's page picker shows the cloud project's pages, and its canvas button opens the cloud project. Offline or signed out, snapshots wait in `<project>.relay/outbox/` and upload, oldest first, as soon as relay can reach the cloud again. Snapshots already in `<project>.relay/` stay where they are.

Links are per computer, kept in `~/.config/relay/projects.json`.

### Snapping from a website, without the CLI

Add the toolbar from relay cloud to a site you're building (staging, a preview deploy, or localhost):

```html
<script src="https://relayhandoff.design/relay.js" defer></script>
<!-- optional: data-project="<project-id>" preselects the project -->
```

The first snap opens a **Connect relay** popup on relay cloud: sign in, pick the project, and the toolbar gets a capture token for it. A capture token only adds snapshots and pages to that one project, only from that site (its origin), and lasts 12 hours; then the next snap asks again. The page uploads straight to storage and the picture is taken in the cloud. "Switch project" at the bottom of the page picker connects to another one.

It needs an https (or localhost) page, pop-ups allowed for the site, and a Content-Security-Policy (if the site sets one) that lets the page load `relayhandoff.design` scripts and connect to `relayhandoff.design` and the storage host. For sites you can't change, use the browser extension.

### The browser extension

`apps/extension` is a Chrome (and Edge) extension that brings the toolbar to any site, including ones you don't control, behind a login, or with a strict Content-Security-Policy. Click its button (or press <kbd>⌥⇧R</kbd>) to show or hide the toolbar on the page you're on.

- **Connecting:** the first snap opens the same Connect window; relay cloud hands the capture token straight to the extension, which keeps it (not the site). It lasts 30 days, or until you disconnect on the extension's page.
- **Other sites' files:** stylesheets, fonts and images from CDNs are fetched by the extension and copied into the snapshot. That needs the optional "all sites" permission, which the extension's welcome page asks for; without it, files that don't allow it (CORS) are left as links and may be missing from the snapshot.
- **Asking first:** the first snap from each site asks before anything is uploaded. Password fields are never copied.
- **Not yet:** cross-origin iframes are shown as placeholders.

Build it and load it from `chrome://extensions` → Developer mode → **Load unpacked**:

```bash
node apps/extension/build.mjs                                            # → apps/extension/dist (relayhandoff.design)
node apps/extension/build.mjs --cloud http://localhost:3100 --out dist-dev   # a local relay cloud
```

### Moving a local project to the cloud

```bash
relay upload                  # to the project this folder is linked to
relay upload <project-id>     # or another one (the folder is then linked to it)
```

It copies everything in `<project>.relay/`: snapshots with their pictures, pages, where everything sits, and notes. First it shows what will be uploaded, including which sites the snapshots were captured from, and asks before sending anything (`--yes` skips the question). Pages whose names the cloud project already uses get the folder's name added. It's safe to run again: only what's new is added. Your local copy is left as it is, with a `MOVED.json` noting where it went.

## Development

```
npm test        server API, canvas (in headless Chrome) and core tests; no dependencies to install
npm run demo    the checklist demo app on :5180 with relay on :4400
```

How the pieces fit:
- **`packages/core`** is the data model shared by everything: pages, placements (where a snapshot
  sits), snapshots and annotations, changed only by **edit ops** (create, patch, delete, restore).
  It also has undo (each op's inverse), ordering keys, the replica a client keeps (confirmed state
  plus its own unconfirmed ops), and the conversion to and from `canvas.json`'s page-shaped format.
  Plain ES modules: Node and the browser load them unbuilt.
- **The server** (`bin/relay.js`, with `packages/server`) keeps the project in memory, applies ops
  in one order, writes `canvas.json`, and sends ops to open canvases as events
  (`GET /api/state`, `GET`/`POST /api/ops`, `/api/events`).
- **The canvas** (`canvas/`) edits its page-shaped view as before; saving turns the change into ops.
  It reaches its project only through a **store** (`canvas/store-local.js` documents the
  interface), so the same canvas can run against the local server, or against another backend that
  a host page provides as `window.RELAY_STORE`.

This is groundwork for team projects in the cloud, a web app and a desktop app for Mac and Windows.


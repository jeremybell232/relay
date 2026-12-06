---
description: "Snap the iOS Simulator's screen onto the relay canvas, for apps that aren't web pages (Flutter, SwiftUI, React Native). Use when the user types /relay:snap-simulator (or /snap-simulator), or asks to snap, capture or add the simulator, the iPhone, the phone screen or the app's current screen to relay."
---

# snap-simulator

Takes a screenshot of the running iOS Simulator and adds it to this project's relay canvas as
an image snapshot, shown at the phone's size in points (a 1206×2622 screenshot at 3× shows as
402×874). The card shows the device ("iPhone 18 Pro · iOS 27.2") where a page snapshot shows
its address. Starts relay for this project if it isn't running.

It also reads the app's elements (buttons, rows, text, fields, with their labels and
positions) through relay's simulator probe, a small Xcode UI-test runner. Comments then pin
to an element ("Button · Sign in") and the canvas outlines it on hover, as on web snapshots.
The first snap on a Mac builds the probe (about 15 s) and starts it (about 20 s); after
that it stays running and a snap takes a second or two. If the probe can't run, the snap
goes without elements (comments pin to a spot) and `notes` says why. `--no-elements`
skips it.

`<base directory>` is this skill's folder, shown as "Base directory for this skill" when it loads.

## Snap

The argument is an optional name for the snapshot, like a screen and its state
("Checkout · Card declined"). **One tool call, then a one-line reply.**

```bash
node "<base directory>/relay.mjs" sim [name] [--full] [--device "<name or udid>"] [--page "<canvas page>"]
```
- `--full` captures the whole scrolled screen, not just what fits: the probe scrolls the
  screen's main list down, stitches each step into one tall picture (fixed bars stay once,
  at the top and bottom), and scrolls back. Use it when the user asks for the full page,
  the whole screen or everything below the fold. It needs the probe, and takes a few
  seconds more; the output's `full.steps` says how many scrolls it took.
- Add `--dir <project>` if this session isn't opened in the project.
- `--device` only when several simulators are running (the output's `notes` will say so).
- `--page` takes a canvas page's name or id; without it the snap lands on the current page.
- `--scale <n>` overrides the screen scale read from the device type; rarely needed.

It prints JSON: `ok`, `id`, `label`, `device`, `runtime`, `app` (bundle id), `elements` (how
many), `image` (pixels), `screen` (points), `full` (with `--full`), `relay`, `canvas`, `cloud`, `notes`.

- If `ok`: reply in one line, for example "Snapped iPhone 18 Pro (402×874) as *Checkout · Card
  declined*. Canvas: localhost:4400". If `cloud` is set, give that link instead.
- If not `ok`: pass on `notes`. If no simulator is running and this session has the iOS
  Simulator tools, offer to build and launch the app there first.

## Snapping several states

To capture a flow (onboarding steps, a form's error states), set each state in the simulator
(with the iOS Simulator tools when this session has them: tap, type, swipe) and run the command
once per state, naming each one. Take a simulator screenshot first if you need to check the
state is right before snapping.

## Notes

- Before naming snapshots, you can look at the screen with a simulator screenshot to describe
  it accurately.
- Never delete snapshots unless the user asks. Snapshots you took for testing are the only
  exception, identified by the `id` in your own results.
- Only the iOS Simulator for now; Android emulators aren't supported yet.

# relay-sim

A band above Claude's prompt for snapping the iOS Simulator onto your project's relay canvas.

In a project that uses relay (it has a `.relay` folder, or relay is running for it), while a
simulator is running, the band shows the device, a **Snap** button and a **Page** picker listing
the relay canvas pages. Snap takes a screenshot and adds it to the picked page at the phone's
size in points, labelled with the device, so your team can comment on it like any snapshot.

It runs relay's own `snap-simulator` skill script, so it needs relay installed (as the Claude
Code plugin, or its skills linked into `~/.claude/skills`), Node, and Xcode. In a project that
has never used relay, run `/snap-simulator` once first.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install relay-sim --marketplace jeremybell232/relay
```

From a shell:

```
claude plugin install relay-sim --marketplace jeremybell232/relay
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with
`jeremybell232/relay`, then Add plugin.

The repository is private: installing needs read access to it on GitHub and a git credential
for github.com on that computer (an SSH key, or `gh auth login` then `gh auth setup-git`).

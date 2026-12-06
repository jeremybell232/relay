#!/usr/bin/env node
// snap-simulator runs the same script as the relay-on skill (its `sim` command).
// Node resolves this file's real path, so the sibling import works.
import "../relay-on/relay.mjs";

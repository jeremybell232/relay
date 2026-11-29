#!/usr/bin/env node
// rename-snapshots runs the same script as the relay-on skill (its `snapshots` and
// `rename` commands). Node resolves this file's real path, so the sibling import works.
import "../relay-on/relay.mjs";

// Which version of relay's server code is on disk: the newest modification time of the
// files a running server has loaded. A running relay compares it with its own (and
// restarts), and /relay:relay-on uses it to spot a server running older code.

import fs from "node:fs";
import path from "node:path";

export function serverFiles(root) {
  const files = [path.join(root, "bin/relay.js")];
  for (const dir of ["packages/server/src", "packages/core/src"]) {
    const abs = path.join(root, dir);
    for (const f of fs.readdirSync(abs, { withFileTypes: true })) if (f.isFile() && f.name.endsWith(".js")) files.push(path.join(abs, f.name));
  }
  return files;
}

export function codeVersion(root) {
  let newest = 0;
  for (const f of serverFiles(root)) newest = Math.max(newest, fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs || 0);
  return String(newest);
}

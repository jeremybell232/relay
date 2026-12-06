// A client's copy of a project: the state the server has confirmed, plus this
// client's own edits that the server hasn't confirmed yet, applied on top. When
// someone else's edit arrives it goes underneath, and the pending edits are applied
// again on top: since conflicts are settled field by field (later wins), nothing
// needs transforming, and once everything is confirmed every copy is identical.

import { applyOp, applyOps } from "./ops.js";
import { emptyState } from "./model.js";

export class Replica {
  constructor(state = emptyState(), seq = 0) {
    this.confirmed = structuredClone(state);
    this.seq = seq; // the last server sequence number applied
    this.pending = []; // [{ op, sent }] in the order they were made
    this.state = structuredClone(state);
  }

  // This client made edits: show them right away; they're sent later.
  local(ops) {
    for (const op of ops) {
      this.pending.push(op);
      applyOp(this.state, op);
    }
  }

  // Ops from the server, in its order, each { seq, op }. Our own come back too
  // (matched by opId): they're confirmed and leave the pending list.
  remote(entries) {
    let changed = false;
    for (const { seq, op } of entries) {
      if (seq <= this.seq) continue; // already have it (reconnect overlap)
      this.seq = seq;
      applyOp(this.confirmed, op);
      const i = this.pending.findIndex((p) => p.opId === op.opId);
      if (i >= 0) this.pending.splice(i, 1);
      changed = true;
    }
    if (changed) this.rebuild();
    return changed;
  }

  // The server refused some of our ops (no permission, target deleted…): drop them.
  reject(opIds) {
    const set = new Set(opIds);
    const before = this.pending.length;
    this.pending = this.pending.filter((op) => !set.has(op.opId));
    if (this.pending.length !== before) this.rebuild();
  }

  rebuild() {
    this.state = applyOps(structuredClone(this.confirmed), this.pending);
  }
}

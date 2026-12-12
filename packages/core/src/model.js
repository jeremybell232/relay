// Relay's project state, as entities keyed by id. Every change is an edit operation
// (see ops.js); this file only describes the shape.
//
// state = {
//   version: 3,
//   project:     { theme, prototypeUrl, repoUrl }, // project-wide settings (one row): the
//                                                 // theme, and links to the live prototype and its repo
//   pages:       { [id]: { id, name, sortKey, deleted? } },
//   placements:  { [snapshotId]: { id, pageId, x, y, sortKey, deleted? } },
//   snapshots:   { [id]: { id, label, deleted? } }, // the mutable part; content is immutable
//   annotations: { [id]: { id, pageId, type, at?, from?, to?, w?, h?, text?, deleted? } },
//   threads:     { [id]: { id, pageId, at, author, createdAt, resolved?, resolvedBy?, resolvedAt?, deleted? } },
//   comments:    { [id]: { id, threadId, text, mentions?, author, createdAt, editedAt?, deleted? } },
// }
//
// Comments (threads and their messages) are a conversation, not part of the design:
// the server stamps who wrote each one and when, and undo leaves them alone.
//
// A snapshot sits on one page at a time, so a placement's id is its snapshot's id.
// Deleting keeps a tombstone (deleted: true) so a late edit can't bring it back and
// undo can restore it.
//
// What isn't here: each person's camera and current page (per user, not shared), and
// snapshot content and metadata from capture (url, viewport, pictures), which never
// change after capture.

export const VERSION = 3;

export const ENTITIES = {
  project: { fields: ["theme", "prototypeUrl", "repoUrl"], singleton: true },
  pages: { fields: ["name", "sortKey"] },
  placements: { fields: ["pageId", "x", "y", "sortKey"] },
  snapshots: { fields: ["label"] },
  annotations: { fields: ["pageId", "type", "at", "from", "to", "w", "h", "text"] },
  threads: { fields: ["pageId", "at", "author", "createdAt", "resolved", "resolvedBy", "resolvedAt"] },
  comments: { fields: ["threadId", "text", "mentions", "author", "createdAt", "editedAt"] },
};
export const MAX_COMMENT = 10000; // characters in one comment

// The project's links (shown on the canvas, opened in a new tab): web addresses only.
export const LINK_FIELDS = ["prototypeUrl", "repoUrl"];
export const isWebUrl = (v) => typeof v === "string" && v.length <= 2048 && /^https?:\/\/[^\s]+$/i.test(v);

// (threads and comments appear with the first comment: older states don't have them)
export const emptyState = () => ({ version: VERSION, project: {}, pages: {}, placements: {}, snapshots: {}, annotations: {} });

const live = (obj) => Object.values(obj).filter((e) => !e.deleted);
const bySort = (a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Read helpers, used by the canvas and the server.
export const pagesInOrder = (s) => live(s.pages).sort(bySort);
export const placementsOn = (s, pageId) => live(s.placements).filter((p) => p.pageId === pageId).sort(bySort);
export const annotationsOn = (s, pageId) => live(s.annotations).filter((a) => a.pageId === pageId);
// A page's comment threads, oldest first, and a thread's comments in the order written.
const byTime = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1);
export const threadsOn = (s, pageId) => live(s.threads || {}).filter((t) => t.pageId === pageId).sort(byTime);
export const commentsOf = (s, threadId) => live(s.comments || {}).filter((c) => c.threadId === threadId).sort(byTime);
export const isLive = (s, entity, id) => !!s[entity]?.[id] && !s[entity][id].deleted;

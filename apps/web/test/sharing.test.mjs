import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, addUser } from "./pg.mjs";
import {
  acceptInvite, cancelInvite, declineInvite, fileAccessList, inviteByToken, invitesFor, inviteToFile, inviteToTeam,
  removeFromTeam, renameTeam, renewInviteLink, noteInFile, setFileRole, setLinkAccess, setTeamLinkAccess, setTeamRole, teamPeople,
} from "../../../packages/server/src/sharing.js";
import { checkCaptureToken, createCaptureToken } from "../../../packages/server/src/capture-tokens.js";
import { deleteProjectForever, duplicateProject, renameProject, trashProject } from "../../../packages/server/src/project-files.js";

async function setup() {
  const db = await freshDb();
  const alice = await addUser(db, "alice@example.com"); // owner
  const bob = await addUser(db, "bob@example.com"); // editor
  const carol = await addUser(db, "carol@example.com"); // can view
  const dan = await addUser(db, "Dan@Example.com"); // not on the team
  const org = (await db.as(alice, (q) => q("select * from create_org('Design', 'design')"))).at(0).id;
  await db.q("insert into memberships (org_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'commenter')", [org, bob, carol]);
  const [{ id: project }] = await db.q("insert into projects (org_id, name) values ($1, 'Checkout') returning id", [org]);
  const [{ id: other }] = await db.q("insert into projects (org_id, name) values ($1, 'Other') returning id", [org]);
  return { db, alice, bob, carol, dan, org, project, other };
}
const tx = (db, fn) => db.tx(fn);
const rejects = (p, status) => assert.rejects(p, (e) => e.status === status);
const visible = (db, user) => db.as(user, (q) => q("select name from projects order by name")).then((r) => r.map((x) => x.name));

test("team invites: editors invite, only owners invite owners; accepting joins the team", async () => {
  const { db, alice, bob, carol, dan, org } = await setup();
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: carol, emails: "x@example.com", role: "editor" })), 403);
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "x@example.com", role: "owner" })), 403);
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "not an email", role: "editor" })), 400);
  const { results } = await tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "dan@example.com, carol@example.com", role: "editor" }));
  assert.deepEqual(results.map((r) => [r.email, r.status]), [["carol@example.com", "member"], ["dan@example.com", "invited"]]);
  const { token, inviteId } = results.find((r) => r.status === "invited");
  assert.equal((await inviteByToken(db.q, token)).team, "Design");
  assert.equal((await invitesFor(db.q, "DAN@example.com")).length, 1, "case doesn't matter");
  // Only the address it was sent to can accept.
  await rejects(tx(db, (q) => acceptInvite(q, { inviteId, userId: carol })), 403);
  assert.deepEqual(await visible(db, dan), []);
  assert.deepEqual(await tx(db, (q) => acceptInvite(q, { inviteId, userId: dan })), { orgId: org });
  assert.deepEqual(await visible(db, dan), ["Checkout", "Other"]);
  await rejects(tx(db, (q) => acceptInvite(q, { inviteId, userId: dan })), 409);
  const people = await tx(db, (q) => teamPeople(q, { orgId: org, userId: alice }));
  assert.deepEqual(people.members.map((m) => [m.email.toLowerCase(), m.role]), [
    ["alice@example.com", "owner"], ["bob@example.com", "editor"], ["dan@example.com", "editor"], ["carol@example.com", "commenter"],
  ]);
  assert.equal(people.invites.length, 0);
});

test("inviting again renews the link; invites can be taken back or declined", async () => {
  const { db, alice, carol, dan, org } = await setup();
  const first = (await tx(db, (q) => inviteToTeam(q, { orgId: org, userId: alice, emails: "dan@example.com", role: "admin" }))).results[0];
  const again = (await tx(db, (q) => inviteToTeam(q, { orgId: org, userId: alice, emails: "dan@example.com", role: "editor" }))).results[0];
  assert.equal(again.inviteId, first.inviteId, "one open invite per person");
  assert.equal(await inviteByToken(db.q, first.token), null, "the old link stops working");
  assert.equal((await inviteByToken(db.q, again.token)).role, "editor");
  const renewed = await tx(db, (q) => renewInviteLink(q, { inviteId: again.inviteId, userId: alice }));
  assert.equal(await inviteByToken(db.q, again.token), null);
  assert.ok(await inviteByToken(db.q, renewed.token));
  await rejects(tx(db, (q) => cancelInvite(q, { inviteId: again.inviteId, userId: carol })), 403);
  await tx(db, (q) => cancelInvite(q, { inviteId: again.inviteId, userId: alice }));
  assert.equal((await invitesFor(db.q, "dan@example.com")).length, 0);
  const third = (await tx(db, (q) => inviteToTeam(q, { orgId: org, userId: alice, emails: "dan@example.com", role: "editor" }))).results[0];
  await tx(db, (q) => declineInvite(q, { inviteId: third.inviteId, userId: dan }));
  assert.equal((await invitesFor(db.q, "dan@example.com")).length, 0);
  assert.deepEqual(await visible(db, dan), []);
});

test("roles: owners change them and remove people; anyone can leave; a team keeps an owner", async () => {
  const { db, alice, bob, carol, org } = await setup();
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: carol, role: "editor" })), 403);
  await tx(db, (q) => setTeamRole(q, { orgId: org, userId: alice, memberId: carol, role: "editor" }));
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: alice, memberId: alice, role: "editor" })), 409);
  await rejects(tx(db, (q) => removeFromTeam(q, { orgId: org, userId: alice, memberId: alice })), 409);
  await rejects(tx(db, (q) => removeFromTeam(q, { orgId: org, userId: bob, memberId: carol })), 403);
  await tx(db, (q) => removeFromTeam(q, { orgId: org, userId: bob, memberId: bob })); // leaves
  await tx(db, (q) => removeFromTeam(q, { orgId: org, userId: alice, memberId: carol }));
  assert.deepEqual(await visible(db, bob), []);
  assert.deepEqual(await visible(db, carol), []);
  await tx(db, (q) => setTeamRole(q, { orgId: org, userId: alice, memberId: alice, role: "owner" }));
});

test("file invites: one file only, as editor; team members aren't invited twice", async () => {
  const { db, alice, bob, carol, dan, org, project, other } = await setup();
  await rejects(tx(db, (q) => inviteToFile(q, { projectId: project, userId: carol, emails: "dan@example.com", role: "editor" })), 403);
  await rejects(tx(db, (q) => inviteToFile(q, { projectId: project, userId: bob, emails: "dan@example.com", role: "commenter" })), 400);
  await rejects(tx(db, (q) => inviteToFile(q, { projectId: project, userId: bob, emails: "dan@example.com", role: "owner" })), 400);
  const { results } = await tx(db, (q) => inviteToFile(q, { projectId: project, userId: bob, emails: "dan@example.com alice@example.com carol@example.com", role: "editor" }));
  assert.deepEqual(results.map((r) => [r.email, r.status]), [["alice@example.com", "member"], ["dan@example.com", "invited"], ["carol@example.com", "invited"]]);
  for (const r of results.filter((r) => r.status === "invited")) {
    const who = r.email === "dan@example.com" ? dan : carol;
    assert.deepEqual(await tx(db, (q) => acceptInvite(q, { inviteId: r.inviteId, userId: who })), { projectId: project });
  }
  assert.deepEqual(await visible(db, dan), ["Checkout"], "just that file");
  const [{ name }] = await db.as(dan, (q) => q("select o.name from orgs o"));
  assert.equal(name, "Design", "and its team's name");
  // Carol can view the team's files and edit this one.
  const [{ role }] = await db.q("select project_role_of($1, $2) as role", [project, carol]);
  assert.equal(role, "editor");
  const [{ role: elsewhere }] = await db.q("select project_role_of($1, $2) as role", [other, carol]);
  assert.equal(elsewhere, "commenter");
  const list = await tx(db, (q) => fileAccessList(q, { projectId: project, userId: dan }));
  assert.equal(list.team, "Design");
  assert.deepEqual(list.people.map((p) => [p.email.toLowerCase(), p.role, p.via]), [
    ["alice@example.com", "owner", "team"], ["carol@example.com", "editor", "file"], ["dan@example.com", "editor", "file"],
  ]);
  // A guest editor can snap and rename, but not delete or duplicate into the team.
  const { token } = await createCaptureToken(db.q, { userId: dan, projectId: project, origin: "https://example.com" });
  assert.equal((await checkCaptureToken(db.q, { token, origin: "https://example.com" })).userId, dan);
  assert.equal(await tx(db, (q) => renameProject(q, { projectId: project, userId: dan, name: "Checkout 2" })), "Checkout 2");
  await rejects(tx(db, (q) => trashProject(q, { projectId: project, userId: dan })), 403);
  await rejects(tx(db, (q) => duplicateProject(q, { projectId: project, userId: dan })), 403);
  // No viewer role to give; people can remove themselves, and their capture tokens stop.
  await rejects(tx(db, (q) => setFileRole(q, { projectId: project, userId: bob, memberId: dan, role: "commenter" })), 400);
  await rejects(tx(db, (q) => setFileRole(q, { projectId: project, userId: bob, memberId: alice, role: "editor" })), 404);
  await tx(db, (q) => setFileRole(q, { projectId: project, userId: dan, memberId: dan, role: null }));
  await rejects(checkCaptureToken(db.q, { token, origin: "https://example.com" }), 401);
  assert.deepEqual(await visible(db, dan), []);
  await rejects(tx(db, (q) => fileAccessList(q, { projectId: project, userId: dan })), 404);
  void org;
});

test("a file's people: from the team, only who made it, opened it or was added", async () => {
  const { db, alice, bob, carol, dan, org, project } = await setup();
  const emails = async (userId) => (await tx(db, (q) => fileAccessList(q, { projectId: project, userId }))).people.map((p) => p.email.toLowerCase());
  assert.deepEqual(await emails(bob), ["bob@example.com"], "you, looking at it");
  // Opening it, once or again, keeps where you were in it.
  await db.q("insert into user_project_prefs (user_id, project_id, active_page) values ($1, $2, 'p2')", [bob, project]);
  for (let i = 0; i < 2; i++) await noteInFile(db.q, { projectId: project, userIds: [bob] });
  assert.deepEqual((await db.q("select active_page from user_project_prefs where project_id = $1", [project])).map((r) => r.active_page), ["p2"]);
  assert.deepEqual(await emails(carol), ["bob@example.com", "carol@example.com"]);
  // Adding a teammate who could already open it shows them, with nothing to accept.
  assert.deepEqual((await tx(db, (q) => inviteToFile(q, { projectId: project, userId: bob, emails: "alice@example.com", role: "editor" }))).results, [{ email: "alice@example.com", status: "member" }]);
  assert.deepEqual(await emails(bob), ["alice@example.com", "bob@example.com"]);
  // Having opened it doesn't list someone who's no longer on the team, and they can't open it.
  await noteInFile(db.q, { projectId: project, userIds: [dan] });
  assert.ok(!(await emails(bob)).includes("dan@example.com"));
  // Another of the team's files starts with who made it.
  const [{ id: other }] = await db.q("insert into projects (org_id, name, created_by) values ($1, 'Other', $2) returning id", [org, carol]);
  assert.deepEqual((await tx(db, (q) => fileAccessList(q, { projectId: other, userId: alice }))).people.map((p) => p.email), ["alice@example.com", "carol@example.com"]);
});

test("admins: manage members and invites, delete files for good, but never touch owners", async () => {
  const { db, alice, bob, carol, dan, org, project } = await setup();
  await tx(db, (q) => setTeamRole(q, { orgId: org, userId: alice, memberId: bob, role: "admin" }));
  // Bob, an admin, runs the team...
  const { results } = await tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "dan@example.com", role: "admin" }));
  await tx(db, (q) => acceptInvite(q, { inviteId: results[0].inviteId, userId: dan }));
  await tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: carol, role: "editor" }));
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: dan, role: "commenter" })), 400);
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "y@example.com", role: "commenter" })), 400);
  await tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: dan, role: "editor" }));
  await tx(db, (q) => removeFromTeam(q, { orgId: org, userId: bob, memberId: dan }));
  await tx(db, (q) => trashProject(q, { projectId: project, userId: bob }));
  await tx(db, (q) => deleteProjectForever(q, { projectId: project, userId: bob }));
  // ...but owners are the owners'.
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: bob, emails: "x@example.com", role: "owner" })), 403);
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: carol, role: "owner" })), 403);
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: bob, memberId: alice, role: "editor" })), 403);
  await rejects(tx(db, (q) => removeFromTeam(q, { orgId: org, userId: bob, memberId: alice })), 403);
  // Editors can't invite admins or manage people.
  await rejects(tx(db, (q) => inviteToTeam(q, { orgId: org, userId: carol, emails: "x@example.com", role: "admin" })), 403);
  await rejects(tx(db, (q) => setTeamRole(q, { orgId: org, userId: carol, memberId: bob, role: "editor" })), 403);
  // Admin sits between owner and editor.
  const [{ role }] = await db.q("select least('admin'::org_role, 'editor'::org_role) as role");
  assert.equal(role, "admin");
  const { members } = await tx(db, (q) => teamPeople(q, { orgId: org, userId: bob }));
  assert.deepEqual(members.map((m) => m.role), ["owner", "admin", "editor"]);
});

test("link access: editors choose who the file's link is for", async () => {
  const { db, bob, carol, dan, project } = await setup();
  assert.equal((await tx(db, (q) => fileAccessList(q, { projectId: project, userId: bob }))).linkAccess, "invited");
  await rejects(tx(db, (q) => setLinkAccess(q, { projectId: project, userId: carol, access: "view" })), 403);
  await rejects(tx(db, (q) => setLinkAccess(q, { projectId: project, userId: dan, access: "view" })), 404);
  await rejects(tx(db, (q) => setLinkAccess(q, { projectId: project, userId: bob, access: "edit" })), 400);
  await tx(db, (q) => setLinkAccess(q, { projectId: project, userId: bob, access: "view" }));
  assert.equal((await tx(db, (q) => fileAccessList(q, { projectId: project, userId: carol }))).linkAccess, "view");
  // The link doesn't make it show up for anyone, or give them a role.
  assert.deepEqual(await visible(db, dan), []);
  const [{ role }] = await db.q("select project_role_of($1, $2) as role", [project, dan]);
  assert.equal(role, null);
});

test("team settings: owners and admins rename the team and set new files' link access", async () => {
  const { db, alice, bob, org, project } = await setup();
  await rejects(tx(db, (q) => renameTeam(q, { orgId: org, userId: bob, name: "Mine" })), 403);
  await rejects(tx(db, (q) => renameTeam(q, { orgId: org, userId: alice, name: "  " })), 400);
  assert.equal(await tx(db, (q) => renameTeam(q, { orgId: org, userId: alice, name: " Product " })), "Product");
  await rejects(tx(db, (q) => setTeamLinkAccess(q, { orgId: org, userId: bob, access: "view" })), 403);
  await tx(db, (q) => setTeamLinkAccess(q, { orgId: org, userId: alice, access: "view" }));
  const people = await tx(db, (q) => teamPeople(q, { orgId: org, userId: bob }));
  assert.equal(people.team, "Product");
  assert.equal(people.linkAccess, "view");
  assert.ok("lastSeen" in people.members[0]);
  // New files take the team's default; files made before keep theirs.
  const [{ link_access: made }] = await db.q("insert into projects (org_id, name) values ($1, 'New') returning link_access", [org]);
  assert.equal(made, "view");
  assert.equal((await db.q("select link_access from projects where id = $1", [project]))[0].link_access, "invited");
});

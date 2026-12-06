const ALL = { origins: ["<all_urls>"] };
const $ = (id) => document.getElementById(id);

async function render() {
  const all = await chrome.permissions.contains(ALL);
  $("perm-state").textContent = all ? "On: relay can copy files from other sites into snapshots." : "Off: snapshots may be missing styles, fonts or images from other sites.";
  $("allow").hidden = all;
  $("revoke").hidden = !all;
  const { connection: c } = await chrome.storage.local.get("connection");
  const live = c && Date.parse(c.expiresAt) > Date.now();
  $("conn-state").textContent = live
    ? `Snapping into “${c.project.name}” until ${new Date(c.expiresAt).toLocaleDateString()}.`
    : "Not connected. Click Snap on any page to pick a project.";
  $("disconnect").hidden = !live;
}

$("allow").addEventListener("click", () => chrome.permissions.request(ALL).then(render));
$("revoke").addEventListener("click", () => chrome.permissions.remove(ALL).then(render));
$("disconnect").addEventListener("click", () => chrome.runtime.sendMessage({ type: "disconnect" }).then(render));
chrome.storage.onChanged.addListener(render);
render();

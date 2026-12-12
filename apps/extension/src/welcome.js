const ALL = { origins: ["<all_urls>"] };
const $ = (id) => document.getElementById(id);

async function render() {
  const all = await chrome.permissions.contains(ALL);
  $("perm-state").textContent = all ? "On: relay can copy files from other sites into snapshots." : "Off: snapshots may be missing styles, fonts or images from other sites.";
  $("perm-state").classList.toggle("on", all);
  $("allow").hidden = all;
  $("revoke").hidden = !all;
  const { connection: c } = await chrome.storage.local.get("connection");
  const live = c && Date.parse(c.expiresAt) > Date.now();
  $("conn-state").textContent = live
    ? `Snapping into “${c.project.name}” until ${new Date(c.expiresAt).toLocaleDateString()}.`
    : "Not connected. Click Snap on any page to pick a project.";
  $("disconnect").hidden = !live;
  const files = await chrome.extension.isAllowedFileSchemeAccess();
  $("files-state").textContent = files ? "On: you can snap local files." : "Off: relay can’t snap local files yet.";
  $("files-state").classList.toggle("on", files);
  $("files-open").hidden = files;
  await renderSites();
}

async function renderSites() {
  const sites = await chrome.runtime.sendMessage({ type: "sites" });
  const list = $("sites");
  const origins = Object.keys(sites || {}).sort();
  if (!origins.length) {
    list.replaceChildren(Object.assign(document.createElement("li"), { className: "none", textContent: "None yet." }));
    return;
  }
  list.replaceChildren(
    ...origins.map((origin) => {
      const li = document.createElement("li");
      const name = Object.assign(document.createElement("span"), { className: "site", textContent: new URL(origin).host || "Local files" });
      const typed = Object.assign(document.createElement("label"), { className: "typed" });
      const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: !!sites[origin].keepTyped });
      box.addEventListener("change", () => chrome.runtime.sendMessage({ type: "site", origin, allow: true, keepTyped: box.checked }));
      typed.append(box, " Include typed text");
      const forget = Object.assign(document.createElement("button"), { textContent: "Forget" });
      forget.addEventListener("click", () => chrome.runtime.sendMessage({ type: "site", origin, forget: true }));
      li.append(name, typed, forget);
      return li;
    }),
  );
}

$("allow").addEventListener("click", () => chrome.permissions.request(ALL).then(render));
$("revoke").addEventListener("click", () => chrome.permissions.remove(ALL).then(render));
// Chrome lets extensions open this page, not links to it.
$("files-open").addEventListener("click", () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
// Coming back from turning it on.
addEventListener("focus", render);
$("disconnect").addEventListener("click", () => chrome.runtime.sendMessage({ type: "disconnect" }).then(render));
chrome.storage.onChanged.addListener(render);
render();

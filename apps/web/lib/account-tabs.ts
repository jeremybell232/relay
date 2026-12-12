// One browser, one signed-in account at a time: when it changes in one tab, relay's other
// tabs reload, so nothing is done there as the wrong person.
const KEY = "relay:account";
export const announceAccount = (id: string) => {
  try {
    if (localStorage.getItem(KEY) !== id) localStorage.setItem(KEY, id);
  } catch {}
};
export function reloadOnSwitch() {
  const on = (e: StorageEvent) => e.key === KEY && e.oldValue && e.newValue && e.oldValue !== e.newValue && location.reload();
  addEventListener("storage", on);
  return () => removeEventListener("storage", on);
}

// A snackbar at the bottom of the screen: a line of text and maybe one action. Plain DOM,
// so the sharing dialogs can confirm things wherever they're open (projects page, canvas).
// A new one replaces the last.
let current: { el: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;

export function snackbar(text: string, action?: { label: string; run: () => void | Promise<void> }, ms = 6000) {
  if (typeof document === "undefined") return;
  if (current) (clearTimeout(current.timer), current.el.remove());
  const el = document.createElement("div");
  el.className = "snackbar";
  el.setAttribute("role", "status");
  const span = document.createElement("span");
  span.textContent = text;
  el.append(span);
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.onclick = async () => {
      await action.run();
      dismiss();
    };
    el.append(b);
  }
  document.body.append(el);
  const dismiss = () => {
    if (current?.el !== el) return;
    clearTimeout(current.timer);
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 160);
    current = null;
  };
  current = { el, timer: setTimeout(dismiss, ms) };
}

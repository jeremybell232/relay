// What `relay login` puts in the URL it opens. Anything off and the page refuses.
export function cliParams(q: Record<string, string | string[] | undefined>) {
  const s = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : "");
  const port = Number(s("port"));
  const state = s("state");
  const challenge = s("challenge");
  const name = s("name").replace(/[^\w .:@()'’-]/g, "").trim().slice(0, 60) || "this computer";
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
  return { port, state, challenge, name };
}

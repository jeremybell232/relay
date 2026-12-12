// "2 days ago", for when something was edited.
export const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (s < 60) return "just now";
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  if (s < 86400 * 30) return rtf.format(-Math.floor(s / 86400), "day");
  if (s < 86400 * 365) return rtf.format(-Math.floor(s / (86400 * 30)), "month");
  return rtf.format(-Math.floor(s / (86400 * 365)), "year");
};

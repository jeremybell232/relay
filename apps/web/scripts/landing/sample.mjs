// The made-up product on the landing page's canvas: Tideline, a ferry booking site.
const css = `
*{box-sizing:border-box;margin:0}
body{font:15px/1.45 "Inter",system-ui,sans-serif;color:#17302f;background:#fbf7f0;-webkit-font-smoothing:antialiased}
button{font:inherit;border:0;cursor:pointer}
header{display:flex;align-items:center;gap:28px;height:68px;padding:0 48px;border-bottom:1px solid #e9e0d1}
.logo{display:flex;align-items:center;gap:9px;font-weight:700;font-size:18px;letter-spacing:-.02em;margin-right:auto}
.logo svg{width:24px;height:24px}
header a{color:#5c706d;font-size:14px}
header .me{width:30px;height:30px;border-radius:50%;background:#17302f;color:#fff;font-size:12px;font-weight:600;display:grid;place-items:center}
main{padding:40px 48px}
h1{font-size:34px;line-height:1.1;letter-spacing:-.03em;font-weight:650}
.sub{color:#5c706d;margin-top:8px}
.btn{height:40px;padding:0 18px;border-radius:20px;background:#e4572e;color:#fff;font-weight:600;font-size:14px}
.btn.quiet{background:#efe6d8;color:#17302f}
.days{display:flex;gap:8px;margin:26px 0 18px}
.day{flex:1;padding:10px 14px;border-radius:12px;background:#f3ebde;font-size:13px;color:#5c706d}
.day b{display:block;color:#17302f;font-size:15px}
.day.on{background:#17302f;color:#b9d3cf}.day.on b{color:#fff}
.sail{display:flex;align-items:center;gap:28px;padding:18px 22px;background:#fff;border:1px solid #ece3d4;border-radius:16px;margin-bottom:12px}
.sail .t{font-size:22px;font-weight:650;letter-spacing:-.02em;width:150px}
.sail .r{flex:1;color:#5c706d;font-size:14px}.sail .r b{display:block;color:#17302f;font-size:15px;font-weight:600}
.sail .p{font-size:18px;font-weight:650}
.tag{display:inline-block;margin-left:8px;padding:2px 9px;border-radius:10px;background:#dff0e6;color:#1d6b46;font-size:12px;font-weight:600}
.tag.low{background:#fde6da;color:#b2401c}
.split{display:grid;grid-template-columns:1fr 380px;gap:40px;margin-top:28px}
.card{background:#fff;border:1px solid #ece3d4;border-radius:18px;padding:24px}
label{display:block;font-size:13px;color:#5c706d;margin-bottom:16px}
.in{height:44px;margin-top:6px;border:1px solid #dfd4c2;border-radius:10px;background:#fff;display:flex;align-items:center;padding:0 14px;font-size:15px;color:#17302f}
.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.line{display:flex;justify-content:space-between;padding:9px 0;color:#5c706d}.line.sum{border-top:1px solid #ece3d4;margin-top:8px;padding-top:16px;color:#17302f;font-weight:650;font-size:18px}
.sea{display:block;width:100%;border-radius:14px;margin-bottom:18px}
.empty{text-align:center;padding:70px 0}.empty svg{width:280px;margin-bottom:22px}
.phone{padding:0}.phone header{padding:0 20px;height:60px}.phone main{padding:22px 20px}.phone h1{font-size:26px}
.ticket{margin-top:20px;border-radius:22px;background:#17302f;color:#fff;overflow:hidden}
.ticket .in2{padding:22px}.ticket .times{display:flex;justify-content:space-between;font-size:28px;font-weight:650;letter-spacing:-.02em}
.ticket small{display:block;font-size:13px;font-weight:400;letter-spacing:0;color:#b9d3cf}
.bars{display:flex;gap:3px;height:74px;margin-top:22px;padding:14px;background:#fff;border-radius:12px}.bars i{background:#17302f}
.phone .sail{flex-wrap:wrap;gap:6px 14px;padding:16px}.phone .sail .t{width:auto;flex:1;font-size:19px}.phone .sail .r{flex-basis:100%;order:3}
`;
const mark = `<svg viewBox="0 0 24 24" fill="none" stroke="#e4572e" stroke-width="2.6" stroke-linecap="round"><path d="M2 9c3.300-3 6.700-3 10 0s6.700 3 10 0M2 16c3.300-3 6.700-3 10 0s6.700 3 10 0"/></svg>`;
const sea = (cls = "sea") => `<svg class="${cls}" viewBox="0 0 332 150"><rect width="332" height="150" fill="#f6c9a8"/><circle cx="244" cy="62" r="26" fill="#e4572e"/><path d="M0 92 60 52l44 26 34-18 70 44H0z" fill="#3d6662"/><path d="M0 98h332v52H0z" fill="#17302f"/><path d="M150 92h74l-12 18h-52z" fill="#fbf7f0"/><path d="M166 78h38v14h-38z" fill="#fbf7f0"/><path d="M190 64h9v14h-9z" fill="#e4572e"/><path d="M20 122c14-7 28-7 42 0s28 7 42 0 28-7 42 0 28 7 42 0 28-7 42 0 28 7 42 0" fill="none" stroke="#3d6662" stroke-width="3"/></svg>`;
const page = (title, body, cls = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${css.replaceAll(".300", ".3")}</style></head><body class="${cls}">${body}</body></html>`;
const head = (links = true) => `<header><div class="logo">${mark}Tideline</div>${links ? "<a>Sailings</a><a>My trips</a><a>Help</a>" : ""}<span class="me">KL</span></header>`;
const sail = (t, name, info, price, tag = "", low = "") => `<article class="sail"><div class="t">${t}</div><div class="r"><b>${name}${tag ? `<span class="tag ${low}">${tag}</span>` : ""}</b>${info}</div><div class="p">${price}</div><button class="btn book">Book</button></article>`;
const days = [["Fri", "14 Mar"], ["Sat", "15 Mar"], ["Sun", "16 Mar"], ["Mon", "17 Mar"], ["Tue", "18 Mar"]].map(([d, n], i) => `<div class="day${i === 1 ? " on" : ""}">${d}<b>${n}</b></div>`).join("");
const bars = [2, 4, 1, 3, 2, 5, 1, 2, 4, 2, 1, 3, 5, 1, 2, 3, 1, 4, 2, 1, 5, 2, 3, 1, 4, 2, 1, 3, 2, 4, 1, 2].map((w) => `<i style="flex:${w}"></i>`).join("");

const D = { w: 1280, h: 800 };
const P = { w: 390, h: 760 };
const sailings = (quiet) => page("Sailings", `${head()}<main><h1>Oban to Craignure</h1><p class="sub">Two adults, one car. All times local.</p><div class="days">${days}</div>${[sail("07:25", "Isle of Mull", "46 min · Café on board", "£38"), sail("09:55", "Loch Frisa", "50 min · Quiet lounge", "£34", "Cheapest"), sail("12:10", "Isle of Mull", "46 min · Café on board", "£42", "4 left", "low"), sail("16:00", "Loch Frisa", "50 min · Quiet lounge", "£38")].map((row, i) => (quiet && i !== 1 ? row.replace("btn book", "btn book quiet") : row)).join("")}</main>`);
// The first page once Ana's comment has been dealt with.
export const fixed = sailings(true);
export const pages = [
  { id: "sailings", label: "Sailings", size: D, x: 0, y: 0, html: sailings(false) },
  { id: "checkout", label: "Checkout", size: D, x: 1400, y: 0, html: page("Checkout", `${head()}<main><h1>Who's sailing?</h1><p class="sub">We'll send your tickets here.</p><div class="split"><section class="card"><div class="two"><label>First name<div class="in">Kirsty</div></label><label>Last name<div class="in">Lamont</div></label></div><label>Email<div class="in">kirsty@example.com</div></label><div class="two"><label>Car registration<div class="in">SB24 KLM</div></label><label>Car length<div class="in">Under 5 m</div></label></div><button class="btn pay">Pay £34</button></section><aside class="card">${sea()}<div class="line"><span>09:55, Sat 15 March</span><span>50 min</span></div><div class="line"><span>Two adults</span><span>£14</span></div><div class="line"><span>Car</span><span>£20</span></div><div class="line sum"><span>Total</span><span>£34</span></div></aside></div></main>`) },
  { id: "empty", label: "No sailings", size: D, x: 0, y: 980, html: page("No sailings", `${head()}<main><h1>Oban to Craignure</h1><p class="sub">Two adults, one car. All times local.</p><div class="days">${days}</div><div class="card empty">${sea("")}<h1 style="font-size:24px">No boats today</h1><p class="sub">High winds in the Sound of Mull. Sunday looks calm.</p><br><button class="btn quiet">See Sunday</button></div></main>`) },
  { id: "phone-list", label: "Phone", size: P, x: 1400, y: 980, html: page("Sailings", `${head(false)}<main><h1>Oban to Craignure</h1><p class="sub">Sat 15 March</p><br>${sail("07:25", "Isle of Mull", "46 min", "£38")}${sail("09:55", "Loch Frisa", "50 min", "£34", "Cheapest")}${sail("12:10", "Isle of Mull", "46 min", "£42", "4 left", "low")}${sail("16:00", "Loch Frisa", "50 min", "£38")}</main>`, "phone") },
  { id: "ticket", label: "Ticket", size: P, x: 1910, y: 980, html: page("Ticket", `${head(false)}<main><h1>You're booked</h1><p class="sub">Arrive 30 minutes early with a car.</p><div class="ticket">${sea("sea").replace('class="sea"', 'style="display:block;width:100%"')}<div class="in2"><div class="times"><span>09:55<small>Oban</small></span><span>10:45<small>Craignure</small></span></div><div class="bars">${bars}</div></div></div><br><button class="btn quiet" style="width:100%">Add to calendar</button></main>`, "phone") },
];

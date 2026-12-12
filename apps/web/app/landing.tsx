import type { ReactNode } from "react";
import Link from "next/link";
import { DM_Sans } from "next/font/google";
import localFont from "next/font/local";
import { Mark } from "./mark";
import { LandingMotion } from "./landing-motion";
import "./landing.css";

const sans = DM_Sans({ subsets: ["latin"], weight: "variable", axes: ["opsz"], variable: "--dm" });
const mono = localFont({ src: "./PaperMono-Variable.woff2", weight: "100 800", variable: "--pm" });
const CHROME = "https://chromewebstore.google.com/detail/relay/hminfifaglcghcbgfkobbpibpkelnfne";
const SIGN_UP = "/login?mode=signup";

const icon = (d: ReactNode) => <svg viewBox="0 0 24 24" aria-hidden="true">{d}</svg>;
const Ok = ({ className = "" }) => <svg className={`ok ${className}`} viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" /><path d="m4.8 8.3 2.1 2.1 4.3-4.6" /></svg>;
const Avatar = ({ who, c }: { who: string; c: string }) => <i className="av" style={{ background: c }}>{who}</i>;
const ANA = "#8c6a5a", KIT = "#6b7263", SAM = "#8a7a56";

// A page in miniature, with a comment pinned to its button.
const MiniPage = ({ pin = true, fixed = false }) => (
  <span className="pg"><b /><b /><em className={pin ? "on" : undefined}>{fixed ? "Watch a 2-minute demo" : "Watch a demo"}{pin && <i className="cpin">A</i>}</em></span>
);

// The example product in the feature cards: a plans page where the yearly price is wrong.
const PLANS: [string, string, number][] = [["Starter", "1 editor", 0], ["Team", "Up to 10 editors", 15], ["Business", "Unlimited editors", 24]];
const Plans = ({ sam = false, tag = false }) => (
  <span className="picker">
    <span className="picker-top"><b>Choose a plan</b><span className="switch"><span>Monthly</span><span className="on">Yearly −20%{sam && <i className="cpin sam">S</i>}</span></span></span>
    {PLANS.map(([name, who, price]) => (
      <span key={name} className={name === "Team" ? "plan on" : "plan"}><i /><b>{name}</b><small>{who}</small><em className={name === "Team" ? "off" : undefined}>${price}{name === "Team" && <>{tag && <q>span.price</q>}<i className="cpin">A</i></>}</em></span>
    ))}
    <u>Continue with Team</u>
  </span>
);
// Its other pages, small: each is laid out again at the width of the frame it's in.
const BODY: Record<string, ReactNode> = {
  Home: <><strong>Plan work without the meetings</strong><p /><u>Start free</u><i className="pic" /></>,
  Plans: <><strong>Choose a plan</strong><span className="tri"><i /><i className="on" /><i /></span><u>Continue</u></>,
  "Sign up": <><strong>Create your account</strong><i className="blank" /><i className="blank" /><u>Sign up</u></>,
  Settings: <><strong>Settings</strong>{[1, 0, 1, 1].map((on, i) => <span key={i} className="opt"><p /><i className={on ? "on" : undefined} /></span>)}</>,
  Members: <><strong>Members</strong>{[0, 1, 2, 3].map((i) => <span key={i} className="who"><i /><p /><b /></span>)}</>,
  Billing: <><strong>Billing</strong><span className="sum">$96</span>{[0, 1, 2].map((i) => <span key={i} className="opt"><p /><b /></span>)}</>,
};
const SITE: [string, string, number][] = [["Home", "2 comments", 2], ["Plans", "3 comments", 3], ["Sign up", "1 comment", 1], ["Settings", "No comments", 0], ["Members", "1 comment", 1], ["Billing", "No comments", 0]];

// The headline drops in a letter at a time.
function Line({ text, from }: { text: string; from: number }) {
  let i = from;
  return <span>{text.split(" ").map((word, w) => (
    <span key={w}>{w > 0 && " "}<span className="word">{[...word].map((c, k) => <span key={k} className="letter" style={{ "--i": i++ } as React.CSSProperties}>{c}</span>)}</span></span>
  ))}</span>;
}

// What the headline's lines run out to: anything on a page can hold a comment.
const TILES: [string, number, number, ReactNode][] = [
  ["HEADING", 326, 42, <path key="" d="M6 5v14M18 5v14M6 12h12" />],
  ["BUTTON", 212, 142, <g key=""><rect x="2.5" y="7.5" width="19" height="9" rx="2.5" /><path d="M8 12h8" /></g>],
  ["IMAGE", 404, 244, <g key=""><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m4 17 5-4 3.5 2.5L16 12l4.5 4" /></g>],
  ["FIELD", 228, 340, <g key=""><rect x="2.5" y="6.5" width="19" height="11" rx="1.5" /><path d="M6.5 9.500v5" /></g>],
  ["LINK", 386, 426, <path key="" d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.700l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.700l1-1" />],
  ["MENU", 266, 496, <path key="" d="M4 7h16M4 12h16M4 17h16" />],
];
function Fan() {
  const wire = (x: number, y: number) => ({ "data-to": `${x},${y + 34}`, d: `M${x - 200} ${y + 34} H${x}` });
  return (
    <svg className="hero-mark" viewBox="0 0 600 600" fill="none" stroke="currentColor" aria-hidden="true">
      <defs>
        <filter id="hm-blur" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="3" /></filter>
        <radialGradient id="hm-spot-g"><stop offset="0" stopColor="#fff" /><stop offset=".55" stopColor="#fff" stopOpacity=".45" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
        <mask id="hm-spot-m" maskUnits="userSpaceOnUse" x="-1600" y="-600" width="3000" height="1800"><circle className="hm-spot-c" cx="-9999" cy="-9999" r="110" fill="url(#hm-spot-g)" stroke="none" /></mask>
      </defs>
      <g className="hm-spot" mask="url(#hm-spot-m)" opacity="0">
        {TILES.map(([name, x, y]) => <path key={name} {...wire(x, y)} strokeOpacity=".5" />)}
      </g>
      <circle className="hm-origin" r="2" fill="currentColor" fillOpacity=".55" stroke="none" />
      {TILES.map(([name, x, y, art], i) => (
        <g key={name} className="hm-tile" style={{ "--i": i } as React.CSSProperties}>
          <path className="hm-glow" {...wire(x, y)} strokeWidth="5" filter="url(#hm-blur)" />
          <path className="hm-line" pathLength="1" {...wire(x, y)} />
          <rect className="hm-box" x={x + .5} y={y + .5} width="67" height="67" fill="currentColor" />
          <rect x={x + 5.5} y={y + 5.5} width="57" height="57" strokeOpacity=".1" />
          <path className="hm-ticks" d={[[0, -1], [0, 1], [1, -1], [1, 1]].map(([r, s]) => `M${x + (r ? 70 : -6)} ${s < 0 ? y - .5 : y + 67.5} h4 M${x + (r ? 67.5 : -.5)} ${s < 0 ? y - 6 : y + 70} v4`).join(" ")} />
          <g transform={`translate(${x + 22} ${y + 22})`} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{art}</g>
          <text x={x + 34} y={y + 84} textAnchor="middle" className="t-xs" fill="currentColor" stroke="none">{name}</text>
          <circle className="hm-node" cx={x} cy={y + 34} r="1.6" fill="currentColor" stroke="none" />
        </g>
      ))}
    </svg>
  );
}

const PLACES: [string, ReactNode][] = [
  ["Localhost", <g key=""><rect x="3" y="5" width="18" height="12" rx="1.5" /><path d="M1.5 20h21" /></g>],
  ["Preview links", <path key="" d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.700l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.700l1-1" />],
  ["Staging", <path key="" d="m12 3 9 5-9 5-9-5zM3 12.500l9 5 9-5M3 17l9 5 9-5" />],
  ["Live sites", <g key=""><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3.5 6 3.5 9s-.5 6-3.5 9c-3-3-3.5-6-3.5-9S9 6 12 3" /></g>],
  ["Behind a login", <g key=""><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></g>],
  ["Phone sizes", <g key=""><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.500h2" /></g>],
];
const USES = [
  ["Exploration", "Snap every direction you’re trying and lay them out side by side. The team says what works, right on the design."],
  ["Handoff", "Annotate the design with what a picture can’t say: states, sizes, behavior. Every note is tied to its element, and any comment copies to your coding agent as a prompt."],
  ["QA", "Snap staging before you ship and mark what’s off. Snap it again after the fix, compare the two and resolve."],
];

// What gets annotated in the Handoff drawing: the element, and the note beside it.
const NOTES: [string, ReactNode, string][] = [
  ["h", "Ship the feature.", "One line down to 390 px"],
  ["p", <><b /><b /></>, "16 px, 50 characters wide at most"],
  ["b", "Watch a demo", "8% darker on hover"],
  ["m", null, "Loops muted, pauses off screen"],
  ["f", "you@company.com", "Check on submit. Error goes below"],
];

// What you see at relayhandoff.design when you're signed out. The layout, drawings and
// motion come from FreshCut's landing page, in greys and beiges.
export function Landing() {
  return (
    <div className={`landing ${sans.variable} ${mono.variable}`}>
      <div className="pin"><div className="pin-stage">
        <header className="hero">
          <canvas className="hero-ascii" aria-hidden="true" />
          <Fan />
          <div className="wrap"><div className="inner">
            <nav aria-label="Account">
              <Link className="logo" href="/" aria-label="relay home"><Mark /><span>relay</span></Link>
              <div className="nav-r">
                <Link className="btn-line login" href="/login">Log in</Link>
                <Link className="pill" href={SIGN_UP}>Sign up</Link>
              </div>
            </nav>
            <div className="hero-body">
              <h1 aria-label="Skip the screenshot. Comment on the real thing."><Line text="Skip the screenshot." from={0} /><Line text="Comment on the real thing." from={14} /></h1>
              <p className="sub">relay copies live pages onto a canvas your team shares. Pin a comment to the exact button you mean, then hand the fix to your coding agent.</p>
              <div className="hero-ctas">
                <Link className="pill" href={SIGN_UP}>Start a canvas</Link>
                <a className="btn-line" href={CHROME} target="_blank" rel="noopener">Add to Chrome</a>
              </div>
              <p className="proof"><span className="proof-dot" aria-hidden="true" />Works on localhost, on staging and behind a login</p>
            </div>
          </div></div>
        </header>
        <div className="hero-ext" aria-hidden="true" />
        <section className="wrap wide shot" aria-label="Product preview"><div className="inner">
          <div className="shot-frame"><div className="shot-card">
            <img className="shot-demo" src="/landing/board.webp" width={2688} height={1616} fetchPriority="high" alt="A relay canvas with FreshCut’s home page at desktop, tablet and phone widths, its sign-up and login pages, and comments pinned to them" />
          </div></div>
        </div></section>
      </div></div>

      <main className="band"><div className="wrap wide"><div className="inner">
        <section className="brands" aria-labelledby="brands-heading">
          <p className="brands-label" id="brands-heading">Where it works</p>
          <p className="brands-sub">If you can open it in Chrome, you can comment on it</p>
          <div className="brands-track"><ul className="brands-row">
            {PLACES.map(([name, art]) => <li key={name}>{icon(art)}{name}</li>)}
            {PLACES.map(([name, art]) => <li key={name} className="dup" aria-hidden="true">{icon(art)}{name}</li>)}
          </ul></div>
        </section>

        <section className="bento" id="how" aria-labelledby="bento-heading">
          <header className="bento-head">
            <h2 id="bento-heading">Feedback that stays attached to the page. <span>Everything on the canvas is a real copy of your site, so a comment always knows what it’s about.</span></h2>
          </header>

          <article className="bc bc-wide">
            <div className="bc-head"><div><h2>Your whole site on one canvas</h2><p className="bc-sub">Snap each page once. Text, fonts and layout come with it, at every screen size you choose.</p></div></div>
            <div className="bc-art art-map" aria-hidden="true"><i className="field" />
              <div className="map-pill">
                <span className="mp-ico"><svg className="mp-spin" viewBox="0 0 20 20">{[[10, 2.5], [15.3, 4.7], [17.5, 10], [15.3, 15.3], [10, 17.5], [4.7, 15.3], [2.5, 10], [4.7, 4.7]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="1.6" opacity={1 - i * .12} />)}</svg><Ok className="mp-ok" /></span>
                <span className="mp-txt"><span className="mp-run">Snapping <b>staging.acme.app</b> <em><span data-count="18">18</span>/18</em></span><span className="mp-done"><b>6 pages</b> in <b>3 sizes</b></span></span>
              </div>
              <ul className="map-flows">{SITE.map(([name, said, n], i) => (
                <li key={name} className="mf" style={{ "--i": i } as React.CSSProperties}>
                  <span className="mf-th">{["desk", "tab", "phone"].map((size) => (
                    <span key={size} className={size}><span className="site"><span className="bar-top"><i /><i /><i /></span>{BODY[name]}</span></span>
                  ))}{n > 0 && <i className="cpin">A</i>}</span>
                  <span className="mf-ft"><span><b>{name}</b><small>{said}</small></span></span>
                </li>
              ))}</ul>
            </div>
            <span className="bc-ring" aria-hidden="true"><i /></span>
          </article>

          <article className="bc">
            <div className="bc-head"><div><h2>Comment on the element itself</h2><p className="bc-sub">relay outlines whatever you point at. Your comment stays pinned to it.</p></div></div>
            <div className="bc-art art-retake" aria-hidden="true"><i className="field" />
              <div className="ui ui-page"><Plans tag /></div>
              <div className="ui ui-take">
                <div className="say"><Avatar who="A" c={ANA} /><p><b>Ana</b> Yearly is on, but this is still the monthly price.</p></div>
                <div className="say"><Avatar who="K" c={KIT} /><p><b>Kit</b> Good catch. It should say $12.</p></div>
                <p className="ui-foot"><span className="tag hot">On span.price</span><span className="mono">2 MIN AGO</span></p>
              </div>
            </div>
            <span className="bc-ring" aria-hidden="true"><i /></span>
          </article>

          <article className="bc">
            <div className="bc-head"><div><h2>Hand the fix to your agent</h2><p className="bc-sub">Copy the thread, the element’s HTML and a screenshot in one go.</p></div></div>
            <div className="bc-art art-docs" aria-hidden="true"><i className="field" />
              <div className="ui ui-article">
                <div className="ui-row"><b>Copy for AI agent</b></div>
                <div className="clip crop"><Plans /></div>
                <div className="prompt mono"><p>Please address this design feedback.</p><p>&gt; Ana: Yearly is on, but this is still the monthly price.</p><p>Page: staging.acme.app/plans</p><p>Element: span.price “$15”</p></div>
                <div className="ui-row ui-foot"><span className="mono muted">PROMPT + IMAGE</span><span className="btn-a">Copy prompt</span></div>
              </div>
            </div>
            <span className="bc-ring" aria-hidden="true"><i /></span>
          </article>

          <article className="bc bc-wide">
            <div className="bc-head"><div><h2>Everyone looking at the same thing</h2><p className="bc-sub">Share a link and anyone can look without an account. Frames move and replies arrive as they happen.</p></div></div>
            <div className="bc-art art-drawer" aria-hidden="true"><i className="field" />
              <div className="ui ui-app">
                <div className="file-top"><b>Acme website</b><span className="faces"><Avatar who="K" c={KIT} /><Avatar who="A" c={ANA} /><Avatar who="S" c={SAM} /></span><span className="btn-a">Share</span></div>
                <div className="file"><span className="file-frame"><small>Plans</small><Plans sam /></span><span className="file-frame phone"><small>Plans, phone</small><span className="site"><span className="bar-top"><i /><i /><i /></span>{BODY.Plans}</span></span></div>
              </div>
              <div className="ui ui-drawer">
                <div className="ui-row"><b>Share</b></div>
                <ul className="rows people">
                  <li><Avatar who="K" c={KIT} /><span>Kit Marlow</span><em className="tag">Owner</em></li>
                  <li><Avatar who="A" c={ANA} /><span>Ana Ruiz</span><em className="tag">Can edit</em></li>
                  <li><Avatar who="S" c={SAM} /><span>Sam Rivera</span><em className="tag">Can edit</em></li>
                  <li><Avatar who="↗" c="#a49b8e" /><span>Anyone with the link</span><em className="tag">Can view</em></li>
                </ul>
                <span className="btn-a">Copy link</span>
              </div>
            </div>
            <span className="bc-ring" aria-hidden="true"><i /></span>
          </article>
        </section>

        <section className="route" id="uses" aria-labelledby="rt-heading">
          <div className="route-copy">
            <p className="route-eyebrow">What it’s for</p>
            <h2 id="rt-heading">From first idea to final check</h2>
            <p className="route-sub">The same canvas and the same comments, at each point where a design changes hands.</p>
            <div className="route-tabs" role="tablist" aria-label="What relay is for" aria-orientation="vertical">
              {USES.map(([name, text], i) => (
                <button key={name} type="button" role="tab" id={`rt-t${i}`} aria-controls={`rt-p${i}`} aria-selected={i === 0} tabIndex={i ? -1 : 0}><b>{name}</b><span className="desc"><span>{text}</span></span><i className="prog" /></button>
              ))}
            </div>
          </div>
          <div className="route-stage">
            <i className="field" />
            <div className="rpanel p-explore" role="tabpanel" id="rt-p0" aria-labelledby="rt-t0">
              <div className="ui ui-options" aria-hidden="true">
                <div className="ui-row"><b>Home page ideas</b><span className="muted">4 frames</span></div>
                <div className="options">{["left", "center", "split", "cards"].map((k, i) => (
                  <figure key={k} className={k === "split" ? "picked" : undefined}>
                    <span className={`idea ${k}`}><b /><b /><em /><i /><i /><i /></span>
                    {k === "split" && <i className="cpin">A</i>}
                    <figcaption className="mono">IDEA {"ABCD"[i]}</figcaption>
                  </figure>
                ))}</div>
              </div>
              <div className="ui ui-talk" aria-hidden="true">
                <div className="say"><Avatar who="A" c={ANA} /><p><b>Ana</b> This one. The picture explains it faster.</p></div>
                <div className="say"><Avatar who="S" c={SAM} /><p><b>Sam</b> Agreed, with the headline from A.</p></div>
              </div>
              <p className="sr">Four ideas for a home page side by side, with a comment on the third.</p>
            </div>
            <div className="rpanel p-notes" role="tabpanel" id="rt-p1" aria-labelledby="rt-t1" hidden>
              <ul className="spec" aria-hidden="true">{NOTES.map(([kind, art, text], i) => (
                <li key={kind} style={{ "--i": i } as React.CSSProperties}>
                  <span className="spec-el"><span className={`el ${kind}`}>{art}</span><i className="lead" /></span>
                  <span className="annot">{text}</span>
                </li>
              ))}</ul>
              <p className="sr">A page with five annotations beside it, each joined by a line to the element it describes.</p>
            </div>
            <div className="rpanel p-gate" role="tabpanel" id="rt-p2" aria-labelledby="rt-t2" hidden>
              <div className="ui ui-gate" aria-hidden="true">
                <div className="ui-row"><b>Staging</b><span className="muted">Home, 1280 wide</span><span className="swap"><em className="tag pend held">Open</em><em className="tag good done">Resolved</em></span></div>
                <div className="pair">
                  <figure><div className="mini"><MiniPage /></div><figcaption className="mono">BEFORE</figcaption></figure>
                  <figure><div className="mini new"><MiniPage pin={false} fixed /></div><figcaption className="mono">AFTER</figcaption></figure>
                </div>
                <div className="ui-row reviewer"><Avatar who="A" c={ANA} /><span>Ana found this</span></div>
                <div className="gate-btns"><span className="btn-a">Resolve</span><span className="btn-k">Reply</span></div>
                <i className="cursor" />
              </div>
              <p className="sr">Staging before and after a fix, side by side, and the comment about it resolved.</p>
            </div>
          </div>
        </section>

        <section className="cta cta2" aria-labelledby="cta-heading">
          <div className="closer">
            <canvas className="closer-dots" aria-hidden="true" />
            <div className="closer-copy">
              <h2 id="cta-heading">Stop circling things in red</h2>
              <p className="cta-sub">Snap the page you’ve been arguing about and point at the part you mean.</p>
              <div className="hero-ctas">
                <Link className="pill" href={SIGN_UP}>Start a canvas</Link>
                <a className="btn-line" href={CHROME} target="_blank" rel="noopener">Add to Chrome</a>
              </div>
            </div>
          </div>
        </section>
      </div></div></main>

      <footer className="site-footer"><div className="wrap wide"><div className="inner">
        <div className="ft-grid">
          <div className="ft-brand">
            <Link className="logo ft-logo" href="/" aria-label="relay home"><Mark /><span>relay</span></Link>
            <p className="ft-tag">Comments on the real page, where your team and your coding agent can both use them.</p>
          </div>
          <nav className="ft-col" aria-label="Product"><h3>Product</h3><ul><li><a href="#how">How it works</a></li><li><a href="#uses">What it’s for</a></li><li><a href={CHROME} target="_blank" rel="noopener">Chrome extension</a></li></ul></nav>
          <nav className="ft-col" aria-label="Your account"><h3>Account</h3><ul><li><Link href={SIGN_UP}>Sign up</Link></li><li><Link href="/login">Log in</Link></li></ul></nav>
        </div>
        <div className="ft-bottom"><span>© 2026 relay</span><nav className="ft-links" aria-label="Legal"><Link href="/privacy">Privacy</Link></nav></div>
      </div></div></footer>
      <LandingMotion />
    </div>
  );
}

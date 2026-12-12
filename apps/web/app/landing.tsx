import { Schibsted_Grotesk } from "next/font/google";
import Link from "next/link";
import { Fragment } from "react";
import { Mark } from "./mark";
import s from "./landing.module.css";

const grotesk = Schibsted_Grotesk({ subsets: ["latin"], display: "swap" });
const CHROME = "https://chromewebstore.google.com/detail/relay/hminfifaglcghcbgfkobbpibpkelnfne";
const SIGN_UP = "/login?mode=signup";

// A line whose letters drop into place one after another.
function Letters({ text }: { text: string }) {
  let i = 0;
  return text.split(" ").map((word, w) => (
    <Fragment key={w}>
      {w > 0 && " "}
      <span className={s.word}>
        {[...word].map((c) => <span key={i} className={s.letter} style={{ "--i": i++ } as React.CSSProperties}>{c}</span>)}
      </span>
    </Fragment>
  ));
}

// The real canvas and toolbar, with FreshCut as the example app and made-up people:
// scripts/landing/shots.mjs retakes the pictures.
const SHOTS = [
  {
    id: "canvas", name: "One canvas", src: "board", w: 2560, h: 1600,
    alt: "A relay canvas holding five screens of FreshCut's dashboard, desktop and phone, with three comments pinned to them",
    text: "Every screen side by side, at its true size, for the whole team.",
  },
  {
    id: "snap", name: "Snap a page", src: "toolbar", w: 2560, h: 1600,
    alt: "FreshCut's dashboard in a browser, with relay's toolbar in the bottom right corner",
    text: "Press Snap in the toolbar and the page goes to your canvas with its text, fonts and layout intact. It works on localhost, on staging and behind a login. Passwords are never copied.",
  },
  {
    id: "comment", name: "Comment on an element", src: "comment", w: 2560, h: 1600,
    alt: "A comment thread attached to one button, which is outlined on the page and selected in the HTML tree",
    text: "Frames are still pages underneath. relay outlines whatever you point at, and your comment stays pinned to it.",
  },
  {
    id: "agent", name: "Hand it to your agent", src: "agent", w: 1120, h: 1240,
    alt: "relay's Copy for AI agent window: a screenshot with the button outlined, above the prompt",
    text: "Copy the thread, the element’s HTML and styles, and a screenshot in one go. Paste it into Claude Code or whichever agent you use.",
  },
  {
    id: "compare", name: "Compare the fix", src: "versions", w: 2560, h: 920,
    alt: "Two versions of the same screen side by side. The button that read Approve and publish now reads Publish to Intercom",
    text: "Snap it again and the new version sits beside the old one. Share the link and anyone can look, with or without an account.",
  },
];

// What you see at relayhandoff.design when you're signed out: what relay is, which stays
// put, beside pictures of it, which scroll.
export function Landing() {
  return (
    <div className={`${s.page} ${grotesk.className}`}>
      <header className={s.side}>
        <Link href="/" className={s.brand}><Mark className={s.logo} />relay</Link>
        <div className={s.intro}>
          <h1 aria-label="Comment on the real thing"><span aria-hidden="true"><Letters text="Comment on the real thing" /></span></h1>
          <p>relay copies live pages onto a canvas your team shares. Pin a comment to the exact button you mean, then hand the fix to your coding agent.</p>
          <div className={s.actions}>
            <Link href={SIGN_UP} className={s.button}>Start a canvas</Link>
            <Link href="/login" className={s.quiet}>Log in</Link>
          </div>
        </div>
        <nav className={s.index} aria-label="On this page">
          {SHOTS.map((x) => <a key={x.id} href={`#${x.id}`}>{x.name}</a>)}
        </nav>
      </header>

      <main className={s.shots}>
        {SHOTS.map((x, i) => (
          <figure key={x.id} id={x.id}>
            <div className={x.h > x.w ? `${s.picture} ${s.tall}` : s.picture}>
              <img src={`/landing/${x.src}.webp`} width={x.w} height={x.h} alt={x.alt} loading={i ? "lazy" : undefined} fetchPriority={i ? undefined : "high"} />
            </div>
            <figcaption><h2>{x.name}</h2><p>{x.text}</p></figcaption>
          </figure>
        ))}
        <footer className={s.foot}>
          <a href={CHROME} target="_blank" rel="noopener">Chrome extension</a>
          <Link href="/privacy">Privacy</Link>
        </footer>
      </main>
    </div>
  );
}

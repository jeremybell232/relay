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

// The pictures are the real canvas and toolbar, with FreshCut as the example site and
// made-up people: scripts/landing/shots.mjs retakes them.
const FEATURES = [
  {
    title: "Snap any page", src: "toolbar", w: 2560, h: 1600,
    alt: "FreshCut's home page in a browser, with relay's toolbar in the bottom right corner",
    text: "Press Snap and the page goes to your canvas with its text, fonts and layout intact. It works on localhost, on staging and behind a login.",
  },
  {
    title: "Comment on the element itself", src: "comment", w: 2560, h: 1600,
    alt: "A comment thread attached to the Watch a demo button, which is outlined on the page and selected in the HTML tree",
    text: "Frames are still pages underneath. relay outlines whatever you point at, and your comment stays pinned to it.",
  },
  {
    title: "Hand the fix to your agent", src: "agent", w: 1120, h: 1240,
    alt: "relay's Copy for AI agent window: a screenshot with the button outlined, above the prompt",
    text: "Copy the thread, the element\u2019s HTML and styles, and a screenshot in one go. Paste it into Claude Code or whichever agent you use.",
  },
];
const DETAILS = [
  ["Desktop, tablet and phone", "Switch the size in the toolbar and snap each one."],
  ["Everyone at once", "Frames move and replies arrive as they happen."],
  ["No account to look", "Share a link and anyone can read the comments."],
  ["Passwords stay out", "relay never copies what\u2019s in a password field."],
];

// What you see at relayhandoff.design when you're signed out.
export function Landing() {
  return (
    <div className={`${s.page} ${grotesk.className}`}>
      <header className={s.top}>
        <Link href="/" className={s.brand}><Mark className={s.logo} />relay</Link>
        <nav aria-label="Account">
          <Link href="/login" className={s.quiet}>Log in</Link>
          <Link href={SIGN_UP} className={s.button}>Sign up</Link>
        </nav>
      </header>

      <main>
        <section className={s.hero}>
          <h1 aria-label="Comment on the real thing"><span aria-hidden="true"><Letters text="Comment on the real thing" /></span></h1>
          <p>relay copies live pages onto a canvas your team shares. Pin a comment to the exact button you mean, then hand the fix to your coding agent.</p>
          <div className={s.actions}>
            <Link href={SIGN_UP} className={s.button}>Start a canvas</Link>
            <a href={CHROME} target="_blank" rel="noopener" className={s.second}>Add to Chrome</a>
          </div>
          <div className={s.picture}>
            <img src="/landing/board.webp" width={2560} height={1600} fetchPriority="high" alt="A relay canvas holding FreshCut's whole home page at desktop, tablet and phone widths, beside its sign-up and login pages, with comments pinned to them" />
          </div>
        </section>

        {FEATURES.map((x) => (
          <section key={x.src} className={s.feature}>
            <div className={s.words}><h2>{x.title}</h2><p>{x.text}</p></div>
            <div className={x.h > x.w ? `${s.picture} ${s.tall}` : s.picture}>
              <img src={`/landing/${x.src}.webp`} width={x.w} height={x.h} loading="lazy" alt={x.alt} />
            </div>
          </section>
        ))}

        <section className={s.compare}>
          <h2>See what changed</h2>
          <p>Snap it again and the new version sits beside the old one.</p>
          <div className={s.picture}>
            <img src="/landing/versions.webp" width={2560} height={920} loading="lazy" alt="Two versions of FreshCut's home page side by side. The button that read Watch a demo now reads Watch a 2-minute demo" />
          </div>
          <ul className={s.details}>
            {DETAILS.map(([name, text]) => <li key={name}><h3>{name}</h3><p>{text}</p></li>)}
          </ul>
        </section>

        <section className={s.close}>
          <h2>Start with the page you argue about most</h2>
          <Link href={SIGN_UP} className={s.button}>Start a canvas</Link>
        </section>
      </main>

      <footer className={s.foot}>
        <span className={s.brand}><Mark className={s.logo} />relay</span>
        <nav aria-label="Footer">
          <a href={CHROME} target="_blank" rel="noopener">Chrome extension</a>
          <Link href="/login">Log in</Link>
          <Link href="/privacy">Privacy</Link>
        </nav>
      </footer>
    </div>
  );
}

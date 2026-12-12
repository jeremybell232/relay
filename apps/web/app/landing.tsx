import { Schibsted_Grotesk } from "next/font/google";
import Link from "next/link";
import { Fragment } from "react";
import { Board, Giant } from "./board";
import { Mark } from "./mark";
import s from "./landing.module.css";

const grotesk = Schibsted_Grotesk({ subsets: ["latin"], display: "swap" });
const CHROME = "https://chromewebstore.google.com/detail/relay/hminfifaglcghcbgfkobbpibpkelnfne";
const SIGN_UP = "/login?mode=signup";
const HERO = ["Comment on", "the real thing"];
const TINTS = ["#0d99ff", "#14b89c", "#f24e8a", "#ff9f1a", "#8b5cf6"];

// A line whose letters drop into place one after another; about one in four lands in a
// color and settles into the line's own. `from`: how many letters went before it.
function Letters({ text, from = 0 }: { text: string; from?: number }) {
  let i = from;
  return text.split(" ").map((word, w) => (
    <Fragment key={w}>
      {w > 0 && " "}
      <span className={s.word}>
        {[...word].map((c) => {
          const n = i++;
          const tint = (n * 7 + 3) % 11 < 3 ? TINTS[n % TINTS.length] : null;
          return <span key={n} className={tint ? `${s.letter} ${s.tinted}` : s.letter} style={{ "--i": n, "--tint": tint ?? undefined } as React.CSSProperties}>{c}</span>;
        })}
      </span>
    </Fragment>
  ));
}

// One comment's morning, in order. The pictures are the real canvas and toolbar with a
// made-up file: scripts/landing/shots.mjs retakes them, and writes the hero's live frames.
const STORY = [
  {
    at: "9:12", title: "Kit snaps the page", text: "Click relay in Chrome, press Snap, and the page lands on your canvas with its text, fonts and layout intact. It works on localhost, on staging and behind a sign-in.",
    picture: <img src="/landing/toolbar.webp" width={2560} height={1600} loading="lazy" alt="A ferry booking site in a browser, with relay's toolbar in the bottom right corner" />,
  },
  {
    at: "9:14", title: "Ana points at one button", text: "Frames are still pages underneath. relay finds the element you\u2019re pointing at, outlines it and pins your comment to it.",
    picture: <img src="/landing/comment.webp" width={2560} height={1600} loading="lazy" alt="A comment thread attached to one Book button, which is outlined on the page and selected in the HTML tree" />,
  },
  {
    at: "9:20", title: "An agent gets the whole story", text: "One button copies the thread, the element\u2019s selector, styles and HTML, and a screenshot with it outlined. Paste it into Claude Code or whichever agent you use.",
    picture: (
      <div className={s.handoff}>
        <img src="/landing/agent.webp" width={1120} height={1240} loading="lazy" alt="relay's Copy for AI agent window: a screenshot with the Book button outlined, above the prompt" />
        <Terminal />
      </div>
    ),
  },
  {
    at: "9:26", title: "Kit snaps it again", text: "The new version lands on the same canvas as the old one, so everyone can see what changed before Ana resolves the comment.",
    picture: (
      <div className={s.versions}>
        <figure><figcaption>9:12</figcaption><img src="/landing/before.webp" width={1800} height={1125} loading="lazy" alt="Before: every sailing has the same filled Book button" /></figure>
        <figure><figcaption>9:26</figcaption><img src="/landing/after.webp" width={1800} height={1125} loading="lazy" alt="After: only the cheapest sailing has a filled Book button" /></figure>
      </div>
    ),
  },
];

const ASKED = [
  ["Can I snap a page that needs a sign-in?", "Yes. relay copies what your browser is already showing. Passwords are never copied."],
  ["Does everyone need an account to look?", "No. Set the link to Can view and anyone can open the file and read the comments."],
  ["What about phones and tablets?", "Switch the size in the toolbar and snap each one. They sit on the canvas at their true scale."],
  ["Can we be in there at the same time?", "Yes. Frames move and replies arrive as they happen, and you can see who\u2019s there with you."],
];

// What you see at relayhandoff.design when you're signed out.
export function Landing() {
  return (
    <div className={`${s.page} ${grotesk.className}`}>
      <Board
        hero={
          <div className={s.hero}>
            <header className={s.top}>
              <Link href="/" className={s.brand} data-one><Mark className={s.logo} />relay</Link>
              <nav aria-label="Account">
                <Link href="/login">Log in</Link>
                <Link href={SIGN_UP} className={s.button}>Sign up</Link>
              </nav>
            </header>
            <h1 aria-label={HERO.join(" ")} data-one>
              <span aria-hidden="true"><Letters text={HERO[0]} /></span>{" "}
              <span aria-hidden="true"><Letters text={HERO[1]} from={HERO[0].length} /></span>
            </h1>
            <p className={s.lede}>
              relay copies live pages onto a canvas your team shares. Pin a comment to the exact button you mean, then hand the fix to your coding agent.
            </p>
            <div className={s.actions}>
              <Link href={SIGN_UP} className={s.button}>Start a canvas</Link>
              <a href={CHROME} target="_blank" rel="noopener" className={s.more}>Add relay to Chrome</a>
            </div>
          </div>
        }
      >
        <main>
          <section className={s.story}>
            <h2>One comment, from pointing to fixed</h2>
            <ol>
              <li className={s.rail} aria-hidden="true"><i>A</i></li>
              {STORY.map((x) => (
                <li key={x.at} className={s.step}>
                  <div className={s.words}>
                    <time>{x.at}</time>
                    <h3>{x.title}</h3>
                    <p>{x.text}</p>
                  </div>
                  <div className={s.picture}>{x.picture}</div>
                </li>
              ))}
            </ol>
          </section>

          <section className={s.asked}>
            <h2>Asked and resolved</h2>
            <dl>
              {ASKED.map(([q, a]) => (
                <div key={q}><dt>{q}</dt><dd>{a}</dd></div>
              ))}
            </dl>
          </section>
        </main>

        <footer className={s.end}>
          <Giant className={s.giant} />
          <div>
            <h2>Bring the five screens you argue about most</h2>
            <Link href={SIGN_UP} className={s.button}>Start a canvas</Link>
          </div>
          <nav aria-label="Footer">
            <a href={CHROME} target="_blank" rel="noopener">Chrome extension</a>
            <Link href="/login">Log in</Link>
            <Link href="/privacy">Privacy</Link>
          </nav>
        </footer>
      </Board>
    </div>
  );
}

function Terminal() {
  return (
    <figure className={s.term} aria-label="An example of an agent working from the pasted comment">
      <figcaption><i /><i /><i />~/tideline</figcaption>
      <div>
        <p><b>&gt;</b> [Image #1] Please address this design feedback in this project&rsquo;s code.</p>
        <p className={s.quote}>Ana: Make this one stand out. It&rsquo;s the cheapest sailing of the day.</p>
        <p className={s.quote}>Element: button.btn, which reads &ldquo;Book&rdquo;</p>
        <p><em>&bull;</em> Found it in src/SailingRow.tsx</p>
        <pre><del>- &lt;button className=&quot;btn book&quot;&gt;</del>{"\n"}<ins>+ &lt;button className={"{"}cheapest ? &quot;btn book&quot;</ins>{"\n"}<ins>+   : &quot;btn book quiet&quot;{"}"}&gt;</ins></pre>
        <p><em>&bull;</em> The cheapest sailing keeps the filled button. The others are quiet now.</p>
      </div>
    </figure>
  );
}

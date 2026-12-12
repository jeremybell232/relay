import { Figtree } from "next/font/google";
import Link from "next/link";
import { Fragment } from "react";
import { Mark, R } from "./mark";
import s from "./landing.module.css";

const figtree = Figtree({ subsets: ["latin"], display: "swap" });
const CHROME = "https://chromewebstore.google.com/detail/relay/hminfifaglcghcbgfkobbpibpkelnfne";
const SIGN_UP = "/login?mode=signup";

const HERO = ["see every screen", "one shared canvas for the product you\u2019re building"];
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

// What you see at relayhandoff.design when you're signed out. The pictures are the real
// canvas and toolbar with a made-up file: scripts/landing/shots.mjs retakes them.
export function Landing() {
  return (
    <div className={`${s.page} ${figtree.className}`}>
      <header className={s.top}>
        <nav className={s.nav} aria-label="Main">
          <Link href="/" className={s.brand}>
            <Mark className={s.logo} />
            relay
          </Link>
          <div className={s.links}>
            <a href="#snap">snap</a>
            <a href="#comment">comment</a>
            <a href="#hand-off">hand off</a>
          </div>
          <div className={s.account}>
            <Link href="/login">log in</Link>
            <Link href={SIGN_UP} className={s.signup}>sign up</Link>
          </div>
        </nav>
      </header>

      <main className={s.main}>
        <div className={s.slope} aria-hidden="true" />
        <section className={s.hero}>
          <h1 aria-label={`${HERO[0]}: ${HERO[1]}`}>
            <span aria-hidden="true"><Letters text={HERO[0]} /></span>{" "}
            <span aria-hidden="true"><Letters text={HERO[1]} from={HERO[0].length} /></span>
          </h1>
          <p className={s.lede}>
            relay copies real pages onto a canvas. Lay them side by side, comment on the exact button you mean, and hand the fix to your coding agent.
          </p>
          <div className={s.actions}>
            <Link href={SIGN_UP} className={s.button}>start a canvas</Link>
            <a href={CHROME} target="_blank" rel="noopener" className={s.more}>add relay to Chrome &rarr;</a>
          </div>
          <div className={`${s.shot} ${s.heroShot}`}>
            <img src="/landing/board.webp" width={2560} height={1600} fetchPriority="high" alt="A relay canvas holding five screens of a ferry booking site, desktop and phone, with three people's comments pinned to them" />
          </div>
        </section>

        <div className={s.frame}>
          <section id="snap" className={s.arch}>
            <Handles />
            <div className={s.dome}>
              <h2>press snap, keep the page</h2>
              <p>
                Click relay in Chrome and a small toolbar appears in the corner. Press Snap and the page lands on your canvas just as it looked, with its text, fonts and layout intact.
              </p>
            </div>
            <div className={s.shot}>
              <img src="/landing/toolbar.webp" width={2560} height={1600} loading="lazy" alt="The ferry booking site in a browser, with relay's toolbar in the bottom right corner" />
            </div>
          </section>

          <section className={s.pair}>
            <Handles middle />
            <div>
              <h3>anywhere Chrome goes</h3>
              <p>Localhost, staging, pages behind a sign-in, or someone else&rsquo;s site. Passwords are never copied.</p>
            </div>
            <div>
              <h3>desktop, tablet and phone</h3>
              <p>Switch the size in the toolbar and snap each one. They line up on the canvas at their true scale.</p>
            </div>
          </section>

          <section id="comment" className={s.block}>
            <Handles />
            <div className={s.mesh} aria-hidden="true" />
            <div className={s.intro}>
              <h2>comment on the button itself</h2>
              <p>
                Every frame is still a page underneath. Point at anything and relay outlines the element, finds it in the HTML and pins your comment there.
              </p>
            </div>
            <div className={s.shot}>
              <img src="/landing/comment.webp" width={2560} height={1600} loading="lazy" alt="A comment thread attached to one Book button, which is outlined on the page and selected in the HTML tree" />
            </div>
          </section>

          <section className={s.pair}>
            <Handles middle />
            <div>
              <h3>work in the same file</h3>
              <p>Frames move and replies arrive as they happen. The faces in the corner show who&rsquo;s here with you.</p>
            </div>
            <div>
              <h3>bring people in</h3>
              <p>Invite your team or share a link. Type @ to tag someone in a comment, and they&rsquo;ll hear about it.</p>
            </div>
          </section>

          <section id="hand-off" className={s.block}>
            <Handles />
            <div className={s.mesh} aria-hidden="true" />
            <div className={s.intro}>
              <h2>hand the comment to your agent</h2>
              <p>
                One button copies the thread, the element&rsquo;s selector, styles and HTML, and a screenshot with it outlined. Paste it into Claude Code or whichever agent you use.
              </p>
            </div>
            <div className={s.handoff}>
              <div className={s.agentShot}>
                <img src="/landing/agent.webp" width={1120} height={1240} loading="lazy" alt="relay's Copy for AI agent window: a screenshot with the Book button outlined, above the prompt" />
              </div>
              <Terminal />
            </div>
          </section>

          <section className={s.end}>
            <Handles />
            <div className={s.bowl}>
              <h2>put the whole product on the table</h2>
              <p>Start with the five screens you argue about most.</p>
              <Link href={SIGN_UP} className={s.button}>start a canvas</Link>
            </div>
          </section>
        </div>
      </main>

      <footer className={s.footer}>
        <svg className={s.giant} viewBox="315 382 536 509" aria-hidden="true">
          <path d={R} fillRule="evenodd" />
        </svg>
        <div className={s.foot}>
          <span className={s.tile}><Mark /></span>
          <div>
            <h3>relay</h3>
            <Link href={SIGN_UP}>sign up</Link>
            <Link href="/login">log in</Link>
            <a href={CHROME} target="_blank" rel="noopener">Chrome extension</a>
          </div>
          <div>
            <h3>legal</h3>
            <Link href="/privacy">privacy</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

// The little squares where the frame's lines cross, like a selection on the canvas.
function Handles({ middle }: { middle?: boolean }) {
  return (
    <>
      <i className={`${s.handle} ${s.left}`} aria-hidden="true" />
      {middle && <i className={`${s.handle} ${s.mid}`} aria-hidden="true" />}
      <i className={`${s.handle} ${s.right}`} aria-hidden="true" />
    </>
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

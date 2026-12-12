import type { ReactNode } from "react";
import Link from "next/link";
import { fonts } from "../fonts";
import { Mark } from "../mark";
import "./login.css";

// The split screen around logging in, signing up and setting a new password.
export const SignInFrame = ({ children }: { children: ReactNode }) => (
  <main className={`signin ${fonts}`}>
    <aside className="visual" aria-hidden="true">
      <Link className="brand" href="/" tabIndex={-1}><Mark /><span>relay</span></Link>
      <div className="stage">
        <div className="scene">
          <div className="frames">
            <figure><figcaption><b>Home</b>1280</figcaption><div className="pg desk"><i /><i /><i className="hit"><em className="pin">A</em></i><i /></div></figure>
            <figure><figcaption>390</figcaption><div className="pg phone"><i /><i /><i /><i /></div></figure>
          </div>
          <div className="thread">
            <p><em>A</em><span><b>Ana</b> The link further down says it’s 2 minutes. Say that here too.</span></p>
            <p><em className="kit">K</em><span><b>Kit</b> Good call. Changing it.</span></p>
          </div>
        </div>
      </div>
      <p className="tagline">One snap away<span>from useful feedback.</span></p>
    </aside>
    <section className="panel">
      <div className="form-wrap">
        <Link className="brand mobile-brand" href="/"><Mark /><span>relay</span></Link>
        {children}
      </div>
    </section>
  </main>
);

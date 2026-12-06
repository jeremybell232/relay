import Link from "next/link";

export const metadata = { title: "Privacy · relay", description: "What relay and the relay Chrome extension collect, and what they don't." };

// Linked from the Chrome Web Store listing (apps/extension/store/listing.md). Keep it
// in step with what the extension and the app actually do.
export default function Privacy() {
  return (
    <main className="shell prose">
      <h1>Privacy</h1>
      <p className="muted">Last updated December 6, 2026</p>

      <p>
        relay puts snapshots of web pages on a shared canvas for your team. This page covers the relay website
        (relayhandoff.design) and the relay extension for Chrome. In short: relay only copies a page when you snap it,
        it keeps what you snap for your team, and it never sells or shares your data for advertising.
      </p>

      <h2>What the extension reads</h2>
      <p>
        The extension does nothing on a page until you click its icon or press its shortcut on that tab. It then shows
        the relay toolbar, and only when you press <b>Snap</b> does it copy the page. It does not read your browsing
        history, watch the pages you visit or run in the background on other sites.
      </p>

      <h2>What relay collects</h2>
      <ul>
        <li>
          <b>Your account:</b> your email address, and your name and picture if you sign in with Google or Slack.
          Passwords are stored by our sign-in provider (Supabase), never by relay in plain text.
        </li>
        <li>
          <b>The pages you snap:</b> a copy of the page as it looks: its HTML, styles, images and fonts, plus its
          address, title, window size and scroll position. Text typed into form fields is included, unless you turn
          that off for the site. Passwords and hidden form fields are never copied.
        </li>
        <li>
          <b>Your canvas:</b> where snapshots sit, page names, comments and notes you add.
        </li>
        <li>
          <b>Failed snaps:</b> when a snap fails, the step it failed at, the error message, the site's host name and
          the page's size, so we can fix the problem.
        </li>
      </ul>

      <h2>What stays on your device</h2>
      <p>
        The extension keeps its connection to your relay project (a token that can only add snapshots to that project)
        and the list of sites you've allowed it to snap, in Chrome's storage on your computer. In an incognito window
        they're kept in memory only, and forgotten when the last incognito window closes. Signing out of relay cancels
        the extension's connection.
      </p>

      <h2>Who can see it</h2>
      <p>
        Snapshots and canvases are private to the members of the team that owns the project. They're stored with
        Supabase (database and private file storage) and served by Vercel, which host relay for us. Sign-in goes
        through Google or Slack if you choose them, and account emails are sent with Resend. These providers process
        data only to run relay.
      </p>
      <p>
        relay doesn't sell your data, use it for advertising, or share it with anyone else, except where the law
        requires it.
      </p>

      <h2>Keeping and deleting</h2>
      <p>
        What you snap is kept until you delete it. You can delete snapshots and projects in relay at any time. To
        delete your account and everything in it, contact us at the email address on relay's Chrome Web Store listing.
      </p>

      <h2>Chrome Web Store</h2>
      <p>
        The use of information received from Google APIs and the extension adheres to the Chrome Web Store User Data
        Policy, including the Limited Use requirements. Data is used only to provide relay's single purpose: snapping
        pages onto your team's canvas.
      </p>

      <h2>Changes</h2>
      <p>If this policy changes, we'll update this page and the date at the top.</p>

      <p className="muted">
        <Link href="/">relay</Link>
      </p>
    </main>
  );
}

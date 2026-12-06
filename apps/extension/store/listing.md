# Chrome Web Store listing

What to paste into the Chrome Web Store Developer Dashboard for the relay extension.
Build the package with `node apps/extension/build.mjs --store`. That writes
`apps/extension/relay-<version>.zip`, which has no development `key`.

## Package

- **Upload:** `apps/extension/relay-<version>.zip`
- **The ID changes.** The store gives the extension its own ID, different from the development one (`kggbbhoakbhbfjhmbekclligndiemaeo`).
  - After the first upload, add the store ID to `EXTENSION_IDS` in `packages/server/src/capture-tokens.js` and deploy.
  - Until then, the store build can't connect to relay.

## Store listing tab

**Name:** relay

**Summary** (132 characters max):

> Snap any web page onto your team's relay canvas, styles, fonts and images included.

**Description:**

> relay puts pages from the web on a shared canvas, so your team can look at them side by side, arrange them and talk about them.
>
> Click the relay icon on any page (or press Alt+Shift+R) and a small toolbar appears. Press Snap, and relay copies the page as it looks right now, onto your team's canvas at relayhandoff.design:
>
> • The whole page, not a flat image: text stays sharp and the layout keeps working at any zoom.
> • Styles, web fonts and images come along, even from other sites and CDNs.
> • Works on sites you don't control, behind a sign-in, and on local files.
> • Snap at desktop, tablet or phone size from the toolbar.
> • Pick which canvas page each snap lands on.
>
> Your snaps are private to your team. relay only reads a page when you click its icon and press Snap, and never copies passwords. In incognito windows, relay keeps its connection in memory only.
>
> You'll need a relay account (free) at https://relayhandoff.design.

**Category:** Tools (alternative: Workflow & Planning)

**Language:** English

**Graphic assets** (from `apps/extension/store/`):

| Asset | File | Size |
|---|---|---|
| Store icon | `icon-128.png` | 128×128 |
| Screenshots | `screenshot-1.png` … `screenshot-4.png` | 1280×800 |
| Small promo tile | `promo-small.png` | 440×280 |
| Marquee promo tile (optional) | `promo-marquee.png` | 1400×560 |

**Additional fields:**

- **Homepage URL:** https://relayhandoff.design
- **Support URL:** https://relayhandoff.design

## Privacy practices tab

**Single purpose:**

> relay copies the web page you're looking at, when you ask it to, onto your team's relay canvas.

**Permission justifications:**

- **activeTab:** When you click the relay icon or press its shortcut, relay shows its toolbar on that tab and, when you press Snap, reads the page to copy it. It has no access to tabs you haven't clicked it on.
- **scripting:** Puts the relay toolbar into the tab you clicked relay on. It's also used to show the toolbar again after the page reloads, but only if you opened it on that tab and site.
- **storage:** Keeps your connection to your relay project and the list of sites you've agreed to snap. In incognito windows these are kept only in memory.
- **Host permission, relayhandoff.design:** relay's own service, where snapshots are sent and where you sign in to connect the extension to a project.
- **Host permission, ykfghfbdmywyscxwjnji.supabase.co:** relay's file storage. Snapshots are uploaded there over a one-time upload link from relayhandoff.design.
- **Optional host permission, `<all_urls>`:** Not requested at install. It's asked for only if you turn on "always show on this site". It's also used to fetch a page's own images, fonts and stylesheets from other domains (such as CDNs), so a snapshot looks like the page.

**Remote code:** No, I am not using remote code. All JavaScript is in the package. Snapshots are stored as page copies and never run as code in the extension.

**Data usage**, what relay collects:

- [x] **Authentication information:** the token that connects the extension to your relay project.
- [x] **Website content:** the page you snap (text, images, layout), only when you press Snap.
- Not collected:
  - personally identifiable info
  - health info
  - financial and payment info
  - personal communications
  - location
  - web history
  - user activity

  Account details are handled by the relayhandoff.design website, not by the extension.

**Certify all three:**

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** https://relayhandoff.design/privacy

## Distribution tab

- **Visibility:** Unlisted while in beta. Only people with the link can install it. Switch to Public later.
- **Regions:** All regions.
- **Pricing:** Free.

## Account (one-time, done by you)

- **Register:** https://chrome.google.com/webstore/devconsole. Registration has a one-time US$5 fee.
- **Verify:** confirm the contact email on the Account page. The store shows it on the listing.

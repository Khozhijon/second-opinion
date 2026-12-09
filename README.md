# Second Opinion

**Try up to four pieces on with one photo, then ask a friend before you buy.**

Second Opinion is a virtual fitting room built on the [Clothsy AI try-on API](https://clothsyai.fabricvton.com/docs/api). A shopper adds one photo and puts up to four pieces on a rail, from the built-in shop or from any store. They see every look side by side with a before/after slider, get their size from the garment's measurements, and mark each piece Keep, Maybe or Skip. A private link lets a friend vote on the looks. The votes come back in a reply link, and nothing is stored on a server.

Built for **HackTheFashion Global '26**, track **Try-On Commerce**.

- Live demo: https://khozhijon.github.io/second-opinion/
- No photo, no wait: https://khozhijon.github.io/second-opinion/#/tour (four finished looks on a synthetic model)
- Demo store with the one-line widget: https://khozhijon.github.io/second-opinion/store/
- Video: _(link added at submission)_

## Why

Online shoppers decide between pieces, not one item at a time, and they often ask someone before buying. Without a way to compare, they guess, or they buy several versions and send most of them back. [Coresight Research](https://coresight.com/research/the-true-cost-of-apparel-returns-alarming-return-rates-require-loss-minimization-solutions/) put the US online apparel return rate at 24.4% (year to March 2023). Second Opinion makes try-on a decision tool: compare the whole rail, get a second opinion, and skip the piece before checkout instead of returning it after.

## Which size?

A try-on shows style. It cannot show size, and size is the reason for returns that brands name most. So beside every look the app compares the garment's measurements with the shopper's (`public/lib/fit.js`, unit-tested):

- the answer comes with the arithmetic, "Take M: 10 cm of room at the chest", and every other size beside it;
- it says "between S and M", "even XS will be loose" or "not made in your size" when that is true;
- no size chart means no size: nothing is guessed from a picture;
- measurements stay in the browser, and a friend sees a suggested size only if the shopper ticks the box.

The demo shop's charts are illustrative. A store passes its own with `data-sizes`.

## New during the submission period (from 8 Dec 2026)

First version 27–28 Nov, improved on 7 Dec and up to the opening of submissions (09:00 UTC, 8 Dec). Since then: size advice (above), a fairer pace for status checks, fixes for reloads and for live re-runs that hit a limit, and four finished looks on one model. The commit history has the dates.

## How it uses the Clothsy API

| What | How | Where |
|---|---|---|
| Official SDK | `clothsy-ai` runs on the server only; the key is in `CLOTHSY_API_KEY` and never reaches a browser | `server/app.js` |
| Upload once | The shopper photo goes to `images.upload` once, and the `img_…` id is reused for every piece on the rail. Shop garments and synthetic models are uploaded when the server starts; garment ids are cached for 23 h | `/api/photo`, `shopGarment()` |
| Async + progress | `tryons.create` returns at once, and the browser polls `retrieve` every 2.5 s with a live timer and the final seconds per look | `/api/tryons`, `public/app.js` |
| Idempotency | One key per shopper click (`photoNonce_itemKey_attempt`). Retries reuse it, so nothing starts or charges twice | `startLook()` |
| Ready-made looks | Results the API has already made for a synthetic model and a shop piece are kept in the repo and shown at once, labelled "made earlier" with the time they took. They cost no credits, and "Re-make with AI" makes a new one | `public/samples/`, `startLook()` |
| Rate limits | A FIFO pacer keeps starts at or under 12 a minute; status checks are cached, shared out between the looks being polled (about every 5 s each when four are running) and capped at 50 a minute for the whole server (Clothsy allows 60). The SDK honours `Retry-After` | `server/guard.js`, `lookStatus()` |
| Errors | The error codes a shopper can cause or run into become plain advice with a next step ("use a full-length photo of just you", "save the image and upload it instead") | `server/advice.js` |
| Product titles | The product name is always sent as `title` for better garment placement | `/api/tryons` |
| Consent | No upload before an explicit adult-and-consent checkbox; `consent: true` is sent only then. Or pick one of two **synthetic models** (fully AI-generated, labelled as such) to try the app without uploading yourself; the server uploads its own copy of the model, so no other image can pass as one | photo step, `/api/model` |
| AI label | Every result is captioned "AI-generated try-on" and has matching alt text, as Clothsy's AI-label guide asks | all views |
| Credit guard | `account.credits()` plus a per-visitor daily limit, a daily cap for all visitors together and a credit floor keep the free demo usable for everyone. The visitor id counts `X-Forwarded-For` from the right, so a faked header can't reset it. Sample looks stay open when live try-ons pause | `server/guard.js` |

## Run it

Requires Node 20+.

```bash
npm install
npm run dev        # demo engine: no key, no credits, clearly labelled
```

Open http://localhost:8787. The demo engine is a stand-in for the Clothsy API that the SDK talks to through its `fetch` option (`server/mock-clothsy.js`). Its "results" are rough overlays labelled "not AI", never passed off as try-ons.

With a real key:

```bash
CLOTHSY_API_KEY=clothsy_live_... npm start
```

| Env var | Default | Meaning |
|---|---|---|
| `CLOTHSY_API_KEY` | none | Server-side key. Without it, the demo engine runs |
| `CLOTHSY_MOCK` | | `1` forces the demo engine |
| `PORT` | 8787 | |
| `ALLOWED_ORIGINS` | | Comma-separated origins allowed to call the API (e.g. the GitHub Pages site) |
| `VISITOR_DAILY` | 4 | Live try-ons per visitor per UTC day |
| `DAILY_CAP` | 25 | Live try-ons per UTC day for all visitors together |
| `PROXY_HOPS` | 1 | Proxies in front of the server that append to `X-Forwarded-For` (Render: 1) |
| `CREDIT_FLOOR` | 8 | Live try-ons pause at this many credits left |
| `UPLOADS_PER_VISITOR` / `UPLOADS_DAILY` | 12 / 200 | Picture uploads per UTC day |

### Tests

```bash
npm test                      # server, guard, error mapping, size advice (node:test)
npx playwright install chromium   # once, for the two browser runs
npm run dev & npm run qa      # whole shopper + friend flow in headless Chromium
npm run qa:errors             # error states + axe-core WCAG 2.1 AA scans
npm run qa:errors -- --mobile # the same on a 390×844 touch phone
```

The demo engine can show every error on purpose: a piece whose title contains "reject" is refused, and one whose title contains "fail" fails mid-way (its credit comes back).

## Accessibility

- The states scanned by `npm run qa:errors` (each step, the friend page, sample looks, privacy and the error states) have zero automated axe-core WCAG 2.1 A/AA violations on desktop and on a phone.
- Keyboard first: skip link, visible focus, focus moves to the new view on every step and stays on the control you used when a list redraws.
- A polite live region announces what changed ("Linen shirt added to your rail. 2 of 4."), and the fitting room marks looks in progress with `aria-busy`.
- The before/after slider is a real range input with a spoken value; toggles use `aria-pressed`; disabled links can't be followed by keyboard either.
- Each view sets its own page title. Motion stops under `prefers-reduced-motion`, and selected states stay visible in Windows high-contrast mode.

## When things go wrong

| Situation | What the shopper sees |
|---|---|
| A Clothsy error | A plain title, the fix, and a button to retry or to go to the step that fixes it (`server/advice.js`); codes only a developer could cause get a plain "try again" |
| A look fails mid-way | "That look didn't finish", the credit is returned, and "Try again" starts a fresh attempt |
| Free server asleep | "Waking the fitting room…" while the browser waits up to 90 s, instead of an error |
| Offline | A notice; looks in progress carry on when the connection returns |
| Photo older than 24 h | Sent back to the photo step with the rail kept |
| Daily limit or low credits | The reason, and a link to the always-open sample looks |
| Broken share or reply link | A clear "this link doesn't work" page |

## Add it to a store

```html
<script src="https://khozhijon.github.io/second-opinion/embed.js" defer></script>
<div data-second-opinion
     data-image="https://cdn.your-store.com/linen-shirt.jpg"
     data-title="Linen camp-collar shirt"
     data-price="58"
     data-sizes="S:98;M:104;L:112"
     data-cut="regular"></div>
```

`data-sizes` is optional: the garment's chest per size, or `chest/waist/hips` (`"S:96/80/100"`), in cm (`data-unit="in"` for inches). `data-cut` is `close`, `regular`, `outer` or `loose`.

The button opens Second Opinion in a side panel over the product page, with that product already on the rail, so the shopper never leaves the store (`data-open="page"` makes it a plain link). The store page never holds a key and never calls Clothsy.

## Privacy

Photos are re-encoded in the browser (which removes EXIF/GPS) and uploaded once to Clothsy, which deletes them within 35 days. Result images live for 24 hours. Body measurements typed for size advice are never sent anywhere. The rail, looks and votes stay in this browser (local storage, dropped after 24 hours or on "Start over"), so a reply link opened in a new tab still finds them. Share links carry their data after the `#`, which browsers never send to a server. See [`public/privacy.html`](public/privacy.html).

## Credits

- Lead developer: Khozhijon. I set the direction, led the project and tested the app; an AI assistant (Claude Code) helped write the code.
- Try-on images: [Clothsy AI](https://clothsyai.fabricvton.com/) by FabricVTON.
- Shop product photos: public-domain / CC0 images, listed in [`public/assets/garments/CREDITS.md`](public/assets/garments/CREDITS.md).
- Synthetic models: generated with FLUX.1 [schnell] (Apache-2.0); not real people. See [`public/assets/models/CREDITS.md`](public/assets/models/CREDITS.md).
- Accessibility checks: [axe-core](https://github.com/dequelabs/axe-core) (MPL-2.0), dev only.

## Licence

MIT. See [LICENSE](LICENSE).

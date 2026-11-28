// Records the demo video's screen shots in headless Chromium (1920×1080) and
// renders the title and end cards. The script is in ../notes/video/script.md.
//   node tools/record-shots.mjs [baseUrl] [--draft] [--out=dir]
// --draft puts a "stand-in engine" banner on every frame; use it whenever the
// server runs the demo engine. Output: raw/desktop.webm, raw/friend.webm,
// raw/markers.json (scene start/end seconds) and cards/*.png.

import { createRequire } from "node:module";
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";
const require = createRequire("/Users/khozhi/LocationKH/package.json");
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || "http://localhost:5190/").replace(/\/?$/, "/");
const draft = args.includes("--draft");
const out = resolve(args.find((a) => a.startsWith("--out="))?.slice(6) || new URL("../../video", import.meta.url).pathname);
const RAW = join(out, "raw");
const CARDS = join(out, "cards");
mkdirSync(RAW, { recursive: true });
mkdirSync(CARDS, { recursive: true });

const W = 1920;
const H = 1080;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A visible cursor (headless Chromium draws none) and, for drafts, the honesty banner.
const overlay = (isDraft) => `
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.id = "rec-cursor";
    c.style.cssText = "position:fixed;left:-40px;top:-40px;width:22px;height:22px;border-radius:50%;background:rgba(29,26,23,.35);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.4);z-index:2147483647;pointer-events:none;transform:translate(-50%,-50%);transition:transform .12s";
    document.body.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true);
    addEventListener("mousedown", () => (c.style.transform = "translate(-50%,-50%) scale(.7)"), true);
    addEventListener("mouseup", () => (c.style.transform = "translate(-50%,-50%)"), true);
    ${isDraft ? `const b = document.createElement("div");
    b.textContent = "DRAFT · stand-in engine · not real try-ons";
    b.style.cssText = "position:fixed;right:16px;bottom:16px;background:#c2410c;color:#fff;font:700 15px/1 system-ui,sans-serif;letter-spacing:.04em;padding:10px 14px;border-radius:8px;z-index:2147483646;pointer-events:none";
    document.body.appendChild(b);` : ""}
  });`;

const browser = await chromium.launch({ headless: true });

async function recorder(name, viewport, scale = 1) {
  const dir = join(RAW, `tmp-${name}`);
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    recordVideo: { dir, size: { width: viewport.width, height: viewport.height } }, // Playwright never scales frames up
    ...(viewport.width < 600 ? { isMobile: true, hasTouch: true } : {}),
  });
  await ctx.addInitScript(overlay(draft));
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const marks = [];
  const mark = (scene, edge) => marks.push({ scene, edge, t: (Date.now() - t0) / 1000 });
  const done = async () => {
    await ctx.close();
    const file = readdirSync(dir).find((f) => f.endsWith(".webm"));
    renameSync(join(dir, file), join(RAW, `${name}.webm`));
    return marks;
  };
  return { page, mark, done };
}

async function glide(page, locator, { click = true, pause = 350 } = {}) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 28 });
  await sleep(pause);
  if (click) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function typeSlow(page, locator, text) {
  await glide(page, locator);
  await page.keyboard.type(text, { delay: 45 });
}

async function smoothScroll(page, y, ms = 3000) {
  await page.evaluate(
    ([y, ms]) =>
      new Promise((done) => {
        const from = scrollY;
        const t0 = performance.now();
        const step = (t) => {
          const k = Math.min(1, (t - t0) / ms);
          scrollTo(0, from + (y - from) * (0.5 - Math.cos(Math.PI * k) / 2));
          k < 1 ? requestAnimationFrame(step) : done();
        };
        requestAnimationFrame(step);
      }),
    [y, ms],
  );
}

// ---------------------------------------------------------------- desktop ----
const d = await recorder("desktop", { width: W, height: H });
const p = d.page;
let friendLink;

await p.goto(base);
await p.waitForFunction(() => !/Connecting/.test(document.querySelector("#engine").textContent));
await sleep(600);

d.mark("1-problem", "start");
await sleep(3500);
await smoothScroll(p, 520, 4000);
await sleep(2500);
await smoothScroll(p, 0, 1500);
d.mark("1-problem", "end");

d.mark("2-photo", "start");
await glide(p, p.getByRole("link", { name: "Start with one photo" }));
await p.locator("#consent").waitFor();
await sleep(1200);
await glide(p, p.locator(".consent .check span"), { click: false, pause: 2200 });
await glide(p, p.getByRole("button", { name: /Use Model A/ }));
await p.getByText(/Ready\. Next: build your rail/).waitFor({ timeout: 90000 });
await sleep(3500);
d.mark("2-photo", "end");

d.mark("3-rail", "start");
await glide(p, p.getByRole("link", { name: /Build your rail/ }));
await p.locator("[data-shop]").first().waitFor();
await sleep(1200);
for (const id of ["knit-cardigan", "denim-jacket", "long-sleeve-tee"]) {
  await glide(p, p.locator(`[data-shop="${id}"]`));
  await sleep(700);
}
// A product photo saved from a store page (here a CC0 museum photo, The Met via
// Wikimedia Commons: no brand, no person). Uploading also works when a store blocks
// image downloads, which the error scene shows for a link.
await smoothScroll(p, await p.locator("#by-file").evaluate((el) => el.getBoundingClientRect().top + scrollY - 200), 1200);
await glide(p, p.locator("#by-file input[name=file]"), { click: false, pause: 500 });
await p.locator("#by-file input[name=file]").setInputFiles(new URL("../public/assets/garments/embroidered-smock.jpg", import.meta.url).pathname);
await typeSlow(p, p.locator("#by-file input[name=title]"), "Embroidered smock dress");
await glide(p, p.locator("#by-file button"));
await p.waitForFunction(() => window.__so.state().rail.length === 4);
await smoothScroll(p, 0, 1200);
await sleep(2000);
d.mark("3-rail", "end");

d.mark("4-fit", "start");
await glide(p, p.getByRole("link", { name: /Try 4 on/ }));
await p.waitForFunction(() => /4 of 4 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 240000 });
d.mark("4-fit", "ready");
await sleep(3500);
d.mark("4-fit", "end");

d.mark("5-decide", "start");
await glide(p, p.getByRole("link", { name: /Compare & decide/ }));
await p.locator("#compare").waitFor();
await sleep(1500);
const cmp = await p.locator("#compare").boundingBox();
const cy = cmp.y + cmp.height * 0.55;
await p.mouse.move(cmp.x + cmp.width * 0.5, cy, { steps: 20 });
await sleep(300);
await p.mouse.down();
await p.mouse.move(cmp.x + cmp.width * 0.12, cy, { steps: 40 });
await p.mouse.move(cmp.x + cmp.width * 0.88, cy, { steps: 70 });
await p.mouse.move(cmp.x + cmp.width * 0.5, cy, { steps: 30 });
await p.mouse.up();
await sleep(800);
await glide(p, p.getByRole("button", { name: "Keep", exact: true }));
await sleep(1500);
await glide(p, p.getByRole("button", { name: "Skip", exact: true }));
await sleep(1500);
await glide(p, p.getByRole("button", { name: /side by side/ }));
await sleep(3000);
await glide(p, p.locator(".summary"), { click: false, pause: 2000 });
await glide(p, p.getByRole("button", { name: "One at a time" }));
await sleep(600);
d.mark("5-decide", "end");

d.mark("6-ask", "start");
await typeSlow(p, p.locator("#name"), "Sam");
await glide(p, p.getByRole("button", { name: "Share my looks" }));
await p.locator("#ask-out input").waitFor();
friendLink = await p.locator("#ask-out input").inputValue();
await sleep(2500);
d.mark("6-ask", "end");

// The friend votes on a phone (recorded as its own clip), then the reply link opens here.
const f = await recorder("friend", { width: 390, height: 844 }, 2);
await f.page.goto(friendLink);
await f.page.getByRole("heading", { name: /Sam wants your second opinion/ }).waitFor();
f.mark("6-friend", "start");
await sleep(1800);
const cards = f.page.locator(".fvote");
const n = await cards.count();
for (let i = 0; i < n; i++) {
  await glide(f.page, cards.nth(i).getByRole("button", { name: i === 1 ? /Skip it/ : /Keep it/ }));
  if (i === 0) await glide(f.page, cards.nth(i).getByRole("button", { name: "Colour" }));
  if (i === 1) await glide(f.page, cards.nth(i).getByRole("button", { name: "Fit" }));
  await sleep(500);
}
await typeSlow(f.page, f.page.locator("#fname"), "Alex");
await typeSlow(f.page, f.page.locator("#fnote"), "The cardigan, no question.");
await glide(f.page, f.page.getByRole("button", { name: "Send my votes back" }));
const replyLink = await f.page.locator("#send-out input").inputValue();
await sleep(1800);
f.mark("6-friend", "end");
const friendMarks = await f.done();

d.mark("6-reply", "start");
await p.goto(replyLink);
await p.getByText(/Friends:/).waitFor();
await sleep(1000);
await glide(p, p.locator(".notes"), { click: false, pause: 3500 });
d.mark("6-reply", "end");

d.mark("7-error", "start");
await p.goto(base + "#/rail");
await p.locator("#by-url").waitFor();
while (await p.locator("[data-remove]").count()) await p.locator("[data-remove]").first().click();
// Live: only the link Clothsy can't download, so this scene spends no credit.
if (draft) await p.locator("[data-shop='v-neck-tee']").click();
// Draft: the demo engine rejects titles with "reject". Live: a link Clothsy can't download.
await p.locator("#by-url input[name=url]").fill(draft ? "https://khozhijon.github.io/second-opinion/assets/garments/denim-jacket.jpg" : "https://example.com/products/no-such-image.jpg");
await p.locator("#by-url input[name=title]").fill(draft ? "Sequin jacket (reject demo)" : "Sequin jacket");
await p.locator("#by-url button").click();
await smoothScroll(p, 0, 10);
await glide(p, p.getByRole("link", { name: draft ? /Try 2 on/ : /Try 1 on/ }));
await p.locator(".fit-card .advice").first().waitFor({ timeout: 90000 });
await sleep(1000);
await glide(p, p.locator(".advice").first(), { click: false, pause: 3500 });
d.mark("7-error", "end");

d.mark("8-store", "start");
await p.goto(base + "store/");
await p.getByRole("link", { name: /Try it on \+ ask a friend/ }).first().waitFor();
await sleep(2500);
await glide(p, p.getByRole("link", { name: /Try it on \+ ask a friend/ }).first());
await p.locator("#view h1").waitFor();
await sleep(3000);
d.mark("8-store", "end");

const desktopMarks = await d.done();

// ------------------------------------------------------------------ cards ----
const cardCtx = await browser.newContext({ viewport: { width: W, height: H } });
const cp = await cardCtx.newPage();
const card = async (name, html) => {
  await cp.setContent(`<!doctype html><html><head><style>
    body{margin:0;width:${W}px;height:${H}px;display:grid;place-items:center;background:#f6f1ea;color:#1d1a17;font-family:"Iowan Old Style",Palatino,Georgia,serif}
    .w{text-align:center;max-width:1400px} h1{font-size:110px;margin:0 0 24px;letter-spacing:-.01em} h2{font-size:54px;font-weight:400;margin:0 0 48px}
    p{font:500 30px/1.5 -apple-system,system-ui,sans-serif;color:#6b6159;margin:6px 0} .u{color:#a84a24;font-weight:700}
    .draft{position:fixed;right:16px;bottom:16px;background:#c2410c;color:#fff;font:700 15px/1 system-ui,sans-serif;letter-spacing:.04em;padding:10px 14px;border-radius:8px}
  </style></head><body><div class="w">${html}</div>${draft ? '<div class="draft">DRAFT · stand-in engine · not real try-ons</div>' : ""}</body></html>`);
  await cp.screenshot({ path: join(CARDS, `${name}.png`) });
};
await card("0-title", `<h1>Second Opinion</h1><h2>Try the whole cart on. Then get a second opinion.</h2><p>Built on the Clothsy AI try-on API · HackTheFashion Global '26</p>`);
await card("9-end", `<h1>Second Opinion</h1>
  <p class="u">khozhijon.github.io/second-opinion</p><p class="u">github.com/Khozhijon/second-opinion</p><br>
  <p>Measured on the live Clothsy API: 12 of 12 looks finished, 16–33 s each</p><br>
  <p>Created and led by Khozhijon</p>
  <p>Try-on images are AI-generated by Clothsy AI · people shown are synthetic models · narration is a synthesised voice</p>`);
// Cold open: a title band laid over the first seconds of the compare slider.
await cp.setContent(`<html><body style="margin:0;background:transparent;width:${W}px;height:${H}px">
  <div id="band" style="position:absolute;left:0;right:0;bottom:0;padding:44px 96px 52px;background:linear-gradient(to top,rgba(29,26,23,.88),rgba(29,26,23,.72) 70%,rgba(29,26,23,0));color:#fff">
    <div style="font:700 76px/1.05 'Iowan Old Style',Palatino,Georgia,serif">Second Opinion</div>
    <div style="font:400 40px/1.3 'Iowan Old Style',Palatino,Georgia,serif;margin-top:10px">Try the whole cart on. Then get a second opinion.</div>
    <div style="font:500 24px/1.4 -apple-system,system-ui,sans-serif;opacity:.85;margin-top:14px">Built on the Clothsy AI try-on API · HackTheFashion Global '26</div>
  </div>${draft ? '<div style="position:fixed;right:16px;bottom:16px;background:#c2410c;color:#fff;font:700 15px/1 system-ui,sans-serif;letter-spacing:.04em;padding:10px 14px;border-radius:8px">DRAFT · stand-in engine · not real try-ons</div>' : ""}</body></html>`);
await cp.screenshot({ path: join(CARDS, "0-lower.png"), omitBackground: true });
// Transparent badge laid over sped-up waiting time.
await cp.setContent(`<html><body style="margin:0;background:transparent"><div style="display:inline-block;margin:16px;background:rgba(29,26,23,.8);color:#fff;font:700 22px/1 system-ui,sans-serif;padding:10px 16px;border-radius:999px">Waiting sped up · timers show real seconds</div></body></html>`);
await cp.locator("div").screenshot({ path: join(CARDS, "fast-badge.png"), omitBackground: true });
await cardCtx.close();

await browser.close();
writeFileSync(join(RAW, "markers.json"), JSON.stringify({ draft, base, desktop: desktopMarks, friend: friendMarks }, null, 2));
console.log(JSON.stringify({ ok: true, out, draft, scenes: desktopMarks.length / 2 }));

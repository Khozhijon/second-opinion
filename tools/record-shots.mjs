// Records the demo video's screen shots in headless Chromium (1920×1080) and
// renders the title and end cards. The script is in ../notes/video/script.md.
//   node tools/record-shots.mjs [baseUrl] [--draft] [--out=dir] [--only=error,main,decide,store,cards]
// --draft puts a "stand-in engine" banner on every frame; use it whenever the
// server runs the demo engine. Output: raw/{error,desktop,decide,friend,store}.webm,
// raw/markers.json (scene start/end seconds), cards/*.png, and from the "main"
// part raw/session.json and raw/results/ (the looks made and their seconds).
// Only "main" starts try-ons (four). "decide" replays its saved session, so the
// later scenes can be taken again without spending anything. Keep the order:
// "error" must run while the account still has credits.

import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || "http://localhost:5190/").replace(/\/?$/, "/");
const draft = args.includes("--draft");
const out = resolve(args.find((a) => a.startsWith("--out="))?.slice(6) || new URL("../../video", import.meta.url).pathname);
const RAW = join(out, "raw");
const CARDS = join(out, "cards");
mkdirSync(RAW, { recursive: true });
mkdirSync(CARDS, { recursive: true });
const RESULTS = join(RAW, "results");
const SESSION = join(RAW, "session.json");
const MARKERS = join(RAW, "markers.json");
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const wants = (part) => !only || only.includes(part);
const markers = existsSync(MARKERS) && only ? JSON.parse(readFileSync(MARKERS, "utf8")) : {};
Object.assign(markers, { draft, base });
const saveMarks = () => writeFileSync(MARKERS, JSON.stringify(markers, null, 2));
const KEY = "second-opinion:v1";
// Earlier measurements on the live API (28 Nov and 7 Dec 2026), for the end card.
const BEFORE = { tried: 15, ok: 15, min: 16, max: 33 };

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

async function recorder(name, viewport, scale = 1, session = null) {
  const dir = join(RAW, `tmp-${name}`);
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    recordVideo: { dir, size: { width: viewport.width, height: viewport.height } }, // Playwright never scales frames up
    ...(viewport.width < 600 ? { isMobile: true, hasTouch: true } : {}),
  });
  await ctx.addInitScript(overlay(draft));
  if (session) await ctx.addInitScript(([k, v]) => !localStorage.getItem(k) && localStorage.setItem(k, v), [KEY, session]);
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const marks = [];
  const mark = (scene, edge) => marks.push({ scene, edge, t: (Date.now() - t0) / 1000 });
  const done = async () => {
    await ctx.close();
    const file = readdirSync(dir).find((f) => f.endsWith(".webm"));
    renameSync(join(dir, file), join(RAW, `${name}.webm`));
    markers[name] = marks;
    saveMarks();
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

// Playwright misplaces clicks inside a scaled iframe (the store page is zoomed on
// big screens), so work out where the element is really drawn.
async function glideInPanel(page, locator, pause = 350) {
  const frame = await page.locator("dialog.so-panel iframe").boundingBox();
  const { r, vw } = await locator.evaluate((el) => ({ r: el.getBoundingClientRect().toJSON(), vw: innerWidth }));
  const k = frame.width / vw;
  const x = frame.x + (r.x + r.width / 2) * k;
  const y = frame.y + (r.y + r.height / 2) * k;
  await page.mouse.move(x, y, { steps: 28 });
  await sleep(pause);
  await page.mouse.click(x, y);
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

const W_H = { width: W, height: H };
const ready = (page) => page.waitForFunction(() => !/Connecting/.test(document.querySelector("#engine").textContent));
const pickModelA = async (page, move) => {
  const button = page.getByRole("button", { name: /Use Model A/ });
  move ? await glide(page, button) : await button.click();
  await page.getByText(/Ready\. Next: pick your pieces/).waitFor({ timeout: 90000 });
};

// ------------------------------------------------------------------ error ----
// A product link the API can't download: a plain fix, and no credit spent.
if (wants("error")) {
  const r = await recorder("error", W_H);
  const p = r.page;
  await p.goto(base + "#/photo");
  await ready(p);
  await p.locator("#consent").waitFor();
  await pickModelA(p, false);
  await p.goto(base + "#/rail");
  await p.locator("#by-url").waitFor();
  await smoothScroll(p, await p.locator("#by-url").evaluate((el) => el.getBoundingClientRect().top + scrollY - 200), 10);
  r.mark("7-error", "start");
  // Draft: the demo engine rejects titles with "reject".
  await typeSlow(p, p.locator("#by-url input[name=url]"), "https://example.com/products/no-such-image.jpg");
  await typeSlow(p, p.locator("#by-url input[name=title]"), draft ? "Sequin jacket (reject demo)" : "Sequin jacket");
  await glide(p, p.locator("#by-url button"));
  await smoothScroll(p, 0, 600);
  await glide(p, p.getByRole("link", { name: /Try 1 on/ }));
  await p.locator(".fit-card .advice").first().waitFor({ timeout: 90000 });
  await sleep(700);
  await smoothScroll(p, await p.locator(".fit-card .advice").first().evaluate((el) => el.getBoundingClientRect().top + scrollY - 520), 900);
  await glide(p, p.locator(".advice").first(), { click: false, pause: 3000 });
  r.mark("7-error", "end");
  await r.done();
}

// ------------------------------------------------------------------- main ----
// Home, photo, rail and the four live looks.
if (wants("main")) {
  rmSync(RESULTS, { recursive: true, force: true });
  mkdirSync(RESULTS, { recursive: true });
  const d = await recorder("desktop", W_H);
  const p = d.page;
  await p.goto(base);
  await ready(p);
  await sleep(600);

  d.mark("1-problem", "start");
  await sleep(3500);
  await smoothScroll(p, 560, 4000);
  await sleep(3500);
  await smoothScroll(p, 0, 1500);
  d.mark("1-problem", "end");

  d.mark("2-photo", "start");
  await glide(p, p.getByRole("link", { name: "Start with one photo" }));
  await p.locator("#consent").waitFor();
  await sleep(1200);
  await glide(p, p.locator(".consent .check span"), { click: false, pause: 2200 });
  await pickModelA(p, true);
  await sleep(3500);
  d.mark("2-photo", "end");

  d.mark("3-rail", "start");
  await glide(p, p.getByRole("link", { name: /Pick your pieces/ }));
  await p.locator("[data-shop]").first().waitFor();
  await sleep(1200);
  for (const id of ["knit-cardigan", "v-neck-tee", "block-print-tunic"]) {
    await glide(p, p.locator(`[data-shop="${id}"]`));
    await sleep(700);
  }
  // A product photo the shop doesn't have (CC0, Wikimedia Commons; maker's label removed).
  await smoothScroll(p, await p.locator("#by-file").evaluate((el) => el.getBoundingClientRect().top + scrollY - 200), 1200);
  await glide(p, p.locator("#by-file input[name=file]"), { click: false, pause: 500 });
  await p.locator("#by-file input[name=file]").setInputFiles(new URL("props/blouse.jpg", import.meta.url).pathname);
  await typeSlow(p, p.locator("#by-file input[name=title]"), "Embroidered shirt");
  await glide(p, p.locator("#by-file button"));
  await p.waitForFunction(() => window.__so.state().rail.length === 4);
  await smoothScroll(p, 0, 1200);
  await sleep(2000);
  d.mark("3-rail", "end");

  d.mark("4-fit", "start");
  await glide(p, p.getByRole("link", { name: /Try 4 on/ }));
  await p.waitForFunction(
    () => {
      const s = window.__so.state();
      return s.rail.every((r) => ["success", "failed", "error"].includes(s.looks[r.key]?.status));
    },
    null,
    { timeout: 260000 },
  );
  d.mark("4-fit", "ready");
  await sleep(3500);
  d.mark("4-fit", "end");

  // Keep what was made before anything else can go wrong.
  const session = await p.evaluate((k) => localStorage.getItem(k), KEY);
  writeFileSync(SESSION, session);
  const state = JSON.parse(session);
  const made = [];
  for (const piece of state.rail) {
    const look = state.looks[piece.key];
    const entry = { title: piece.title, shopId: piece.shopId || null, status: look.status, seconds: look.ms ? Math.round(look.ms / 100) / 10 : null, file: null };
    if (look.status === "success") {
      try {
        const url = await p.evaluate((u) => new URL(u, u.startsWith("/") ? location.origin : document.baseURI).href, look.resultUrl);
        const res = await fetch(url);
        const type = res.headers.get("content-type") || "";
        entry.file = `${piece.shopId || "upload"}.${type.includes("svg") ? "svg" : type.includes("png") ? "png" : "jpg"}`;
        writeFileSync(join(RESULTS, entry.file), Buffer.from(await res.arrayBuffer()));
      } catch (e) {
        entry.note = `not saved: ${e.message}`;
      }
    }
    made.push(entry);
  }
  writeFileSync(join(RESULTS, "results.json"), JSON.stringify(made, null, 2));
  await d.done();
}

// ----------------------------------------------------------------- decide ----
if (wants("decide")) {
  const d = await recorder("decide", W_H, 1, readFileSync(SESSION, "utf8"));
  const p = d.page;
  await p.goto(base + "#/decide");
  await ready(p);
  await p.locator("#compare").waitFor();
  await p.locator("#fit-head, .fit-panel .fit-head").first().waitFor();
  await sleep(800);

  d.mark("5-decide", "start");
  await sleep(700);
  const cmp = await p.locator("#compare").boundingBox();
  const cy = Math.min(cmp.y + cmp.height * 0.55, H - 80);
  await p.mouse.move(cmp.x + cmp.width * 0.5, cy, { steps: 20 });
  await sleep(300);
  await p.mouse.down();
  await p.mouse.move(cmp.x + cmp.width * 0.12, cy, { steps: 40 });
  await p.mouse.move(cmp.x + cmp.width * 0.88, cy, { steps: 70 });
  await p.mouse.move(cmp.x + cmp.width * 0.5, cy, { steps: 30 });
  await p.mouse.up();
  await sleep(800);
  await glide(p, p.getByRole("button", { name: "Keep", exact: true }));
  await sleep(1200);
  await glide(p, p.getByRole("button", { name: "Skip", exact: true }));
  await sleep(1200);
  await glide(p, p.getByRole("button", { name: /side by side/ }));
  await sleep(2800);
  await glide(p, p.getByRole("button", { name: "One at a time" }));
  await sleep(600);
  d.mark("5-decide", "end");

  const toPanel = async () => smoothScroll(p, await p.locator(".fit-panel").evaluate((el) => el.getBoundingClientRect().top + scrollY - 130), 900);
  await smoothScroll(p, 0, 400);
  d.mark("5-size", "start");
  await glide(p, p.locator(".thumb", { hasText: "Chunky knit cardigan" }));
  await toPanel();
  await typeSlow(p, p.locator("#fit-form input[name=chest]"), "94");
  await glide(p, p.getByRole("button", { name: "Show my size" }));
  await toPanel();
  await sleep(4000);
  // A piece with no size chart gets no size.
  await smoothScroll(p, 0, 500);
  await glide(p, p.locator(".thumb", { hasText: "Embroidered shirt" }));
  await toPanel();
  await sleep(2800);
  d.mark("5-size", "end");

  await glide(p, p.locator(".thumb", { hasText: "Chunky knit cardigan" }));
  d.mark("6-ask", "start");
  await typeSlow(p, p.locator("#name"), "Sam");
  await glide(p, p.locator("#share-sizes"));
  await glide(p, p.getByRole("button", { name: "Share my looks" }));
  await p.locator("#ask-out input").waitFor();
  const friendLink = await p.locator("#ask-out input").inputValue();
  await sleep(2200);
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
  await f.done();

  d.mark("6-reply", "start");
  await p.goto(replyLink);
  await p.getByText(/Friends:/).waitFor();
  await sleep(1000);
  await glide(p, p.locator(".notes"), { click: false, pause: 3500 });
  d.mark("6-reply", "end");
  await d.done();
}

// ------------------------------------------------------------------ store ----
// The button on a product page opens the fitting room beside it. Model A and
// the smock have a finished look, so this spends nothing.
if (wants("store")) {
  const r = await recorder("store", W_H);
  const p = r.page;
  await p.goto(base + "#/photo");
  await ready(p);
  await p.locator("#consent").waitFor();
  await pickModelA(p, false);
  await p.goto(base + "store/");
  const product = p.locator(".p", { hasText: "Embroidered smock" });
  await product.getByRole("link", { name: /Try it on/ }).waitFor();
  r.mark("8-store", "start");
  await sleep(1200);
  await product.scrollIntoViewIfNeeded();
  await glide(p, product.getByRole("link", { name: /Try it on/ }));
  const panel = p.frameLocator("dialog.so-panel iframe");
  await panel.getByRole("heading", { name: "Pick your pieces" }).waitFor();
  await sleep(1500);
  await glideInPanel(p, panel.getByRole("link", { name: /Try 1 on/ }));
  await panel.locator(".fit-card .time.done").waitFor();
  await panel.locator(".fit-card .look").evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
  await sleep(3500);
  r.mark("8-store", "end");
  await r.done();
}

// ------------------------------------------------------------------ cards ----
const results = existsSync(join(RESULTS, "results.json")) ? JSON.parse(readFileSync(join(RESULTS, "results.json"), "utf8")) : [];
const times = results.filter((x) => x.status === "success" && x.seconds).map((x) => x.seconds);
const total = {
  tried: BEFORE.tried + results.length,
  ok: BEFORE.ok + results.filter((x) => x.status === "success").length,
  min: Math.floor(Math.min(BEFORE.min, ...times)),
  max: Math.ceil(Math.max(BEFORE.max, ...times)),
};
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
await card("0-title", `<h1>Second Opinion</h1><h2>Try up to four pieces on. Then get a second opinion.</h2><p>Built on the Clothsy AI try-on API · HackTheFashion Global '26</p>`);
await card("9-end", `<h1>Second Opinion</h1>
  <p class="u">khozhijon.github.io/second-opinion</p><p class="u">github.com/Khozhijon/second-opinion</p><br>
  <p>Measured on the live Clothsy API: ${total.ok} of ${total.tried} looks finished, ${total.min}–${total.max} s each</p><br>
  <p>Created and led by Khozhijon</p>
  <p>Try-on images are AI-generated by Clothsy AI · people shown are synthetic models · narration is a synthesised voice</p>`);
// Cold open: a title band laid over the first seconds of the compare slider.
await cp.setContent(`<html><body style="margin:0;background:transparent;width:${W}px;height:${H}px">
  <div id="band" style="position:absolute;left:0;right:0;bottom:0;padding:44px 96px 52px;background:linear-gradient(to top,rgba(29,26,23,.88),rgba(29,26,23,.72) 70%,rgba(29,26,23,0));color:#fff">
    <div style="font:700 76px/1.05 'Iowan Old Style',Palatino,Georgia,serif">Second Opinion</div>
    <div style="font:400 40px/1.3 'Iowan Old Style',Palatino,Georgia,serif;margin-top:10px">Try up to four pieces on. Then get a second opinion.</div>
    <div style="font:500 24px/1.4 -apple-system,system-ui,sans-serif;opacity:.85;margin-top:14px">Built on the Clothsy AI try-on API · HackTheFashion Global '26</div>
  </div>${draft ? '<div style="position:fixed;right:16px;bottom:16px;background:#c2410c;color:#fff;font:700 15px/1 system-ui,sans-serif;letter-spacing:.04em;padding:10px 14px;border-radius:8px">DRAFT · stand-in engine · not real try-ons</div>' : ""}</body></html>`);
await cp.screenshot({ path: join(CARDS, "0-lower.png"), omitBackground: true });
// Transparent badge laid over sped-up waiting time.
await cp.setContent(`<html><body style="margin:0;background:transparent"><div style="display:inline-block;margin:16px;background:rgba(29,26,23,.8);color:#fff;font:700 22px/1 system-ui,sans-serif;padding:10px 16px;border-radius:999px">Waiting sped up · timers show real seconds</div></body></html>`);
await cp.locator("div").screenshot({ path: join(CARDS, "fast-badge.png"), omitBackground: true });
await cardCtx.close();

await browser.close();
saveMarks();
console.log(JSON.stringify({ ok: true, out, draft, results }));

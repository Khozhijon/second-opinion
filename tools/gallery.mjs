// Devpost gallery images (3:2) from the running app, using only ready-made looks,
// so it starts no try-on.
//   node tools/gallery.mjs [baseUrl] [--out=dir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || "http://localhost:8787/").replace(/\/?$/, "/");
const out = resolve(args.find((a) => a.startsWith("--out="))?.slice(6) || new URL("../../submission/gallery", import.meta.url).pathname);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true });
const desktop = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
const p = await desktop.newPage();
let calls = 0;
p.on("request", (r) => /\/api\/tryons/.test(r.url()) && r.method() === "POST" && calls++);
const settle = async (page) => {
  await page.waitForFunction(() => !/Connecting/.test(document.querySelector("#engine")?.textContent || ""));
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  await page.waitForTimeout(600);
};
const shot = (name, page = p) => page.screenshot({ path: join(out, `${name}.png`) });
const tour = async (page) => {
  await page.goto(base + "#/tour");
  await page.waitForFunction(() => /4 of 4 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 30000 });
};
const size = async (page) => {
  await page.getByRole("link", { name: /Compare & decide/ }).click();
  await page.locator("#fit-form input[name=chest]").fill("88");
  await page.getByRole("button", { name: "Show my size" }).click();
};

// 1. The decision: before/after, the size and the friend box.
await tour(p);
await size(p);
await p.getByRole("button", { name: "Keep", exact: true }).click();
await p.locator("[data-look]").first().click();
await p.evaluate(() => scrollTo(0, document.querySelector(".decide-grid").getBoundingClientRect().top + scrollY - 75));
await settle(p);
await shot("1-compare-and-size");

// 2. Four looks side by side.
await p.goto(base + "#/fit");
await settle(p);
await shot("2-fitting-room");

// 3. Home.
await p.goto(base);
await settle(p);
await shot("3-home");

// 4. A phone: the friend's page, and the size advice.
const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const m = await phone.newPage();
await tour(m);
await size(m);
await m.locator("#share-sizes").check();
await m.getByRole("button", { name: "Share my looks" }).click();
const link = await m.locator("#ask-out input").inputValue();
await m.locator(".fit-panel").evaluate((el) => scrollTo(0, el.getBoundingClientRect().top + scrollY - 70));
await settle(m);
const left = await m.screenshot();
const f = await phone.newPage();
await f.goto(link);
await f.locator(".fvote").first().waitFor();
await f.getByRole("button", { name: /Keep it/ }).first().click();
await f.locator(".fvote").first().evaluate((el) => scrollTo(0, el.getBoundingClientRect().top + scrollY - 60));
await f.waitForFunction(() => [...document.images].every((i) => i.complete));
await f.waitForTimeout(600);
const right = await f.screenshot();
const frame = await (await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 })).newPage();
const phoneImg = (buf, label) =>
  `<figure><img src="data:image/png;base64,${buf.toString("base64")}"><figcaption>${label}</figcaption></figure>`;
await frame.setContent(`<!doctype html><style>
  body{margin:0;width:1440px;height:960px;background:#f6f1ea;color:#1d1a17;display:flex;gap:96px;align-items:center;justify-content:center;font:600 22px system-ui,sans-serif}
  figure{margin:0;text-align:center} img{width:396px;height:792px;border-radius:44px;border:12px solid #1d1a17;display:block;box-shadow:0 20px 50px rgba(0,0,0,.18)} figcaption{margin-top:18px}
</style>${phoneImg(left, "Your size, from the size chart")}${phoneImg(right, "A friend votes from one link")}`);
await shot("4-phone", frame);

// 5. In a store: the fitting room opens beside the product.
await p.goto(base + "store/");
await p.locator(".p", { hasText: "Embroidered smock" }).getByRole("link", { name: /Try it on/ }).click();
await p.frameLocator("dialog.so-panel iframe").locator(".rail-slot img").first().waitFor();
await p.waitForTimeout(4000); // the "added" note goes away
await shot("5-store-panel");

await browser.close();
if (calls) throw new Error(`${calls} try-on calls were made`);
console.log(JSON.stringify({ ok: true, out }));

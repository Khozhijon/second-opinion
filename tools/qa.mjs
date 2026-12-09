// End-to-end check of the whole shopper + friend flow in headless Chromium,
// against a running server (default http://localhost:5190, demo engine).
// Usage: node tools/qa.mjs [baseUrl] [--shots=dir] [--mobile]
// Prints JSON: one line per step, and a final { ok } summary.

import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || "http://localhost:5190/").replace(/\/?$/, "/");
const shots = args.find((a) => a.startsWith("--shots="))?.slice(8);
const mobile = args.includes("--mobile");
const personPhoto = args.find((a) => a.startsWith("--photo="))?.slice(8);
if (shots) mkdirSync(shots, { recursive: true });

const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const info = await fn();
    results.push({ step: name, ok: true, ms: Date.now() - t, ...(info || {}) });
  } catch (e) {
    results.push({ step: name, ok: false, ms: Date.now() - t, error: String(e.message || e).slice(0, 300) });
    throw e;
  } finally {
    console.log(JSON.stringify(results.at(-1)));
  }
};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext(
  mobile
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 },
);
await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const snap = async (name) => shots && page.screenshot({ path: join(shots, `${mobile ? "m-" : ""}${name}.png`), fullPage: false });

let friendLink;
let replyLink;
try {
  await step("home", async () => {
    await page.goto(base);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.waitForFunction(() => !/Connecting/.test(document.querySelector("#engine").textContent));
    await snap("01-home");
    return { engine: await page.locator("#engine").textContent() };
  });

  await step("photo: blocked until consent", async () => {
    await page.getByRole("link", { name: "Start with one photo" }).click();
    if (!(await page.locator("#pick").isDisabled())) throw new Error("file input enabled before consent");
    if (personPhoto) {
      await page.locator("#consent").check();
      await page.locator("#pick").setInputFiles(personPhoto);
    } else {
      // Synthetic model: no real person, so no consent box is needed.
      await page.getByRole("button", { name: /Use Model A/ }).click();
    }
    await page.getByText(/Ready\. Next: pick your pieces/).waitFor({ timeout: 20000 });
    await snap("02-photo");
  });

  await step("rail: add three shop pieces", async () => {
    await page.getByRole("link", { name: /Pick your pieces/ }).click();
    await page.locator("#by-url").waitFor();
    const shopButtons = await page.locator("[data-shop]").count();
    const n = 3;
    for (let i = 0; i < n; i++) {
      if (i < shopButtons) {
        await page.locator("[data-shop]:not(.on)").first().click();
      } else {
        // Empty shop: bring pieces from "any store" instead.
        await page.locator("#by-url input[name=url]").fill(`https://example.com/products/piece-${i}.jpg`);
        await page.locator("#by-url input[name=title]").fill(`Store piece ${i + 1}`);
        await page.locator("#by-url button").click();
      }
    }
    await page.waitForFunction((k) => window.__so.state().rail.length === k, n);
    await snap("03-rail");
    return { pieces: n, fromShop: Math.min(n, shopButtons) };
  });

  await step("rail: add one from a store link", async () => {
    await page.locator("#by-url input[name=url]").fill("https://example.com/products/linen-dress.jpg");
    await page.locator("#by-url input[name=title]").fill("Linen midi dress");
    await page.locator("#by-url button").click();
    await page.waitForFunction(() => window.__so.state().rail.length === 4);
  });

  await step("fitting room: all looks finish with timings", async () => {
    await page.getByRole("link", { name: /Try 4 on/ }).click();
    await page.getByText(/Fitting…|Starting…|Sending to the fitting room…/).first().waitFor();
    await snap("04-fitting");
    await page.waitForFunction(() => /4 of 4 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 90000 });
    await snap("05-ready");
    return { summary: await page.locator("#fit-summary").textContent() };
  });

  await step("decide: compare slider + verdicts", async () => {
    await page.getByRole("link", { name: /Compare & decide/ }).click();
    await page.locator("#compare").waitFor();
    await page.locator("#slider").fill("25");
    const pos = await page.locator("#compare").evaluate((el) => el.style.getPropertyValue("--pos"));
    if (pos !== "25%") throw new Error(`slider did not move: ${pos}`);
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await snap("06-decide");
    return { summary: (await page.locator(".summary").innerText()).replace(/\s+/g, " ") };
  });

  await step("decide: all looks side by side, then a shopping list", async () => {
    await page.getByRole("button", { name: /side by side/ }).click();
    const n = await page.locator(".all-looks li").count();
    if (n < 2) throw new Error(`grid shows ${n} looks`);
    await page.locator(".all-looks li").nth(1).getByRole("button", { name: "Maybe", exact: true }).click();
    const pressed = await page.locator(".all-looks li").nth(1).getByRole("button", { name: "Maybe", exact: true }).getAttribute("aria-pressed");
    if (pressed !== "true") throw new Error("verdict in the grid did not stick");
    await snap("06b-all-looks");
    await page.getByRole("button", { name: "Copy my shopping list" }).click();
    await page.getByRole("button", { name: "Copied ✓" }).waitFor();
    const list = await page.evaluate(() => navigator.clipboard.readText());
    if (!/shopping list/.test(list)) throw new Error("list not copied");
    await page.getByRole("button", { name: "One at a time" }).click();
    await page.locator("#compare").waitFor();
    return { looks: n };
  });

  await step("ask a friend: link made", async () => {
    await page.locator("#name").fill("Sam");
    await page.getByRole("button", { name: "Share my looks" }).click();
    const input = page.locator("#ask-out input");
    await input.waitFor();
    friendLink = await input.inputValue();
    if (!friendLink.includes("#/friend/")) throw new Error("no friend link");
    await page.locator("#ask-out").getByRole("button", { name: "Copy link" }).click();
    await page.locator("#ask-out").getByRole("button", { name: "Copied ✓" }).waitFor();
    return { linkLength: friendLink.length };
  });

  await step("friend: votes and replies (fresh browser)", async () => {
    const fctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await fctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
    const f = await fctx.newPage();
    await f.goto(friendLink);
    await f.getByRole("heading", { name: /Sam wants your second opinion/ }).waitFor();
    const cards = f.locator(".fvote");
    const n = await cards.count();
    for (let i = 0; i < n; i++) {
      await cards.nth(i).getByRole("button", { name: i % 2 ? /Skip it/ : /Keep it/ }).click();
      if (i === 0) await cards.nth(i).getByRole("button", { name: "Colour" }).click();
    }
    await f.locator("#fname").fill("Alex");
    await f.locator("#fnote").fill("The first one, no question.");
    if (shots) await f.screenshot({ path: join(shots, "07-friend.png") });
    await f.getByRole("button", { name: "Send my votes back" }).click();
    replyLink = await f.locator("#send-out input").inputValue();
    await fctx.close();
    return { looks: n };
  });

  await step("reply opened in a new tab (as from a chat app) still merges", async () => {
    const tab = await ctx.newPage();
    await tab.goto(replyLink);
    await tab.getByText(/Friends:/).waitFor();
    await tab.getByText("Alex: The first one, no question.").waitFor();
    await tab.close();
  });

  await step("reply merges into the shopper's decision page", async () => {
    await page.goto(replyLink);
    await page.getByText(/Friends:/).waitFor();
    await page.getByText("Alex: The first one, no question.").waitFor();
    await snap("08-votes");
  });

  await step("reply on another device shows the votes with their looks", async () => {
    const other = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const o = await other.newPage();
    await o.goto(replyLink);
    await o.getByRole("heading", { name: /Alex's votes/ }).waitFor();
    const imgs = await o.locator(".all-looks img").count();
    if (!imgs) throw new Error("no look images in the stand-alone reply");
    if (shots) await o.screenshot({ path: join(shots, "08b-reply-elsewhere.png") });
    await other.close();
    return { imgs };
  });

  await step("a crafted friend link with an outside image is refused", async () => {
    const other = await browser.newContext();
    const o = await other.newPage();
    const bad = Buffer.from(JSON.stringify({ v: 1, from: "Sam", looks: [{ k: "abc12345", t: "Shirt", r: "https://evil.example/x.jpg" }] })).toString("base64url");
    await o.goto(base + "#/friend/" + bad);
    await o.getByRole("heading", { name: "This link doesn't work" }).waitFor();
    await other.close();
  });

  await step("quick tour: four ready-made looks with no try-on call, shareable", async () => {
    const fresh = await browser.newContext();
    const t = await fresh.newPage();
    let calls = 0;
    t.on("request", (r) => /\/api\/(tryons|model|photo)/.test(r.url()) && calls++);
    await t.goto(base + "#/tour");
    await t.waitForFunction(() => /4 of 4 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 15000 });
    await t.getByText(/Pre-made look \(the live version took/).first().waitFor();
    await t.getByRole("link", { name: /Compare & decide/ }).click();
    await t.getByRole("button", { name: "Share my looks" }).click();
    const link = await t.locator("#ask-out input").inputValue();
    if (calls) throw new Error(`${calls} server calls in the tour`);
    const friend = await fresh.newPage();
    await friend.goto(link);
    await friend.waitForFunction(() => [...document.querySelectorAll(".fvote img")].length === 4 && [...document.querySelectorAll(".fvote img")].every((i) => i.naturalWidth > 0));
    await fresh.close();
  });

  await step("fit check: a size from the chart, kept in the browser, shared only on request", async () => {
    const fresh = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 900 } });
    const t = await fresh.newPage();
    const sent = [];
    t.on("request", (r) => sent.push(`${r.url()} ${r.postData() || ""}`));
    await t.goto(base + "#/tour");
    await t.waitForFunction(() => /4 of 4 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 15000 });
    await t.getByRole("link", { name: /Compare & decide/ }).click();
    await t.getByText("Add your chest measurement").first().waitFor();
    await t.locator("#fit-form input[name=chest]").fill("93.4");
    await t.getByRole("button", { name: "Show my size" }).click();
    const head = await t.locator("#fit-head").textContent();
    if (!/^(Take|Between|Even|Not made)/.test(head)) throw new Error(`no verdict: ${head}`);
    if (sent.some((s) => s.includes("93.4"))) throw new Error("a measurement left the browser");
    await t.getByRole("button", { name: "Share my looks" }).click();
    const plain = await t.locator("#ask-out input").inputValue();
    await t.locator("#share-sizes").check();
    await t.getByRole("button", { name: "Share my looks" }).click();
    await t.waitForFunction((old) => document.querySelector("#ask-out input").value !== old, plain);
    const withSizes = await t.locator("#ask-out input").inputValue();
    if (shots) await t.screenshot({ path: join(shots, `${mobile ? "m-" : ""}10-fit.png`) });
    const friend = await fresh.newPage();
    await friend.goto(plain);
    await friend.locator(".fvote").first().waitFor();
    if (await friend.getByText(/Suggested size/).count()) throw new Error("size shared without the tick");
    await friend.goto(withSizes);
    await friend.getByText(/Suggested size/).first().waitFor();
    // The reply comes back as a pasted link.
    await friend.getByRole("button", { name: /Keep it/ }).first().click();
    await friend.getByRole("button", { name: "Send my votes back" }).click();
    const reply = await friend.locator("#send-out input").inputValue();
    await t.locator(".paste summary").click();
    await t.locator("#paste-form input").fill(reply);
    await t.getByRole("button", { name: "Add their votes" }).click();
    await t.getByText(/Friends:|👍1/).first().waitFor();
    await fresh.close();
    return { verdict: head };
  });

  await step("a store's size chart travels with its product", async () => {
    const fresh = await browser.newContext();
    const t = await fresh.newPage();
    await t.goto(base + "#/start?g=" + encodeURIComponent("https://example.com/linen.jpg") + "&t=Linen&s=" + encodeURIComponent("S:38;M:41") + "&u=in&c=regular");
    await t.waitForFunction(() => window.__so.state().rail[0]?.sizes === "S:38;M:41" && window.__so.state().rail[0].sizeUnit === "in");
    await fresh.close();
  });

  await step("demo store button opens the app with the product on the rail", async () => {
    await page.goto(base + "store/");
    const btn = page.getByRole("link", { name: /Try it on \+ ask a friend/ }).first();
    await btn.waitFor();
    const href = await btn.getAttribute("href");
    if (!/#\/start\?g=https/.test(href)) throw new Error(`bad href ${href}`);
    await btn.click();
    const panel = page.frameLocator("dialog.so-panel iframe");
    await panel.getByRole("heading", { name: /Your photo|Pick your pieces/ }).waitFor();
    if (!page.url().includes("/store/")) throw new Error("the shopper left the store page");
    if (shots) await page.screenshot({ path: join(shots, "09-store.png") });
    await page.getByRole("button", { name: "Close the fitting room" }).click();
    await page.locator("dialog.so-panel").waitFor({ state: "detached" });
  });

  await step("privacy page", async () => {
    await page.goto(base + "privacy.html");
    await page.getByText("35 days").first().waitFor();
  });

  await step("no console errors", async () => {
    const real = errors.filter((e) => !/favicon|ERR_NAME_NOT_RESOLVED|example\.com|khozhijon\.github\.io/.test(e));
    if (real.length) throw new Error(real.join(" | "));
  });
} catch {
  await snap("zz-failure").catch(() => {});
  console.log(JSON.stringify({ failedAt: page.url() }));
} finally {
  await browser.close();
  console.log(JSON.stringify({ ok: results.every((r) => r.ok) && results.length >= 11, steps: results.length }));
}

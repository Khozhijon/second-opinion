// Error states and accessibility, in headless Chromium against a running
// server on the demo engine (default http://localhost:5190).
// The demo engine rejects a piece whose title contains "reject" and fails a
// look whose title contains "fail", so every error path can be shown on purpose.
// Usage: node tools/qa-errors.mjs [baseUrl] [--shots=dir] [--mobile]
// --mobile runs everything again in a 390×844 touch phone viewport.
// Prints JSON: one line per step, and a final { ok } summary.

import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const appRequire = createRequire(new URL("../package.json", import.meta.url));
const axeSource = readFileSync(appRequire.resolve("axe-core/axe.min.js"), "utf8");

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:/.test(a)) || "http://localhost:5190/").replace(/\/?$/, "/");
const shots = args.find((a) => a.startsWith("--shots="))?.slice(8);
const mobile = args.includes("--mobile");
if (shots) mkdirSync(shots, { recursive: true });

const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const info = await fn();
    results.push({ step: name, ok: true, ms: Date.now() - t, ...(info || {}) });
  } catch (e) {
    results.push({ step: name, ok: false, ms: Date.now() - t, error: String(e.message || e).slice(0, 400) });
  } finally {
    console.log(JSON.stringify(results.at(-1)));
  }
};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext(mobile
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1366, height: 900 } });
const page = await ctx.newPage();
const snap = async (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });

// WCAG 2.1 A/AA rules from axe-core; returns the violations (none = pass).
async function axe(label) {
  await page.addScriptTag({ content: axeSource });
  const v = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
    return r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length, target: x.nodes[0]?.target?.join(" ") }));
  });
  if (v.length) throw new Error(`${label}: ${JSON.stringify(v)}`);
  return { axe: "0 violations" };
}

async function useModelA() {
  await page.goto(base + "#/photo");
  await page.getByRole("button", { name: /Use Model A/ }).click();
  await page.getByText(/Ready\. Next: pick your pieces/).waitFor({ timeout: 20000 });
}

async function railWith(items) {
  await page.goto(base + "#/rail");
  await page.locator("#by-url").waitFor();
  for (const r of await page.locator("[data-remove]").all()) await page.locator("[data-remove]").first().click();
  for (const [url, title] of items) {
    await page.locator("#by-url input[name=url]").fill(url);
    await page.locator("#by-url input[name=title]").fill(title);
    await page.locator("#by-url button").click();
  }
}

try {
  await step("a11y: home", async () => {
    await page.goto(base);
    await page.waitForFunction(() => !/Connecting/.test(document.querySelector("#engine").textContent));
    return axe("home");
  });

  await step("a11y: photo step (no photo yet)", async () => {
    await page.goto(base + "#/photo");
    await page.locator("#consent").waitFor();
    return axe("photo");
  });

  await step("disabled 'next' link does not navigate by keyboard", async () => {
    await page.locator("#next").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    if (!page.url().endsWith("#/photo")) throw new Error(`navigated to ${page.url()}`);
  });

  await step("a11y: rail with the shop", async () => {
    await useModelA();
    await page.goto(base + "#/rail");
    await page.locator("[data-shop]").first().waitFor();
    await page.locator("[data-shop]").first().click();
    const focused = await page.evaluate(() => document.activeElement?.dataset?.shop || null);
    if (!focused) throw new Error("focus was lost after adding a piece");
    return { ...(await axe("rail")), focusKeptOn: focused };
  });

  await step("rail: non-https link gets plain advice", async () => {
    await page.locator("#by-url input[name=url]").fill("http://example.com/shirt.jpg");
    await page.locator("#by-url input[name=title]").fill("Shirt");
    await page.evaluate(() => document.querySelector("#by-url").requestSubmit());
    await page.getByText("That link won't work").waitFor();
    await snap("err-01-bad-link");
  });

  await step("fitting room: rejected piece and failed look explain what to do", async () => {
    await railWith([
      ["https://example.com/products/reject-me.jpg", "Sequin top (reject demo)"],
      ["https://example.com/products/fail-me.jpg", "Wool coat (fail demo)"],
      ["https://example.com/products/ok.jpg", "Linen shirt"],
    ]);
    await page.getByRole("link", { name: /Try 3 on/ }).click();
    await page.getByText("This piece can't be tried on").waitFor({ timeout: 30000 });
    await page.getByRole("link", { name: "Change piece" }).waitFor();
    await page.getByText("That look didn't finish").waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: "Try again" }).waitFor();
    await page.waitForFunction(() => /1 of 3 ready/.test(document.querySelector("#fit-count")?.textContent || ""), null, { timeout: 60000 });
    await snap("err-02-fitting-errors");
    return axe("fitting room with errors");
  });

  await step("a11y: decide view", async () => {
    await page.getByRole("link", { name: /Compare & decide/ }).click();
    await page.locator("#compare").waitFor();
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    const focused = await page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset?.decide || null);
    if (!focused) throw new Error("focus was lost after a verdict");
    return { ...(await axe("decide")), focusKeptOn: focused };
  });

  await step("a11y: decide view with a size verdict", async () => {
    // Pieces added by link have no chart; add one shop-style chart to the current piece.
    await page.evaluate(() => {
      for (const r of window.__so.state().rail) Object.assign(r, { sizes: "S:96;M:104", sizeUnit: "cm", cut: "regular" });
    });
    await page.getByRole("button", { name: "Keep", exact: true }).click();
    await page.locator("#fit-form").first().waitFor({ state: "attached" });
    if (!(await page.locator("#fit-example").isVisible())) await page.locator(".fit-edit > summary").click();
    await page.locator("#fit-example").click();
    await page.getByText("Example numbers, not yours.").waitFor();
    return axe("decide with size");
  });

  await step("rail flags the refused piece", async () => {
    await page.goto(base + "#/rail");
    await page.getByText("This piece can't be tried on. Remove it or pick another.").waitFor();
    return axe("rail with a refused piece");
  });

  await step("expired photo sends the shopper back with advice", async () => {
    await page.evaluate(() => {
      const k = "second-opinion:v1";
      const s = JSON.parse(sessionStorage.getItem(k));
      s.photo.model = null; // as for a shopper's own photo (a synthetic model is just uploaded again)
      s.photo.expiresAt = new Date(Date.now() - 1000).toISOString();
      sessionStorage.setItem(k, JSON.stringify(s));
    });
    await page.goto(base + "#/fit");
    await page.reload();
    await page.getByText("Your photo has expired").first().waitFor();
    await snap("err-03-expired-photo");
  });

  await step("broken friend link", async () => {
    await page.goto(base + "#/friend/not-a-real-link");
    await page.getByRole("heading", { name: "This link doesn't work" }).waitFor();
    await snap("err-04-broken-friend-link");
    return axe("broken friend link");
  });

  await step("broken reply link", async () => {
    await page.goto(base + "#/reply/xyz");
    await page.getByRole("heading", { name: "This reply link doesn't work" }).waitFor();
  });

  await step("going offline is announced", async () => {
    await page.goto(base);
    await ctx.setOffline(true);
    await page.getByText(/You're offline/).waitFor();
    await snap("err-05-offline");
    await ctx.setOffline(false);
    await page.getByText("Back online.").waitFor();
  });

  await step("nothing is lost: a refused live run, a reload mid-start, the tour over your own votes", async () => {
    const own = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 900 } });
    const t = await own.newPage();
    const count = (text) => t.waitForFunction((want) => document.querySelector("#fit-count")?.textContent?.includes(want), text, { timeout: 30000 });

    // A live run over a ready-made look hits the daily limit: the look stays.
    await t.route("**/api/health", async (route) => {
      const real = await (await route.fetch()).json();
      await route.fulfill({ json: { ...real, live: true } });
    });
    await t.route("**/api/tryons", (route) =>
      route.fulfill({ status: 429, json: { error: { code: "VISITOR_LIMIT", title: "That's today's try-ons for this device", fix: "Try tomorrow.", step: "samples" } } }));
    await t.goto(base + "#/tour");
    await count("4 of 4 ready");
    await t.getByRole("button", { name: "Re-make with AI" }).first().click();
    await t.getByText(/Keeping the look made earlier/).waitFor();
    await count("4 of 4 ready");
    await t.unroute("**/api/tryons");

    // Reload while the start is still unanswered: it is sent again and finishes.
    await t.goto(base + "#/rail");
    await t.locator("#by-url").waitFor();
    while (await t.locator("[data-remove]").count()) await t.locator("[data-remove]").first().click();
    await t.locator("#by-url input[name=url]").fill("https://example.com/shirt.jpg");
    await t.locator("#by-url input[name=title]").fill("Linen shirt");
    await t.locator("#by-url button").click();
    await t.route("**/api/tryons", () => {});
    await t.goto(base + "#/fit");
    await t.getByText(/Starting…|Sending to the fitting room…/).first().waitFor();
    await t.unroute("**/api/tryons");
    await t.reload();
    await count("1 of 1 ready");

    // Friends have voted: the example may not replace the rail without asking.
    await t.evaluate(() => window.__so.state().votes.push({ from: "Sam", votes: {} }));
    let asked = 0;
    t.on("dialog", (d) => { asked += 1; d.dismiss(); });
    await t.evaluate(() => (location.hash = "#/tour"));
    await t.waitForFunction(() => location.hash === "#/rail");
    const left = await t.evaluate(() => window.__so.state().rail.map((r) => r.title).join());
    await own.close();
    if (asked !== 1 || left !== "Linen shirt") throw new Error(`asked ${asked} times, rail: ${left}`);
  });

  await step("a11y: friend view, samples, privacy", async () => {
    const payload = Buffer.from(JSON.stringify({ v: 1, from: "Sam", looks: [{ k: "abc12345", t: "Linen shirt", r: base + "assets/garment-placeholder.svg" }] })).toString("base64url");
    await page.goto(base + "#/friend/" + payload);
    await page.getByRole("heading", { name: /Sam wants/ }).waitFor();
    await axe("friend");
    await page.goto(base + "#/samples");
    await page.getByRole("heading", { name: "Sample looks" }).waitFor();
    await axe("samples");
    await page.goto(base + "privacy.html");
    await axe("privacy");
    await page.goto(base + "store/");
    await page.getByRole("link", { name: /Try it on/ }).first().waitFor();
    return axe("store");
  });
} finally {
  await browser.close();
  console.log(JSON.stringify({ viewport: mobile ? "phone" : "desktop", ok: results.every((r) => r.ok), steps: results.length, failed: results.filter((r) => !r.ok).map((r) => r.step) }));
}

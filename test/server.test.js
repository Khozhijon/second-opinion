import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../server/app.js";
import { Guard } from "../server/guard.js";
import { adviceFor } from "../server/advice.js";

// A 1x1 JPEG.
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

async function boot(env = {}) {
  const app = createApp({ CLOTHSY_MOCK: "1", MOCK_MIN_MS: "50", MOCK_MAX_MS: "80", VISITOR_DAILY: "3", STATUS_CACHE_MS: "0", ...env });
  const server = createServer(app.handle);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const j = async (path, init) => {
    const res = await fetch(base + path, init);
    return { status: res.status, body: await res.json().catch(() => null), res };
  };
  const close = () =>
    new Promise((r) => {
      server.close(r);
      server.closeAllConnections(); // fetch keeps sockets alive; don't wait for them
    });
  return { app, base, j, close };
}

const photo = (j) =>
  j("/api/photo", { method: "POST", headers: { "Content-Type": "image/jpeg", "X-Consent": "adult-own-photo-agreed" }, body: JPEG });
const start = (j, body) =>
  j("/api/tryons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consent: true, ...body }) });

test("health reports the demo engine and the visitor allowance", async () => {
  const s = await boot();
  const { status, body } = await s.j("/api/health");
  assert.equal(status, 200);
  assert.equal(body.engine, "demo");
  assert.equal(body.visitorRemaining, 3);
  await s.close();
});

test("photo upload requires explicit consent", async () => {
  const s = await boot();
  const r = await s.j("/api/photo", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: JPEG });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "CONSENT_REQUIRED");
  assert.match(r.body.error.fix, /adult/);
  await s.close();
});

test("rejects non-image uploads", async () => {
  const s = await boot();
  const r = await s.j("/api/photo", { method: "POST", headers: { "Content-Type": "text/plain", "X-Consent": "adult-own-photo-agreed" }, body: "hi" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "UNSUPPORTED_IMAGE");
  await s.close();
});

test("full try-on: upload once, start, poll to success, result image served", async () => {
  const s = await boot();
  const up = await photo(s.j);
  assert.equal(up.status, 201);
  assert.match(up.body.imageId, /^img_/);

  const t = await start(s.j, { personImageId: up.body.imageId, garment: { url: "https://example.com/shirt.jpg" }, title: "Linen shirt", clientKey: "abc12345_k1_0" });
  assert.equal(t.status, 202);
  assert.equal(t.body.status, "pending");

  let r;
  for (let i = 0; i < 40; i++) {
    r = await s.j(`/api/tryons/${t.body.id}`);
    if (r.body.status !== "pending") break;
    await new Promise((x) => setTimeout(x, 25));
  }
  assert.equal(r.body.status, "success");
  assert.match(r.body.resultUrl, /^\/api\/mock-result\/.+\.svg$/);
  const img = await fetch(s.base + r.body.resultUrl);
  assert.equal(img.status, 200);
  assert.match(await img.text(), /DEMO · ROUGH OVERLAY, NOT AI/);
  await s.close();
});

test("the same click (clientKey) never starts or charges twice", async () => {
  const s = await boot();
  const up = await photo(s.j);
  const body = { personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title: "Tee", clientKey: "same_key_123" };
  const a = await start(s.j, body);
  const b = await start(s.j, body);
  assert.equal(a.body.id, b.body.id);
  assert.equal(s.app.clothsy && (await s.app.clothsy.account.credits()), 99);
  await s.close();
});

test("garment URLs must be https", async () => {
  const s = await boot();
  const up = await photo(s.j);
  const r = await start(s.j, { personImageId: up.body.imageId, garment: { url: "http://example.com/a.jpg" }, title: "Tee", clientKey: "k_http_1234" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "INVALID_IMAGE_URL");
  await s.close();
});

test("Clothsy error codes come back as shopper advice", async () => {
  const s = await boot();
  const up = await photo(s.j);
  const r = await start(s.j, { personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title: "reject me", clientKey: "k_reject_12" });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "GARMENT_REJECTED");
  assert.equal(r.body.error.step, "rail");
  await s.close();
});

test("per-visitor daily limit, with a refund when a try-on fails", async () => {
  const s = await boot({ VISITOR_DAILY: "2" });
  const up = await photo(s.j);
  const go = (n, title = "Tee") => start(s.j, { personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title, clientKey: `k_limit_${n}_x` });
  const failed = await go(1, "please fail");
  assert.equal(failed.status, 202);
  assert.equal((await go(2)).status, 202);
  const blocked = await go(3);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, "VISITOR_LIMIT");
  // Wait for the failing one to fail, poll it, and the slot comes back.
  await new Promise((x) => setTimeout(x, 120));
  const f = await s.j(`/api/tryons/${failed.body.id}`);
  assert.equal(f.body.status, "failed");
  assert.equal((await go(4)).status, 202);
  await s.close();
});

test("synthetic models are uploaded by the server; the old consent header no longer passes any image", async () => {
  const s = await boot();
  const ok = await s.j("/api/model", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "model-a" }) });
  assert.equal(ok.status, 201);
  assert.match(ok.body.imageId, /^img_/);
  const again = await s.j("/api/model", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "model-a" }) });
  assert.equal(again.body.imageId, ok.body.imageId, "the model is uploaded once and reused");
  const unknown = await s.j("/api/model", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "someone-else" }) });
  assert.equal(unknown.status, 403);
  const spoof = await s.j("/api/photo", { method: "POST", headers: { "Content-Type": "image/jpeg", "X-Consent": "synthetic-model" }, body: JPEG });
  assert.equal(spoof.status, 403);
  await s.close();
});

test("a faked X-Forwarded-For does not reset the visitor limit", async () => {
  const s = await boot({ VISITOR_DAILY: "2" });
  const up = await photo(s.j);
  const go = (n) =>
    s.j("/api/tryons", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.0.${n}, 203.0.113.9` },
      body: JSON.stringify({ consent: true, personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title: "Tee", clientKey: `k_xff_${n}_abc` }),
    });
  assert.equal((await go(1)).status, 202);
  assert.equal((await go(2)).status, 202);
  const blocked = await go(3);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, "VISITOR_LIMIT");
  await s.close();
});

test("a daily cap across all visitors keeps credits for judges", async () => {
  const s = await boot({ VISITOR_DAILY: "5", DAILY_CAP: "2" });
  const up = await photo(s.j);
  const go = (n) =>
    s.j("/api/tryons", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${n}` },
      body: JSON.stringify({ consent: true, personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title: "Tee", clientKey: `k_cap_${n}_abc` }),
    });
  assert.equal((await go(1)).status, 202);
  assert.equal((await go(2)).status, 202);
  const capped = await go(3);
  assert.equal(capped.status, 503);
  assert.equal(capped.body.error.code, "DAILY_CAP");
  assert.equal(capped.body.error.step, "samples");
  await s.close();
});

test("status checks stay under Clothsy's 60 a minute, answered from cache past the budget", () => {
  let t = 0;
  const g = new Guard({ checksPerMinute: 50, now: () => t });
  for (let i = 0; i < 50; i++) assert.equal(g.allowCheck(), true);
  assert.equal(g.allowCheck(), false);
  t += 60_001;
  assert.equal(g.allowCheck(), true);
});

test("static files are served and private/traversal paths are not", async () => {
  const s = await boot();
  assert.equal((await fetch(s.base + "/")).status, 200);
  assert.equal((await fetch(s.base + "/privacy.html")).status, 200);
  assert.notEqual((await fetch(s.base + "/../server/app.js")).status, 200);
  assert.notEqual((await fetch(s.base + "/%2e%2e/server/app.js")).status, 200);
  assert.equal((await fetch(s.base + "/assets/private/me.jpg")).status, 404);
  await s.close();
});

test("CORS only for configured origins", async () => {
  const s = await boot({ ALLOWED_ORIGINS: "https://khozhijon.github.io" });
  const ok = await fetch(s.base + "/api/health", { headers: { Origin: "https://khozhijon.github.io" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://khozhijon.github.io");
  const no = await fetch(s.base + "/api/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(no.headers.get("access-control-allow-origin"), null);
  await s.close();
});

test("guard paces starts to 12 a minute", () => {
  let now = 1_000_000;
  const g = new Guard({ startsPerMinute: 12, maxWaitMs: 70_000, now: () => now });
  for (let i = 0; i < 12; i++) assert.equal(g.reserveStart(), 0);
  assert.equal(g.reserveStart(), 60_000);
  now += 30_000;
  assert.equal(g.reserveStart(), 30_000);
});

test("guard refuses waits longer than the limit", () => {
  const g = new Guard({ startsPerMinute: 1, maxWaitMs: 10_000, now: () => 0 });
  g.reserveStart();
  assert.throws(() => g.reserveStart(), (e) => e.code === "RATE_LIMITED");
});

test("guard pauses live try-ons at the credit floor", () => {
  const g = new Guard({ floor: 8 });
  assert.doesNotThrow(() => g.check("v", 9));
  assert.throws(() => g.check("v", 8), (e) => e.code === "CREDIT_FLOOR");
});

test("every advice has a title and a fix", () => {
  for (const code of ["PERSON_PHOTO_REJECTED", "RATE_LIMITED", "SOMETHING_NEW"]) {
    const a = adviceFor(code);
    assert.ok(a.title && a.fix, code);
  }
});

test("parallel starts cannot slip past the per-visitor limit", async () => {
  const s = await boot({ VISITOR_DAILY: "2" });
  const up = await photo(s.j);
  const all = await Promise.all(
    [1, 2, 3, 4, 5].map((n) => start(s.j, { personImageId: up.body.imageId, garment: { url: "https://example.com/a.jpg" }, title: "Tee", clientKey: `k_burst_${n}_x` })),
  );
  assert.equal(all.filter((r) => r.status === 202).length, 2);
  assert.equal(all.filter((r) => r.body.error?.code === "VISITOR_LIMIT").length, 3);
  await s.close();
});

test("a paused demo takes no shopper photo", async () => {
  const s = await boot({ MOCK_CREDITS: "5", CREDIT_FLOOR: "8" });
  const r = await photo(s.j);
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "CREDIT_FLOOR");
  assert.equal((await s.j("/api/health")).body.paused, true);
  await s.close();
});

test("uploads are counted: one visitor can't send pictures without limit", async () => {
  const s = await boot({ UPLOADS_PER_VISITOR: "2" });
  assert.equal((await photo(s.j)).status, 201);
  assert.equal((await photo(s.j)).status, 201);
  const r = await photo(s.j);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, "UPLOAD_LIMIT");
  await s.close();
});

test("four looks polled for 90 seconds never run the status budget dry", () => {
  let now = 0;
  const guard = new Guard({ now: () => now });
  const asked = new Map(); // id -> when Clothsy was last asked
  let longest = 0;
  let refused = 0;
  for (; now <= 90_000; now += 2500) {
    for (const id of ["a", "b", "c", "d"]) {
      const last = asked.get(id);
      const spacing = guard.spacing(id, 2000);
      if (last !== undefined && now - last < spacing) continue;
      if (!guard.allowCheck()) {
        refused += 1;
        continue;
      }
      if (last !== undefined) longest = Math.max(longest, now - last);
      asked.set(id, now);
    }
  }
  assert.equal(refused, 0);
  assert.ok(longest <= 7500, `a look went unchecked for ${longest} ms`);
});

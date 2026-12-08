// Second Opinion server: a thin, careful layer over the Clothsy AI SDK.
// The API key lives here only; the browser never sees it.

import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Clothsy, ClothsyError } from "clothsy-ai";
import { adviceFor } from "./advice.js";
import { Guard, coded } from "./guard.js";
import { createMockClothsy } from "./mock-clothsy.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PUBLIC = join(ROOT, "public");
const MAX_BODY = 6 * 1024 * 1024;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

export function createApp(env = process.env) {
  const mockMode = env.CLOTHSY_MOCK === "1" || !env.CLOTHSY_API_KEY;
  const mock = mockMode
    ? createMockClothsy({
        minMs: Number(env.MOCK_MIN_MS ?? 7000),
        maxMs: Number(env.MOCK_MAX_MS ?? 15000),
        credits: Number(env.MOCK_CREDITS ?? 100),
      })
    : null;
  const clothsy = new Clothsy({
    apiKey: mockMode ? "mock_key" : env.CLOTHSY_API_KEY,
    fetch: mock ? mock.fetch : undefined,
    maxRetries: 2,
  });
  const guard = new Guard({
    perVisitor: Number(env.VISITOR_DAILY ?? 4),
    dailyCap: Number(env.DAILY_CAP ?? 25),
    uploadsPerVisitor: Number(env.UPLOADS_PER_VISITOR ?? 12),
    uploadsDaily: Number(env.UPLOADS_DAILY ?? 200),
    floor: Number(env.CREDIT_FLOOR ?? 8),
  });
  // How many proxies in front of us append to X-Forwarded-For (Render: 1).
  const proxyHops = Math.max(0, Number(env.PROXY_HOPS ?? 1));
  const origins = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const started = Date.now();

  // Credits are read at most once a minute.
  let creditCache = { at: 0, value: null };
  async function credits() {
    if (Date.now() - creditCache.at < 60_000 && creditCache.value !== null) return creditCache.value;
    try {
      creditCache = { at: Date.now(), value: await clothsy.account.credits() };
    } catch {
      creditCache = { at: Date.now(), value: creditCache.value };
    }
    return creditCache.value;
  }
  const spend = (n = 1) => {
    if (typeof creditCache.value === "number") creditCache.value -= n;
  };
  // The demo engine has no real credits to protect, unless a test sets some.
  const metered = !mockMode || env.MOCK_CREDITS !== undefined;
  const balance = async () => {
    if (!metered) return null;
    await credits();
    return creditCache.value; // read after the await: other requests may have spent
  };
  // One answer per shopper click, so a repeated request is not counted twice.
  const clicks = new Map(); // "clientKey|personImageId" -> Promise of the reply

  // Shop garments are uploaded once and their image ids reused for 23 h.
  const shopIds = new Map(); // shopId -> { id, until }
  let catalog = null;
  async function loadCatalog() {
    if (!catalog) catalog = JSON.parse(await readFile(join(PUBLIC, "shop", "catalog.json"), "utf8"));
    return catalog;
  }
  async function shopGarment(shopId) {
    const cat = await loadCatalog();
    const item = cat.items.find((i) => i.id === shopId);
    if (!item) throw coded("GARMENT_REJECTED", 422);
    const cached = shopIds.get(shopId);
    if (cached && cached.until > Date.now()) return { item, imageId: cached.id };
    const file = join(PUBLIC, item.image);
    const bytes = await readFile(file);
    const type = extname(file) === ".png" ? "image/png" : "image/jpeg";
    const up = await clothsy.images.upload(bytes, { contentType: type, filename: `${shopId}${extname(file)}` });
    shopIds.set(shopId, { id: up.id, until: Date.now() + 23 * 3600e3 });
    return { item, imageId: up.id };
  }

  const MODELS = { "model-a": "assets/models/model-a.jpg", "model-b": "assets/models/model-b.jpg" };
  const modelIds = new Map(); // model -> { imageId, expiresAt }
  async function modelImage(model) {
    if (!MODELS[model]) throw coded("CONSENT_REQUIRED", 403);
    const cached = modelIds.get(model);
    if (cached && Date.parse(cached.expiresAt) > Date.now() + 3600e3) return cached;
    const bytes = await readFile(join(PUBLIC, MODELS[model]));
    const up = await clothsy.images.upload(bytes, { contentType: "image/jpeg", filename: `${model}.jpg` });
    const out = { imageId: up.id, expiresAt: up.expiresAt };
    modelIds.set(model, out);
    // Demo engine only: where each synthetic model's torso is, so its stand-in
    // overlay sits on the body.
    mock?.hint(up.id, model === "model-a" ? { cx: 0.567, top: 0.2, w: 0.56 } : { cx: 0.512, top: 0.183, w: 0.68 });
    return out;
  }

  // Status checks: answered from a short cache, and never more than the guard's
  // budget a minute go to Clothsy, whatever the number of shoppers polling.
  const looks = new Map(); // id -> { at, t }
  const cacheMs = Number(env.STATUS_CACHE_MS ?? 2000);
  async function lookStatus(id) {
    const c = looks.get(id);
    if (c && c.t.status !== "pending") return c.t;
    const spacing = guard.spacing(id, cacheMs);
    if (c && Date.now() - c.at < spacing) return c.t;
    if (!guard.allowCheck()) return c?.t || { id, status: "pending", resultUrl: null };
    const t = await clothsy.tryons.retrieve(id);
    looks.set(id, { at: Date.now(), t });
    if (t.status !== "pending") guard.settled(id);
    if (looks.size > 2000) for (const k of [...looks.keys()].slice(0, 500)) looks.delete(k);
    return t;
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://local");
    const origin = req.headers.origin;
    if (origin && (origins.includes(origin) || origins.includes("*"))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Consent, X-Client-Key");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") return send(res, 204);

    try {
      if (url.pathname.startsWith("/api/")) return await api(req, res, url);
      return await serveStatic(req, res, url);
    } catch (e) {
      return sendError(res, e);
    }
  }

  async function api(req, res, url) {
    const p = url.pathname;
    const visitor = Guard.visitorId(clientIp(req, proxyHops));
    res.setHeader("Cache-Control", "no-store");

    if (req.method === "GET" && p === "/api/health") {
      const c = await credits();
      return sendJson(res, 200, {
        ok: true,
        engine: mockMode ? "demo" : "clothsy",
        live: !mockMode && (c === null || c > guard.floor),
        paused: metered && c !== null && c <= guard.floor,
        visitorRemaining: guard.remaining(visitor),
        perVisitor: guard.perVisitor,
        uptimeS: Math.round((Date.now() - started) / 1000),
      });
    }

    if (req.method === "GET" && p === "/api/shop") return sendJson(res, 200, await loadCatalog());

    if (req.method === "POST" && p === "/api/model") {
      // One of the app's synthetic (AI-generated) models: the server uploads its
      // own file, so no other image can pass as a "model".
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const up = await modelImage(String(body.model || ""));
      return sendJson(res, 201, up);
    }

    if (req.method === "POST" && (p === "/api/photo" || p === "/api/garment")) {
      // A shopper photo needs the adult + consent box ticked.
      if (p === "/api/photo" && req.headers["x-consent"] !== "adult-own-photo-agreed") {
        throw coded("CONSENT_REQUIRED", 403);
      }
      // No picture goes to Clothsy when no try-on could follow.
      guard.check(visitor, await balance());
      const type = String(req.headers["content-type"] || "").split(";")[0];
      if (!/^image\/(jpeg|png)$/.test(type)) throw coded("UNSUPPORTED_IMAGE", 400);
      const bytes = await readBody(req);
      if (!bytes.length) throw coded("UNSUPPORTED_IMAGE", 400);
      guard.takeUpload(visitor);
      const up = await clothsy.images.upload(bytes, { contentType: type });
      return sendJson(res, 201, { imageId: up.id, expiresAt: up.expiresAt });
    }

    if (req.method === "POST" && p === "/api/tryons") {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (body.consent !== true) throw coded("CONSENT_REQUIRED", 403);
      if (typeof body.personImageId !== "string" || !body.personImageId) throw coded("INVALID_IMAGE_ID", 400);
      const clientKey = String(body.clientKey || "");
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(clientKey)) throw coded("MISSING_IDEMPOTENCY_KEY", 400);

      let garment;
      let title = String(body.title || "").slice(0, 120);
      const g = body.garment || {};
      if (g.shopId) {
        const { item, imageId } = await shopGarment(String(g.shopId));
        garment = { imageId };
        title = item.title;
      } else if (g.imageId) {
        garment = { imageId: String(g.imageId) };
      } else if (g.url) {
        const u = String(g.url);
        if (!/^https:\/\//i.test(u)) throw coded("INVALID_IMAGE_URL", 400);
        garment = { url: u };
      } else {
        throw coded("GARMENT_REJECTED", 422);
      }

      const click = `${clientKey}|${body.personImageId}`;
      if (!clicks.has(click)) {
        const slot = guard.take(visitor, await balance());
        spend();
        const job = (async () => {
          const wait = guard.reserveStart();
          if (wait) await new Promise((r) => setTimeout(r, wait));
          const t = await clothsy.tryons.create({
            person: { imageId: body.personImageId },
            garment,
            title: title || undefined,
            consent: true,
            // One key per shopper click: a retried request never starts (or charges) twice.
            idempotencyKey: `so_${clientKey}`,
          });
          slot.own(t.id);
          return { id: t.id, status: t.status, queuedMs: wait, title };
        })().catch((e) => {
          slot.release();
          spend(-1);
          clicks.delete(click);
          throw e;
        });
        clicks.set(click, job);
        if (clicks.size > 2000) for (const k of [...clicks.keys()].slice(0, 500)) clicks.delete(k);
      }
      return sendJson(res, 202, await clicks.get(click));
    }

    const m = p.match(/^\/api\/tryons\/([A-Za-z0-9-]{8,80})$/);
    if (req.method === "GET" && m) {
      const t = await lookStatus(m[1]);
      if (t.status === "failed") guard.refund(t.id);
      return sendJson(res, 200, {
        id: t.id,
        status: t.status,
        resultUrl: t.resultUrl,
        message: t.message || null,
      });
    }

    const mr = p.match(/^\/api\/mock-result\/([A-Za-z0-9-]+)\.svg$/);
    if (mock && req.method === "GET" && mr) {
      const svg = mock.renderResult(mr[1]);
      if (!svg) return sendJson(res, 404, { error: adviceFor("NOT_FOUND") });
      res.setHeader("Cache-Control", "private, max-age=86400");
      return send(res, 200, svg, "image/svg+xml");
    }

    return sendJson(res, 404, { error: adviceFor("NOT_FOUND", "No such endpoint.") });
  }

  async function serveStatic(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405);
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith("/")) rel += "index.html";
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + sep)) return send(res, 403);
    if (file.includes(`${sep}private${sep}`)) return send(res, 404);
    try {
      const s = await stat(file);
      if (!s.isFile()) return send(res, 404);
      const type = TYPES[extname(file).toLowerCase()] || "application/octet-stream";
      res.setHeader("Cache-Control", extname(file) === ".html" ? "no-cache" : "public, max-age=300");
      return send(res, 200, req.method === "HEAD" ? "" : await readFile(file), type);
    } catch {
      return send(res, 404, "Not found", "text/plain");
    }
  }

  // Upload the synthetic models and shop pieces ahead of the first try-on, so
  // nobody's first look waits for them. Uploads cost no credits.
  async function warm() {
    for (const model of Object.keys(MODELS)) await modelImage(model);
    for (const item of (await loadCatalog()).items) await shopGarment(item.id);
  }

  return { handle, guard, mockMode, clothsy, warm };
}

// The left part of X-Forwarded-For is whatever the client sent, so it can be
// faked. Count back from the right by the number of proxies we trust instead.
export function clientIp(req, hops = 1) {
  const chain = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (hops > 0 && chain.length) return chain[Math.max(0, chain.length - hops)];
  return req.socket?.remoteAddress || "unknown";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(coded("IMAGE_TOO_LARGE", 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body = "", type) {
  if (type) res.setHeader("Content-Type", type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.writeHead(status);
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), "application/json; charset=utf-8");
}

function sendError(res, e) {
  let code = e?.code;
  let status = e?.status;
  if (e instanceof ClothsyError) {
    if (e.name === "ConnectionError") code = "CONNECTION_ERROR";
    status = e.status || 502;
  } else if (e instanceof SyntaxError) {
    code = "INVALID_REQUEST";
    status = 400;
  }
  if (!status) {
    console.error("[second-opinion] unexpected error:", e);
    status = 500;
    code = "INTERNAL_ERROR";
  }
  if (e?.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
  sendJson(res, status, { error: adviceFor(code, code === "INVALID_REQUEST" ? "The request was not valid." : undefined) });
}

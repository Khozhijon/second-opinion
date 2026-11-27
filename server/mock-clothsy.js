// A stand-in for the Clothsy AI HTTP API, given to the official SDK as its
// `fetch`. It is used for development, tests and the "Demo engine" mode, so
// the whole app can run without spending credits. It never pretends to be a
// real try-on: its "results" are a labelled collage of the inputs.

import { randomUUID } from "node:crypto";

export function createMockClothsy({ minMs = 7000, maxMs = 15000, credits = 100, resultBase = "" } = {}) {
  const images = new Map(); // id -> { bytes: Buffer, type }
  const tryons = new Map(); // id -> record
  const byIdem = new Map(); // idempotency key -> tryon id
  const state = { credits, starts: [] };

  const json = (status, body, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (h) => headers[h.toLowerCase()] ?? null },
    text: async () => JSON.stringify(body),
  });
  const err = (status, code, error) => json(status, { error, code });

  async function fetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url);
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = (init.method || "GET").toUpperCase();
    const auth = headerOf(init.headers, "authorization");
    if (!auth || !/^Bearer \S+/.test(auth)) return err(401, "INVALID_API_KEY", "The API key is missing.");

    if (method === "GET" && path === "/account") return json(200, { credits: state.credits });

    if (method === "POST" && path === "/images") {
      const file = init.body?.get?.("file");
      if (!file) return err(400, "UNSUPPORTED_IMAGE", "No file.");
      if (!/^image\/(jpeg|png)$/.test(file.type)) return err(400, "UNSUPPORTED_IMAGE", "Use a JPEG or PNG.");
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length > 4 * 1024 * 1024) return err(413, "IMAGE_TOO_LARGE", "Larger than 4 MB.");
      const id = "img_mock_" + randomUUID().replace(/-/g, "");
      images.set(id, { bytes, type: file.type });
      return json(201, { id, expiresAt: new Date(Date.now() + 24 * 3600e3).toISOString() });
    }

    if (method === "POST" && (path === "/tryons" || path === "/tryons/sync")) {
      const idem = headerOf(init.headers, "idempotency-key");
      if (!idem || !/^[A-Za-z0-9_-]{8,128}$/.test(idem)) return err(400, "MISSING_IDEMPOTENCY_KEY", "Bad Idempotency-Key.");
      if (byIdem.has(idem)) {
        const t = tryons.get(byIdem.get(idem));
        return json(202, { id: t.id, status: statusOf(t), pollUrl: `/api/v1/tryons/${t.id}` });
      }
      const body = JSON.parse(init.body || "{}");
      if (body.consent !== true) return err(403, "CONSENT_REQUIRED", "consent must be true.");
      const person = body.personImageId ? images.get(body.personImageId) : null;
      if (body.personImageId && !person) return err(400, "INVALID_IMAGE_ID", "Unknown image id.");
      if (!person && !body.personImageUrl) return err(400, "INVALID_REQUEST", "Person image missing.");
      if (body.garmentImageUrl && !/^https:\/\//.test(body.garmentImageUrl)) {
        return err(400, "INVALID_IMAGE_URL", "Image URLs must be HTTPS.");
      }
      const garment = body.garmentImageId ? images.get(body.garmentImageId) : null;
      if (body.garmentImageId && !garment) return err(400, "INVALID_IMAGE_ID", "Unknown image id.");
      if (/reject/i.test(body.title || "")) return err(422, "GARMENT_REJECTED", "This item isn't available for virtual try-on.");
      const now = Date.now();
      state.starts = state.starts.filter((s) => now - s < 60_000);
      if (state.starts.length >= 12) return err(429, "RATE_LIMITED", "Too many try-ons.", { "retry-after": "5" });
      if (state.credits <= 0) return err(402, "INSUFFICIENT_CREDITS", "No credits left.");
      state.starts.push(now);
      state.credits -= 1;
      const id = randomUUID();
      const delay = minMs + Math.random() * (maxMs - minMs);
      const t = {
        id,
        person,
        garment,
        garmentUrl: body.garmentImageUrl || null,
        title: body.title || "Garment",
        readyAt: now + delay,
        fail: /fail/i.test(body.title || ""),
      };
      tryons.set(id, t);
      byIdem.set(idem, id);
      if (t.fail) setTimeout(() => (state.credits += 1), delay).unref?.();
      return json(202, { id, status: "pending", pollUrl: `/api/v1/tryons/${id}` });
    }

    const m = path.match(/^\/tryons\/([\w-]+)$/);
    if (method === "GET" && m) {
      const t = tryons.get(m[1]);
      if (!t) return err(404, "NOT_FOUND", "No try-on with that id.");
      const status = statusOf(t);
      if (status === "failed") {
        return json(200, { id: t.id, status, resultUrl: null, message: "That try-on did not finish. Your credit has been returned." });
      }
      return json(200, { id: t.id, status, resultUrl: status === "success" ? `${resultBase}/api/mock-result/${t.id}.svg` : null });
    }

    return err(404, "NOT_FOUND", `No endpoint ${method} ${path}`);
  }

  function statusOf(t) {
    if (Date.now() < t.readyAt) return "pending";
    return t.fail ? "failed" : "success";
  }

  // An honest placeholder "result": the shopper's photo with the garment pinned
  // beside it and a clear DEMO ENGINE ribbon. Never mistaken for a real try-on.
  function renderResult(id) {
    const t = tryons.get(id);
    if (!t || statusOf(t) !== "success") return null;
    const dataUri = (img) => (img ? `data:${img.type};base64,${img.bytes.toString("base64")}` : null);
    const p = dataUri(t.person);
    const g = dataUri(t.garment) || t.garmentUrl;
    const title = escapeXml(t.title).slice(0, 60);
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 600 800" width="600" height="800">
  <rect width="600" height="800" fill="#efe9e1"/>
  ${p ? `<image href="${p}" x="0" y="0" width="600" height="800" preserveAspectRatio="xMidYMid slice"/>` : ""}
  <rect x="0" y="0" width="600" height="800" fill="#1d1a17" opacity="0.18"/>
  ${g ? `<rect x="370" y="470" width="206" height="276" rx="10" fill="#fff"/><image href="${g}" x="378" y="478" width="190" height="230" preserveAspectRatio="xMidYMid meet"/>` : ""}
  ${g ? `<text x="473" y="732" font-family="Helvetica, Arial" font-size="15" text-anchor="middle" fill="#1d1a17">${title}</text>` : ""}
  <g transform="translate(300 70)"><rect x="-170" y="-26" width="340" height="52" rx="26" fill="#1d1a17" opacity="0.88"/>
  <text y="8" font-family="Helvetica, Arial" font-size="20" font-weight="700" letter-spacing="3" text-anchor="middle" fill="#fff">DEMO ENGINE · NOT A TRY-ON</text></g>
</svg>`;
  }

  return { fetch, renderResult, state };
}

function headerOf(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v;
  return null;
}

function escapeXml(s) {
  return String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
}

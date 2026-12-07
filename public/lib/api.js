// Talks to the Second Opinion server (never to Clothsy directly: the API key
// stays on the server).

const BASE = (window.SO_CONFIG?.api || "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(advice, status, retryAfter) {
    super(advice?.title || "Request failed");
    this.advice = advice || { code: "UNKNOWN", title: "Something went wrong", fix: "Try again.", retry: true };
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function call(path, init = {}) {
  let res;
  try {
    res = await fetch(BASE + path, init);
  } catch {
    throw new ApiError({ code: "CONNECTION_ERROR", title: "Can't reach the fitting room", fix: "Check your connection and try again.", retry: true }, 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error, res.status, Number(res.headers.get("retry-after")) || undefined);
  return data;
}

export const api = {
  health: () => call("/api/health"),
  shop: () => call("/api/shop"),
  uploadPhoto: (blob) =>
    call("/api/photo", { method: "POST", headers: { "Content-Type": "image/jpeg", "X-Consent": "adult-own-photo-agreed" }, body: blob }),
  useModel: (model) =>
    call("/api/model", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) }),
  uploadGarment: (blob) => call("/api/garment", { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob }),
  startTryOn: (body) =>
    call("/api/tryons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, consent: true }) }),
  getTryOn: (id) => call(`/api/tryons/${encodeURIComponent(id)}`),
};

/**
 * Demo-engine result URLs ("/api/…") belong to the API server; a plain relative
 * path ("samples/…") is a file of this site.
 */
export function absoluteUrl(u) {
  if (!u) return u;
  if (/^https?:\/\//.test(u)) return u;
  if (!u.startsWith("/")) return new URL(u, document.baseURI).href;
  return (BASE || location.origin) + u;
}

import { api, absoluteUrl, ApiError } from "./lib/api.js";
import { prepareImage } from "./lib/photo.js";
import { decode, linkTo, shareLink } from "./lib/share.js";
import { advise, bodyFrom, explain, fromCm, parseSizes, toCm, CUTS, PREFS } from "./lib/fit.js";

// ---------------------------------------------------------------- state ----

const MAX_RAIL = 4;
const POLL_MS = 2500;
const GIVE_UP_MS = 4 * 60_000;
const KEY = "second-opinion:v1";
const KEEP_MS = 24 * 3600e3; // how long a session stays in this browser
// Fully synthetic people (AI-generated with FLUX.1 [schnell]); see assets/models/CREDITS.md.
const MODELS = [
  { id: "model-a", label: "Model A", src: "assets/models/model-a.jpg" },
  { id: "model-b", label: "Model B", src: "assets/models/model-b.jpg" },
];

const blank = () => ({
  consent: false,
  photo: null, // { preview, imageId, expiresAt, nonce }
  rail: [], // { key, source: shop|url|upload, shopId?, url?, imageId?, title, thumb, price? }
  looks: {}, // key -> { status, id, resultUrl, startedAt, ms, advice, attempt, queuedMs }
  decisions: {}, // key -> keep|maybe|skip
  votes: [], // { from, at, items: { key: { v: 1|-1, tags: [] } }, note }
  name: "",
  // For size advice. Stays in this browser; typed in the chosen unit.
  fit: { unit: "cm", chest: "", waist: "", hips: "", pref: "regular", example: false },
  shareSizes: false,
});

let state = load();
let health = null;
let shop = null;

// The session lives in this browser for up to 24 hours (as long as the photo
// can be used), so a friend's reply link opened in a new tab or from a chat app
// still lands next to the looks. "Start over" clears it at once.
function load() {
  for (const store of [sessionStorage, localStorage]) {
    try {
      const s = JSON.parse(store.getItem(KEY));
      if (s && typeof s === "object" && (!s.savedAt || Date.now() - s.savedAt < KEEP_MS)) return { ...blank(), ...s };
    } catch {
      /* ignore */
    }
  }
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return blank();
}
function save() {
  const json = JSON.stringify({ ...state, savedAt: Date.now() });
  for (const store of [sessionStorage, localStorage]) {
    try {
      store.setItem(KEY, json);
    } catch {
      /* storage full or blocked: keep going in memory */
    }
  }
}
function forget() {
  for (const store of [sessionStorage, localStorage]) {
    try {
      store.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
}
function photoExpired() {
  // A synthetic model is uploaded again when needed, so it never "expires".
  return !state.photo?.model && state.photo?.expiresAt && Date.parse(state.photo.expiresAt) < Date.now() + 60_000;
}
const hasPhoto = () => !!(state.photo?.imageId || state.photo?.model);

// A synthetic model goes to the server only when a live try-on needs it.
let modelUpload = null;
async function personImageId() {
  const p = state.photo;
  if (!p.model || (p.imageId && Date.parse(p.expiresAt) > Date.now() + 60_000)) return p.imageId;
  modelUpload ??= api
    .useModel(p.model)
    .then((up) => {
      Object.assign(p, { imageId: up.imageId, expiresAt: up.expiresAt });
      save();
    })
    .finally(() => (modelUpload = null));
  await modelUpload;
  return p.imageId;
}

// -------------------------------------------------------------- helpers ----

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = () => $("#view");
const h = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rid = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
const secs = (ms) => (ms / 1000).toFixed(1);
const money = (n) => (typeof n === "number" ? `$${n.toFixed(0)}` : "");

function toast(msg, ms = 3200) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// Screen-reader announcement for changes that don't move focus.
function announce(msg) {
  const el = $("#announce");
  if (!el) return;
  el.textContent = "";
  setTimeout(() => (el.textContent = msg), 50);
}

// Re-rendering replaces the DOM; put keyboard focus back on the equivalent control.
function refocus(selector) {
  const el = selector && $(selector);
  if (el) el.focus({ preventScroll: true });
}

// The free API server sleeps when idle and takes up to a minute to wake.
// Wait for it (with a visible note) before the first upload or try-on.
async function waitForServer(statusEl) {
  if (health) return;
  const t0 = Date.now();
  if (statusEl) statusEl.innerHTML = `<span class="spinner"></span> Waking the fitting room. The free server can take up to a minute…`;
  while (Date.now() - t0 < 90_000) {
    try {
      health = await api.health();
      refreshHealth();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw new ApiError({ code: "CONNECTION_ERROR", title: "The fitting room didn't wake up", fix: "Check your connection and try again in a minute. The sample looks are always open.", retry: true }, 0);
}

// Images in share and reply links must come from the try-on API or this app's
// own server, so a crafted link can't put other pictures under our name.
const RESULT_HOSTS = [/(^|\.)fabricvton\.com$/];
function safeImg(u) {
  try {
    const url = new URL(u);
    // This site's own files and server, or the try-on API's hosts over HTTPS.
    if (url.origin === location.origin || url.origin === new URL(absoluteUrl("/")).origin) return url.href;
    if (url.protocol === "https:" && RESULT_HOSTS.some((re) => re.test(url.hostname))) return url.href;
  } catch {
    /* not a URL */
  }
  return null;
}

// A share link the person can always copy, whatever the browser supports.
function linkBox(el, label, url, how, msgs) {
  el.innerHTML = `<div class="linkbox"><label>${h(label)} <input readonly value="${h(url)}"></label>
    <button class="btn small" data-copy>Copy link</button></div>
    <p class="fine" role="status">${h(msgs[how] || msgs.manual)}</p>`;
  const input = $("input", el);
  input.addEventListener("focus", () => input.select());
  $("[data-copy]", el).addEventListener("click", async (e) => {
    try {
      await navigator.clipboard.writeText(url);
      e.target.textContent = "Copied ✓";
      announce("Link copied.");
    } catch {
      input.focus();
      input.select();
      e.target.textContent = "Press Ctrl/⌘ C";
    }
  });
}

// While Clothsy AI isn't connected the server runs its stand-in engine: say so
// wherever looks are made or judged, so nobody mistakes an overlay for a try-on.
const LOOK = () => (health?.engine === "demo" ? "Demo overlay, not AI" : "AI-generated try-on");
function demoNote() {
  if (health?.engine !== "demo") return "";
  return `<p class="demo-note" role="note"><strong>Demo mode.</strong> The Clothsy AI try-on engine isn't connected here yet, so a look made here is a rough overlay of the piece on the photo, not a real try-on. Pieces marked ⚡ on a synthetic model show real results made earlier.</p>`;
}

function adviceBox(a) {
  if (!a) return "";
  return `<div class="advice" role="alert"><strong>${h(a.title)}</strong><span>${h(a.fix)}</span></div>`;
}

function go(route) {
  if (location.hash === `#${route}`) render();
  else location.hash = route;
}

// --------------------------------------------------------------- router ----

const STEPS = [
  ["/photo", "Photo"],
  ["/rail", "Pick pieces"],
  ["/fit", "Try on"],
  ["/decide", "Decide & ask"],
];

function route() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, query = ""] = raw.split("?");
  return { path, params: new URLSearchParams(query) };
}

const TITLES = { "/tour": "Fitting room", "/photo": "Your photo", "/rail": "Pick your pieces", "/fit": "Try on", "/decide": "Compare & decide", "/samples": "Sample looks" };

async function render() {
  const { path, params } = route();
  const t = TITLES[path] || (path.startsWith("/friend/") ? "Your second opinion" : path.startsWith("/reply/") ? "Votes from a friend" : "");
  document.title = t ? `${t} · Second Opinion` : "Second Opinion: try pieces on, then ask a friend";
  stopFittingLoop();
  renderSteps(path);
  const v = view();
  v.className = "";
  document.body.classList.toggle("guest", /^\/(friend|reply)\//.test(path));
  if (path.startsWith("/friend/")) return renderFriend(path.slice(8));
  if (path.startsWith("/reply/")) return renderReply(path.slice(7));
  switch (path) {
    case "/start":
      return startFromParams(params);
    case "/tour":
      return startTour();
    case "/photo":
      return renderPhoto();
    case "/rail":
      return hasPhoto() ? renderRail() : go("/photo");
    case "/fit":
      return state.rail.length ? renderFit() : go("/rail");
    case "/decide":
      return Object.values(state.looks).some((l) => l.status === "success") ? renderDecide() : go("/fit");
    case "/samples":
      return renderSamples();
    default:
      return renderHome();
  }
}

function renderSteps(path) {
  const nav = $("#steps");
  const idx = STEPS.findIndex(([p]) => p === path);
  if (idx < 0) {
    nav.innerHTML = "";
    return;
  }
  const can = [true, hasPhoto(), state.rail.length > 0, Object.values(state.looks).some((l) => l.status === "success")];
  nav.innerHTML = STEPS.map(([p, label], i) => {
    const cls = i === idx ? "on" : i < idx ? "done" : "";
    const inner = `<span class="n">${i + 1}</span><span class="l">${label}</span>`;
    return can[i] && i !== idx ? `<a class="${cls}" href="#${p}">${inner}</a>` : `<span class="${cls}" ${i === idx ? 'aria-current="step"' : ""}>${inner}</span>`;
  }).join("");
}

window.addEventListener("hashchange", () => {
  render();
  view().focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
});

// --------------------------------------------------------------- health ----

async function refreshHealth() {
  const el = $("#engine");
  try {
    health = await api.health();
    if (health.engine === "demo") {
      el.innerHTML = "Demo engine<span class=long> · not real try-ons</span>";
      el.className = "engine demo";
    } else if (!health.live) {
      el.innerHTML = "Sample mode<span class=long> · live try-ons paused</span>";
      el.className = "engine paused";
    } else {
      el.innerHTML = `Live<span class=long> · Clothsy AI</span> · ${health.visitorRemaining}/${health.perVisitor}<span class=long> try-ons left today</span>`;
      el.className = "engine live";
    }
    leadWithTour();
    if (location.hash.startsWith("#/fit") && state.rail.length && $("#fit-grid")) drawFit();
  } catch {
    el.textContent = "Waking the fitting room…";
    el.className = "engine waking";
    setTimeout(refreshHealth, 4000);
  }
}

// ----------------------------------------------------------------- home ----

// While live try-ons are paused, the finished looks are the main thing to open.
function leadWithTour() {
  const tour = $("#cta-tour");
  const start = $("#cta-start");
  if (!tour || !start) return;
  const first = !!health && health.engine !== "demo" && !health.live;
  tour.classList.toggle("primary", first);
  tour.classList.toggle("ghost", !first);
  start.classList.toggle("primary", !first);
  start.classList.toggle("ghost", first);
  if (first) tour.parentElement.prepend(tour);
}

// Sample looks (real Clothsy results, kept in the repo) once they exist.
let samplesP = null;
const samples = () => (samplesP ??= fetch("samples/samples.json").then((r) => r.json()).then((d) => d.items || []).catch(() => []));

// A synthetic model in a shop piece that the live API has already made: show
// that result at once, labelled as made earlier, so the whole flow can be
// walked with no wait and no credits.
const madeFor = (items, model, shopId) => model && shopId && items.find((s) => s.person.endsWith(`/${model}.jpg`) && s.garment.endsWith(`/${shopId}.jpg`));
const lookLabel = (l) => (l?.instant ? "AI-generated try-on" : LOOK());
const madeIn = (l) => (l.instant ? `made earlier in ${secs(l.ms)} s` : `made in ${secs(l.ms)} s`);

// One click from the home page to finished looks, no photo needed.
async function startTour() {
  // The model with the most finished looks.
  const all = await samples();
  const forModel = (m) => all.filter((s) => s.person.endsWith(`/${m.id}.jpg`));
  const m = [...MODELS].sort((x, y) => forModel(y).length - forModel(x).length)[0];
  const items = forModel(m).slice(0, MAX_RAIL);
  const cat = await loadShop();
  const rail = items
    .map((s) => cat.items.find((i) => s.garment.endsWith(`/${i.id}.jpg`)))
    .filter(Boolean)
    .map((i) => ({ key: rid(), source: "shop", shopId: i.id, title: i.title, thumb: i.image, price: i.price }));
  if (!rail.length) return go("/photo");
  // Don't silently throw away a shopper's own photo or their friends' votes.
  const own = state.rail.length && ((state.photo && !state.photo.model) || state.votes.length);
  if (own && !window.confirm("This replaces your photo, rail and votes with the finished example. Continue?")) return go("/rail");
  Object.assign(state, { photo: { preview: m.src, imageId: null, expiresAt: null, nonce: rid(6), model: m.id }, rail, looks: {}, decisions: {}, votes: [] });
  save();
  go("/fit");
}

async function renderHome() {
  const items = await samples();
  const s0 = items[0];
  const art = s0
    ? `<figure class="hero-look"><img src="${h(s0.result)}" alt="AI-generated try-on: ${h(s0.title)}"><figcaption>AI-generated try-on · ${h(s0.title)} · ready in ${h(s0.seconds)} s</figcaption></figure>`
    : `<figure class="hero-look"><img src="${MODELS[0].src}" alt="Synthetic model, a fully AI-generated person"><figcaption>Synthetic model · not a real person</figcaption></figure>`;
  const RAIL = [
    ["knit-cardigan", "Keep", "keep", "👍2"],
    ["denim-jacket", "Maybe", "maybe", "👍1 👎1"],
    ["long-sleeve-tee", "Skip", "skip", "👎2"],
  ];
  view().innerHTML = `
  <section class="hero">
    <div class="hero-copy">
      <p class="eyebrow">Virtual fitting room · powered by Clothsy AI</p>
      <h1>Try up to four pieces on.<br>Then get a second opinion.</h1>
      <p class="lede">Online you guess, and wrong guesses go back. Add one photo, pick up to four pieces, see every look side by side, check your size, and ask a friend before you pay.</p>
      <div class="cta-row">
        <a class="btn primary" href="#/photo" id="cta-start">Start with one photo</a>
        ${items.length ? `<a class="btn ghost" href="#/tour" id="cta-tour">See finished looks, no photo</a>` : `<a class="btn ghost" href="store/">See it in a store</a>`}
      </div>
      <p class="fine">Adults only. Your photo is used for try-ons and nothing else. <a href="privacy.html">How we handle it</a>.</p>
    </div>
    <div class="hero-art" role="img" aria-label="A synthetic model next to a rail of three pieces marked Keep, Maybe and Skip, with friends' votes">
      ${art}
      <ul class="hero-rail" aria-hidden="true">
        ${RAIL.map(([id, d, cls, votes]) => `<li><img src="assets/garments/${id}.jpg" alt=""><span class="pill ${cls}">${d}</span><small><span class="long">Friends </span>${votes}</small></li>`).join("")}
        <li class="note">Example votes from friends (not real)</li>
      </ul>
    </div>
  </section>
  ${s0 ? `<section class="proof" aria-labelledby="proof-h">
    <h2 id="proof-h">One product photo, one photo of a person, ${h(s0.seconds)} seconds</h2>
    <div class="proof-row">
      <figure><img src="${h(s0.garment)}" alt="Product photo: ${h(s0.title)}"><figcaption>The product</figcaption></figure>
      <figure><img src="${h(s0.person)}" alt="Synthetic model before the try-on"><figcaption>Synthetic model</figcaption></figure>
      <figure><img src="${h(s0.result)}" alt="AI-generated try-on of the ${h(s0.title)} on the synthetic model"><figcaption>AI try-on by Clothsy AI</figcaption></figure>
    </div>
  </section>` : ""}
  <section class="how-wrap">
    <ol class="how">
      <li><span>1</span><div><strong>One photo, once</strong><p>Uploaded a single time and reused for every piece, so each look starts fast.</p></div></li>
      <li><span>2</span><div><strong>Four pieces, not a single item</strong><p>Pick up to four pieces from the shop, or paste any product image from any store.</p></div></li>
      <li><span>3</span><div><strong>Compare, size, decide</strong><p>Before-and-after for every look, and your size from the size chart. Keep, maybe or skip.</p></div></li>
      <li><span>4</span><div><strong>Ask a friend</strong><p>A private link with your looks. Their votes come back to you. Nothing is stored on our server.</p></div></li>
    </ol>
  </section>
  <section class="band">
    <div><h2>For shoppers</h2><p>Decide between pieces the way you would in a fitting room, with someone you trust weighing in.</p></div>
    <div><h2>For stores</h2><p>One script tag adds "Try it on + ask a friend" to any product page. <a href="store/">See the demo store</a>.</p></div>
    <div><h2>For the planet</h2><p>A piece you skip before checkout is one that can't come back as a return.</p></div>
  </section>`;
  leadWithTour();
}

// ---------------------------------------------------------------- photo ----

function renderPhoto(advice) {
  const p = state.photo;
  view().innerHTML = `
  <section class="step">
    <header class="step-head">
      <h1>Your photo</h1>
      <p>One clear, full-length photo of you. It is uploaded once and reused for every piece picked.</p>
    </header>
    ${adviceBox(advice)}
    <div class="photo-grid">
      <div class="card consent ${state.consent ? "ok" : ""}">
        <label class="check">
          <input type="checkbox" id="consent" ${state.consent ? "checked" : ""}>
          <span>I'm 18 or older. This is a photo of me (or of an adult who agreed to this), and I agree to it being sent to <strong>Clothsy AI</strong> to make try-on previews.</span>
        </label>
        <p class="fine">Photos are re-encoded in your browser first (location data is removed), used only for try-ons, and deleted by Clothsy within 35 days. <a href="privacy.html">Privacy</a></p>
        <div class="pickers">
          <label class="btn primary file ${state.consent ? "" : "disabled"}">
            <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" id="pick" ${state.consent ? "" : "disabled"}>
            ${p && !p.model ? "Choose a different photo" : "Choose your photo"}
          </label>
          <label class="btn ghost file only-touch ${state.consent ? "" : "disabled"}">
            <input type="file" accept="image/*" capture="user" id="snap" ${state.consent ? "" : "disabled"}>
            Take a photo
          </label>
        </div>
        <div id="photo-status" class="status" aria-live="polite"></div>
        <div class="models">
          <p><strong>No photo handy?</strong> Try it with a synthetic model. These are AI-generated people, not real ones.</p>
          <div class="model-row">
            ${MODELS.map((m) => `<button class="model ${p?.model === m.id ? "on" : ""}" data-model="${m.id}" aria-pressed="${p?.model === m.id}" aria-label="Use ${h(m.label)} (synthetic, AI-generated)"><img src="${m.src}" alt=""><span>${h(m.label)}</span></button>`).join("")}
          </div>
        </div>
      </div>
      <figure class="card portrait ${p ? "" : "empty"}">
        ${p ? `<img src="${p.preview}" alt="${p.model ? "Synthetic model (AI-generated)" : "Your photo"}">${p.model ? `<figcaption class="synthetic">Synthetic model · not a real person</figcaption>` : ""}` : `<div class="silhouette" aria-hidden="true"></div><figcaption>Full length · facing the camera · plain background · good light</figcaption>`}
      </figure>
    </div>
    <div class="step-foot">
      <a class="btn ghost" href="#/">Back</a>
      <a class="btn primary ${hasPhoto() && !photoExpired() ? "" : "disabled"}" href="#/rail" id="next" ${hasPhoto() && !photoExpired() ? "" : 'aria-disabled="true"'}>Pick your pieces →</a>
    </div>
  </section>`;

  $("#consent").addEventListener("change", (e) => {
    state.consent = e.target.checked;
    if (!state.consent) state.photo = null;
    save();
    renderPhoto();
    refocus("#consent");
  });
  for (const id of ["pick", "snap"]) $(`#${id}`)?.addEventListener("change", (e) => usePhoto(e.target.files?.[0]));
  $$("[data-model]").forEach((b) =>
    b.addEventListener("click", async () => {
      const m = MODELS.find((x) => x.id === b.dataset.model);
      await usePhoto(null, m);
    }),
  );
  if (photoExpired()) $("#photo-status").innerHTML = adviceBox({ title: "Your photo has expired", fix: "Photos are kept for 24 hours. Choose it again to continue." });
}

// A shopper photo (file) or one of the synthetic models (m); exactly one is given.
async function usePhoto(file, m) {
  if (!file && !m) return;
  const model = m?.id;
  const status = $("#photo-status");
  status.innerHTML = `<span class="spinner"></span> ${m ? "Getting the model ready…" : "Preparing the photo…"}`;
  try {
    // The server uploads its own copy of a synthetic model; a shopper photo is
    // re-encoded here first (that also strips EXIF and GPS).
    const img = m ? { preview: m.src, tips: [] } : await prepareImage(file);
    if (!m) await waitForServer(status);
    // Don't send a shopper's photo anywhere when no try-on could follow.
    if (!m && health?.paused) {
      throw new ApiError({ code: "CREDIT_FLOOR", title: "Live try-ons are paused", fix: "Your photo was not uploaded. The sample looks (link below) show the full experience.", step: "samples" }, 503);
    }
    $(".portrait").classList.remove("empty");
    $(".portrait").innerHTML = `<img src="${img.preview}" alt="${model ? "Synthetic model" : "Your photo"}">`;
    if (!m) status.innerHTML = `<span class="spinner"></span> Uploading once to the fitting room…`;
    const up = m ? { imageId: null, expiresAt: null } : await api.uploadPhoto(img.blob);
    state.photo = { preview: img.preview, imageId: up.imageId, expiresAt: up.expiresAt, nonce: rid(6), model: model || null };
    // A new photo means new looks.
    state.looks = {};
    state.decisions = {};
    state.votes = [];
    save();
    renderPhoto();
    refocus(model ? `[data-model="${model}"]` : "#next");
    announce(`${model ? "Synthetic model" : "Photo"} ready. Next: pick your pieces.`);
    $("#photo-status").innerHTML =
      `<span class="ok">✓ Ready. Next: pick your pieces.</span><span class="tip">${model ? "Shop pieces marked ⚡ are ready at once on this model." : "Your photo can be used for 24 hours."}</span>` + img.tips.map((t) => `<span class="tip">${h(t)}</span>`).join("");
  } catch (e) {
    status.innerHTML = adviceBox(e instanceof ApiError ? e.advice : { title: "That photo didn't work", fix: e.message });
  }
}

// ----------------------------------------------------------------- rail ----

async function loadShop() {
  if (!shop) {
    try {
      const res = await fetch("shop/catalog.json");
      if (!res.ok) throw new Error("shop");
      shop = await res.json();
    } catch {
      return { items: [], offline: true };
    }
  }
  return shop;
}

const OWN_SHOP = [new URL("assets/garments/", document.baseURI).href, "https://khozhijon.github.io/second-opinion/assets/garments/"];

async function startFromParams(params) {
  const g = params.get("g");
  const ownId = OWN_SHOP.some((base) => g?.startsWith(base)) ? g.split("/").pop().replace(/\.jpg$/, "") : null;
  const own = ownId && (await loadShop()).items.find((i) => i.id === ownId);
  const sizes = (params.get("s") || "").slice(0, 300);
  const sizeUnit = params.get("u") === "in" ? "in" : "cm";
  const cut = Object.hasOwn(CUTS, params.get("c") || "") ? params.get("c") : "regular";
  const chart = parseSizes(sizes, sizeUnit) ? { sizes, sizeUnit, cut } : {};
  const known = !own && state.rail.find((r) => r.url === g);
  if (known) {
    Object.assign(known, chart);
    save();
  }
  if (own && !state.rail.some((r) => r.shopId === own.id) && state.rail.length < MAX_RAIL) {
    state.rail.push({ key: rid(), source: "shop", shopId: own.id, title: own.title, thumb: own.image, price: own.price });
    save();
    toast("Added from the store.");
  } else if (!own && g && /^https:\/\//.test(g) && !state.rail.some((r) => r.url === g) && state.rail.length < MAX_RAIL) {
    state.rail.push({ key: rid(), source: "url", url: g, title: (params.get("t") || "Product").slice(0, 120), thumb: g, price: Number(params.get("p")) || undefined, ...chart });
    save();
    toast("Added from the store.");
  } else if (g && state.rail.length >= MAX_RAIL && !state.rail.some((r) => r.url === g || (own && r.shopId === own.id))) {
    toast(`Your four places are full. Remove a piece to add this one (${MAX_RAIL} at most).`);
  }
  go(hasPhoto() && !photoExpired() ? "/rail" : "/photo");
}

async function renderRail(advice, focusSel) {
  const cat = await loadShop();
  if (cat.offline && !advice) advice = { title: "The shop didn't load", fix: "Check your connection and reload, or add a product from any store below." };
  const inRail = new Set(state.rail.filter((r) => r.shopId).map((r) => r.shopId));
  const full = state.rail.length >= MAX_RAIL;
  const made = await samples();
  const model = MODELS.find((m) => m.id === state.photo?.model);
  view().innerHTML = `
  <section class="step">
    <header class="step-head">
      <h1>Pick your pieces</h1>
      <p>Up to ${MAX_RAIL} pieces you're deciding between. Pick from the shop, or bring a product from any store.</p>
    </header>
    ${demoNote()}
    ${adviceBox(advice)}
    <div class="rail" aria-label="Your rail">
      ${Array.from({ length: MAX_RAIL }, (_, i) => {
        const r = state.rail[i];
        if (!r) return `<div class="rail-slot empty"><span>${i + 1}</span></div>`;
        return `<div class="rail-slot">
          <img src="${h(r.thumb)}" alt="" loading="lazy">
          <div><strong>${h(r.title)}</strong><small>${r.source === "shop" ? "From the shop" : r.source === "url" ? "From a store link" : "Your upload"}${r.price ? " · " + money(r.price) : ""}</small>${state.looks[r.key]?.advice?.step === "rail" ? `<small class="warn">${h(state.looks[r.key].advice.title)}. Remove it or pick another.</small>` : ""}</div>
          <button class="x" data-remove="${r.key}" aria-label="Remove ${h(r.title)}">×</button>
        </div>`;
      }).join("")}
    </div>
    <div class="step-foot sticky">
      <a class="btn ghost" href="#/photo">← Photo</a>
      <span class="count">${state.rail.length} of ${MAX_RAIL} picked</span>
      <a class="btn primary ${state.rail.length ? "" : "disabled"}" href="#/fit" ${state.rail.length ? "" : 'aria-disabled="true"'}>Try ${state.rail.length || ""} on →</a>
    </div>

    <h2 class="section">The shop</h2>
    <div class="shop">
      ${cat.items.map((it) => `
        <article class="product">
          <div class="pimg"><img src="${h(it.image)}" alt="${h(it.title)}" loading="lazy"></div>
          <div class="pmeta"><strong>${h(it.title)}</strong><span>${h(it.category)} · ${money(it.price)}</span>${madeFor(made, model?.id, it.id) ? `<span class="instant">⚡ Ready at once on ${h(model.label)}</span>` : ""}</div>
          <button class="btn small ${inRail.has(it.id) ? "on" : ""}" data-shop="${h(it.id)}" ${!inRail.has(it.id) && full ? "disabled" : ""}>${inRail.has(it.id) ? "Picked ✓" : "Add this piece"}</button>
        </article>`).join("") || `<p class="fine">The shop is empty right now. Add a product from any store below.</p>`}
    </div>

    <h2 class="section">From any store</h2>
    <div class="bring">
      <form class="card" id="by-url">
        <h3>Paste a product image link</h3>
        <label>Image link <input name="url" type="url" required placeholder="https://store.example.com/images/dress.jpg" inputmode="url"></label>
        <label>What is it? <input name="title" required maxlength="120" placeholder="e.g. Linen midi dress"></label>
        <button class="btn" ${full ? "disabled" : ""}>Add this piece</button>
        <p class="fine">Right-click the product photo on a store page → "Copy image address". Single garments on a plain background work best.</p>
      </form>
      <form class="card" id="by-file">
        <h3>Upload a product photo</h3>
        <label>Photo <input name="file" type="file" accept="image/*" required></label>
        <label>What is it? <input name="title" required maxlength="120" placeholder="e.g. Wool overcoat"></label>
        <button class="btn" ${full ? "disabled" : ""}>Add this piece</button>
        <p class="fine">Only use product photos you have the right to use. No photos of other people.</p>
      </form>
    </div>
  </section>`;

  $$("[data-remove]").forEach((b) =>
    b.addEventListener("click", () => {
      const key = b.dataset.remove;
      state.rail = state.rail.filter((r) => r.key !== key);
      delete state.looks[key];
      delete state.decisions[key];
      save();
      announce(`Removed. ${state.rail.length} of ${MAX_RAIL} picked.`);
      renderRail(undefined, state.rail.length ? "[data-remove]" : "[data-shop]");
    }),
  );
  $$("[data-shop]").forEach((b) =>
    b.addEventListener("click", () => {
      const it = cat.items.find((i) => i.id === b.dataset.shop);
      const existing = state.rail.find((r) => r.shopId === it.id);
      if (existing) state.rail = state.rail.filter((r) => r !== existing);
      else if (state.rail.length < MAX_RAIL) state.rail.push({ key: rid(), source: "shop", shopId: it.id, title: it.title, thumb: it.image, price: it.price });
      save();
      announce(`${it.title} ${existing ? "removed from" : "added to"} your rail. ${state.rail.length} of ${MAX_RAIL}.`);
      renderRail(undefined, `[data-shop="${it.id}"]`);
    }),
  );
  $("#by-url").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const url = String(f.get("url")).trim();
    if (!/^https:\/\//i.test(url)) return renderRail({ title: "That link won't work", fix: "The link must start with https://" });
    state.rail.push({ key: rid(), source: "url", url, title: String(f.get("title")).trim(), thumb: url });
    save();
    announce(`Added. ${state.rail.length} of ${MAX_RAIL} picked.`);
    renderRail(undefined, "#by-url input[name=url]");
  });
  $("#by-file").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    btn.textContent = "Uploading…";
    try {
      const img = await prepareImage(f.get("file"));
      await waitForServer();
      const up = await api.uploadGarment(img.blob);
      state.rail.push({ key: rid(), source: "upload", imageId: up.imageId, title: String(f.get("title")).trim(), thumb: img.preview });
      save();
      announce(`Added. ${state.rail.length} of ${MAX_RAIL} picked.`);
      renderRail(undefined, "#by-file input[name=file]");
    } catch (err) {
      renderRail(err instanceof ApiError ? err.advice : { title: "That photo didn't work", fix: err.message });
    }
  });
  refocus(focusSel);
}

// ----------------------------------------------------------------- size ----

const EXAMPLE_BODY = { chest: 92, waist: 74, hips: 98 };

// The size chart for a piece on the rail: the shop's, or one the store sent.
function chartFor(r) {
  const item = r.source === "shop" ? shop?.items.find((i) => i.id === r.shopId) : r;
  const sizes = item?.sizes && parseSizes(item.sizes, item.sizeUnit);
  if (!sizes) return null;
  return { cut: item.cut, sizes, from: r.source === "shop" ? "the demo shop's illustrative size chart" : "the store's size chart" };
}
const verdictFor = (r) => advise(chartFor(r), bodyFrom(state.fit, state.fit.unit), state.fit.pref);

// A few words for cards and lists; empty until there is something to say.
function sizeShort(r) {
  const v = verdictFor(r);
  if (v.status === "between") return `Size ${v.small.label} or ${v.large.label}`;
  if (v.size) return `Size ${v.size}`;
  return v.status === "small" ? "Not made in your size" : "";
}

function fitPanel(r) {
  const f = state.fit;
  const chart = chartFor(r);
  const v = verdictFor(r);
  const words = explain(v, f.unit);
  const unitName = f.unit === "in" ? "inches" : "cm";
  const field = (name, label) => `<label>${label} <input name="${name}" inputmode="decimal" maxlength="6" autocomplete="off" value="${h(f[name])}"></label>`;
  const typed = f.chest && !bodyFrom(f, f.unit).chest;
  const form = `<form id="fit-form">
      <div class="fit-fields">${field("chest", "Your chest")}
        <label>Unit <select name="unit"><option value="cm" ${f.unit === "cm" ? "selected" : ""}>cm</option><option value="in" ${f.unit === "in" ? "selected" : ""}>inches</option></select></label>
        <label>I like it <select name="pref">${PREFS.map((p) => `<option ${f.pref === p ? "selected" : ""}>${p}</option>`).join("")}</select></label>
      </div>
      <details ${f.waist || f.hips ? "open" : ""}><summary>Waist and hips (optional)</summary><div class="fit-fields">${field("waist", "Waist")}${field("hips", "Hips")}</div></details>
      <div class="cta-row"><button class="btn small primary">Show my size</button><button type="button" class="linkish" id="fit-example">Use example numbers</button></div>
    </form>`;
  const rows = v.rows
    ? `<ul class="sizes" aria-label="Room at the chest in each size, in ${unitName}">${v.rows.map((x) => `<li class="${x.label === v.size ? "pick" : ""} ${x.fits ? "" : "no"}"><strong>${h(x.label)}</strong><span>${x.room < 0 ? "−" : "+"}${fromCm(Math.abs(x.room), f.unit)}</span><span class="sr-only">${x.fits ? (x.label === v.size ? "suggested" : "wearable") : "too tight"}</span></li>`).join("")}</ul>
       <p class="fine">Room at the chest in each size, in ${unitName}. Crossed out: too tight.</p>`
    : "";
  return `<div class="card fit-panel">
    <h2>Which size?</h2>
    <p class="fine">${h(r.title)}</p>
    ${chart && f.example ? `<p class="fine"><strong>Using example measurements, not yours.</strong> Open "Change my measurements" to enter your own for a real size.</p>` : ""}
    ${chart ? `<p class="fit-head" id="fit-head" tabindex="-1">${h(words.head)}</p><p class="fit-why">${h(words.detail)}</p>` : `<p class="fit-head">${h(words.head)}</p><p class="fit-why">${h(words.detail)}</p>`}
    ${typed ? `<p class="advice" role="alert">That chest number doesn't look right in ${unitName}. Check the unit.</p>` : ""}
    ${rows}
    ${!chart ? "" : v.status === "need-measure" ? form : `<details class="fit-edit"><summary>Change my measurements</summary>${form}</details>`}
    ${chart ? `<p class="fine">${f.example && v.rows ? "<strong>Example numbers, not yours.</strong> " : ""}From ${chart.from} and your numbers, not from the picture: the picture doesn't change with size. Your numbers stay in this browser.</p>` : ""}
  </div>`;
}

function wireFitPanel(r) {
  const form = $("#fit-form");
  if (!form) return;
  const show = (values) => {
    Object.assign(state.fit, values);
    save();
    renderDecide();
    refocus("#fit-head");
    const words = explain(verdictFor(r), state.fit.unit);
    announce(`${words.head}. ${words.detail}`);
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    show({ ...Object.fromEntries(new FormData(form)), example: false });
  });
  // Changing the unit converts what is already typed.
  let unit = state.fit.unit;
  form.elements.unit.addEventListener("change", (e) => {
    for (const name of ["chest", "waist", "hips"]) {
      const n = Number(form.elements[name].value.replace(",", "."));
      if (n) form.elements[name].value = fromCm(toCm(n, unit), e.target.value);
    }
    unit = e.target.value;
  });
  $("#fit-example").addEventListener("click", () => {
    const u = form.elements.unit.value;
    show({ unit: u, pref: form.elements.pref.value, ...Object.fromEntries(Object.entries(EXAMPLE_BODY).map(([k, cm]) => [k, String(fromCm(cm, u))])), example: true });
  });
}

// -------------------------------------------------------- fitting room ----

let loop = null;
let ticker = null;

function stopFittingLoop() {
  clearInterval(loop);
  clearInterval(ticker);
  loop = ticker = null;
}

function renderFit() {
  if (photoExpired()) return renderPhoto({ title: "Your photo has expired", fix: "Photos are kept for 24 hours. Add it again and your pieces will still be here." });
  view().innerHTML = `
  <section class="step">
    <header class="step-head">
      <h1>Fitting room</h1>
      <p id="fit-summary" aria-live="polite"></p>
    </header>
    ${demoNote()}
    <div class="fit-grid" id="fit-grid"></div>
    <div class="step-foot sticky">
      <a class="btn ghost" href="#/rail">← Pick pieces</a>
      <span class="count" id="fit-count"></span>
      <a class="btn primary disabled" href="#/decide" id="to-decide" aria-disabled="true">Compare &amp; decide →</a>
    </div>
  </section>`;
  drawFit();
  if (!shop) loadShop().then(drawFit); // size charts for the cards
  for (const r of state.rail) {
    const l = state.looks[r.key];
    if (!l || l.status === "idle") startLook(r);
    // The page was reloaded before the start was answered: send it again. The
    // same client key means Clothsy treats it as the same try-on.
    else if (l.status === "starting" && !starting.has(r.key)) startLook(r, l.attempt || 0);
  }
  loop = setInterval(pollAll, POLL_MS);
  ticker = setInterval(tickTimers, 100);
}

function drawFit() {
  const grid = $("#fit-grid");
  if (!grid) return;
  grid.innerHTML = state.rail
    .map((r) => {
      const l = state.looks[r.key] || { status: "idle" };
      let body;
      if (l.status === "success") {
        body = `<figure class="look"><img src="${h(absoluteUrl(l.resultUrl))}" alt="${LOOK()} of you wearing the ${h(r.title)}" loading="lazy"><figcaption>${lookLabel(l)}</figcaption></figure>
          ${l.instant ? `<p class="time done">Pre-made look (the live version took ${secs(l.ms)} s)</p>${health?.live ? `<button class="btn small ghost" data-retry="${r.key}">Re-make with AI</button>` : ""}` : `<p class="time done">Ready in ${secs(l.ms)} s</p>`}${sizeShort(r) ? `<p class="size-line">${h(sizeShort(r))}</p>` : ""}`;
      } else if (l.status === "failed" || l.status === "error") {
        body = `<div class="look placeholder"><img src="${h(r.thumb)}" alt="" class="ghost-garment"></div>
          ${adviceBox(l.advice)}
          ${l.advice?.step === "photo" ? `<a class="btn small" href="#/photo">Change photo</a>` : l.advice?.step === "rail" ? `<a class="btn small" href="#/rail">Change piece</a>` : l.advice?.step === "samples" ? `<a class="btn small" href="#/samples">See sample looks</a>` : `<button class="btn small" data-retry="${r.key}">Try again</button>`}`;
      } else {
        const label = l.status === "starting" ? (l.queued ? "Sending to the fitting room…" : "Starting…") : l.status === "pending" ? "Fitting…" : "Waiting…";
        body = `<div class="look placeholder working"><img src="${h(r.thumb)}" alt="" class="ghost-garment"><div class="shimmer"></div></div>
          <p class="time"><span class="spinner"></span> ${label} <span data-timer="${r.key}">${l.startedAt ? secs(Date.now() - l.startedAt) : "0.0"}</span> s</p>`;
      }
      const busy = !["success", "failed", "error"].includes(l.status);
      return `<article class="fit-card" data-key="${r.key}" aria-busy="${busy}" aria-label="${h(r.title)}"><header><img src="${h(r.thumb)}" alt=""><div><strong>${h(r.title)}</strong>${r.price ? `<small>${money(r.price)}</small>` : ""}</div></header>${body}</article>`;
    })
    .join("");
  $$("[data-retry]").forEach((b) =>
    b.addEventListener("click", () => {
      const r = state.rail.find((x) => x.key === b.dataset.retry);
      const prev = state.looks[r.key];
      startLook(r, (prev?.attempt || 0) + 1);
      announce(`Trying the ${r.title} on again.`);
    }),
  );
  const looks = state.rail.map((r) => state.looks[r.key]).filter(Boolean);
  const done = looks.filter((l) => l.status === "success");
  const working = looks.filter((l) => l.status === "starting" || l.status === "pending").length;
  const live = done.filter((l) => !l.instant);
  const avg = live.length ? live.reduce((s, l) => s + l.ms, 0) / live.length : 0;
  const instant = done.length - live.length;
  $("#fit-summary").textContent = working
    ? `Trying on ${state.rail.length} piece${state.rail.length > 1 ? "s" : ""}. Each look usually takes 15–50 seconds; they run side by side.`
    : done.length
      ? `${done.length} of ${state.rail.length} looks ready${live.length ? ` · average ${secs(avg)} s per live look` : ""}${instant ? ` · ${instant} shown at once, made earlier with Clothsy AI` : ""}.`
      : looks.length
        ? "None of the looks could be made yet. Each piece below says what to do."
        : "Your looks will appear here.";
  $("#fit-count").textContent = `${done.length} of ${state.rail.length} ready`;
  const next = $("#to-decide");
  if (done.length) {
    next.classList.remove("disabled");
    next.removeAttribute("aria-disabled");
  }
}

function tickTimers() {
  for (const el of $$("[data-timer]")) {
    const l = state.looks[el.dataset.timer];
    if (l?.startedAt) el.textContent = secs(Date.now() - l.startedAt);
  }
}

const starting = new Set(); // rail keys whose start request is on its way

// A live run over a ready-made look must never lose the look that was there.
function keepEarlier(key, look) {
  if (!look.fallback || (look.status !== "error" && look.status !== "failed")) return false;
  state.looks[key] = look.fallback;
  toast(`${look.advice?.title || "The live run didn't finish"}. Keeping the look made earlier.`);
  return true;
}

async function startLook(r, attempt = 0) {
  const old = state.looks[r.key];
  const fallback = old?.status === "success" ? old : old?.fallback;
  const look = (state.looks[r.key] = { status: "starting", startedAt: Date.now(), attempt, queued: false, fallback });
  starting.add(r.key);
  save();
  drawFit();
  if (attempt === 0 && r.source === "shop") {
    const made = madeFor(await samples(), state.photo.model, r.shopId);
    if (made) {
      Object.assign(look, { status: "success", resultUrl: made.result, ms: made.seconds * 1000, instant: true });
      starting.delete(r.key);
      save();
      drawFit();
      return;
    }
  }
  const garment = r.source === "shop" ? { shopId: r.shopId } : r.source === "upload" ? { imageId: r.imageId } : { url: r.url };
  const clientKey = `${state.photo.nonce}_${r.key}_${attempt}`;
  const queueHint = setTimeout(() => {
    look.queued = true;
    drawFit();
  }, 2500);
  for (let tries = 0; ; tries++) {
    try {
      await waitForServer();
      const t = await api.startTryOn({ personImageId: await personImageId(), garment, title: r.title, clientKey });
      Object.assign(look, { status: "pending", id: t.id, queuedMs: t.queuedMs });
      break;
    } catch (e) {
      const a = e instanceof ApiError ? e.advice : { title: "Something went wrong", fix: String(e.message), retry: true };
      // Same clientKey on retry: the server and Clothsy treat it as the same try-on.
      if (a.retry && tries < 2) {
        await new Promise((res) => setTimeout(res, (e.retryAfter || 2 ** tries * 2) * 1000));
        continue;
      }
      Object.assign(look, { status: "error", advice: a });
      if (a.step === "photo" && a.code === "INVALID_IMAGE_ID") {
        if (state.photo.model) state.photo.imageId = null;
        else state.photo.expiresAt = new Date(0).toISOString();
      }
      break;
    }
  }
  clearTimeout(queueHint);
  starting.delete(r.key);
  keepEarlier(r.key, look);
  save();
  drawFit();
  refreshHealth();
}

async function pollAll() {
  const pending = state.rail.map((r) => [r, state.looks[r.key]]).filter(([, l]) => l?.status === "pending" && l.id);
  if (!pending.length) return;
  let changed = false;
  for (const [r, l] of pending) {
    try {
      const t = await api.getTryOn(l.id);
      if (t.status === "success") {
        Object.assign(l, { status: "success", resultUrl: t.resultUrl, ms: Date.now() - l.startedAt });
        changed = true;
      } else if (t.status === "failed") {
        Object.assign(l, { status: "failed", advice: { title: "That look didn't finish", fix: t.message || "Your credit was returned. Try again, or try a different photo or piece.", retry: true } });
        changed = true;
      } else if (Date.now() - l.startedAt > GIVE_UP_MS) {
        Object.assign(l, { status: "error", advice: { title: "This one is taking too long", fix: "Try again in a minute.", retry: true } });
        changed = true;
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        Object.assign(l, { status: "error", advice: { title: "We lost track of this look", fix: "Try again.", retry: true } });
        changed = true;
      }
      /* other errors: keep polling */
    }
    if (keepEarlier(r.key, l)) changed = true;
  }
  if (changed) {
    save();
    drawFit();
    const allDone = state.rail.every((r) => ["success", "failed", "error"].includes(state.looks[r.key]?.status));
    if (allDone && state.rail.some((r) => state.looks[r.key]?.status === "success")) toast("Your looks are ready. Compare them side by side.");
    else if (allDone) announce("None of the looks could be made. Each piece says what to do.");
  }
}

// --------------------------------------------------------------- decide ----

let current = null;
let mode = "one"; // "one" look with the before/after slider, or "all" side by side

function readyLooks() {
  return state.rail.filter((r) => state.looks[r.key]?.status === "success");
}

function voteTally(key) {
  let up = 0;
  let down = 0;
  const tags = {};
  const notes = [];
  for (const v of state.votes) {
    const it = v.items?.[key];
    if (!it) continue;
    if (it.v > 0) up++;
    if (it.v < 0) down++;
    for (const t of Array.isArray(it.tags) ? it.tags : []) tags[t] = (tags[t] || 0) + 1;
  }
  for (const v of state.votes) if (v.note) notes.push(`${v.from || "Friend"}: ${v.note}`);
  return { up, down, tags, notes };
}

function renderDecide() {
  const ready = readyLooks();
  if (!current || !ready.some((r) => r.key === current)) current = ready[0].key;
  // Size charts arrive with the shop list; draw again once it is here.
  if (!shop) loadShop().then(() => shop && route().path === "/decide" && renderDecide());
  const r = ready.find((x) => x.key === current);
  const l = state.looks[r.key];
  const tally = voteTally(r.key);
  const kept = state.rail.filter((x) => state.decisions[x.key] === "keep");
  const skipped = state.rail.filter((x) => state.decisions[x.key] === "skip");
  const keptTotal = kept.reduce((s, x) => s + (x.price || 0), 0);
  const notes = [...new Set(state.votes.filter((v) => v.note).map((v) => `${v.from || "Friend"}: ${v.note}`))];
  const undecided = ready.filter((x) => !state.decisions[x.key]).length;
  const verdictButtons = (key, title, small) =>
    `<div class="verdict${small ? " small" : ""}" role="group" aria-label="Your decision for ${h(title)}">
      ${["keep", "maybe", "skip"].map((d) => `<button class="btn ${d} ${state.decisions[key] === d ? "on" : ""}" data-decide="${d}" data-for="${key}" aria-pressed="${state.decisions[key] === d}">${{ keep: "Keep", maybe: "Maybe", skip: "Skip" }[d]}</button>`).join("")}
    </div>`;
  const allGrid = `<ul class="all-looks" aria-label="All your looks">${ready.map((x) => {
    const t = voteTally(x.key);
    return `<li class="card">
      <figure class="look"><img src="${h(absoluteUrl(state.looks[x.key].resultUrl))}" alt="${LOOK()} of you wearing the ${h(x.title)}"><figcaption>${lookLabel(state.looks[x.key])}</figcaption></figure>
      <p><strong>${h(x.title)}</strong>${x.price ? ` · ${money(x.price)}` : ""}${t.up + t.down ? ` · 👍${t.up} 👎${t.down}` : ""}${sizeShort(x) ? `<br><span class="size-line">${h(sizeShort(x))}</span>` : ""}</p>
      ${verdictButtons(x.key, x.title, true)}
    </li>`;
  }).join("")}</ul>`;

  view().innerHTML = `
  <section class="step decide">
    <header class="step-head">
      <h1>Compare &amp; decide</h1>
      <p>Drag across the photo to see before and after. Mark each piece, then ask a friend.</p>
      ${ready.length > 1 ? `<div class="seg" role="group" aria-label="How to view your looks">
        <button class="chip" data-mode="one" aria-pressed="${mode === "one"}">One at a time</button>
        <button class="chip" data-mode="all" aria-pressed="${mode === "all"}">All ${ready.length} side by side</button>
      </div>` : ""}
    </header>
    ${demoNote()}
    <div class="decide-grid">
      <div class="viewer">
        ${mode === "all" ? allGrid : `<div class="compare" id="compare" style="--pos:50%">
          <img class="before" src="${state.photo.preview}" alt="Your original photo">
          <img class="after" src="${h(absoluteUrl(l.resultUrl))}" alt="${lookLabel(l)} of you wearing the ${h(r.title)}">
          <div class="handle" aria-hidden="true"></div>
          <span class="tag-l">Before</span><span class="tag-r">After · AI</span>
          <input type="range" min="0" max="100" value="50" id="slider" aria-label="Before and after comparison" aria-valuetext="50% after">
        </div>
        <p class="caption">${lookLabel(l)} of the <strong>${h(r.title)}</strong> · ${madeIn(l)} · real fit, colour and drape may differ. <a href="${h(absoluteUrl(l.resultUrl))}" target="_blank" rel="noopener">Open full size</a></p>
        <p class="check-it"><img src="${h(r.thumb)}" alt="Product photo of the ${h(r.title)}"><span>Check it against the product photo. AI can get small details wrong, such as a collar or a row of buttons.</span></p>
        ${verdictButtons(r.key, r.title)}
        ${tally.up + tally.down ? `<p class="votes"><strong>Friends:</strong> 👍 ${tally.up} · 👎 ${tally.down}${Object.keys(tally.tags).length ? " · " + Object.entries(tally.tags).map(([t, n]) => `${h(t)} ×${n}`).join(", ") : ""}</p>` : ""}`}
      </div>
      <aside class="side">
        <ul class="thumbs" aria-label="Your looks">
          ${ready.map((x) => {
            const d = state.decisions[x.key];
            const t = voteTally(x.key);
            return `<li><button class="thumb ${x.key === current ? "on" : ""}" data-look="${x.key}" ${x.key === current ? 'aria-current="true"' : ""}>
              <img src="${h(absoluteUrl(state.looks[x.key].resultUrl))}" alt="">
              <span><strong>${h(x.title)}</strong><small>${d ? { keep: "✓ Keep", maybe: "? Maybe", skip: "✕ Skip" }[d] : "Undecided"}${t.up + t.down ? ` · 👍${t.up} 👎${t.down}` : ""}${sizeShort(x) ? ` · ${h(sizeShort(x))}` : ""}</small></span>
            </button></li>`;
          }).join("")}
        </ul>
        ${fitPanel(r)}
        <div class="card ask">
          <h2>Ask a friend</h2>
          <p>${undecided ? `Not sure about ${undecided === 1 ? "one of them" : `${undecided} of them`}? ` : ""}Send a private link with these ${ready.length} looks. Your friend votes and sends a link back. Nothing is stored on our server.</p>
          <label>Your first name (optional) <input id="name" maxlength="30" value="${h(state.name)}" placeholder="e.g. Sam"></label>
          ${ready.some((x) => verdictFor(x).size) ? `<label class="check"><input type="checkbox" id="share-sizes" ${state.shareSizes ? "checked" : ""}><span>Show my friend the suggested sizes (never my measurements)</span></label>` : ""}
          <button class="btn primary" id="ask">Share my looks</button>
          <p class="fine">Anyone with the link can see these looks until the images expire (24 hours).</p>
          <div id="ask-out"></div>
          <details class="paste">
            <summary>Got a reply link? Paste it here</summary>
            <form id="paste-form"><label>Their reply link <input name="link" required inputmode="url" autocomplete="off"></label><button class="btn small">Add their votes</button></form>
            <p class="fine" id="paste-out" role="status"></p>
          </details>
        </div>
        ${notes.length ? `<div class="card notes"><h3>Notes from friends</h3>${notes.map((n) => `<p>${h(n)}</p>`).join("")}</div>` : ""}
        <div class="card summary">
          <h2>Your decision</h2>
          <p><strong>Keeping ${kept.length}</strong>${keptTotal ? ` · ${money(keptTotal)}` : ""}${kept.length ? `: ${kept.map((x) => h(x.title) + (verdictFor(x).size ? ` (size ${h(verdictFor(x).size)})` : "")).join(", ")}` : ""}</p>
          <p><strong>${skipped.length} skipped</strong>${skipped.length ? ` before checkout: no money spent, nothing to send back.` : "."}</p>
          ${kept.length ? `<button class="btn primary small" id="list">Copy my shopping list</button><div id="list-out"></div>` : `<p class="fine">Mark a piece Keep to build your shopping list.</p>`}
          <button class="linkish" id="restart">Start over</button>
        </div>
      </aside>
    </div>
  </section>`;

  const cmp = $("#compare");
  $("#slider")?.addEventListener("input", (e) => {
    cmp.style.setProperty("--pos", `${e.target.value}%`);
    e.target.setAttribute("aria-valuetext", `${e.target.value}% after`);
  });
  $$("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      mode = b.dataset.mode;
      renderDecide();
      refocus(`[data-mode="${mode}"]`);
      announce(mode === "all" ? `Showing all ${ready.length} looks side by side.` : `Showing one look at a time.`);
    }),
  );
  $("#list")?.addEventListener("click", async (e) => {
    const lines = kept.map((x) => `- ${x.title}${verdictFor(x).size ? `, size ${verdictFor(x).size}` : ""}${x.price ? ` (${money(x.price)})` : ""}${x.url ? `: ${x.url}` : ""}`);
    const text = `My Second Opinion shopping list\n${lines.join("\n")}${keptTotal ? `\nTotal ${money(keptTotal)}` : ""}`;
    try {
      await navigator.clipboard.writeText(text);
      e.target.textContent = "Copied ✓";
      announce("Shopping list copied.");
    } catch {
      $("#list-out").innerHTML = `<label>Your list <textarea readonly rows="${lines.length + 2}">${h(text)}</textarea></label>`;
    }
  });
  $$("[data-look]").forEach((b) =>
    b.addEventListener("click", () => {
      current = b.dataset.look;
      renderDecide();
      refocus(`[data-look="${current}"]`);
    }),
  );
  $$("[data-decide]").forEach((b) =>
    b.addEventListener("click", () => {
      const it = ready.find((x) => x.key === b.dataset.for);
      state.decisions[it.key] = state.decisions[it.key] === b.dataset.decide ? undefined : b.dataset.decide;
      save();
      const d = state.decisions[it.key];
      const next = ready.find((x) => !state.decisions[x.key]);
      if (mode === "all") {
        renderDecide();
        announce(d ? `${it.title}: ${d}.${next ? "" : " Every look is decided."}` : `${it.title}: undecided.`);
        return refocus(`[data-for="${it.key}"][data-decide="${b.dataset.decide}"]`);
      }
      // Move on to the next undecided look.
      if (d && next) current = next.key;
      renderDecide();
      const nowTitle = ready.find((x) => x.key === current).title;
      announce(d ? `${it.title}: ${d}.${next ? ` Now showing ${nowTitle}.` : " Every look is decided."}` : `${it.title}: undecided.`);
      refocus(current === it.key ? `[data-decide="${b.dataset.decide}"]` : "#slider");
    }),
  );
  wireFitPanel(r);
  $("#share-sizes")?.addEventListener("change", (e) => { state.shareSizes = e.target.checked; save(); });
  $("#name").addEventListener("change", (e) => { state.name = e.target.value.trim(); save(); });
  $("#paste-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const data = String(new FormData(e.target).get("link")).trim().split("#/reply/")[1];
    const reply = data && decode(data);
    if (!reply?.items || !Object.keys(reply.items).some((k) => state.rail.some((x) => x.key === k))) {
      $("#paste-out").textContent = data ? "Those votes are for a different set of looks." : "That isn't a reply link. It has “#/reply/” in it.";
      return;
    }
    go(`/reply/${data}`);
  });
  $("#ask").addEventListener("click", async () => {
    state.name = $("#name").value.trim();
    save();
    const payload = {
      v: 1,
      from: state.name || undefined,
      looks: ready.map((x) => ({ k: x.key, t: x.title, r: absoluteUrl(state.looks[x.key].resultUrl), s: (state.shareSizes && verdictFor(x).size) || undefined })),
    };
    const url = linkTo("friend", payload);
    const how = await shareLink(url, { title: "Second opinion?", text: `${state.name || "I"} need${state.name ? "s" : ""} your second opinion on ${ready.length} looks.` });
    linkBox($("#ask-out"), "Your private link", url, how, {
      copied: "Copied. Paste it into a chat with your friend. When their votes come back as a link, just open it.",
      shared: "Shared. Their votes come back as a link: just open it.",
      cancelled: "Not sent. Copy the link and send it to a friend.",
      manual: "Copy the link and send it to a friend.",
    });
  });
  $("#restart").addEventListener("click", () => {
    if (!confirm("Start over? Your photo, pieces, looks and votes will be cleared from this browser.")) return;
    state = blank();
    forget();
    go("/");
  });
}

// --------------------------------------------------------------- friend ----

function renderFriend(data) {
  const p = decode(data);
  if (!p || !Array.isArray(p.looks) || !p.looks.length) {
    view().innerHTML = `<section class="step"><h1>This link doesn't work</h1><p>It may be incomplete. Ask your friend to send it again.</p></section>`;
    return;
  }
  const looks = p.looks
    .slice(0, MAX_RAIL)
    .map((l) => ({ k: String(l.k || "").slice(0, 20), t: String(l.t || "A look").slice(0, 120), r: safeImg(l.r), s: String(l.s || "").slice(0, 8) }))
    .filter((l) => l.k && l.r);
  if (!looks.length) {
    view().innerHTML = `<section class="step"><h1>This link doesn't work</h1><p>Its looks have expired or can't be shown. Ask your friend to send a new one.</p></section>`;
    return;
  }
  const votes = {};
  const TAGS = ["Colour", "Fit", "Style", "Occasion"];
  view().className = "friend-view";
  view().innerHTML = `
  <section class="step">
    <header class="step-head">
      <p class="eyebrow">Second Opinion</p>
      <h1>${p.from ? `${h(p.from)} wants` : "Someone wants"} your second opinion</h1>
      <p>Which of these should they keep? Vote on each look, then send your votes back.</p>
    </header>
    <div class="friend-grid">
      ${looks.map((l) => `
        <article class="card fvote" data-k="${h(l.k)}">
          <figure class="look"><img src="${h(l.r)}" alt="AI-generated try-on: ${h(l.t)}" loading="lazy" onerror="this.closest('figure').classList.add('gone')"><figcaption>AI-generated try-on · may differ from real fit</figcaption></figure>
          <h3>${h(l.t)}</h3>
          ${l.s ? `<p class="size-line">Suggested size ${h(l.s)} <small>from the size chart, not the picture</small></p>` : ""}
          <div class="yesno" role="group" aria-label="Your vote on ${h(l.t)}">
            <button class="btn" data-v="1" aria-pressed="false">👍 Keep it</button>
            <button class="btn" data-v="-1" aria-pressed="false">👎 Skip it</button>
          </div>
          <div class="chips" role="group" aria-label="Why?">${TAGS.map((t) => `<button class="chip" data-tag="${t}" aria-pressed="false">${t}</button>`).join("")}</div>
        </article>`).join("")}
    </div>
    <div class="card reply">
      <label>Your name <input id="fname" maxlength="30" placeholder="So they know who voted"></label>
      <label>A note (optional) <input id="fnote" maxlength="140" placeholder="e.g. The green one, no question."></label>
      <button class="btn primary" id="send">Send my votes back</button>
      <div id="send-out"></div>
      <p class="fine">Your votes travel inside the link you send. Nothing is stored on our server. These looks expire within 24 hours.</p>
    </div>
  </section>`;

  $$(".fvote").forEach((card) => {
    const k = card.dataset.k;
    votes[k] = { v: 0, tags: [] };
    $$("[data-v]", card).forEach((b) =>
      b.addEventListener("click", () => {
        votes[k].v = Number(b.dataset.v);
        $$("[data-v]", card).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        card.classList.toggle("yes", votes[k].v > 0);
        card.classList.toggle("no", votes[k].v < 0);
      }),
    );
    $$("[data-tag]", card).forEach((b) =>
      b.addEventListener("click", () => {
        const on = b.getAttribute("aria-pressed") !== "true";
        b.setAttribute("aria-pressed", String(on));
        const t = b.dataset.tag;
        votes[k].tags = on ? [...votes[k].tags, t] : votes[k].tags.filter((x) => x !== t);
      }),
    );
  });
  $("#send").addEventListener("click", async () => {
    const items = {};
    for (const [k, v] of Object.entries(votes)) if (v.v || v.tags.length) items[k] = v;
    if (!Object.keys(items).length) return toast("Vote on at least one look first.");
    const voted = looks.filter((l) => items[l.k]);
    const reply = {
      v: 1,
      from: $("#fname").value.trim() || undefined,
      note: $("#fnote").value.trim() || undefined,
      items,
      titles: Object.fromEntries(voted.map((l) => [l.k, l.t])),
      imgs: Object.fromEntries(voted.map((l) => [l.k, l.r])),
    };
    const url = linkTo("reply", reply);
    const how = await shareLink(url, { title: "My votes", text: "Here's my second opinion:" });
    linkBox($("#send-out"), "Your reply link", url, how, {
      copied: "Copied. Paste it back into your chat.",
      shared: "Sent. Thanks for helping!",
      cancelled: "Not sent yet. Copy this link and send it back.",
      manual: "Copy this link and send it back.",
    });
  });
}

function renderReply(data) {
  const p = decode(data);
  if (!p || !p.items) {
    view().innerHTML = `<section class="step"><h1>This reply link doesn't work</h1><p>It may be incomplete.</p></section>`;
    return;
  }
  const known = Object.keys(p.items).filter((k) => state.rail.some((r) => r.key === k));
  if (known.length) {
    const sig = JSON.stringify(p);
    if (!state.votes.some((v) => v.sig === sig)) state.votes.push({ from: p.from, note: p.note, items: p.items, at: Date.now(), sig });
    save();
    toast(`${p.from || "Your friend"}'s votes are in.`);
    history.replaceState(null, "", "#/decide");
    return render();
  }
  // Opened somewhere the looks aren't saved (another device, or after Start
  // over): show the votes with the looks they were about.
  view().innerHTML = `
  <section class="step">
    <header class="step-head"><h1>${h(p.from || "Your friend")}'s votes</h1>
    <p>To see these next to your looks, copy this page's address and paste it under “Got a reply link?” on your Compare page.</p></header>
    <ul class="all-looks" aria-label="Votes">${Object.entries(p.items).filter(([, v]) => v && typeof v === "object").slice(0, MAX_RAIL).map(([k, v]) => {
      const img = safeImg(p.imgs?.[k]);
      return `<li class="card">
        ${img ? `<figure class="look"><img src="${h(img)}" alt="${LOOK()}: ${h(p.titles?.[k] || "a look")}" onerror="this.closest('figure').classList.add('gone')"><figcaption>${LOOK()}</figcaption></figure>` : ""}
        <p>${v.v > 0 ? "👍 Keep it" : v.v < 0 ? "👎 Skip it" : "No vote"} · <strong>${h(p.titles?.[k] || "A look")}</strong>${Array.isArray(v.tags) && v.tags.length ? ` (${v.tags.map(h).join(", ")})` : ""}</p>
      </li>`;
    }).join("")}</ul>
    ${p.note ? `<div class="card"><p>“${h(p.note)}”</p></div>` : ""}
  </section>`;
}

// -------------------------------------------------------------- samples ----

async function renderSamples() {
  const data = { items: await samples() };
  view().innerHTML = `
  <section class="step">
    <header class="step-head">
      <h1>Sample looks</h1>
      <p>Real results from the Clothsy AI try-on API on the two synthetic models (AI-generated people, not real ones). Always open, even when live try-ons are paused.</p>
    </header>
    <div class="samples">
      ${data.items.length ? data.items.map((s) => `
        <figure class="card sample">
          <div class="pair"><img src="${h(s.garment)}" alt="Product: ${h(s.title)}" class="g"><img src="${h(s.result)}" alt="AI-generated try-on: ${h(s.title)}"></div>
          <figcaption><strong>${h(s.title)}</strong><small>AI-generated · made in ${h(s.seconds)} s${s.note ? ` · ${h(s.note)}` : ""}</small></figcaption>
        </figure>`).join("") : `<p class="fine">Sample looks are being prepared.</p>`}
    </div>
    <div class="step-foot"><a class="btn primary" href="#/photo">Try your own →</a></div>
  </section>`;
}

// ----------------------------------------------------------------- boot ----

// Product images from other stores can fail to load (hotlink protection,
// typos): show a neutral garment instead of a broken image.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (img?.tagName === "IMG" && !img.dataset.fallback && !img.closest(".look")) {
      img.dataset.fallback = "1";
      img.src = "assets/garment-placeholder.svg";
    }
  },
  true,
);

// Links styled as disabled must not navigate by keyboard either.
document.addEventListener(
  "click",
  (e) => {
    const a = e.target.closest?.('a[aria-disabled="true"], a.disabled');
    if (a) e.preventDefault();
  },
  true,
);
window.addEventListener("offline", () => toast("You're offline. Looks in progress will continue when you reconnect.", 5000));
window.addEventListener("online", () => {
  toast("Back online.");
  refreshHealth();
});

refreshHealth();
render();
// No sample looks yet: don't link to an empty page from the footer.
samples().then((items) => {
  if (!items.length) $$('[data-samples-link]').forEach((el) => (el.hidden = true));
});
// Expose a small hook for the automated QA script.
window.__so = { state: () => state, health: () => health };

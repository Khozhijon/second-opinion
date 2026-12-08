/*
 * Second Opinion store button. Add one script tag to a product page:
 *
 *   <script src="https://khozhijon.github.io/second-opinion/embed.js" defer></script>
 *   <div data-second-opinion data-image="https://cdn.store.com/dress.jpg"
 *        data-title="Linen midi dress" data-price="89"
 *        data-sizes="S:96;M:104;L:112" data-cut="regular"></div>
 *
 * data-sizes is optional: the garment's chest per size ("S:96;M:104"), or
 * chest/waist/hips ("S:96/80/100"), in cm (data-unit="in" for inches).
 * data-cut is close, regular, outer or loose. With it, shoppers get size
 * advice; without it, none is made up.
 *
 * Each [data-second-opinion] element becomes a "Try it on + ask a friend"
 * button that opens Second Opinion in a side panel over the product page, with
 * that product already on the rail, so the shopper never leaves the store.
 * data-open="page" makes it a plain link instead.
 * No API key, no tracking: the store page never talks to Clothsy itself.
 */
(function () {
  var script = document.currentScript;
  var app = (script && script.getAttribute("data-app")) || new URL(".", script ? script.src : location.href).href;

  var css =
    ".so-btn{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 18px;border-radius:999px;" +
    "border:1px solid currentColor;background:transparent;font:600 15px/1 system-ui,sans-serif;cursor:pointer;text-decoration:none;color:inherit}" +
    ".so-btn:hover{background:rgba(0,0,0,.05)}.so-btn svg{width:18px;height:18px}" +
    ".so-panel{position:fixed;inset:0 0 0 auto;margin:0 0 0 auto;width:min(480px,100vw);height:100%;max-width:100vw;max-height:100%;padding:0;border:0;box-shadow:-12px 0 40px rgba(0,0,0,.25);background:#f6f1ea;color:#1d1a17}" +
    ".so-panel[open]{display:flex;flex-direction:column}.so-panel::backdrop{background:rgba(0,0,0,.45)}" +
    ".so-bar{display:flex;align-items:center;gap:12px;padding:8px 12px;font:600 14px/1.2 system-ui,sans-serif;border-bottom:1px solid #e3d9cb}" +
    ".so-bar span{flex:1}.so-bar a{color:inherit;font-weight:400}.so-bar button{min-width:44px;min-height:44px;border:0;background:none;font-size:24px;cursor:pointer;color:inherit}" +
    ".so-panel iframe{flex:1;width:100%;border:0}";
  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  function openPanel(url, from) {
    var d = document.createElement("dialog");
    d.className = "so-panel";
    d.setAttribute("aria-label", "Second Opinion fitting room");
    d.innerHTML = '<div class="so-bar"><span>Second Opinion</span><a target="_blank" rel="noopener">Open full page</a><button type="button" aria-label="Close the fitting room">\u00d7</button></div>' +
      '<iframe title="Second Opinion fitting room" allow="clipboard-write; web-share; camera"></iframe>';
    d.querySelector("a").href = url;
    d.querySelector("iframe").src = url;
    d.querySelector("button").addEventListener("click", function () { d.close(); });
    d.addEventListener("close", function () { d.remove(); from.focus(); });
    document.body.appendChild(d);
    d.showModal();
  }

  function mount(el) {
    if (el.__so) return;
    el.__so = true;
    var image = el.getAttribute("data-image");
    if (!image || !/^https:\/\//.test(image)) return;
    var q = new URLSearchParams({ g: image, t: el.getAttribute("data-title") || document.title });
    if (el.getAttribute("data-price")) q.set("p", el.getAttribute("data-price"));
    [["data-sizes", "s"], ["data-cut", "c"], ["data-unit", "u"]].forEach(function (a) {
      if (el.getAttribute(a[0])) q.set(a[1], el.getAttribute(a[0]));
    });
    var a = document.createElement("a");
    a.className = "so-btn";
    a.href = app + "#/start?" + q.toString();
    a.target = el.getAttribute("data-target") || "_blank";
    a.rel = "noopener";
    a.innerHTML =
      '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 6h14l-2 4h-10z" fill="currentColor"/><path d="M16 10v3m0 0c-5 0-9 3-11 7l2 2 4-2v10h10V20l4 2 2-2c-2-4-6-7-11-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>' +
      (el.getAttribute("data-label") || "Try it on + ask a friend");
    if (el.getAttribute("data-open") !== "page" && window.HTMLDialogElement) {
      a.addEventListener("click", function (ev) {
        if (ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
        ev.preventDefault();
        openPanel(a.href, a);
      });
    }
    el.appendChild(a);
  }

  function scan() {
    var els = document.querySelectorAll("[data-second-opinion]");
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
})();

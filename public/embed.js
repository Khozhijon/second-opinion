/*
 * Second Opinion store button. Add one script tag to a product page:
 *
 *   <script src="https://khozhijon.github.io/second-opinion/embed.js" defer></script>
 *   <div data-second-opinion data-image="https://cdn.store.com/dress.jpg"
 *        data-title="Linen midi dress" data-price="89"></div>
 *
 * Each [data-second-opinion] element becomes a "Try it on + ask a friend"
 * button that opens Second Opinion with that product already on the rail.
 * No API key, no tracking: the store page never talks to Clothsy itself.
 */
(function () {
  var script = document.currentScript;
  var app = (script && script.getAttribute("data-app")) || new URL(".", script ? script.src : location.href).href;

  var css =
    ".so-btn{display:inline-flex;align-items:center;gap:8px;min-height:44px;padding:0 18px;border-radius:999px;" +
    "border:1px solid currentColor;background:transparent;font:600 15px/1 system-ui,sans-serif;cursor:pointer;text-decoration:none;color:inherit}" +
    ".so-btn:hover{background:rgba(0,0,0,.05)}.so-btn svg{width:18px;height:18px}";
  var style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  function mount(el) {
    if (el.__so) return;
    el.__so = true;
    var image = el.getAttribute("data-image");
    if (!image || !/^https:\/\//.test(image)) return;
    var q = new URLSearchParams({ g: image, t: el.getAttribute("data-title") || document.title });
    if (el.getAttribute("data-price")) q.set("p", el.getAttribute("data-price"));
    var a = document.createElement("a");
    a.className = "so-btn";
    a.href = app + "#/start?" + q.toString();
    a.target = el.getAttribute("data-target") || "_blank";
    a.rel = "noopener";
    a.innerHTML =
      '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 6h14l-2 4h-10z" fill="currentColor"/><path d="M16 10v3m0 0c-5 0-9 3-11 7l2 2 4-2v10h10V20l4 2 2-2c-2-4-6-7-11-7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>' +
      (el.getAttribute("data-label") || "Try it on + ask a friend");
    el.appendChild(a);
  }

  function scan() {
    var els = document.querySelectorAll("[data-second-opinion]");
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
})();

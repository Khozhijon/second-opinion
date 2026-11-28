// Where the Second Opinion API lives. On GitHub Pages the page is static, so it
// calls the API on Render; anywhere else (local dev, or the server hosting the
// page itself) it uses the same origin.
window.SO_CONFIG = {
  api: location.hostname.endsWith("github.io") ? "https://second-opinion-api-77ww.onrender.com" : "",
};

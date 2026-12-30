// Drop-in for the roofer's existing site:
//   <script src="https://quote.example.com/launcher.js" data-label="Price my roof" defer></script>
// Adds a button that opens the configurator, carrying the page's utm_* tags into the lead.
(function () {
  var s = document.currentScript;
  var base = s.src.replace(/\/launcher\.js.*$/, "/");
  var params = new URLSearchParams(location.search);
  var utm = [];
  params.forEach(function (v, k) {
    if (k.indexOf("utm_") === 0) utm.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
  });
  var b = document.createElement("a");
  b.textContent = s.getAttribute("data-label") || "Price my roof";
  b.href = base + (utm.length ? "?" + utm.join("&") : "");
  b.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:9999;background:#1f6feb;color:#fff;padding:12px 18px;border-radius:999px;font:600 15px system-ui,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.2)";
  document.body.appendChild(b);
})();

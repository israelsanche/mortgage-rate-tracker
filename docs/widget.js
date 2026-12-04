/*!
 * Mortgage rate widget. Drop-in, no dependencies, styles are isolated in a shadow root so your site's CSS can't break it.
 *
 *   <div data-mortgage-widget data-product="fixed30" data-count="8" data-theme="light"></div>
 *   <script async src="https://YOUR-NAME.github.io/YOUR-REPO/widget.js"></script>
 *
 * Options (all optional):
 *   data-purpose   purchase (default) | refinance   (visitors can switch with the toggle)
 *   data-product   fixed30 (default) | fixed15 | fixed20 | fha30 | va30
 *   data-count     number of lenders to show (default 8)
 *   data-rank      apr (default) | rate
 *   data-theme     light (default) | dark | auto
 *   data-title     heading text
 *   data-link      "false" to hide the "full comparison" link
 */
(function () {
  var script = document.currentScript || document.querySelector('script[src*="widget.js"]');
  var base = script && script.src ? script.src.replace(/widget\.js(\?.*)?$/, "") : "";
  var STALE_H = 36;
  var LABELS = { fixed30: "30-year fixed", fixed15: "15-year fixed", fixed20: "20-year fixed", fha30: "FHA 30-year", va30: "VA 30-year" };

  var CSS =
    ":host{display:block;font:14px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
    ".w{--bg:#fffdf9;--ink:#17201f;--mut:#5f6b69;--line:#e2dccf;--acc:#0f5c4d;--soft:#dff0ea;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:14px;padding:14px 16px;max-width:520px}" +
    ".w.dark{--bg:#18211f;--ink:#ecf1ef;--mut:#9db0ac;--line:#2a3836;--acc:#5ed1ae;--soft:#16352d}" +
    "@media(prefers-color-scheme:dark){.w.auto{--bg:#18211f;--ink:#ecf1ef;--mut:#9db0ac;--line:#2a3836;--acc:#5ed1ae;--soft:#16352d}}" +
    "h3{margin:0 0 2px;font:700 17px Georgia,serif}.sub{color:var(--mut);font-size:12.5px;margin-bottom:10px}" +
    ".tabs{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}.seg button{font-weight:600;padding:4px 14px}" +
    "button{font:inherit;font-size:13px;border:1px solid var(--line);background:transparent;color:var(--ink);padding:4px 11px;border-radius:999px;cursor:pointer}" +
    "button[aria-pressed=true]{background:var(--acc);border-color:var(--acc);color:#fff}" +
    "table{width:100%;border-collapse:collapse}th,td{padding:7px 4px;text-align:right;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums}" +
    "th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--mut);font-weight:600}" +
    "th:first-child,td:first-child{text-align:left}tr:last-child td{border-bottom:0}tr.b td{background:var(--soft)}" +
    "td.n{font:700 15px Georgia,serif}a{color:var(--acc)}.f{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;color:var(--mut);font-size:11.5px;margin-top:10px}" +
    ".e{padding:14px;color:var(--mut);text-align:center}";

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function p3(v) { return v == null ? "–" : v.toFixed(3) + "%"; }
  function ageH(iso) { return iso ? (Date.now() - new Date(iso).getTime()) / 36e5 : Infinity; }
  function ago(iso) { var h = ageH(iso); if (!isFinite(h)) return "unknown"; if (h < 1) return Math.max(1, Math.round(h * 60)) + " min ago"; if (h < 48) return Math.round(h) + " h ago"; return Math.round(h / 24) + " days ago"; }

  function mount(el, data) {
    var state = { product: el.dataset.product || "fixed30", purpose: el.dataset.purpose === "refinance" ? "refinance" : "purchase" };
    if (!LABELS[state.product]) state.product = "fixed30";
    var count = Math.max(1, parseInt(el.dataset.count || "8", 10) || 8);
    var rank = el.dataset.rank === "rate" ? "rate" : "apr";
    var theme = el.dataset.theme || "light";
    var title = el.dataset.title || "Lender mortgage rates";
    var showLink = el.dataset.link !== "false";
    var root = el.shadowRoot || el.attachShadow({ mode: "open" });

    function draw() {
      var rows = [];
      data.lenders.forEach(function (l) {
        if (l.status === "no_public_rate") return;
        var v = (l.views && l.views[state.purpose]) || (state.purpose === "purchase" ? l : null);
        if (!v || ageH(v.last_success_at) > STALE_H) return;
        var p = (l.products || []).filter(function (x) { return x.key === state.product && (x.purpose || "purchase") === state.purpose; })[0];
        if (p) rows.push({ l: l, p: p });
      });
      rows.sort(function (a, b) { return (a.p[rank] == null ? 99 : a.p[rank]) - (b.p[rank] == null ? 99 : b.p[rank]) || a.p.rate - b.p.rate; });
      rows = rows.slice(0, count);
      var bm = state.purpose === "purchase" && data.benchmark && (state.product === "fixed30" ? data.benchmark.fixed30 : state.product === "fixed15" ? data.benchmark.fixed15 : null);
      var tabs = Object.keys(LABELS).filter(function (k) { return data.lenders.some(function (l) { return (l.products || []).some(function (p) { return p.key === k && (p.purpose || "purchase") === state.purpose; }); }); })
        .map(function (k) { return '<button data-p="' + k + '" aria-pressed="' + (k === state.product) + '">' + LABELS[k] + "</button>"; }).join("");
      var body = rows.length ? "<table><thead><tr><th>Lender</th><th>Rate</th><th>APR</th></tr></thead><tbody>" +
        rows.map(function (r, i) { return '<tr class="' + (i === 0 ? "b" : "") + '"><td>' + esc(r.l.name) + '</td><td class="n">' + p3(r.p.rate) + "</td><td>" + p3(r.p.apr) + "</td></tr>"; }).join("") + "</tbody></table>"
        : '<div class="e">No current rates for this loan type.</div>';
      root.innerHTML = "<style>" + CSS + '</style><div class="w ' + esc(theme) + '"><h3>' + esc(title) + '</h3><div class="sub">' + (state.purpose === "refinance" ? "Refinance" : "Purchase") + " · " + LABELS[state.product] + " · updated " + ago(data.generated_at) +
        (typeof bm === "number" ? " · Freddie Mac avg " + bm.toFixed(2) + "%" : "") + '</div><div class="tabs seg">' + ["purchase", "refinance"].map(function (p) { return '<button data-u="' + p + '" aria-pressed="' + (p === state.purpose) + '">' + (p === "purchase" ? "Purchase" : "Refinance") + "</button>"; }).join("") + '</div><div class="tabs">' + tabs + "</div>" + body +
        '<div class="f"><span>Advertised rates, not quotes. Compare APR &amp; points.</span>' + (showLink && base ? '<a href="' + esc(base) + '" target="_blank" rel="noopener">Full comparison →</a>' : "") + "</div></div>";
      root.querySelectorAll("button[data-p]").forEach(function (b) { b.onclick = function () { state.product = b.dataset.p; draw(); }; });
      root.querySelectorAll("button[data-u]").forEach(function (b) { b.onclick = function () { state.purpose = b.dataset.u; draw(); }; });
    }
    draw();
  }

  function fail(el) { (el.shadowRoot || el.attachShadow({ mode: "open" })).innerHTML = "<style>" + CSS + '</style><div class="w"><div class="e">Mortgage rates are temporarily unavailable.</div></div>'; }

  function run() {
    var els = Array.prototype.slice.call(document.querySelectorAll("[data-mortgage-widget]"));
    if (!els.length) return;
    fetch(base + "data/rates.json?t=" + Math.floor(Date.now() / 600000))
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (d) { els.forEach(function (el) { mount(el, d); }); })
      .catch(function (e) { if (window.console) console.error("mortgage widget:", e); els.forEach(fail); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run); else run();
})();

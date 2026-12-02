// rate-chart.js - Google Finance-style INR/gram chart. Reads history saved by scripts/record-rate.mjs.
// Uses the Chart.js already loaded by the page. Does not touch the rate/calculator code:
// it only reads the page's own 24K hero rate text to draw a live point at the right edge.
(function () {
  "use strict";
  var DB = "https://indian-gold-rate-default-rtdb.asia-southeast1.firebasedatabase.app";
  var card = document.getElementById("rateChartCard");
  var canvas = document.getElementById("rateChartCanvas");
  if (!card || !canvas || !window.Chart) return;

  var $ = function (id) { return document.getElementById(id); };
  var elPrice = $("rcPrice"), elChange = $("rcChange"), elNote = $("rcNote");
  var RANGES = { "1D": { n: 96 }, "5D": { n: 480 }, "1M": { n: 2880 }, "6M": { days: 183 }, "1Y": { days: 366 }, "MAX": { days: 4000 } };
  var state = { range: "1D", karat: "24K", pts: [], chart: null, live: null, hovering: false };

  // ---- styles (neutral, work on both themes) ----
  var st = document.createElement("style");
  st.textContent =
    ".rc-tab{min-height:32px;padding:0 .7rem;border-radius:.6rem;font-size:.75rem;font-weight:700;color:#94a3b8;background:transparent;border:0;cursor:pointer;transition:background .15s,color .15s}" +
    ".rc-tab:hover{color:#e2e8f0}.rc-tab[aria-selected=true]{background:rgba(255,255,255,.12);color:#fff}" +
    ".rc-up{color:#34d399}.rc-down{color:#f87171}.rc-flat{color:#94a3b8}";
  document.head.appendChild(st);

  // ---- helpers ----
  var inr = function (n, d) { return "\u20B9" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); };
  var fmt = function (ms, opt) { return new Intl.DateTimeFormat("en-IN", Object.assign({ timeZone: "Asia/Kolkata" }, opt)).format(new Date(ms)); };
  var val = function (p) { return state.karat === "24K" ? p.a : p.a * 22 / 24; };
  var q = function (s) { return encodeURIComponent("\"" + s + "\""); };
  var keyOf = function (k) { return Number(k.slice(1)) * 1000; };

  async function fetchRange(r) {
    var cfg = RANGES[r], out = [];
    if (cfg.n) {
      var res = await fetch(DB + "/rateHistory.json?orderBy=" + q("$key") + "&limitToLast=" + cfg.n);
      if (!res.ok) throw new Error("HTTP " + res.status);
      var d = (await res.json()) || {};
      Object.keys(d).sort().forEach(function (k) { out.push({ t: keyOf(k), a: Number(d[k].a) }); });
    } else {
      var res2 = await fetch(DB + "/rateDaily.json?orderBy=" + q("$key") + "&limitToLast=" + cfg.days);
      if (!res2.ok) throw new Error("HTTP " + res2.status);
      var d2 = (await res2.json()) || {};
      Object.keys(d2).sort().forEach(function (k) { out.push({ t: new Date(k + "T12:00:00+05:30").getTime(), a: Number(d2[k].c) }); });
    }
    return out.filter(function (p) { return isFinite(p.a) && p.a > 0; });
  }

  function liveFromPage() {
    var el = $("hero24kPerGram"); if (!el) return null;
    var v = parseFloat((el.textContent || "").replace(/[^0-9.]/g, ""));
    return isFinite(v) && v > 1000 ? { t: Date.now(), a: v } : null;
  }

  function series() {
    var p = state.pts.slice();
    var lv = state.live;
    if (lv && p.length && lv.t > p[p.length - 1].t && Math.abs(lv.a / p[p.length - 1].a - 1) < 0.2) p.push(lv);
    if (p.length > 400) {
      var step = Math.ceil(p.length / 400), s = [];
      for (var i = 0; i < p.length; i += step) s.push(p[i]);
      if (s[s.length - 1] !== p[p.length - 1]) s.push(p[p.length - 1]);
      p = s;
    }
    return p;
  }

  function header(p, idx) {
    var first = val(p[0]), cur = val(p[idx]), diff = cur - first, pct = first ? (diff / first) * 100 : 0;
    var cls = Math.abs(diff) < 0.005 ? "rc-flat" : diff > 0 ? "rc-up" : "rc-down";
    var arrow = cls === "rc-flat" ? "\u2022" : diff > 0 ? "\u25B2" : "\u25BC";
    elPrice.textContent = inr(cur, 2);
    elChange.className = "font-mono text-sm font-bold tabular-nums " + cls;
    elChange.textContent = arrow + " " + inr(Math.abs(diff), 2) + " (" + Math.abs(pct).toFixed(2) + "%) \u00B7 " +
      (state.hovering ? fmt(p[idx].t, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }) : state.range);
    return cls;
  }

  function tickLabel(ms) {
    if (state.range === "1D") return fmt(ms, { hour: "numeric", minute: "2-digit", hour12: true });
    if (state.range === "5D" || state.range === "1M") return fmt(ms, { day: "numeric", month: "short" });
    return fmt(ms, { month: "short", year: "2-digit" });
  }

  function destroy() { if (state.chart) { state.chart.destroy(); state.chart = null; } }

  function draw() {
    var p = series();
    if (p.length < 2) {
      destroy();
      elPrice.textContent = p.length ? inr(val(p[0]), 2) : "\u20B9--";
      elChange.textContent = "";
      elNote.textContent = RANGES[state.range].days
        ? "Daily history is still building \u2014 this range fills in as days are recorded."
        : "Not enough history yet \u2014 points are recorded every 15 minutes. Check back soon.";
      return;
    }
    elNote.textContent = "Saved every 15 min \u2022 live point from this page \u2022 IST";
    var cls = header(p, p.length - 1);
    var color = cls === "rc-down" ? "#f87171" : cls === "rc-flat" ? "#94a3b8" : "#34d399";
    var data = p.map(function (x) { return { x: x.t, y: val(x) }; });
    var ds = {
      data: data, borderColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHoverBackgroundColor: color, tension: 0.15, fill: true,
      backgroundColor: function (c) {
        var a = c.chart.chartArea; if (!a) return color + "22";
        var g = c.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, color + "55"); g.addColorStop(1, color + "00"); return g;
      },
    };
    if (state.chart) { state.chart.data.datasets[0] = ds; state.chart.update("none"); return; }
    var cross = {
      id: "rcCross",
      afterDatasetsDraw: function (c) {
        var t = c.tooltip;
        if (t && t.getActiveElements().length) {
          var x = t.getActiveElements()[0].element.x, a = c.chartArea, g = c.ctx;
          g.save(); g.strokeStyle = "rgba(148,163,184,.55)"; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(x, a.top); g.lineTo(x, a.bottom); g.stroke(); g.restore();
        }
      },
    };
    state.chart = new Chart(canvas, {
      type: "line", data: { datasets: [ds] }, plugins: [cross],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        scales: {
          x: { type: "linear", grid: { display: false }, border: { display: false }, ticks: { color: "#94a3b8", maxTicksLimit: 5, maxRotation: 0, callback: function (v) { return tickLabel(v); } } },
          y: { position: "right", grace: "6%", grid: { color: "rgba(148,163,184,.12)" }, border: { display: false }, ticks: { color: "#94a3b8", maxTicksLimit: 5, callback: function (v) { return inr(v); } } },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            displayColors: false,
            callbacks: {
              title: function (i) { return fmt(i[0].parsed.x, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }); },
              label: function (i) { return state.karat + "  " + inr(i.parsed.y, 2) + " / g"; },
            },
          },
        },
        onHover: function (e, els) {
          var pp = series();
          if (els.length) { state.hovering = true; header(pp, Math.min(els[0].index, pp.length - 1)); }
        },
      },
    });
  }

  function leave() { state.hovering = false; var pp = series(); if (pp.length > 1) header(pp, pp.length - 1); }
  canvas.addEventListener("mouseleave", leave);
  canvas.addEventListener("touchend", function () { setTimeout(leave, 1200); }, { passive: true });

  async function load() {
    elNote.textContent = "Loading chart\u2026";
    try { state.pts = await fetchRange(state.range); }
    catch (e) {
      console.warn("Rate chart load failed:", e);
      state.pts = []; destroy(); elNote.textContent = "Chart is unavailable right now."; return;
    }
    state.live = liveFromPage(); draw();
  }

  function mark(attr, value) {
    Array.prototype.forEach.call(card.querySelectorAll("[" + attr + "]"), function (b) { b.setAttribute("aria-selected", String(b.getAttribute(attr) === value)); });
  }
  Array.prototype.forEach.call(card.querySelectorAll("[data-range]"), function (b) {
    b.addEventListener("click", function () { state.range = b.getAttribute("data-range"); mark("data-range", state.range); destroy(); load(); });
  });
  Array.prototype.forEach.call(card.querySelectorAll("[data-karat]"), function (b) {
    b.addEventListener("click", function () { state.karat = b.getAttribute("data-karat"); mark("data-karat", state.karat); draw(); });
  });

  // Live tail: follow the page's own 24K hero rate (it updates about once a minute).
  var hero = $("hero24kPerGram");
  if (hero) {
    new MutationObserver(function () {
      var l = liveFromPage();
      if (l) { state.live = l; if (!state.hovering) draw(); }
    }).observe(hero, { childList: true, characterData: true, subtree: true });
  }

  mark("data-range", state.range); mark("data-karat", state.karat);
  load();
  setInterval(load, 5 * 60 * 1000);
})();

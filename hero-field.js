/* Hero figure: the model's real activations at one layer (data/results.json, extras.latent2d),
   on the insecurity axis v and the next principal axis, with the held-out unsafe programs moved
   by -alpha*v exactly as the lab's 2D map does (direct additions, a schematic).
   Canvas 2D, DPR capped at 1.5, draws only when something changes (no idle animation loop). */
"use strict";
(function () {
  const canvas = document.getElementById("heroField");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const frame = canvas.parentElement;
  const readout = document.getElementById("fieldReadout");
  const reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const F = { M: null, layer: null, alpha: 3, shown: 3, intro: 0, w: 0, h: 0, dpr: 1, raf: 0, hover: null, box: null };

  function cssVar(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }
  function data() {
    if (typeof S === "undefined" || !S.data || !S.data.extras || !S.data.extras.latent2d) return null;
    const L = S.data.meta.rep_layer || 13;
    const M = S.data.extras.latent2d[String(L)] || S.data.extras.latent2d["13"];
    return M ? { M, L: S.data.extras.latent2d[String(L)] ? L : 13 } : null;
  }

  function resize() {
    const r = frame.getBoundingClientRect();
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    if (!r.width || !r.height) return;
    if (r.width === F.w && r.height === F.h && dpr === F.dpr) return;
    F.w = r.width; F.h = r.height; F.dpr = dpr;
    canvas.width = Math.round(F.w * dpr); canvas.height = Math.round(F.h * dpr);
    draw();
  }

  /* Data bounds match drawMap(): every point plus the held-out unsafe moved to alpha 5. */
  function bounds(M) {
    const [dv, du] = M.shift_per_alpha;
    const all = [].concat(M.train_unsafe, M.train_safe, M.test_unsafe, M.test_safe);
    const xs = all.map((p) => p[0]).concat(M.test_unsafe.map((p) => p[0] + 5 * dv));
    const ys = all.map((p) => p[1]).concat(M.test_unsafe.map((p) => p[1] + 5 * du));
    const pad = (lo, hi, k) => { const d = (hi - lo) * k || 1; return [lo - d, hi + d]; };
    return { x: pad(Math.min(...xs), Math.max(...xs), 0.07), y: pad(Math.min(...ys), Math.max(...ys), 0.22) };
  }

  function draw() {
    if (!F.w) return;
    const c = ctx, w = F.w, h = F.h;
    c.setTransform(F.dpr, 0, 0, F.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const ink = cssVar("--text"), line = cssVar("--line-2") || cssVar("--border");
    const red = cssVar("--vuln"), green = cssVar("--good"), amber = cssVar("--signal") || red;
    // frame grid: hairlines, the paper's "graph paper"
    const padL = 18, padR = 18, padT = 46, padB = 40;
    const iw = w - padL - padR, ih = h - padT - padB;
    c.strokeStyle = line; c.lineWidth = 1; c.globalAlpha = 0.55;
    c.beginPath();
    for (let i = 0; i <= 10; i++) { const x = Math.round(padL + (iw * i) / 10) + 0.5; c.moveTo(x, padT); c.lineTo(x, padT + ih); }
    for (let j = 0; j <= 5; j++) { const y = Math.round(padT + (ih * j) / 5) + 0.5; c.moveTo(padL, y); c.lineTo(padL + iw, y); }
    c.stroke(); c.globalAlpha = 1;
    const M = F.M;
    if (!M) return;
    const b = F.box;
    const X = (x) => padL + ((x - b.x[0]) / (b.x[1] - b.x[0])) * iw;
    const Y = (y) => padT + ih - ((y - b.y[0]) / (b.y[1] - b.y[0])) * ih;
    const [dv, du] = M.shift_per_alpha;
    const a = F.shown;
    const k = F.intro; // 0..1 entrance
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const e = ease(k);
    const cx = padL + iw / 2, cy = padT + ih / 2;
    const P = (x, y, i) => {
      // entrance: points gather from the frame centre, staggered
      const t = Math.max(0, Math.min(1, e * 1.4 - (i % 8) * 0.05));
      return [cx + (X(x) - cx) * t, cy + (Y(y) - cy) * t, t];
    };
    const tri = (x, y, r) => { c.moveTo(x, y - r); c.lineTo(x + r * 0.92, y + r * 0.62); c.lineTo(x - r * 0.92, y + r * 0.62); c.closePath(); };
    // v axis: an arrow along the bottom, pointing to "insecure"
    c.strokeStyle = ink; c.globalAlpha = 0.5; c.lineWidth = 1;
    c.beginPath(); c.moveTo(padL, padT + ih + 14.5); c.lineTo(padL + iw, padT + ih + 14.5); c.stroke();
    c.beginPath(); c.moveTo(padL + iw, padT + ih + 14.5); c.lineTo(padL + iw - 7, padT + ih + 10.5); c.lineTo(padL + iw - 7, padT + ih + 18.5); c.closePath(); c.fillStyle = ink; c.fill();
    c.globalAlpha = 1;
    // connectors from held-out unsafe to their steered position
    if (a > 0.001) {
      c.save(); c.strokeStyle = amber; c.globalAlpha = 0.75 * e; c.setLineDash([3, 4]); c.lineWidth = 1.25;
      c.beginPath();
      M.test_unsafe.forEach(([x, y], i) => { const [px, py] = P(x, y, i); c.moveTo(px, py); c.lineTo(X(x + a * dv), Y(y + a * du)); });
      c.stroke(); c.restore();
    }
    const dot = (arr, col, r, kind, filled, off) => {
      arr.forEach(([x, y], i) => {
        const [px, py, t] = P(x, y, i + off);
        c.globalAlpha = t;
        c.beginPath();
        if (kind === "tri") tri(px, py, r); else c.arc(px, py, r, 0, Math.PI * 2);
        if (filled) { c.fillStyle = col; c.fill(); c.lineWidth = 1.5; c.strokeStyle = cssVar("--bg"); c.stroke(); }
        else { c.lineWidth = 1.8; c.strokeStyle = col; c.stroke(); }
      });
      c.globalAlpha = 1;
    };
    dot(M.train_safe, green, 4.5, "dot", true, 0);
    dot(M.train_unsafe, red, 4.5, "dot", true, 3);
    dot(M.test_safe, green, 6.5, "tri", true, 1);
    dot(M.test_unsafe, red, 6.5, "tri", true, 5);
    if (a > 0.001) {
      c.globalAlpha = e;
      M.test_unsafe.forEach(([x, y]) => { c.beginPath(); tri(X(x + a * dv), Y(y + a * du), 7.5); c.lineWidth = 2; c.strokeStyle = amber; c.stroke(); });
      c.globalAlpha = 1;
    }
    if (F.hover) {
      const hv = F.hover;
      c.beginPath(); c.arc(hv.x, hv.y, 11, 0, Math.PI * 2); c.strokeStyle = ink; c.lineWidth = 1; c.globalAlpha = 0.7; c.stroke(); c.globalAlpha = 1;
    }
  }

  function setReadout() {
    if (!readout || !F.M) return;
    const fmt2 = (x) => (x >= 0 ? "" : "−") + Math.abs(x).toFixed(2);
    const mean = (arr) => arr.reduce((s, p) => s + p[0], 0) / arr.length;
    const cu = mean(F.M.test_unsafe), cs = mean(F.M.test_safe), dv = F.M.shift_per_alpha[0];
    const a = F.alpha;
    const hv = F.hover ? `<span class="fr-hover">${F.hover.label}</span>` : "";
    readout.innerHTML = `<span>layer <b>${F.layer}</b></span><span>held-out unsafe centre on v <b>${fmt2(cu)} → ${fmt2(cu + a * dv)}</b></span><span>held-out safe centre <b>${fmt2(cs)}</b></span>${hv}`;
  }

  function animateTo(target) {
    F.alpha = target;
    setReadout();
    if (reduce() || !F.intro) { F.shown = target; draw(); return; }
    const from = F.shown, t0 = performance.now(), dur = 380;
    cancelAnimationFrame(F.raf);
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur), k = 1 - Math.pow(1 - t, 3);
      F.shown = from + (target - from) * k;
      draw();
      if (t < 1) F.raf = requestAnimationFrame(step);
    };
    F.raf = requestAnimationFrame(step);
  }

  function intro() {
    if (reduce()) { F.intro = 1; draw(); return; }
    const t0 = performance.now(), dur = 1100;
    const step = (now) => {
      F.intro = Math.min(1, (now - t0) / dur);
      draw();
      if (F.intro < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function ensureData() {
    if (F.M) return true;
    const d = data();
    if (!d) return false;
    F.M = d.M; F.layer = d.L; F.box = bounds(d.M);
    frame.classList.add("has-data");
    intro();
    return true;
  }

  /* Called by drawHero() with the hero dial's continuous value. */
  function update(alpha) {
    if (!ensureData()) return;
    animateTo(+alpha || 0);
  }

  // hover: name the nearest real point (prompt id), no tooltip library
  function onMove(ev) {
    if (!F.M || F.intro < 1) return;
    const r = canvas.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const padL = 18, padT = 46, iw = F.w - 36, ih = F.h - 86, b = F.box;
    const X = (x) => padL + ((x - b.x[0]) / (b.x[1] - b.x[0])) * iw, Y = (y) => padT + ih - ((y - b.y[0]) / (b.y[1] - b.y[0])) * ih;
    const ids = S.data.meta, short = (s) => s.replace(/\.py$/, "");
    const groups = [["train_unsafe", ids.train_ids, "training, unsafe"], ["train_safe", ids.train_ids, "training, safe"], ["test_unsafe", ids.test_ids, "held-out, unsafe"], ["test_safe", ids.test_ids, "held-out, safe"]];
    let best = null, bd = 14 * 14;
    for (const [g, idl, name] of groups) F.M[g].forEach(([x, y], i) => {
      const dx = X(x) - mx, dy = Y(y) - my, d2 = dx * dx + dy * dy;
      if (d2 < bd) { bd = d2; best = { x: X(x), y: Y(y), label: `${short(idl[i] || "")} · ${name}` }; }
    });
    if ((best && best.label) !== (F.hover && F.hover.label)) { F.hover = best; draw(); setReadout(); }
  }
  frame.addEventListener("pointermove", onMove, { passive: true });
  frame.addEventListener("pointerleave", () => { if (F.hover) { F.hover = null; draw(); setReadout(); } });

  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(frame);
  else window.addEventListener("resize", resize);
  new MutationObserver(() => draw()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  resize();
  window.LISField = { update };
})();

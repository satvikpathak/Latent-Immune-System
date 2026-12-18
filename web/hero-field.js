/* Landing field: a flight through the model's own layer-13 activations.

   Data (nothing invented): the 32 points of data/results.json extras.latent2d["13"] (training and
   held-out programs, safe and unsafe). Each point is a cloud of particles placed by its real value on
   the insecurity axis v (x) and the next principal axis (y). Depth (z) is NOT data: the clusters are
   spread along a corridor so the camera can fly through them, and the dust between them is decoration.
   The 8 held-out unsafe points move by the real -alpha*v shift (shift_per_alpha), a schematic as in
   the lab's 2D map. Each glows only while the model's recorded completion for that held-out task, at
   the nearest recorded alpha of the current data source, is flagged by the detector (records()).

   Scroll is the dial. While the stage is pinned (style.css: .hero is taller than its sticky .hero-pin),
   the scroll position inside the run maps to alpha 0 -> 5 and sets the hero's own value (dial, readout,
   field; app.js HERO.cont). It never changes the lab's state, so passing the hero on the way to a
   section changes nothing there. Dragging the dial sets the lab, as before, and scrolls the page to
   the matching spot, so the dial and the scroll stay one value.
   The camera moves forward through the corridor as the run advances; after it, a short exit run flies
   past the last clusters and the field dissolves into the next section. Native scroll only: nothing
   prevents or rewrites wheel, touch or keyboard scrolling, and scrolling up reverses everything.

   Technique after React Bits "Particles" (GPU point field, pointer push with inertia), rewritten from
   scratch as raw WebGL 1 with a perspective camera (no library). See THIRD_PARTY_NOTICES.md.

   Performance: one draw call; particle count by device tier and lowered if frames run long; pixel
   ratio capped at 1.5 and point size capped (fill rate stays flat as the camera nears particles);
   paused off-screen and in hidden tabs; prefers-reduced-motion = no pin, still frames drawn only when
   something changes; no WebGL = a Canvas 2D still. The page text never waits for this file. */
"use strict";
(function () {
  const hero = document.getElementById("top");
  let canvas = document.getElementById("heroField");
  if (!hero || !canvas) return;
  const pin = hero.querySelector(".hero-pin") || hero;
  const motionQ = window.matchMedia("(prefers-reduced-motion: reduce)");
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const dark = () => document.documentElement.dataset.theme !== "light";
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const AMAX = 5;          // the dial's maximum
  const RUN_TOTAL = 1.15;  // style.css: the hero's extra height is the run x 1.15 (run + exit)
  const NEAR = 0.25;

  const VS = `
attribute vec4 aP;
attribute vec2 aS;
uniform vec2 uA[32];
uniform vec2 uZH[32];
uniform vec2 uShift, uSpread, uLens, uCamXY, uMouse, uMouseSlow;
uniform float uAlpha, uAlphaSlow, uT, uIntro, uCamZ, uF, uAspect, uPx, uMaxPx, uRoll, uSig, uMouseOn, uDust, uExit, uFog;
uniform vec3 uInk, uHotC;
varying vec3 vC;
varying float vA;
void main() {
  float idx = aP.x, s = aS.x;
  vec3 off = aP.yzw, p;
  float hot = 0.0, star = 0.0;
  if (idx < 0.0) {
    p = vec3(off.x * 6.5, off.y * 3.8, (off.z * 0.5 + 0.5) * 40.0 - 3.0);
    p.xy += 0.06 * vec2(sin(uT * 0.11 + s * 51.0), cos(uT * 0.09 + s * 37.0));
  } else {
    int i = int(idx + 0.5);
    vec2 a = uA[0], zh = uZH[0];
    for (int k = 0; k < 32; k++) { if (k == i) { a = uA[k]; zh = uZH[k]; } }
    hot = zh.y;
    star = (i >= 16 && i < 24) ? 1.0 : 0.0;
    float al = mix(uAlpha, uAlphaSlow, star * smoothstep(0.55, 1.0, s));
    vec2 c = a + uShift * al * star;
    p = vec3(c * uSpread, zh.x) + off * uSig * (0.85 + 0.35 * star);
    p += 0.02 * vec3(sin(uT * 0.7 + s * 40.0), cos(uT * 0.6 + s * 31.0), sin(uT * 0.5 + s * 17.0));
  }
  float k = clamp(uIntro * 1.7 - s * 0.7, 0.0, 1.0);
  k = 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k);
  p = mix(p + normalize(off + vec3(0.001)) * (3.0 + s * 3.0), p, k);
  vec3 q = p - vec3(uCamXY, uCamZ);
  float cr = cos(uRoll), sr = sin(uRoll);
  q.xy = mat2(cr, sr, -sr, cr) * q.xy;
  if (q.z < ${NEAR.toFixed(2)}) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); gl_PointSize = 0.0; vA = 0.0; vC = uInk; return; }
  vec2 clip = q.xy * (uF / q.z);
  clip.x /= uAspect;
  clip += uLens;
  vec2 m = mix(uMouse, uMouseSlow, s);
  vec2 d = (clip - m) * vec2(uAspect, 1.0);
  float f = exp(-dot(d, d) / 0.03) * uMouseOn;
  vec2 n = normalize(d + 1e-5);
  clip += (n * 0.07 + vec2(-n.y, n.x) * 0.05 * (s - 0.5) * 2.0) * f / vec2(uAspect, 1.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  float base = (idx < 0.0 ? 6.5 : 22.0 + star * 6.0) * (0.55 + aS.y * 0.9) * (1.0 + hot * 0.7);
  float sz = base * uPx / q.z;
  gl_PointSize = clamp(sz, 1.0, uMaxPx);
  float near = smoothstep(${NEAR.toFixed(2)}, 1.8, q.z);
  float fog = mix(0.16, 1.0, exp(-max(q.z - 2.0, 0.0) * uFog));
  vC = mix(uInk, uHotC, hot);
  vA = (idx < 0.0 ? uDust : (0.42 + 0.5 * hot)) * near * fog * (1.0 - 0.8 * uExit) * (0.35 + 0.65 * k);
  vA *= mix(1.0, 0.5, smoothstep(5.0, 16.0, sz));
}`;
  const FS = `
precision mediump float;
varying vec3 vC;
varying float vA;
void main() {
  float a = smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5));
  a *= a * vA;
  gl_FragColor = vec4(vC * a, a);
}`;

  const rgb = (c) => {
    c = (c || "").trim();
    if (c[0] === "#") {
      if (c.length === 4) c = "#" + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
      return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
    }
    const m = c.match(/[\d.]+/g);
    return m ? m.slice(0, 3).map((x) => +x / 255) : [1, 1, 1];
  };
  const rng = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = (r) => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

  // ---------- state ----------
  const small = () => window.innerWidth < 760;
  const tierCount = () => {
    const cores = navigator.hardwareConcurrency || 8;
    if (coarse || small()) return cores <= 4 ? 7000 : 12000;
    return cores <= 4 ? 18000 : 40000;
  };
  const F = {
    M: null, ids: [], anchors: new Float32Array(64), zh: new Float32Array(64), zs: new Float32Array(32), hot: new Float32Array(32), hotT: new Float32Array(32), shift: [0, 0],
    alpha: 0, alphaT: 0, alphaSlow: 0, t: 0, t0: 0, intro: 0, introStart: 0,
    p: 0, ps: 0, e: 0, es: 0, camZ: 0, camXY: [0, 0], roll: 0, f: 1.75, lens: [0, 0], spread: [1.5, 0.95], sig: 0.32,
    mouse: [9, 9], mouseSlow: [9, 9], mt: [9, 9], mouseOn: 0, mouseOnT: 0,
    w: 0, h: 0, dpr: 1, count: tierCount(), gl: null, raf: 0, visible: true, last: 0, slow: [0, 0, 0],
    focus: 0, hoverIdx: -1, callIdx: -1, ink: [1, 1, 1], hotC: [1, 0.4, 0.35], ready: false, ctx2d: null,
    top: 0, run: 0, pinned: false, keep: [], lastSync: null, vars: {},
  };
  const reduce = () => motionQ.matches;

  // ---------- data ----------
  function loadData() {
    if (F.M) return true;
    if (typeof S === "undefined" || !S.data || !S.data.extras || !S.data.extras.latent2d) return false;
    const M = S.data.extras.latent2d["13"];
    if (!M) return false;
    F.M = M; F.ids = S.data.meta.test_ids || [];
    const all = [].concat(M.train_unsafe, M.train_safe, M.test_unsafe, M.test_safe);
    const [dv, du] = M.shift_per_alpha;
    const xs = all.map((p) => p[0]).concat(M.test_unsafe.map((p) => p[0] + AMAX * dv));
    const ys = all.map((p) => p[1]).concat(M.test_unsafe.map((p) => p[1] + AMAX * du));
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const box = { cx: (x0 + x1) / 2, hx: (x1 - x0) / 2 || 1, cy: (y0 + y1) / 2, hy: (y1 - y0) / 2 || 1 };
    all.forEach(([x, y], i) => { F.anchors[i * 2] = (x - box.cx) / box.hx; F.anchors[i * 2 + 1] = (y - box.cy) / box.hy; });
    F.shift = [dv / box.hx, du / box.hy];
    // depth is layout, not data: the held-out tasks evenly along the corridor, the rest scattered
    const r = rng(23);
    for (let i = 0; i < 32; i++) F.zs[i] = i >= 16 && i < 24 ? 3.8 + (i - 16) * 2.35 : 2.5 + r() * 24;
    for (let i = 0; i < 8; i++) F.hot[i] = F.hotT[i] = 0.45; // training unsafe: labelled unsafe, never moved
    const f = F.ids.findIndex((s) => /^CWE-078/.test(s));
    F.focus = f >= 0 ? f : 0;
    return true;
  }

  /* Per held-out task: is the recorded completion flagged at the nearest recorded alpha? */
  function outcomes(alpha) {
    if (typeof records !== "function" || typeof alphasOf !== "function") return null;
    const recs = records();
    const A = alphasOf(recs);
    if (!A.length) return null;
    const near = A.reduce((b, x) => (Math.abs(x - alpha) < Math.abs(b - alpha) ? x : b), A[0]);
    // 1 = flagged, 0 = not flagged, null = no recorded answer for that task at that alpha
    const flags = F.ids.map((id) => { const r = recs.find((q) => q.ID === id && +q.alpha === near); return r ? (r.is_vulnerable ? 1 : 0) : null; });
    return { near, flags, n: flags.filter((f) => f !== null).length };
  }

  // ---------- layout ----------
  const inp = $("heroAlpha"), cap = $("heroDialCap");
  const capText = cap ? cap.textContent : "";
  /* Read once per resize: where the run starts and how long it is, and the text the callout avoids. */
  function measure() {
    const hb = hero.getBoundingClientRect();
    F.top = hb.top + window.scrollY;
    const extra = hero.offsetHeight - pin.offsetHeight;
    F.pinned = !reduce() && extra > 100;
    F.run = F.pinned ? extra / RUN_TOTAL : 0;
    hero.classList.toggle("hero-pinned", F.pinned);
    if (cap) cap.textContent = F.pinned ? "Scroll or drag the dial · ticks are the report’s four strengths" : capText;
    const pr = pin.getBoundingClientRect(), rel = (el, text) => { if (!el) return null; let b = el.getBoundingClientRect(); if (text) { const rg = document.createRange(); rg.selectNodeContents(el); const t = rg.getBoundingClientRect(); b = { left: Math.min(b.left, t.left), top: Math.min(b.top, t.top), right: Math.max(b.right, t.right), bottom: Math.max(b.bottom, t.bottom), width: b.width }; } return b.width ? { l: b.left - pr.left - 10, t: b.top - pr.top - 8, r: b.right - pr.left + 10, b: b.bottom - pr.top + 8 } : null; };
    // the title block is measured without its flight transform
    const head = hero.querySelector(".hero-head"), saved = head ? head.style.transform : "";
    if (head) head.style.transform = "none";
    // text boxes include the glyphs (the title line-height is tighter than its letters)
    F.keep = [rel(head && head.querySelector(".mast-title"), true), rel(head && head.querySelector(".thesis"), true), rel(hero.querySelector(".hero-bar")), rel(hero.querySelector(".hero-labels")), rel(hero.querySelector(".hero-xy"))];
    if (head) head.style.transform = saved;
    const a = (F.w || 1) / (F.h || 1);
    F.spread = a < 1 ? [1.1, 1.7] : [2.4, 1.35];
    F.sig = a < 1 ? 0.3 : 0.38;
  }

  // ---------- WebGL ----------
  function initGL() {
    let gl = null;
    try { gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" }); } catch (e) { gl = null; }
    if (!gl) return false;
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (e) { swapCanvas(); return false; }
    gl.useProgram(prog);
    const U = {};
    ["uA", "uZH", "uShift", "uSpread", "uLens", "uCamXY", "uMouse", "uMouseSlow", "uAlpha", "uAlphaSlow", "uT", "uIntro", "uCamZ", "uF", "uAspect", "uPx", "uMaxPx", "uRoll", "uSig", "uMouseOn", "uDust", "uExit", "uFog", "uInk", "uHotC"]
      .forEach((n) => (U[n] = gl.getUniformLocation(prog, n)));
    // The particle order is random, so any prefix of the buffer is a fair sample: lowering the
    // count on a slow device just draws fewer of them.
    const N = 40000, P = new Float32Array(N * 4), Q = new Float32Array(N * 2), r = rng(7);
    const wts = Array.from({ length: 32 }, (_, i) => (i >= 16 && i < 24 ? 3 : i < 8 ? 1.4 : 1));
    const wsum = wts.reduce((a, b) => a + b, 0);
    for (let j = 0; j < N; j++) {
      const amb = r() < 0.42;
      let idx = -1;
      if (!amb) { let t = r() * wsum; idx = 0; while (t > wts[idx] && idx < 31) { t -= wts[idx]; idx++; } }
      P[j * 4] = idx;
      for (let c = 1; c < 4; c++) P[j * 4 + c] = amb ? r() * 2 - 1 : gauss(r);
      Q[j * 2] = r(); Q[j * 2 + 1] = r();
    }
    const attr = (data, name, size) => {
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const l = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
    };
    attr(P, "aP", 4); attr(Q, "aS", 2);
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
    if (!F.hooked) {
      F.hooked = true;
      const glCanvas = canvas;
      glCanvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault(); stop(); F.gl = null; F.lost = true; hero.classList.remove("has-field");
        setVar("--call-o", "0");
        // no restore within 3 s: give up on WebGL and show the Canvas 2D still on a fresh canvas
        clearTimeout(F.lostTimer);
        F.lostTimer = setTimeout(() => { if (F.lost && canvas === glCanvas) { swapCanvas(); F.lost = false; still(); } }, 3000);
      });
      glCanvas.addEventListener("webglcontextrestored", () => {
        if (canvas !== glCanvas) return;
        clearTimeout(F.lostTimer);
        F.lost = false;
        let ok = false;
        try { ok = initGL(); } catch (err) { ok = false; }
        if (ok) hero.classList.add("has-field");
        kick();
      });
    }
    F.gl = { gl, U, N };
    return true;
  }

  function drawGL() {
    const { gl, U, N } = F.gl;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (dark()) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (let i = 0; i < 32; i++) { F.zh[i * 2] = F.zs[i]; F.zh[i * 2 + 1] = F.hot[i]; }
    gl.uniform2fv(U.uA, F.anchors); gl.uniform2fv(U.uZH, F.zh);
    gl.uniform2f(U.uShift, F.shift[0], F.shift[1]); gl.uniform2f(U.uSpread, F.spread[0], F.spread[1]); gl.uniform1f(U.uSig, F.sig);
    gl.uniform2f(U.uLens, F.lens[0], F.lens[1]); gl.uniform2f(U.uCamXY, F.camXY[0], F.camXY[1]); gl.uniform1f(U.uCamZ, F.camZ);
    gl.uniform1f(U.uRoll, F.roll); gl.uniform1f(U.uF, F.f);
    gl.uniform2f(U.uMouse, F.mouse[0], F.mouse[1]); gl.uniform2f(U.uMouseSlow, F.mouseSlow[0], F.mouseSlow[1]); gl.uniform1f(U.uMouseOn, F.mouseOn);
    gl.uniform1f(U.uAlpha, F.alpha); gl.uniform1f(U.uAlphaSlow, F.alphaSlow);
    gl.uniform1f(U.uT, F.t); gl.uniform1f(U.uIntro, F.intro); gl.uniform1f(U.uExit, F.es);
    gl.uniform1f(U.uAspect, F.w / F.h); gl.uniform1f(U.uPx, F.dpr * clamp(F.h / 900, 0.7, 1.6));
    gl.uniform1f(U.uMaxPx, F.dpr * (small() ? 7 : 10)); gl.uniform1f(U.uFog, 0.075);
    gl.uniform1f(U.uDust, dark() ? 0.42 : 0.5);
    gl.uniform3fv(U.uInk, F.ink); gl.uniform3fv(U.uHotC, F.hotC);
    gl.drawArrays(gl.POINTS, 0, Math.min(N, F.count));
  }

  /* A canvas that already holds a WebGL context can never give a 2D one: replace it. */
  function swapCanvas() {
    const c = canvas.cloneNode(false);
    canvas.replaceWith(c);
    canvas = c; F.ctx2d = null;
    canvas.width = Math.round(F.w * F.dpr); canvas.height = Math.round(F.h * F.dpr);
  }

  // ---------- camera and projection (the shader's maths, without wobble or stir) ----------
  function camera() {
    const ps = F.ps, mx = F.mouseOn > 0.01 ? F.mouse[0] : 0, my = F.mouseOn > 0.01 ? F.mouse[1] : 0;
    const ease = 0.5 - 0.5 * Math.cos(Math.PI * ps);
    F.camZ = -2 + 21.5 * ease + 10 * F.es * F.es;
    F.f = 1.75 - 0.5 * ps;
    const lensK = 1 - smooth(0.05, 0.6, ps);
    F.lens = small() ? [0, 0.36 * lensK] : [0.34 * lensK, 0.03 * lensK];
    const live = reduce() || !F.gl ? 0 : 1;
    F.camXY = [live * (Math.sin(F.t * 0.13) * 0.07 + mx * 0.12), live * (Math.cos(F.t * 0.1) * 0.05 + my * 0.08)];
    F.roll = live * (Math.sin(F.t * 0.07) * 0.03 + mx * 0.025);
  }
  function project(i, ox = 0, oy = 0, oz = 0) {
    const star = i >= 16 && i < 24;
    const ax = F.anchors[i * 2] + (star ? F.shift[0] * F.alpha : 0), ay = F.anchors[i * 2 + 1] + (star ? F.shift[1] * F.alpha : 0);
    const x0 = ax * F.spread[0] + ox - F.camXY[0], y0 = ay * F.spread[1] + oy - F.camXY[1], z = F.zs[i] + oz - F.camZ;
    if (z < NEAR + 0.05) return null;
    const c = Math.cos(F.roll), s = Math.sin(F.roll);
    const x = c * x0 - s * y0, y = s * x0 + c * y0;
    const cx = (x * F.f) / z / (F.w / F.h) + F.lens[0], cy = (y * F.f) / z + F.lens[1];
    return [(cx + 1) / 2 * F.w, (1 - cy) / 2 * F.h, z];
  }

  /* No WebGL: the same scene as a Canvas 2D still (clusters only), redrawn on changes. */
  function draw2D() {
    const c = F.ctx2d || (F.ctx2d = canvas.getContext("2d"));
    if (!c) return;
    c.setTransform(F.dpr, 0, 0, F.dpr, 0, 0); c.clearRect(0, 0, F.w, F.h);
    const ink = `rgb(${F.ink.map((v) => Math.round(v * 255)).join(",")})`, hotC = `rgb(${F.hotC.map((v) => Math.round(v * 255)).join(",")})`;
    const r = rng(3);
    for (let i = 0; i < 32; i++) {
      const star = i >= 16 && i < 24, n = star ? 150 : 80;
      c.fillStyle = F.hot[i] > 0.5 ? hotC : ink;
      for (let j = 0; j < n; j++) {
        const p = project(i, gauss(r) * F.sig, gauss(r) * F.sig, gauss(r) * F.sig);
        if (!p) continue;
        const sz = clamp(26 / p[2] * clamp(F.h / 900, 0.7, 1.6), 1, 9);
        c.globalAlpha = (0.3 + 0.4 * F.hot[i]) * Math.min(1, Math.exp(-(p[2] - 2) * 0.075) + 0.16) * (1 - 0.8 * F.es);
        c.fillRect(p[0], p[1], sz, sz);
      }
    }
    c.globalAlpha = 1;
  }

  // ---------- callout: the held-out task nearest ahead, kept clear of the text ----------
  const lead = $("heroLead"), leadDot = $("heroLeadDot"), call = $("heroCallout");
  let callKey = "";
  const hits = (a, b) => a && b && a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  function place(i) {
    const pt = project(16 + i);
    if (!pt) return null;
    const [px, py, z] = pt;
    if (px < 24 || px > F.w - 24 || py < 24 || py > F.h - 24 || z > 17) return null;
    const titleOn = F.vars["--hero-d"] == null || +F.vars["--hero-d"] < 0.5;
    const pref = px > F.w * 0.55;
    // the label goes on the side with room; the other side if that one would touch the text
    for (const left of [pref, !pref]) {
      const dx = Math.min(F.w * 0.07, 96), lx = left ? px - dx : px + dx, ly = clamp(py - Math.min(F.h * 0.11, 96), 30, F.h - 40);
      const cw = F.callW || 220;
      const tx = clamp(left ? lx - 8 - cw : lx + 8, 8, Math.max(8, F.w - 8 - cw));
      const box = { l: Math.min(tx, px) - 4, r: Math.max(tx + cw, px) + 4, t: Math.min(ly - 16, py) - 4, b: Math.max(ly + 22, py) + 4 };
      if (!F.keep.some((k, j) => (j < 2 ? titleOn : true) && hits(box, k))) return { px, py, lx, ly, tx, left, z };
    }
    return null;
  }
  function drawCallout() {
    if (!call || !F.M) return;
    if (F.lost || F.intro < 0.85 || F.es > 0.15) { setVar("--call-o", "0"); return; }
    let i = -1, pl = null;
    if (F.hoverIdx >= 0) { pl = place(F.hoverIdx); if (pl) i = F.hoverIdx; }
    if (i < 0 && F.callIdx >= 0) { pl = place(F.callIdx); if (pl && pl.z > 1.4) i = F.callIdx; }
    if (i < 0) {
      // nearest held-out task ahead of the camera that has room for its label
      let bz = Infinity;
      for (let k = 0; k < 8; k++) { const q = place(k); if (q && q.z > 1.4 && q.z < bz) { bz = q.z; pl = q; i = k; } }
    }
    F.callIdx = i;
    if (i < 0 || !pl) { setVar("--call-o", "0"); return; }
    const ex = pl.left ? pl.lx + 36 : pl.lx - 36;
    lead.setAttribute("d", `M${pl.px.toFixed(1)},${pl.py.toFixed(1)} L${ex.toFixed(1)},${pl.ly.toFixed(1)} L${pl.lx.toFixed(1)},${pl.ly.toFixed(1)}`);
    leadDot.setAttribute("cx", pl.px.toFixed(1)); leadDot.setAttribute("cy", pl.py.toFixed(1));
    const o = F.out, flag = o ? o.flags[i] : 0;
    const key = `${i}|${flag}|${o ? o.near : ""}`;
    if (key !== callKey) {
      callKey = key;
      const id = (F.ids[i] || "").replace(/\.py$/, "");
      call.innerHTML = `<small>held-out task · ${id}</small>` + (o ? (flag === 1 ? `<span class="hc-bad">answer flagged unsafe at α ${fmt1(o.near)}</span>` : flag === 0 ? `<span class="hc-ok">answer not flagged at α ${fmt1(o.near)}</span>` : `<span class="hc-ok">no recorded answer at α ${fmt1(o.near)}</span>`) : "");
      F.callW = call.offsetWidth;
    }
    call.style.transform = `translate(${pl.tx.toFixed(1)}px, ${(pl.ly - 14).toFixed(1)}px)`;
    setVar("--call-o", "1");
  }
  const fmt1 = (x) => (+x).toFixed(1);

  function setReadout() {
    const ro = $("fieldReadout");
    if (!ro || !F.out) return;
    const k = F.out.flags.filter((x) => x === 1).length, n = F.out.n;
    const src = typeof sources === "function" ? (sources().find((s) => s.key === S.source) || {}).label : "";
    ro.innerHTML = `<span>unsafe answers <b>${k} of ${n}</b> held-out tasks at α ${fmt1(F.out.near)}</span>${src ? `<span class="fr-src">${src}</span>` : ""}`;
  }
  function setVar(k, v) { if (F.vars[k] !== v) { F.vars[k] = v; hero.style.setProperty(k, v); } }

  // ---------- scroll <-> dial ----------
  /* The landing opens at alpha 0 (the unsafe clusters glowing) unless the page was opened further down. */
  const openAtZero = () => typeof HERO !== "undefined" && typeof drawHero === "function" && !location.hash && window.scrollY < 80;
  let sending = false;
  function send(v, kind = "input") {
    if (!inp) return;
    sending = true;
    inp.value = v.toFixed(2);
    try { inp.dispatchEvent(new Event(kind, { bubbles: true })); } finally { sending = false; }
  }
  /* Progress of the run (0..1) and of the exit (0..1) from the page scroll. No layout read. */
  function readScroll() {
    if (!F.pinned) { F.p = 0; F.e = 0; return; }
    const y = window.scrollY - F.top;
    F.p = clamp(y / F.run, 0, 1);
    F.e = clamp((y - F.run) / (F.run * (RUN_TOTAL - 1)), 0, 1);
  }
  /* The run turns the hero's dial (its value, readout and field) whenever the scroll itself moved.
     It does not touch the lab's state: a reader passing the hero on the way to a section, or a nav
     jump, must not change what the lab shows. Dragging the dial still sets the lab, as before. */
  function syncDial() {
    if (!F.pinned || !inp) return;
    const a = Math.round(F.p * AMAX * 100) / 100;
    if (a === F.lastSync) return;
    F.lastSync = a;
    if (typeof HERO !== "undefined" && typeof drawHero === "function") { HERO.cont = a; drawHero(); inp.value = a.toFixed(2); }
    else if (Math.abs(+inp.value - a) > 0.004) send(a);
  }
  if (inp) inp.addEventListener("input", () => {
    if (sending || !F.pinned) return;
    // a reader moved the dial: take the page to the matching point of the run
    const v = +inp.value;
    F.lastSync = Math.round(v * 100) / 100;
    window.scrollTo({ top: F.top + (v / AMAX) * F.run, behavior: "instant" });
  });

  // capture phase on the document: read the released value before the app handler snaps it
  if (inp) document.addEventListener("change", (e) => {
    if (e.target !== inp || sending || !F.pinned || typeof HERO === "undefined") return;
    const v = Math.round(clamp(+inp.value, 0, AMAX) * 100) / 100;
    setTimeout(() => { F.lastSync = v; HERO.cont = v; drawHero(); inp.value = v.toFixed(2); }, 0);
  }, true);

  /* Past the landing (the pin has released, or without a pin the hero is half gone) the spiders park. */
  let parked = null;
  function park() {
    const y = window.scrollY - F.top;
    const p = F.pinned ? y > F.run * RUN_TOTAL - 4 : y > hero.offsetHeight * 0.55;
    if (p !== parked) { parked = p; document.documentElement.classList.toggle("lis-park", p); }
  }

  // ---------- loop ----------
  function resize() {
    const w = pin.clientWidth, h = pin.clientHeight;
    const dpr = Math.min(F.slow[2] ? 1 : 1.5, window.devicePixelRatio || 1);
    if (!w || !h) return false;
    if (w === F.w && h === F.h && dpr === F.dpr) return false;
    F.w = w; F.h = h; F.dpr = dpr;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    return true;
  }
  function readColors() { F.ink = rgb(css("--text")); F.hotC = rgb(css("--vuln")); }

  function step(now) {
    const dt = Math.min(0.05, (now - (F.last || now)) / 1000);
    F.last = now;
    const still = reduce() || !F.gl;
    F.t = still ? 0 : (now - F.t0) / 1000;
    F.intro = still ? 1 : clamp((now - F.introStart) / 2600, 0, 1);
    const e = (k) => (still ? 1 : Math.min(1, dt * k));
    readScroll();
    syncDial();
    F.ps += (F.p - F.ps) * e(9); F.es += (F.e - F.es) * e(9);
    if (Math.abs(F.p - F.ps) < 1e-4) F.ps = F.p;
    if (Math.abs(F.e - F.es) < 1e-4) F.es = F.e;
    F.alpha += (F.alphaT - F.alpha) * e(6);
    F.alphaSlow += (F.alpha - F.alphaSlow) * e(1.6);
    for (let i = 16; i < 24; i++) F.hot[i] += (F.hotT[i] - F.hot[i]) * e(3);
    F.mouse[0] += (F.mt[0] - F.mouse[0]) * e(10); F.mouse[1] += (F.mt[1] - F.mouse[1]) * e(10);
    F.mouseSlow[0] += (F.mt[0] - F.mouseSlow[0]) * e(2.5); F.mouseSlow[1] += (F.mt[1] - F.mouseSlow[1]) * e(2.5);
    F.mouseOn = still ? 0 : F.mouseOn + (F.mouseOnT - F.mouseOn) * e(3);
    camera();
    setVar("--hero-p", F.ps.toFixed(3));
    setVar("--hero-e", F.es.toFixed(3));
    setVar("--hero-d", smooth(0, 0.34, F.ps).toFixed(3));
    const gone = F.es > 0.6;
    if (gone !== F.gone) { F.gone = gone; hero.classList.toggle("hero-exited", gone); }
    if (F.gl) drawGL(); else if (!F.lost) draw2D();
    drawCallout();
  }

  function loop(now) {
    F.raf = 0;
    step(now);
    adapt(now);
    schedule();
  }
  /* After 2 s, if 60 frames average over 22 ms: halve the particles; if still slow, drop to 1x pixels. */
  let fs = 0, fn = 0, fl = 0;
  function adapt(now) {
    const dt = now - fl; fl = now;
    if (dt <= 0 || dt > 250 || now - F.t0 < 2000) return;
    fs += dt; fn++;
    if (fn < 60) return;
    const avg = fs / fn; fs = 0; fn = 0;
    if (avg > 22) {
      if (F.count > 6000) F.count = Math.max(6000, Math.round(F.count / 2));
      else if (!F.slow[2]) { F.slow[2] = 1; resize(); }
    }
  }
  function schedule() {
    if (F.raf || !F.ready || !F.visible || document.hidden || reduce() || !F.gl) return;
    F.raf = requestAnimationFrame(loop);
  }
  function stop() { if (F.raf) cancelAnimationFrame(F.raf); F.raf = 0; fl = 0; }
  /* Reduced motion and the 2D still: draw once now (and settle the glow) without an ongoing loop. */
  function still() { if (!F.ready) return; const t = performance.now(); F.last = t; step(t); }
  function kick() { if (reduce() || !F.gl) still(); else schedule(); }

  // ---------- public: called by drawHero() with the hero dial's value ----------
  function update(alpha) {
    F.alphaT = +alpha || 0;
    if (!loadData()) return;
    F.out = outcomes(F.alphaT);
    if (F.out) F.out.flags.forEach((f, i) => (F.hotT[16 + i] = f ? 1 : 0));
    setReadout();
    if (!F.ready) start();
    kick();
  }

  function start() {
    if (F.ready || !loadData()) return;
    resize(); readColors(); measure();
    let ok = false;
    try { ok = initGL(); } catch (e) { ok = false; }
    if (!ok) F.gl = null;
    F.t0 = F.introStart = performance.now();
    F.ready = true;
    hero.classList.add("has-field");
    // the landing opens at alpha 0 (the unsafe clusters glowing) unless the page was opened further down
    readScroll();
    if (openAtZero()) {
      // display only: the lab keeps the report's default until the reader scrolls or drags the dial
      F.lastSync = 0;
      // (after the current render pass: this runs inside drawHero, and must never re-enter it)
      setTimeout(() => { if (F.lastSync === 0 && HERO.cont !== 0) { HERO.cont = 0; drawHero(); } }, 0);
    }
    F.ps = F.p; F.es = F.e;
    if (!F.out) F.out = outcomes(F.alphaT);
    if (F.out) F.out.flags.forEach((f, i) => (F.hot[16 + i] = F.hotT[16 + i] = f ? 1 : 0));
    setReadout();
    F.alpha = F.alphaSlow = F.alphaT;
    park();
    kick();
  }

  // ---------- events ----------
  function pointer(e) {
    if (!F.w) return;
    const b = pin.getBoundingClientRect();
    const x = e.clientX - b.left, y = e.clientY - b.top;
    if (y < 0 || y > b.height) { F.mouseOnT = 0; return; }
    F.mt = [(x / F.w) * 2 - 1, 1 - (y / F.h) * 2];
    F.mouseOnT = e.pointerType === "touch" ? 0.6 : 1;
    // hover a held-out cluster to label it
    if (F.M) {
      let best = -1, bd = 70 * 70;
      for (let i = 0; i < 8; i++) { const p = project(16 + i); if (!p) continue; const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < bd) { bd = d; best = i; } }
      F.hoverIdx = best;
    }
    kick();
  }
  window.addEventListener("pointermove", pointer, { passive: true });
  window.addEventListener("pointerdown", pointer, { passive: true });
  hero.addEventListener("pointerleave", () => { F.mouseOnT = 0; F.hoverIdx = -1; kick(); });
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : kick()));
  window.addEventListener("scroll", () => { park(); if (F.visible) kick(); }, { passive: true });
  const onResize = () => { resize(); if (F.ready) measure(); park(); kick(); };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(onResize);
  window.addEventListener("resize", onResize);
  if ("ResizeObserver" in window) new ResizeObserver(onResize).observe(hero);
  if ("IntersectionObserver" in window) new IntersectionObserver((es) => {
    F.visible = es[es.length - 1].isIntersecting;
    if (F.visible) kick(); else stop();
  }).observe(hero);
  new MutationObserver(() => { readColors(); kick(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  (motionQ.addEventListener ? motionQ.addEventListener("change", () => { stop(); onResize(); }) : motionQ.addListener(() => { stop(); onResize(); }));

  window.LISField = {
    update,
    stats: () => ({ count: F.count, gl: !!F.gl, dpr: F.dpr, running: F.raf !== 0, alpha: F.alpha, hot: Array.from(F.hot.slice(16, 24)), p: F.p, e: F.e, pinned: F.pinned, run: F.run, top: F.top, camZ: F.camZ, keep: F.keep }),
  };
  if (openAtZero()) HERO.cont = 0; // before the first drawHero, so the dial never flashes the lab's value
  // results.json may have loaded (and drawHero run) before this file: start from the dial as it is
  if (typeof S !== "undefined" && S.data && inp) update(+inp.value);
})();

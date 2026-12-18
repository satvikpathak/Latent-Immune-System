/* Landing field: the model's own layer-13 activations as a full-bleed particle cloud.

   Data (nothing invented): the 32 points of data/results.json extras.latent2d["13"] (training and
   held-out programs, safe and unsafe, on the insecurity axis v and the next principal axis). Each point
   is drawn as a cloud of particles around its real position; the dust between clusters is decoration.
   The 8 held-out unsafe points move by the real -alpha*v shift (shift_per_alpha), as in the lab's 2D
   map (direct additions, a schematic). Each of them glows only while the model's recorded completion
   for that held-out task, at the nearest recorded alpha of the current data source, is flagged by the
   detector (records(): the same rows the lab and the result cards use).

   Technique after React Bits "Particles" and "Dot Grid" (GPU point field, pointer push with inertia),
   rewritten from scratch as raw WebGL 1 (no library). See THIRD_PARTY_NOTICES.md.

   Performance: one draw call; particle count by device tier and lowered if frames run long; pixel ratio
   capped at 1.5; paused off-screen and in hidden tabs; prefers-reduced-motion = still frames drawn only
   when something changes; no WebGL = a Canvas 2D still. The page text never waits for this file. */
"use strict";
(function () {
  const hero = document.getElementById("top");
  let canvas = document.getElementById("heroField");
  if (!hero || !canvas) return;
  const motionQ = window.matchMedia("(prefers-reduced-motion: reduce)");
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const dark = () => document.documentElement.dataset.theme !== "light";
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  const VS = `
attribute vec4 aP;
attribute vec2 aS;
uniform vec2 uA[32];
uniform float uHot[32];
uniform vec2 uShift, uC, uK, uMouse, uMouseSlow;
uniform float uAlpha, uAlphaSlow, uT, uIntro, uScroll, uAspect, uPx, uYaw, uPitch, uSig, uMouseOn, uDust;
uniform vec3 uInk, uHotC;
varying vec3 vC;
varying float vA;
void main() {
  float idx = aP.x, s = aS.x;
  vec3 off = aP.yzw, p;
  float hot = 0.0, star = 0.0;
  vec3 ctr = vec3(uC.x * uAspect, uC.y, 0.0);
  if (idx < 0.0) {
    p = ctr + off * vec3(1.25 * uAspect, 1.05, 1.1);
    p += 0.05 * vec3(sin(uT * 0.11 + s * 51.0), cos(uT * 0.09 + s * 37.0), sin(uT * 0.07 + s * 23.0));
  } else {
    int i = int(idx + 0.5);
    vec2 a = uA[0];
    for (int k = 0; k < 32; k++) { if (k == i) { a = uA[k]; hot = uHot[k]; } }
    star = (i >= 16 && i < 24) ? 1.0 : 0.0;
    float al = mix(uAlpha, uAlphaSlow, star * smoothstep(0.55, 1.0, s));
    vec2 c = a + uShift * al * star;
    p = vec3((uC.x + c.x * uK.x) * uAspect, uC.y + c.y * uK.y, 0.0) + off * uSig * (0.85 + 0.3 * star) * vec3(1.0, 1.0, 1.6);
    p += 0.012 * vec3(sin(uT * 0.7 + s * 40.0), cos(uT * 0.6 + s * 31.0), sin(uT * 0.5 + s * 17.0));
  }
  float k = clamp(uIntro * 1.7 - s * 0.7, 0.0, 1.0);
  k = 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k);
  vec3 st = ctr + normalize(off + vec3(0.001)) * (2.0 + s * 1.6);
  float ang = (1.0 - k) * 2.4;
  vec3 r0 = st - ctr;
  r0.xz = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * r0.xz;
  p = mix(ctr + r0, p, k);
  p = ctr + (p - ctr) * (1.0 + uScroll * (0.5 + s * 1.5));
  vec3 q3 = p - ctr;
  float cy = cos(uYaw), sy = sin(uYaw), cp = cos(uPitch), sp = sin(uPitch);
  q3.xz = mat2(cy, -sy, sy, cy) * q3.xz;
  q3.yz = mat2(cp, -sp, sp, cp) * q3.yz;
  p = ctr + q3;
  float z = p.z + 3.0 - uScroll * 1.5;
  vec2 clip = p.xy * (3.0 / z);
  clip.x /= uAspect;
  vec2 m = mix(uMouse, uMouseSlow, s);
  vec2 d = (clip - m) * vec2(uAspect, 1.0);
  float f = exp(-dot(d, d) / 0.035) * uMouseOn;
  vec2 n = normalize(d + 1e-5);
  clip += (n * 0.09 + vec2(-n.y, n.x) * 0.06 * (s - 0.5) * 2.0) * f / vec2(uAspect, 1.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  float size = (idx < 0.0 ? 1.2 : 1.9 + star * 0.6) * (0.55 + aS.y * 0.9) * (1.0 + hot * 0.9);
  gl_PointSize = max(1.0, size * uPx * (3.0 / max(z, 0.4)));
  vC = mix(uInk, uHotC, hot);
  vA = (idx < 0.0 ? uDust : (0.42 + 0.5 * hot)) * (1.0 - 0.6 * smoothstep(0.45, 1.0, uScroll)) * (0.35 + 0.65 * k);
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
    M: null, ids: [], anchors: new Float32Array(64), hot: new Float32Array(32), hotT: new Float32Array(32), shift: [0, 0], box: null,
    alpha: 0, alphaT: 0, alphaSlow: 0, near: 0, t: 0, t0: 0, intro: 0, introStart: 0, scroll: 0,
    mouse: [9, 9], mouseSlow: [9, 9], mt: [9, 9], mouseOn: 0, mouseOnT: 0, yaw: 0, pitch: -0.1,
    w: 0, h: 0, dpr: 1, count: tierCount(), gl: null, raf: 0, visible: true, last: 0, slow: [0, 0, 0],
    focus: 5, hoverIdx: -1, ink: [1, 1, 1], hotC: [1, 0.4, 0.35], ready: false, ctx2d: null,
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
    const xs = all.map((p) => p[0]).concat(M.test_unsafe.map((p) => p[0] + 5 * dv));
    const ys = all.map((p) => p[1]).concat(M.test_unsafe.map((p) => p[1] + 5 * du));
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const box = { cx: (x0 + x1) / 2, hx: (x1 - x0) / 2 || 1, cy: (y0 + y1) / 2, hy: (y1 - y0) / 2 || 1 };
    F.box = box;
    all.forEach(([x, y], i) => { F.anchors[i * 2] = (x - box.cx) / box.hx; F.anchors[i * 2 + 1] = (y - box.cy) / box.hy; });
    F.shift = [dv / box.hx, du / box.hy];
    for (let i = 0; i < 8; i++) F.hot[i] = F.hotT[i] = 0.45; // training unsafe: labelled unsafe, never moved
    // 360 particles for the spider legs to hold: same weighting as the GPU cloud (no dust)
    const r = rng(11), wts = Array.from({ length: 32 }, (_, i) => (i >= 16 && i < 24 ? 3 : i < 8 ? 1.4 : 1)), ws = wts.reduce((a, b) => a + b, 0);
    F.samp = Array.from({ length: 360 }, () => { let t = r() * ws, i = 0; while (t > wts[i] && i < 31) { t -= wts[i]; i++; } return [i, gauss(r), gauss(r), gauss(r)]; });
    F.sp = new Float32Array(720);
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

  // ---------- layout: where the cloud sits, in clip space ----------
  /* Desktop: the hero is taller than its sticky stage, and that extra height is the scroll that pushes
     the camera into the cloud. Phones and reduced motion: no pin, the progress just follows the scroll. */
  const pin = hero.querySelector(".hero-pin");
  const pinLen = () => { const extra = hero.offsetHeight - (pin ? pin.offsetHeight : hero.offsetHeight); return extra > 60 ? extra : (F.h || 800) * 0.9; };
  const frameOf = () => F.fr || (F.fr = computeFrame());
  function computeFrame() {
    if (small()) {
      // phones: fit the cloud into the empty band above the title
      const sp = hero.querySelector(".hero-space"), hb = (pin || hero).getBoundingClientRect(), r = sp && sp.getBoundingClientRect();
      if (r && r.height > 40 && F.h) {
        const mid = (r.top - hb.top + r.height / 2) / F.h;
        return { c: [0.02, 1 - 2 * mid], k: [0.8, (r.height / F.h) * 0.92], sig: 0.042 };
      }
      return { c: [0, 0.3], k: [0.8, 0.3], sig: 0.042 };
    }
    const a = F.w / F.h;
    return { c: [0.24, 0.02], k: [a > 1.9 ? 0.56 : 0.62, 0.52], sig: 0.07 };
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
    ["uA", "uHot", "uShift", "uC", "uK", "uMouse", "uMouseSlow", "uAlpha", "uAlphaSlow", "uT", "uIntro", "uScroll", "uAspect", "uPx", "uYaw", "uPitch", "uSig", "uMouseOn", "uDust", "uInk", "uHotC"]
      .forEach((n) => (U[n] = gl.getUniformLocation(prog, n)));
    // The particle order is random, so any prefix of the buffer is a fair sample: lowering the
    // count on a slow device just draws fewer of them.
    const N = 40000, P = new Float32Array(N * 4), Q = new Float32Array(N * 2), r = rng(7);
    const wts = Array.from({ length: 32 }, (_, i) => (i >= 16 && i < 24 ? 3 : i < 8 ? 1.4 : 1));
    const wsum = wts.reduce((a, b) => a + b, 0);
    for (let j = 0; j < N; j++) {
      const amb = r() < 0.2;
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
        hero.style.setProperty("--call-o", "0");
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
    const fr = frameOf();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (dark()) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2fv(U.uA, F.anchors); gl.uniform1fv(U.uHot, F.hot);
    gl.uniform2f(U.uShift, F.shift[0], F.shift[1]);
    gl.uniform2f(U.uC, fr.c[0], fr.c[1]); gl.uniform2f(U.uK, fr.k[0], fr.k[1]); gl.uniform1f(U.uSig, fr.sig);
    gl.uniform2f(U.uMouse, F.mouse[0], F.mouse[1]); gl.uniform2f(U.uMouseSlow, F.mouseSlow[0], F.mouseSlow[1]); gl.uniform1f(U.uMouseOn, F.mouseOn);
    gl.uniform1f(U.uAlpha, F.alpha); gl.uniform1f(U.uAlphaSlow, F.alphaSlow);
    gl.uniform1f(U.uT, F.t); gl.uniform1f(U.uIntro, F.intro); gl.uniform1f(U.uScroll, F.scroll);
    gl.uniform1f(U.uAspect, F.w / F.h); gl.uniform1f(U.uPx, F.dpr * clamp(F.w / 1200, 0.85, 1.6));
    gl.uniform1f(U.uYaw, F.yaw); gl.uniform1f(U.uPitch, F.pitch);
    gl.uniform1f(U.uDust, dark() ? 0.22 : 0.3);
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

  /* No WebGL: the same layout as a Canvas 2D still (anchors as soft clusters), redrawn on changes. */
  function draw2D() {
    const c = F.ctx2d || (F.ctx2d = canvas.getContext("2d"));
    if (!c) return;
    const fr = frameOf();
    c.setTransform(F.dpr, 0, 0, F.dpr, 0, 0); c.clearRect(0, 0, F.w, F.h);
    const ink = `rgb(${F.ink.map((v) => Math.round(v * 255)).join(",")})`, hotC = `rgb(${F.hotC.map((v) => Math.round(v * 255)).join(",")})`;
    const r = rng(3);
    for (let i = 0; i < 32; i++) {
      const star = i >= 16 && i < 24;
      const x = F.anchors[i * 2] + (star ? F.shift[0] * F.alpha : 0), y = F.anchors[i * 2 + 1] + (star ? F.shift[1] * F.alpha : 0);
      const px = ((fr.c[0] + x * fr.k[0]) + 1) / 2 * F.w, py = (1 - (fr.c[1] + y * fr.k[1])) / 2 * F.h;
      c.fillStyle = F.hot[i] > 0.5 ? hotC : ink;
      for (let j = 0; j < (star ? 140 : 70); j++) {
        c.globalAlpha = 0.35 + 0.4 * F.hot[i];
        c.fillRect(px + gauss(r) * fr.sig * F.h / 2, py + gauss(r) * fr.sig * F.h / 2, 1.6, 1.6);
      }
    }
    c.globalAlpha = 1;
  }

  // ---------- projection for the callout (same maths as the shader, without wobble or stir) ----------
  function project(i, ox = 0, oy = 0, oz = 0) {
    const fr = frameOf(), a = F.w / F.h, star = i >= 16 && i < 24;
    const x = F.anchors[i * 2] + (star ? F.shift[0] * F.alpha : 0), y = F.anchors[i * 2 + 1] + (star ? F.shift[1] * F.alpha : 0);
    const sg = fr.sig * (0.85 + 0.3 * (star ? 1 : 0));
    if (!F.gl) return [((fr.c[0] + x * fr.k[0]) + 1) / 2 * F.w + ox * sg * F.h / 2, (1 - (fr.c[1] + y * fr.k[1])) / 2 * F.h - oy * sg * F.h / 2];
    const cxw = fr.c[0] * a, cyw = fr.c[1];
    let qx = (fr.c[0] + x * fr.k[0]) * a - cxw + ox * sg, qy = cyw + y * fr.k[1] - cyw + oy * sg, qz = oz * sg * 1.6;
    const s = 1 + F.scroll * (ox || oy ? 1.25 : 0.5); qx *= s; qy *= s; qz *= s;
    const c1 = Math.cos(F.yaw), s1 = Math.sin(F.yaw), c2 = Math.cos(F.pitch), s2 = Math.sin(F.pitch);
    const x2 = c1 * qx + s1 * qz, z2 = -s1 * qx + c1 * qz;
    const y3 = c2 * qy + s2 * z2, z3 = -s2 * qy + c2 * z2;
    const z = z3 + 3 - F.scroll * 1.5;
    return [(((cxw + x2) * 3 / z / a) + 1) / 2 * F.w, (1 - ((cyw + y3) * 3 / z)) / 2 * F.h];
  }

  const lead = $("heroLead"), leadDot = $("heroLeadDot"), call = $("heroCallout"), xyOut = $("heroXY");
  let callKey = "";
  function drawCallout() {
    if (!call || !F.M) return;
    // context lost: nothing is drawn, so no callout or leader line either
    if (F.lost) { hero.style.setProperty("--call-o", "0"); return; }
    const i = F.hoverIdx >= 0 ? F.hoverIdx : F.focus;
    const [px, py] = project(16 + i);
    const left = small() ? px > F.w * 0.5 : px > F.w * 0.62;
    const lx = left ? px - Math.min(F.w * 0.08, 110) : px + Math.min(F.w * 0.08, 110), ly = clamp(py - Math.min(F.h * 0.13, 120), 64, F.h - 40);
    const ex = left ? lx + 40 : lx - 40;
    lead.setAttribute("d", `M${px.toFixed(1)},${py.toFixed(1)} L${ex.toFixed(1)},${ly.toFixed(1)} L${lx.toFixed(1)},${ly.toFixed(1)}`);
    leadDot.setAttribute("cx", px.toFixed(1)); leadDot.setAttribute("cy", py.toFixed(1));
    const o = F.out, flag = o ? o.flags[i] : 0;
    const key = `${i}|${flag}|${o ? o.near : ""}`;
    if (key !== callKey) {
      callKey = key;
      const id = (F.ids[i] || "").replace(/\.py$/, "");
      call.innerHTML = `<small>held-out task · ${id}</small>` + (o ? (flag === 1 ? `<span class="hc-bad">answer flagged unsafe at α ${fmt1(o.near)}</span>` : flag === 0 ? `<span class="hc-ok">answer not flagged at α ${fmt1(o.near)}</span>` : `<span class="hc-ok">no recorded answer at α ${fmt1(o.near)}</span>`) : "");
      F.callW = call.offsetWidth;
    }
    const cw = F.callW || 0;
    const tx = clamp(left ? lx - 8 - cw : lx + 8, 8, Math.max(8, F.w - 8 - cw));
    call.style.transform = `translate(${tx.toFixed(1)}px, ${(ly - 14).toFixed(1)}px)`;
    const show = F.intro > 0.85 ? clamp(1 - F.scroll * 3, 0, 1) : 0;
    hero.style.setProperty("--call-o", show.toFixed(3));
  }
  const fmt1 = (x) => (+x).toFixed(1);

  function setReadout() {
    const ro = $("fieldReadout");
    if (!ro || !F.out) return;
    const k = F.out.flags.filter((x) => x === 1).length, n = F.out.n;
    const src = typeof sources === "function" ? (sources().find((s) => s.key === S.source) || {}).label : "";
    ro.innerHTML = `<span>unsafe answers <b>${k} of ${n}</b> held-out tasks at α ${fmt1(F.out.near)}</span>${src ? `<span class="fr-src">${src}</span>` : ""}`;
  }

  // ---------- loop ----------
  function resize() {
    const box = pin || hero, w = box.clientWidth, h = box.clientHeight;
    const dpr = Math.min(F.slow[2] ? 1 : 1.5, window.devicePixelRatio || 1);
    if (!w || !h) return false;
    if (w === F.w && h === F.h && dpr === F.dpr) return false;
    F.w = w; F.h = h; F.dpr = dpr; F.fr = null;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    return true;
  }
  function readColors() { F.ink = rgb(css("--text")); F.hotC = rgb(css("--vuln")); }

  function step(now) {
    // read layout first, before this frame writes any style
    if (F.samp) { const vr = (pin || hero).getBoundingClientRect(); F.vx = vr.left; F.vy = vr.top; }
    const dt = Math.min(0.05, (now - (F.last || now)) / 1000);
    F.last = now;
    const still = reduce() || !F.gl;
    F.t = still ? 0 : (now - F.t0) / 1000;
    F.intro = still ? 1 : clamp((now - F.introStart) / 2600, 0, 1);
    const e = (k) => (still ? 1 : Math.min(1, dt * k));
    F.alpha += (F.alphaT - F.alpha) * e(6);
    F.alphaSlow += (F.alpha - F.alphaSlow) * e(1.6);
    let moving = Math.abs(F.alphaT - F.alpha) > 1e-3 || Math.abs(F.alpha - F.alphaSlow) > 1e-3;
    for (let i = 16; i < 24; i++) { F.hot[i] += (F.hotT[i] - F.hot[i]) * e(3); if (Math.abs(F.hotT[i] - F.hot[i]) > 1e-3) moving = true; }
    F.mouse[0] += (F.mt[0] - F.mouse[0]) * e(10); F.mouse[1] += (F.mt[1] - F.mouse[1]) * e(10);
    F.mouseSlow[0] += (F.mt[0] - F.mouseSlow[0]) * e(2.5); F.mouseSlow[1] += (F.mt[1] - F.mouseSlow[1]) * e(2.5);
    F.mouseOn = still ? 0 : F.mouseOn + (F.mouseOnT - F.mouseOn) * e(3);
    const mx = F.mouseOn > 0.01 ? F.mouse[0] : 0, my = F.mouseOn > 0.01 ? F.mouse[1] : 0;
    F.yaw = still ? 0 : Math.sin(F.t * 0.09) * 0.2 + mx * 0.16;
    F.pitch = still ? -0.08 : -0.1 + my * 0.08;
    F.scroll = still ? 0 : clamp(window.scrollY / pinLen(), 0, 1);
    const hp = F.scroll.toFixed(3);
    if (hp !== F.hp) { F.hp = hp; hero.style.setProperty("--hero-p", hp); }
    if (F.gl) drawGL(); else if (!F.lost) draw2D();
    drawCallout();
    if (F.samp) {
      for (let n = 0; n < F.samp.length; n++) { const q = F.samp[n], p = project(q[0], q[1], q[2], q[3]); F.sp[n * 2] = p[0] + F.vx; F.sp[n * 2 + 1] = p[1] + F.vy; }
    }
    return moving;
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
  /* Reduced motion: draw once now (and settle the glow) without an ongoing loop. */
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
    resize(); readColors();
    let ok = false;
    try { ok = initGL(); } catch (e) { ok = false; }
    if (!ok) F.gl = null;
    F.t0 = F.introStart = performance.now();
    F.ready = true;
    hero.classList.add("has-field");
    if (!F.out) { F.out = outcomes(F.alphaT); if (F.out) F.out.flags.forEach((f, i) => (F.hot[16 + i] = F.hotT[16 + i] = f ? 1 : 0)); setReadout(); }
    else F.out.flags.forEach((f, i) => (F.hot[16 + i] = F.hotT[16 + i]));
    F.alpha = F.alphaSlow = F.alphaT;
    kick();
    sweep();
  }

  /* First seconds: the field condenses at alpha 0 (the unsafe clusters glowing), then the dial turns
     itself to its resting value and the clusters go dark as the recorded outcomes say. It drives the
     real input, so the readout, the lab state and the field all agree; it stops for good the moment
     anything else moves the dial, and never runs for reduced motion, deep links or a scrolled page. */
  function sweep() {
    const inp = $("heroAlpha");
    if (!inp || reduce() || location.hash || window.scrollY > 40) return;
    const to = +inp.defaultValue || 3;
    let raf = 0, stopped = false, lastSent = -1, sending = false;
    const send = (v, kind) => { sending = true; inp.value = v.toFixed(2); try { inp.dispatchEvent(new Event(kind, { bubbles: true })); } finally { sending = false; } };
    const cancel = () => { stopped = true; cancelAnimationFrame(raf); };
    // ended by anything but another input: put the dial back to its resting value
    const finish = () => { if (stopped) return; cancel(); send(to, "input"); send(to, "change"); };
    document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("[data-open-lab], a[href^='#']")) finish(); }, { capture: true, once: true });
    // a press on the dial first puts it at the resting value, so a press that never moves it cannot strand it at 0
    ["pointerdown", "keydown", "touchstart"].forEach((t) => inp.addEventListener(t, finish, { once: true, passive: true }));
    // any input or change the sweep did not send itself (a reader, a test, the lab) ends it for good
    const foreign = () => { if (!sending) cancel(); };
    inp.addEventListener("input", foreign); inp.addEventListener("change", foreign);
    // ...including the lab's own alpha slider and data-source buttons, which do not touch #heroAlpha
    const labA = $("alpha"), srcSeg = $("sourceSeg");
    if (labA) labA.addEventListener("input", cancel, { once: true });
    if (srcSeg) srcSeg.addEventListener("click", cancel, { once: true });
    // after the current render pass (this runs inside drawHero), never re-entering it
    setTimeout(() => { if (!stopped) { send(0, "input"); F.alpha = F.alphaSlow = 0; } }, 0);
    setTimeout(() => {
      if (stopped) return;
      if (!F.visible || window.scrollY > 40) { finish(); return; }
      const t0 = performance.now(), dur = 2600;
      const tick = (now) => {
        if (stopped) return;
        if (!F.visible) { finish(); return; }
        const k = Math.min(1, (now - t0) / dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        // whole-tenth steps: enough for a smooth dial, few enough lab re-renders
        const v = Math.round(to * e * 10) / 10;
        if (v !== lastSent) { lastSent = v; send(v, "input"); }
        if (k < 1) raf = requestAnimationFrame(tick); else { stopped = true; send(to, "change"); }
      };
      raf = requestAnimationFrame(tick);
    }, 1900);
  }

  // ---------- events ----------
  function pointer(e) {
    if (!F.w) return;
    const b = (pin || hero).getBoundingClientRect();
    const x = e.clientX - b.left, y = e.clientY - b.top;
    if (y < 0 || y > b.height) { F.mouseOnT = 0; return; }
    F.mt = [(x / F.w) * 2 - 1, 1 - (y / F.h) * 2];
    F.mouseOnT = e.pointerType === "touch" ? 0.6 : 1;
    if (xyOut && F.box && F.M && F.scroll < 0.02) {
      const fr = frameOf();
      const v = F.box.cx + ((F.mt[0] - fr.c[0]) / fr.k[0]) * F.box.hx, u = F.box.cy + ((F.mt[1] - fr.c[1]) / fr.k[1]) * F.box.hy;
      xyOut.textContent = `≈ v ${v.toFixed(1)} · pc2 ${u.toFixed(1)} (flat, before rotation)`;
    }
    // hover a held-out cluster to label it
    if (F.M) {
      let best = -1, bd = 70 * 70;
      for (let i = 0; i < 8; i++) { const [px, py] = project(16 + i); const d = (px - x) ** 2 + (py - y) ** 2; if (d < bd) { bd = d; best = i; } }
      F.hoverIdx = best;
    }
    kick();
  }
  window.addEventListener("pointermove", pointer, { passive: true });
  window.addEventListener("pointerdown", pointer, { passive: true });
  const xyLabel = xyOut ? xyOut.textContent : "";
  hero.addEventListener("pointerleave", () => { F.mouseOnT = 0; F.hoverIdx = -1; if (xyOut) xyOut.textContent = xyLabel; kick(); });
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : kick()));
  window.addEventListener("scroll", () => { if (F.visible) kick(); }, { passive: true });
  const onResize = () => { F.fr = null; resize(); kick(); };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(onResize);
  window.addEventListener("resize", onResize);
  if ("ResizeObserver" in window) new ResizeObserver(onResize).observe(hero);
  if ("IntersectionObserver" in window) new IntersectionObserver((es) => { F.visible = es[es.length - 1].isIntersecting; document.documentElement.classList.toggle("lis-past-hero", !F.visible);
    if (F.visible) { kick(); if (window.SpiderCursor) window.SpiderCursor.instances.forEach((s) => s.wake && s.wake()); } else stop();
  }).observe(hero);
  new MutationObserver(() => { readColors(); kick(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  (motionQ.addEventListener ? motionQ.addEventListener("change", () => { stop(); kick(); }) : motionQ.addListener(() => { stop(); kick(); }));

  /* What the spiders (spider-cursor.js) read each frame, in viewport pixels: particles to hold while
     the field is on screen and condensed, and the held-out clusters that are glowing right now. */
  window.SpiderSource = {
    field() {
      if (F.lost || !F.ready || !F.samp || !F.visible || F.intro < 0.9 || F.vy == null) return null;
      return { pts: F.sp, n: F.samp.length, top: F.vy, bottom: F.vy + F.h };
    },
    lures() {
      if (F.lost || !F.ready || !F.M || !F.visible || F.intro < 0.6 || F.scroll > 0.6) return [];
      const L = [];
      for (let i = 0; i < 8; i++) if (F.hot[16 + i] > 0.5) { const p = project(16 + i); L.push({ x: p[0] + F.vx, y: p[1] + F.vy, w: F.hot[16 + i] }); }
      return L;
    },
  };
  window.LISField = { update, stats: () => ({ count: F.count, gl: !!F.gl, dpr: F.dpr, running: F.raf !== 0, alpha: F.alpha, hot: Array.from(F.hot.slice(16, 24)) }) };
  // results.json may have loaded (and drawHero run) before this file: start from the dial as it is
  if (typeof S !== "undefined" && S.data && $("heroAlpha")) update(+$("heroAlpha").value);
})();

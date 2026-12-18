/* Spider cursor: two line-drawn "spiders" whose legs reach for the nearest
   points of a random dot field and follow the pointer.

   Port of the 21st.dev "spider cursor" community component (21st.dev lists its
   licence as unknown), which reproduces the CodePen pen by strangerintheq.
   Public CodePen pens are MIT licensed (blog.codepen.io/documentation/licensing):

   Copyright (c) strangerintheq (https://codepen.io/strangerintheq/pen/QWmPzja)
   Permission is hereby granted, free of charge, to any person obtaining a copy of
   this software and associated documentation files (the "Software"), to deal in
   the Software without restriction, including without limitation the rights to
   use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
   the Software, and to permit persons to whom the Software is furnished to do so,
   subject to the following conditions: The above copyright notice and this
   permission notice shall be included in all copies or substantial portions of
   the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
   EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
   EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR
   OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
   FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
   THE SOFTWARE.

   Changes from the original: transparent background drawn in the element's CSS
   `color` (so it sits behind content and follows the theme), sized to its
   container with devicePixelRatio (max 2), pointer and touch coordinates relative
   to the container, idle wandering when there is no pointer, paused off-screen
   and in hidden tabs, lighter settings on small or low-end devices, one static
   frame for prefers-reduced-motion, cancelled animation frame on destroy.
   On this site the host is a fixed layer over the whole viewport (nothing clips
   them). While the page is past the landing (html.lis-park, set by hero-field.js)
   the spiders stop following the pointer and walk to their own spot at the left
   and right edges, where they hold nearby dots with a small idle twitch; back in
   the landing they follow the pointer again.

   Usage: <div data-spider-cursor></div> (auto-mounted), or
   window.SpiderCursor.mount(element) which returns { destroy }. */
"use strict";
(function () {
  const { sin, cos, PI, hypot, min, max, random } = Math;
  const rnd = (x = 1, dx = 0) => random() * x + dx;
  const lerp = (a, b, t) => a + (b - a) * t;
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  function noise(x, y, t = 101) {
    const w0 = sin(0.3 * x + 1.4 * t + 2.0 + 2.5 * sin(0.4 * y + -1.3 * t + 1.0));
    const w1 = sin(0.2 * y + 1.5 * t + 2.8 + 2.3 * sin(0.5 * x + -1.2 * t + 0.5));
    return w0 + w1;
  }

  /** @param {HTMLElement} host  @param {{points?: number, segments?: number}} [opts] */
  function mount(host, opts = {}) {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduce = motionQuery.matches;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const lowEnd = (navigator.hardwareConcurrency || 8) <= 4 || coarse || host.clientWidth < 640;
    const POINTS = opts.points || (lowEnd ? 180 : 333);
    // 100 segments per leg in the original; 60 is indistinguishable at this size.
    const SEGMENTS = opts.segments || (lowEnd ? 40 : 60);
    const LEGS = 9;
    const IDLE_MS = 4000;

    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.setAttribute("role", "presentation");
    canvas.style.cssText = "display:block;width:100%;height:100%;pointer-events:none";
    host.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) { canvas.remove(); return { destroy() {} }; }

    let w = 0, h = 0, dpr = 1, ink = "#fff";
    // Pixel-ratio ceiling. Starts at the device ratio (max 2) and steps down if
    // frames run long, since filling hundreds of dots at 2x is the main cost.
    let dprCap = 2;
    let raf = 0, visible = true, lastInput = -Infinity, destroyed = false;
    let lastT = 0, slowSum = 0, slowN = 0, slowRuns = 0;
    const startedAt = performance.now();
    /** Last pointer position in client coordinates, mapped to the host once per frame. */
    let pending = null;
    /**
     * @typedef {{x:number, y:number, len:number, r:number}} Pt
     * @typedef {{follow(x:number, y:number):void, rescale(sx:number, sy:number):void,
     *   move(t:number):void, reach(legs:Path2D|null):void, dots(path:Path2D):void,
     *   pos():{x:number, y:number}, nudge(dx:number, dy:number):void}} Spider
     */
    /** @type {Spider[]} */
    let spiders = [];
    const feet = many(LEGS, (i) => ({ x: cos((i / LEGS) * PI * 2), y: sin((i / LEGS) * PI * 2) }));

    // Keeping the two spiders apart (all distances scale with the hero width):
    // each follows the pointer plus its own offset on the opposite side of a
    // slowly turning circle, and a soft push separates them if they get close.
    const APART = 0.15;      // nominal distance between the spiders, x hero width
    const MIN_APART = 0.1;   // the push starts below this distance, x hero width
    const ORBIT = 0.25;      // turn rate of the offset circle, radians per second

    /* Parking past the landing: each spider has its own edge spot, partly off-screen, at different
       heights so they never line up, well clear of the text column. */
    const root = document.documentElement;
    const parkedNow = () => root.classList.contains("lis-park");
    let park = parkedNow() ? 1 : 0; // eased 0..1
    const spot = (i) => {
      const edge = w < 640 ? 4 : max(6, w * 0.006);
      return { x: i ? w - edge : edge, y: h * (i ? 0.7 : 0.34) };
    };
    let twitchAt = 0;
    let moved = 1, settled = 0, nap = 0, lastFrameT = 0;

    // As in the original, each spider owns its own dot field.
    /** @param {number} index */
    function spawn(index) {
      /** @type {Pt[]} */
      const pts = many(POINTS, () => ({ x: rnd(w), y: rnd(h), len: 0, r: 0 }));
      const seed = rnd(100);
      let tx = rnd(w), ty = rnd(h);
      let x = rnd(w), y = rnd(h);
      const kx = rnd(0.5, 0.5), ky = rnd(0.5, 0.5);
      // Wobble around the target; 50-100 px at 1440 px in the original, now
      // proportional so phones look the same, and a little smaller so the
      // wobble cannot cancel the separation.
      const walk = { x: rnd(0.025, 0.025), y: rnd(0.025, 0.025) };
      const rScale = rnd(100, 150);
      return {
        follow(nx, ny) { tx = nx; ty = ny; },
        pos() { return { x, y }; },
        place(nx, ny) { x = tx = nx; y = ty = ny; },
        nudge(dx, dy) { x = max(0, min(w, x + dx)); y = max(0, min(h, y + dy)); },
        rescale(sx, sy) {
          tx *= sx; ty *= sy; x *= sx; y *= sy;
          for (const p of pts) { p.x *= sx; p.y *= sy; }
        },
        dots(path) {
          for (const pt of pts) {
            const r = pt.r;
            // Sub-pixel dots look the same as squares and are much cheaper to fill.
            if (r < 0.75) path.rect(pt.x - r, pt.y - r, r * 2, r * 2);
            else { path.moveTo(pt.x + r, pt.y); path.arc(pt.x, pt.y, r, 0, PI * 2); }
          }
        },
        /** Moves the spider one frame toward its target. */
        move(t, k = 1) {
          const a = t * ORBIT + index * PI;
          const off = (APART / 2) * w * (1 - park);
          const wob = 1 - park;
          const fx = tx + cos(a) * off + cos(t * kx + seed) * walk.x * w * wob;
          const fy = ty + sin(a) * off + sin(t * ky + seed) * walk.y * w * wob;
          // Same easing as the original, but capped both ways so a far pointer
          // to the left or above cannot make the spider jump.
          // k: frames' worth of time since the last frame (1 at 60 fps), so slow devices keep the pace
          const step = (w / 100) * k;
          x += max(-step, min(step, ((fx - x) / 10) * k));
          y += max(-step, min(step, ((fy - y) / 10) * k));
        },
        /** Updates the dot field and appends the legs to the current path. */
        reach(legs) {
          const r = w / rScale;
          let i = 0;
          for (const pt of pts) {
            const len = hypot(pt.x - x, pt.y - y);
            let pr = min(2, w / len / 5);
            const increasing = len < (w / 10) * (1 - 0.5 * park) && i++ < 8;
            if (increasing) pr *= 1.5;
            pt.r = pr;
            pt.len = max(0, min(pt.len + (increasing ? 0.1 : -0.1), 1));
            if (!legs) continue;
            if (pt.len) {
              const k = pt.len * pt.len;
              for (const f of feet) {
                const x1 = x + f.x * r, y1 = y + f.y * r;
                line(legs, lerp(x1, pt.x, k), lerp(y1, pt.y, k), x1, y1);
              }
            }
          }
        },
      };
    }

    function line(path, x0, y0, x1, y1) {
      path.moveTo(x0, y0);
      for (let s = 1; s <= SEGMENTS; s++) {
        const i = s / SEGMENTS;
        const x = lerp(x0, x1, i), y = lerp(y0, y1, i);
        const k = noise(x / 5 + x0, y / 5 + y0) * 2;
        path.lineTo(x + k, y + k);
      }
    }

    function readInk() { ink = getComputedStyle(canvas).color || "#fff"; }

    function resize() {
      const nw = host.clientWidth, nh = host.clientHeight;
      const nd = min(dprCap, window.devicePixelRatio || 1);
      if (!nw || !nh) return false;
      if (nw === w && nh === h && nd === dpr) return false;
      if (w && h) {
        const sx = nw / w, sy = nh / h;
        spiders.forEach((s) => s.rescale(sx, sy));
      }
      w = nw; h = nh; dpr = nd;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      // The field is created on the first non-zero size (the host may start hidden).
      if (!spiders.length) spiders = many(2, spawn);
      return true;
    }

    resize();
    readInk();

    function frame(t, draw = true) {
      if (!spiders.length && !resize()) return;
      park += ((parkedNow() ? 1 : 0) - park) * (draw && !reduce ? 0.06 : 1);
      if (parkedNow()) {
        // past the landing: ignore the pointer, hold the edge spot with a small twitch now and then
        pending = null;
        const now = performance.now();
        if (now > twitchAt) {
          twitchAt = now + 1400 + random() * 1800;
          spiders.forEach((s, i) => { const p = spot(i); s.follow(p.x + rnd(16, -8), p.y + rnd(24, -12)); });
        }
      } else if (pending) {
        // Map to the host here, once per frame, rather than reading layout on
        // every pointer event. The host is the whole viewport, so nothing is clipped.
        const b = host.getBoundingClientRect();
        const px = max(0, min(w, pending.x - b.left)), py = max(0, min(h, pending.y - b.top));
        spiders.forEach((s) => s.follow(px, py));
        pending = null;
      }
      // Idle: no pointer for a while, so pick a fresh spot to wander to.
      else if (performance.now() - lastInput > IDLE_MS && random() < 0.006) {
        spiders.forEach((s) => s.follow(rnd(w), rnd(h)));
      }
      const legs = draw ? new Path2D() : null;
      const before = spiders.map((s) => s.pos());
      const k = lastFrameT ? max(1, min(4, (t - lastFrameT) / 16.7)) : 1;
      lastFrameT = t;
      spiders.forEach((s) => s.move(t / 1000, k));
      moved = spiders.reduce((m, s, i) => { const p = s.pos(); return m + Math.abs(p.x - before[i].x) + Math.abs(p.y - before[i].y); }, 0);
      separate();
      spiders.forEach((s) => s.reach(legs));
      if (!legs) return;
      const dots = new Path2D();
      spiders.forEach((s) => s.dots(dots));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.stroke(legs);
      ctx.fill(dots);
    }

    // Soft push: if the spiders are closer than MIN_APART, move each a third of
    // the overlap away from the other, so they ease apart over a few frames.
    function separate() {
      const [a, b] = spiders;
      if (!a || !b) return;
      const pa = a.pos(), pb = b.pos();
      let dx = pb.x - pa.x, dy = pb.y - pa.y;
      let d = hypot(dx, dy);
      const minD = MIN_APART * w;
      if (d >= minD) return;
      if (d < 1e-3) { dx = 1; dy = 0; d = 1; } // exactly on top: push sideways
      const push = ((minD - d) / 3) / d;
      a.nudge(-dx * push, -dy * push);
      b.nudge(dx * push, dy * push);
    }

    function loop(t) {
      raf = 0;
      // Zoom or moving to another display can change the ratio without a resize.
      if (min(dprCap, window.devicePixelRatio || 1) !== dpr) resize();
      frame(t);
      adapt(t);
      // parked and still: sleep until the next twitch instead of redrawing an unchanged frame
      settled = parkedNow() && park > 0.99 && moved < 0.3 ? settled + 1 : 0;
      const wait = twitchAt - performance.now();
      if (settled > 8 && wait > 50) { settled = 0; lastT = 0; lastFrameT = 0; nap = setTimeout(() => { nap = 0; schedule(); }, wait); return; }
      schedule();
    }
    // Average the frame interval over 30 frames; after two slow windows in a
    // row (under ~45 fps), lower the pixel ratio by half a step (2 -> 1.5 -> 1).
    // The first 2 s are skipped so page-load jank does not count.
    function adapt(t) {
      const dt = t - lastT;
      lastT = t;
      if (dt <= 0 || dt > 250) return; // first frame or resumed after a pause
      if (performance.now() - startedAt < 2000) return;
      slowSum += dt; slowN++;
      if (slowN < 30) return;
      const avg = slowSum / slowN;
      slowSum = 0; slowN = 0;
      slowRuns = avg > 22 ? slowRuns + 1 : 0;
      // Very slow (under 30 fps): go straight to 1x.
      if (slowRuns >= 2 && dpr > 1) { slowRuns = 0; dprCap = avg > 33 ? 1 : max(1, dpr - 0.5); resize(); }
    }
    function schedule() {
      if (destroyed || reduce || raf || nap || !visible || document.hidden) return;
      raf = requestAnimationFrame(loop);
    }
    function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; lastT = 0; lastFrameT = 0; slowSum = 0; slowN = 0; }
    function wake() { if (nap) { clearTimeout(nap); nap = 0; } schedule(); }

    function staticFrame() {
      if (parkedNow()) { park = 1; spiders.forEach((s, i) => { const p = spot(i); s.place(p.x, p.y); }); }
      // Let the legs settle (len grows 0.1 per tick), then paint once.
      for (let i = 0; i < 30; i++) frame(i * 16, false);
      frame(30 * 16);
    }

    function toLocal(cx, cy) {
      lastInput = performance.now();
      pending = { x: cx, y: cy };
      if (nap && !parkedNow()) wake();
    }
    const onPointer = (e) => toLocal(e.clientX, e.clientY);
    const onTouch = (e) => { const t = e.touches[0]; if (t) toLocal(t.clientX, t.clientY); };
    const onVisibility = () => (document.hidden ? stop() : schedule());
    const onResize = () => { if (resize()) { if (reduce) staticFrame(); else wake(); } };
    const onMotionPref = () => {
      reduce = motionQuery.matches;
      if (reduce) { stop(); staticFrame(); } else schedule();
    };
    // Old Safari only has addListener/removeListener on MediaQueryList.
    const listen = (mq, fn) => (mq.addEventListener ? mq.addEventListener("change", fn) : mq.addListener(fn));
    const unlisten = (mq, fn) => (mq.removeEventListener ? mq.removeEventListener("change", fn) : mq.removeListener(fn));
    // Zoom or a move to another display changes the pixel ratio, sometimes with
    // no resize event; a resolution query fires once when it changes.
    let dprQuery = null;
    const onDpr = () => { unlisten(dprQuery, onDpr); onResize(); watchDpr(); };
    function watchDpr() {
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      listen(dprQuery, onDpr);
    }

    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("touchstart", onTouch, { passive: true });
    window.addEventListener("touchmove", onTouch, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    listen(motionQuery, onMotionPref);
    watchDpr();

    const ro = "ResizeObserver" in window ? new ResizeObserver(onResize) : null;
    if (ro) ro.observe(host);
    const io = "IntersectionObserver" in window
      ? new IntersectionObserver((es) => {
        visible = es[es.length - 1].isIntersecting;
        if (visible) { onResize(); schedule(); } else stop();
      })
      : null;
    if (io) io.observe(host);
    // Theme switches change the CSS colour; re-read it when <html> attributes change.
    let wasParked = parkedNow();
    const mo = new MutationObserver(() => {
      readInk();
      const p = parkedNow();
      if (p !== wasParked) { wasParked = p; twitchAt = 0; if (!p) spiders.forEach((s) => s.follow(w * 0.5, h * 0.45)); if (!reduce) wake(); }
      if (reduce) staticFrame(); else wake();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });

    if (reduce) staticFrame(); else schedule();

    const api = {
      running: () => raf !== 0,
      /** Spider centres in host pixels, plus the host width (for tests). */
      positions: () => ({ w, spiders: spiders.map((sp) => sp.pos()) }),
      destroy() {
        destroyed = true;
        stop();
        if (nap) { clearTimeout(nap); nap = 0; }
        window.removeEventListener("resize", onResize);
        unlisten(motionQuery, onMotionPref);
        unlisten(dprQuery, onDpr);
        const at = instances.indexOf(api);
        if (at >= 0) instances.splice(at, 1);
        if (host.__spider === api) delete host.__spider;
        window.removeEventListener("pointermove", onPointer);
        window.removeEventListener("pointerdown", onPointer);
        window.removeEventListener("touchstart", onTouch);
        window.removeEventListener("touchmove", onTouch);
        document.removeEventListener("visibilitychange", onVisibility);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
        mo.disconnect();
        canvas.remove();
      },
    };
    return api;
  }

  const instances = [];
  function autoMount() {
    document.querySelectorAll("[data-spider-cursor]").forEach((el) => {
      if (!el.__spider) { el.__spider = mount(el); instances.push(el.__spider); }
    });
  }
  window.SpiderCursor = { mount, instances };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
  else autoMount();
})();

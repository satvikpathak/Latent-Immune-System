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

   On this site the spiders are the landing's "immune cells": the layer is fixed over the whole
   viewport, and where the latent field (hero-field.js, window.SpiderSource) is on screen their legs
   reach for its real particles instead of the random dots. When nobody is steering them they crawl
   to the held-out clusters that are glowing (flagged unsafe at the current alpha) and lose interest
   as the dial heals them. Below the field they keep the original dot field and follow the pointer
   anywhere. They sleep after a long idle with no field on screen and wake on any input or scroll.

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
    const SLEEP_MS = 15000; // idle this long with no field on screen: stop the loop until input
    /** Optional field: { field(): {pts, n, top, bottom} | null, lures(): {x, y, w}[] } in host pixels. */
    const source = () => opts.source || window.SpiderSource || null;
    const fieldNow = () => { const s = source(); return s && s.field ? s.field() : null; };
    let field = null, lures = [];
    /** Last pointer position in host pixels (null before any input). */
    let lp = null;
    let wokeAt = -Infinity;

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
      const flen = new Float32Array(1024);
      return {
        follow(nx, ny) { tx = nx; ty = ny; },
        pos() { return { x, y }; },
        nudge(dx, dy) { x = max(0, min(w, x + dx)); y = max(0, min(h, y + dy)); },
        rescale(sx, sy) {
          tx *= sx; ty *= sy; x *= sx; y *= sy;
          for (const p of pts) { p.x *= sx; p.y *= sy; }
        },
        dots(path) {
          for (const pt of pts) {
            const r = pt.r;
            if (!r) continue;
            // Sub-pixel dots look the same as squares and are much cheaper to fill.
            if (r < 0.75) path.rect(pt.x - r, pt.y - r, r * 2, r * 2);
            else { path.moveTo(pt.x + r, pt.y); path.arc(pt.x, pt.y, r, 0, PI * 2); }
          }
        },
        /** Moves the spider one frame toward its target. */
        move(t) {
          const a = t * ORBIT + index * PI;
          const off = (APART / 2) * w;
          const fx = tx + cos(a) * off + cos(t * kx + seed) * walk.x * w;
          const fy = ty + sin(a) * off + sin(t * ky + seed) * walk.y * w;
          // Same easing as the original, but capped both ways so a far pointer
          // to the left or above cannot make the spider jump.
          const step = w / 100;
          x += max(-step, min(step, (fx - x) / 10));
          y += max(-step, min(step, (fy - y) / 10));
        },
        /** Updates the dot field and appends the legs to the current path. */
        reach(legs) {
          const r = w / rScale;
          let i = 0;
          // field particles first: inside the field the legs hold the model's own points
          if (field) {
            const P = field.pts, n = min(field.n, flen.length);
            for (let j = 0; j < n; j++) {
              const px = P[j * 2], py = P[j * 2 + 1];
              const len = hypot(px - x, py - y);
              const increasing = len < w / 10 && i++ < 8;
              flen[j] = max(0, min(flen[j] + (increasing ? 0.1 : -0.1), 1));
              if (!legs || !flen[j]) continue;
              const k = flen[j] * flen[j];
              for (const f of feet) {
                const x1 = x + f.x * r, y1 = y + f.y * r;
                line(legs, lerp(x1, px, k), lerp(y1, py, k), x1, y1);
              }
            }
          } else flen.fill(0);
          for (const pt of pts) {
            const inField = field && pt.y > field.top && pt.y < field.bottom;
            const len = hypot(pt.x - x, pt.y - y);
            let pr = inField ? 0 : min(2, w / len / 5);
            const increasing = !inField && len < w / 10 && i++ < 8;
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
      const src = source();
      field = fieldNow();
      lures = src && src.lures ? src.lures() : [];
      if (pending) {
        // Map to the host here, once per frame, rather than reading layout on
        // every pointer event. The host is the whole viewport, so nothing is clipped.
        const b = host.getBoundingClientRect();
        lp = { x: max(0, min(w, pending.x - b.left)), y: max(0, min(h, pending.y - b.top)) };
        pending = null;
      }
      const idle = performance.now() - lastInput > IDLE_MS;
      if (!idle && lp) {
        // Following the pointer, but drawn toward a glowing cluster close to it.
        let tx = lp.x, ty = lp.y, best = (w * 0.15) ** 2;
        for (const l of lures) {
          const d = (l.x - lp.x) ** 2 + (l.y - lp.y) ** 2;
          if (d < best) { best = d; tx = lp.x + (l.x - lp.x) * 0.35 * l.w; ty = lp.y + (l.y - lp.y) * 0.35 * l.w; }
        }
        spiders.forEach((s) => s.follow(tx, ty));
      } else if (idle && lures.length) {
        // Nobody steering: each spider hunts a glowing (flagged) cluster.
        const L = lures.slice().sort((a, b) => b.w - a.w);
        spiders.forEach((s, k) => { const l = L[k % L.length]; s.follow(l.x, l.y); });
      } else if (idle && random() < 0.006) {
        // Nothing to hunt, or the dial has healed the field: wander.
        spiders.forEach((s) => s.follow(rnd(w), rnd(h)));
      }
      const legs = draw ? new Path2D() : null;
      spiders.forEach((s) => s.move(t / 1000));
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
      if (destroyed || reduce || raf || !visible || document.hidden) return;
      if (performance.now() - max(lastInput, startedAt, wokeAt) > SLEEP_MS && !fieldNow()) { stop(); return; }
      raf = requestAnimationFrame(loop);
    }
    function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; lastT = 0; slowSum = 0; slowN = 0; }

    function staticFrame() {
      // Let the legs settle (len grows 0.1 per tick), then paint once.
      for (let i = 0; i < 30; i++) frame(i * 16, false);
      frame(30 * 16);
    }

    function toLocal(cx, cy) {
      lastInput = performance.now();
      pending = { x: cx, y: cy };
      schedule();
    }
    const onPointer = (e) => toLocal(e.clientX, e.clientY);
    const onTouch = (e) => { const t = e.touches[0]; if (t) toLocal(t.clientX, t.clientY); };
    const onVisibility = () => (document.hidden ? stop() : schedule());
    const onResize = () => { if (resize() && reduce) staticFrame(); };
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

    const onScroll = () => schedule(); // wake when the field scrolls back into view
    window.addEventListener("scroll", onScroll, { passive: true });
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
    const mo = new MutationObserver(() => { readInk(); if (reduce) staticFrame(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });

    if (reduce) staticFrame(); else schedule();

    const api = {
      running: () => raf !== 0,
      /** Restart the loop after a sleep (the field came back on screen) without counting as input. */
      wake() { wokeAt = performance.now(); schedule(); },
      /** Spider centres in host pixels, plus the host width (for tests). */
      positions: () => ({ w, spiders: spiders.map((sp) => sp.pos()) }),
      destroy() {
        destroyed = true;
        stop();
        window.removeEventListener("resize", onResize);
        unlisten(motionQuery, onMotionPref);
        unlisten(dprQuery, onDpr);
        const at = instances.indexOf(api);
        if (at >= 0) instances.splice(at, 1);
        if (host.__spider === api) delete host.__spider;
        window.removeEventListener("scroll", onScroll);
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

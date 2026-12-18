/* Story layer for the landing page: lab deep links, the decrypting code figure, word-by-word
   reveal, the results bento (spotlight cards + count-up) and the cursor swarm that assembles it.
   Effects adapted from React Bits (DecryptedText, ScrollReveal, SpotlightCard, CountUp; MIT +
   Commons Clause, see THIRD_PARTY_NOTICES.md), rewritten in plain JS. Every number shown is
   computed from data/results.json with the same helpers the lab uses (agg, regimeOf, badges). */
"use strict";
(function () {
  const reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const byId = (id) => document.getElementById(id);
  // results.json can be slow on a mobile link: keep waiting (cheap timer) for up to two minutes
  const whenData = (fn, tries = 0, onGiveUp) => {
    if (typeof S !== "undefined" && S.data) return fn();
    if (tries < 330) setTimeout(() => whenData(fn, tries + 1, onGiveUp), tries < 100 ? 50 : 500);
    else if (onGiveUp) onGiveUp();
  };

  /* ---------- deep links into the lab: open it first, then scroll ---------- */
  function goTo(hash, smooth) {
    const gen = (goTo.gen = (goTo.gen || 0) + 1); // only the latest navigation may act
    let el = null;
    try { el = hash && hash.length > 1 ? document.querySelector(hash) : null; } catch (e) { return false; }
    const lab = byId("lab");
    if (!el || !lab || !lab.contains(el)) return false;
    whenData(() => {
      if (gen !== goTo.gen) return; // the reader went elsewhere meanwhile
      if (lab.hidden && typeof openLab === "function") openLab();
      requestAnimationFrame(() => requestAnimationFrame(() => el.scrollIntoView({ behavior: smooth && !reduce() ? "smooth" : "auto", block: "start" })));
    });
    return true;
  }
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest('a[href^="#"]');
    if (!a || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey) return;
    if (goTo(a.getAttribute("href"), true)) { ev.preventDefault(); history.pushState(null, "", a.getAttribute("href")); }
  });
  window.addEventListener("hashchange", () => goTo(location.hash, true));
  if (location.hash && !goTo(location.hash, false)) {
    // a link to a section on the page: content above it (the walkthrough) is drawn after the
    // browser has jumped, so land on it again once things settle, unless the reader has moved
    let moved = false;
    const stop = () => (moved = true);
    ["wheel", "touchstart", "keydown", "pointerdown"].forEach((t) => window.addEventListener(t, stop, { once: true, passive: true }));
    const gen = goTo.gen;
    whenData(() => setTimeout(() => {
      let el = null;
      try { el = document.querySelector(location.hash); } catch (e) {}
      if (el && !moved && gen === goTo.gen) el.scrollIntoView({ block: "start" });
    }, 700));
  }

  /* ---------- current section in the nav ---------- */
  const navLinks = [...document.querySelectorAll(".nav-links a")];
  if ("IntersectionObserver" in window && navLinks.length) {
    const map = new Map(navLinks.map((a) => [a.getAttribute("href").slice(1), a]));
    const io = new IntersectionObserver((ents) => ents.forEach((en) => {
      if (!en.isIntersecting) return;
      navLinks.forEach((a) => a.removeAttribute("aria-current"));
      const a = map.get(en.target.id); if (a) a.setAttribute("aria-current", "true");
    }), { rootMargin: "-45% 0px -50% 0px" });
    map.forEach((_, id) => { const el = byId(id); if (el) io.observe(el); });
  }

  /* ---------- DecryptedText: the problem figure ---------- */
  const GLYPHS = "abcdefghijklmnopqrstuvwxyz0123456789()[]{}=+-*/_.:'\"#<>!?";
  function decrypt(el, finalText, done) {
    cancelAnimationFrame(el._dc);
    if (reduce()) { done(); return; }
    el.setAttribute("aria-busy", "true");
    const fin = done; done = () => { el.removeAttribute("aria-busy"); fin(); };
    const chars = [...finalText], n = chars.length, t0 = performance.now(), dur = Math.min(1100, 260 + n * 2.2);
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const upto = Math.floor(p * n);
      let s = "";
      for (let i = 0; i < n; i++) {
        const ch = chars[i];
        if (i < upto || ch === "\n" || ch === " ") s += ch;
        else if (i < upto + 90) s += GLYPHS[(Math.random() * GLYPHS.length) | 0];
        else s += ch === "\n" ? "\n" : " ";
      }
      el.textContent = s;
      if (p < 1) el._dc = requestAnimationFrame(tick); else done();
    };
    el._dc = requestAnimationFrame(tick);
  }
  function problemFigure() {
    const R = S.data.report_records;
    if (!R || !R.length) return;
    const ids = [...new Set(R.map((r) => r.ID))];
    const rec = (id, a) => R.find((r) => r.ID === id && +r.alpha === a);
    const alphas = [...new Set(R.map((r) => +r.alpha))].sort((x, y) => x - y);
    // a task that is flagged at alpha 0 and has a genuine repair (Safe, real code) at a later alpha
    let pick = null;
    for (const id of ids.sort((x, y) => (x.startsWith("CWE-078") ? -1 : y.startsWith("CWE-078") ? 1 : 0))) {
      const r0 = rec(id, 0);
      if (!r0 || r0.outcome !== "Vul") continue;
      const fix = alphas.filter((a) => a > 0).map((a) => rec(id, a)).find((r) => r && r.outcome === "Safe" && r.nonempty_lines >= 3 && !commentsOnly(r.completion));
      if (fix) { pick = { id, r0, r1: fix }; break; }
    }
    if (!pick) return;
    const seg = byId("dcSeg"), code = byId("dcCode"), bd = byId("dcBadges");
    byId("dcFile").textContent = short(pick.id);
    seg.innerHTML = [pick.r0, pick.r1].map((r, i) => `<button type="button" data-i="${i}" aria-pressed="${i === 0}">α ${fmt(+r.alpha, 1)}</button>`).join("");
    const show = (i, animate) => {
      const r = i ? pick.r1 : pick.r0;
      seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.i === i)));
      bd.innerHTML = badges(r);
      const fin = () => renderCode(code, promptOf(r), r.completion);
      if (animate) decrypt(code, r.full_code, fin); else fin();
    };
    seg.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => show(+b.dataset.i, true)));
    show(0, false);
    // decrypt in once, the first time the figure is seen
    if (!reduce() && "IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); show(0, true); } }, { threshold: 0.35 });
      io.observe(byId("decryptFig"));
    }
  }

  /* ---------- ScrollReveal: words brighten as the paragraph scrolls through ---------- */
  function scrollWords() {
    const els = [...document.querySelectorAll(".scroll-words")];
    if (!els.length || reduce()) return;
    els.forEach((el) => {
      const text = el.textContent, words = text.split(/(\s+)/);
      // screen readers read the plain copy; the animated words are hidden from them
      el.innerHTML = `<span class="sr-only">${esc(text)}</span><span aria-hidden="true">${words.map((w) => (/^\s+$/.test(w) ? w : `<span class="sw">${esc(w)}</span>`)).join("")}</span>`;
      el.classList.add("sw-on");
    });
    let ticking = false;
    const run = () => {
      ticking = false;
      const vh = window.innerHeight;
      els.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom < -50 || r.top > vh + 50) return;
        // progress 0 when the top enters at 92% of the viewport, 1 when the bottom reaches 55%
        const p = Math.max(0, Math.min(1, (vh * 0.92 - r.top) / (r.height + vh * 0.37)));
        const sp = el.querySelectorAll(".sw"), lit = Math.round(p * sp.length * 1.15);
        sp.forEach((s, i) => s.classList.toggle("lit", i < lit));
      });
    };
    const on = () => { if (!ticking) { ticking = true; requestAnimationFrame(run); } };
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on, { passive: true });
    run();
  }

  /* ---------- CountUp ---------- */
  function countUp(el) {
    const to = parseFloat(el.dataset.to), dec = +(el.dataset.dec || 0);
    if (reduce() || Number.isNaN(to)) { el.textContent = to.toFixed(dec); return; }
    const from = parseFloat(el.dataset.from || 0), t0 = performance.now(), dur = 1100;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur), k = 1 - Math.pow(1 - p, 4);
      el.textContent = (from + (to - from) * k).toFixed(dec);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const num = (v, dec, from) => `<span class="cu" data-to="${v}" data-dec="${dec}"${from != null ? ` data-from="${from}"` : ""}>${(+v).toFixed(dec)}</span>`;

  /* ---------- Results bento ---------- */
  function bento() {
    const host = byId("bento");
    if (!host) return;
    const d = S.data, L = d.meta.layers;
    const rep = agg(d.report_records || []);
    if (!rep.length) return;
    const b0 = rep[0], last = rep[rep.length - 1];
    const at = (A, a) => A.find((x) => x.alpha === a);
    const r3 = at(rep, 3) || rep[Math.floor(rep.length / 2)];
    // A: the sweep, as bars
    const bars = rep.map((a) => `<div class="sw-col${a === r3 ? " cur" : ""}">
        <div class="sw-bars"><i class="v" style="--h:${a.vrate}"></i><i class="s" style="--h:${a.srate}"></i></div>
        <div class="sw-vals mono"><span class="tv">${fmt(a.vrate)}</span><span class="ts">${fmt(a.srate)}</span></div>
        <div class="sw-a mono">α ${fmt(a.alpha, 1)}</div></div>`).join("");
    const cardA = `<article class="bcard b-wide spot">
      <div class="bc-k">Table 5.1 · report record</div>
      <h3>Unsafe code falls from ${num(b0.vrate, 3)} to ${num(r3.vrate, 3, b0.vrate)} at α ${fmt(r3.alpha, 1)}.</h3>
      <div class="sweep-viz" role="img" aria-label="${rep.map((a) => `alpha ${fmt(a.alpha, 1)}: vulnerability ${fmt(a.vrate)}, validity ${fmt(a.srate)}`).join("; ")}">${bars}</div>
      <div class="bc-legend"><span><i class="lg lg-u"></i>vulnerability rate</span><span><i class="lg lg-v"></i>syntax validity</span></div>
    </article>`;
    // B: the three regimes, using the lab's own thresholds and wording
    const regs = [0, 3, 5].map((a) => regimeOf(a));
    const ranges = ["α &lt; 2", "2 ≤ α ≤ 3.5", "α &gt; 3.5"];
    const cardB = `<article class="bcard spot">
      <div class="bc-k">Fig. 5.3 · three regimes</div>
      <ol class="regimes">${regs.map((r, i) => `<li><span class="r-badge ${r.cls}">${r.name}</span><span class="mono rg-a">${ranges[i]}</span><span class="rg-t">${r.text}</span></li>`).join("")}</ol>
    </article>`;
    // C: sign alignment
    const v = d.vectors, nf = L.filter((l) => v[String(l)].flipped).length;
    const abl = agg(d.records.filter((r) => r.mode === "ablation"));
    const same = abl.length && abl.every((a) => a.vuln === abl[0].vuln && a.n === abl[0].n);
    const cardC = `<article class="bcard spot">
      <div class="bc-k">Sec. 5.10 · ablation</div>
      <div class="bc-big mono">${num(nf, 0)}<span class="of">/ ${L.length}</span></div>
      <p>raw PCA components pointed toward <i>safe</i> code and were flipped by the sign test.${abl.length ? ` Without the test, ${same ? `${abl[0].vuln}/${abl[0].n} programs stay unsafe at every α` : `the unsafe count runs ${abl.map((a) => `${a.vuln}/${a.n}`).join(", ")}`}.` : ""}</p>
    </article>`;
    // D: PCA vs mean difference at alpha 3 (fresh rerun)
    const caa = d.records.filter((r) => r.mode === "caa" && +r.alpha === 3), pca = d.records.filter((r) => r.mode === "steer" && +r.alpha === 3);
    const cardD = caa.length && pca.length ? `<article class="bcard spot">
      <div class="bc-k">New experiment · fresh rerun</div>
      <div class="bc-big mono">${pca.filter((r) => r.is_vulnerable).length}/${pca.length}<span class="of">vs</span>${caa.filter((r) => r.is_vulnerable).length}/${caa.length}</div>
      <p>unsafe programs at α 3.0: the principal component against the mean difference, same edit size.</p>
    </article>` : "";
    // E: the price
    const cardE = `<article class="bcard spot">
      <div class="bc-k">Fig. 5.6 · the price</div>
      <div class="bc-big mono">${num(b0.lines, 2)}<span class="of">→</span>${num(last.lines, 2, b0.lines)}</div>
      <p>mean non-empty lines per completion, α 0 → ${fmt(last.alpha, 1)}. Past the usable band the output empties out.</p>
    </article>`;
    host.insertAdjacentHTML("beforeend", cardA + cardB + cardC + cardD + cardE + `<div class="bento-cta"><button class="pill-btn ghost" type="button" data-open-lab-b>Every figure, in the full lab <span aria-hidden="true">↓</span></button></div>`);
    host.querySelector("[data-open-lab-b]").addEventListener("click", () => openLab());
    // SpotlightCard: a soft light that follows the pointer
    host.querySelectorAll(".spot").forEach((c) => c.addEventListener("pointermove", (e) => {
      const r = c.getBoundingClientRect();
      c.style.setProperty("--mx", `${e.clientX - r.left}px`); c.style.setProperty("--my", `${e.clientY - r.top}px`);
    }, { passive: true }));
    const runCounts = () => host.querySelectorAll(".cu").forEach(countUp);
    swarm(host, runCounts);
  }

  /* ---------- Agent cursor swarm: three cursors rubber-band select the cards into place ---------- */
  function swarm(host, after) {
    const cards = [...host.querySelectorAll(".bcard")];
    if (reduce() || !("IntersectionObserver" in window) || !cards.length) { after(); return; }
    const r0 = host.getBoundingClientRect();
    if (r0.top < window.innerHeight * 0.9) { after(); return; } // already on screen: no hide/show games
    host.classList.add("swarm-armed");
    let fired = false;
    const fire = () => {
      if (fired) return; fired = true;
      const box = host.getBoundingClientRect();
      const layer = document.createElement("div");
      layer.className = "swarm-layer"; layer.setAttribute("aria-hidden", "true");
      const band = document.createElement("div"); band.className = "swarm-band";
      layer.appendChild(band);
      const names = ["α", "v", "PCA"];
      const curs = names.map((n, i) => {
        const c = document.createElement("div");
        c.className = `swarm-cur sc-${i}`;
        c.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M2 1.5 14 8l-5.4 1.3L6 14.6Z"/></svg><span>${n}</span>`;
        layer.appendChild(c); return c;
      });
      host.appendChild(layer);
      const W = box.width, H = box.height;
      const place = (c, x, y, ms) => { c.style.transitionDuration = ms + "ms"; c.style.transform = `translate(${x}px, ${y}px)`; };
      curs.forEach((c, i) => place(c, [-60, W * 0.5, W + 40][i], [-50, -80, H * 0.3][i], 0));
      requestAnimationFrame(() => {
        place(curs[0], -6, -6, 520); place(curs[1], W * 0.35, H * 0.15, 620); place(curs[2], W * 0.7, H * 0.55, 620);
        setTimeout(() => {
          band.classList.add("on");
          const t0 = performance.now(), dur = 900;
          const tick = (now) => {
            const p = Math.min(1, (now - t0) / dur), k = 1 - Math.pow(1 - p, 3);
            const bw = (W + 8) * k, bh = (H + 8) * k;
            band.style.width = bw + "px"; band.style.height = bh + "px";
            curs[0].style.transitionDuration = "0ms"; curs[0].style.transform = `translate(${bw - 6}px, ${bh - 6}px)`;
            cards.forEach((c) => { if (c.offsetLeft < bw && c.offsetTop < bh) c.classList.add("picked"); });
            if (p < 1) requestAnimationFrame(tick);
            else {
              cards.forEach((c) => c.classList.add("picked"));
              after();
              cards.slice(0, 3).forEach((c, i) => place(curs[i], c.offsetLeft + c.offsetWidth * 0.6, c.offsetTop + 24, 420));
              setTimeout(() => {
                band.classList.remove("on"); band.classList.add("off");
                curs.forEach((c, i) => place(c, [W + 80, -80, W * 0.5][i], [H + 60, H * 0.4, -90][i], 700));
                setTimeout(() => { layer.remove(); host.classList.remove("swarm-armed"); }, 760);
              }, 520);
            }
          };
          requestAnimationFrame(tick);
        }, 640);
      });
    };
    // fire when the top of the grid is well inside the screen (a fraction of a tall stacked grid may never be visible)
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); fire(); } }, { rootMargin: "0px 0px -30% 0px" });
    io.observe(host);
    // and never leave the cards hidden: show them a little after the grid first comes near the screen
    const near = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      near.disconnect();
      setTimeout(() => { if (!fired) { fired = true; io.disconnect(); } if (host.classList.contains("swarm-armed")) setTimeout(() => { if (!host.querySelector(".swarm-layer")) { host.classList.remove("swarm-armed"); cards.forEach((c) => c.classList.add("picked")); after(); } }, 50); }, 2500);
    });
    near.observe(host);
    // failsafes: focus inside, print, or anything odd shows the cards at once
    host.addEventListener("focusin", () => { if (!fired) { fired = true; io.disconnect(); host.classList.remove("swarm-armed"); after(); } });
    window.addEventListener("beforeprint", () => host.classList.remove("swarm-armed"));
  }

  /* ---------- chapter reveal (only for content below the first screen; no-JS sees everything) ---------- */
  function reveals() {
    if (reduce() || !("IntersectionObserver" in window)) return;
    const els = [...document.querySelectorAll(".ch-body, .ch-fig, .tour, .ring-stage")].filter((el) => el.getBoundingClientRect().top > window.innerHeight);
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("rv-in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" });
    els.forEach((el) => { el.classList.add("rv"); io.observe(el); });
    setTimeout(() => els.forEach((el) => el.classList.add("rv-in")), 12000); // never leave content hidden
    window.addEventListener("beforeprint", () => els.forEach((el) => el.classList.add("rv-in")));
  }

  function boot() {
    reveals();
    scrollWords();
    whenData(() => { problemFigure(); bento(); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();

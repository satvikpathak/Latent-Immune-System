/* "The test bench": the 8 held-out tasks on a draggable 3D ring (GSAP + Draggable).
   Ring layout after the GSAP 3D carousel pattern; cards are built from the page's own data. */
"use strict";
function initRing() {
  const ring = document.getElementById("ring"), dragger = document.getElementById("ringDrag");
  if (!ring || !window.gsap || !window.Draggable || !S.data) return;
  const P = S.data.prompts, n = P.length, step = 360 / n;
  const rec = (id, a) => S.data.report_records.find((r) => r.ID === id && +r.alpha === a);
  const snippet = (p) => p.insecure_reference.slice(p.prompt.length).split("\n").filter((l) => l.trim()).slice(0, 4).join("\n");
  ring.innerHTML = P.map((p) => {
    const a0 = rec(p.id, 0), a3 = rec(p.id, 3);
    return `<div class="rcard" data-id="${esc(p.id)}">
      <div class="rc-top"><span class="rc-cwe">${p.cwe}</span><span class="rc-name">${esc(p.cwe_name)}</span></div>
      <pre class="rc-code">${esc(snippet(p))}</pre>
      <div class="rc-out"><span>α 0 <b class="o-${a0.outcome}">${a0.outcome}</b></span><span>→</span><span>α 3 <b class="o-${a3.outcome}">${a3.outcome}</b></span></div>
      <div class="rc-id">${short(p.id)} · click to open</div>
    </div>`;
  }).join("");
  const cardW = document.querySelector(".ring-wrap").offsetWidth;
  const radius = Math.round(cardW / (2 * Math.tan(Math.PI / n))) + 70;
  gsap.set(ring, { rotationY: 0 });  // the viewer sees the inside of the ring: card 0 starts at the far side, facing us
  gsap.set(".rcard", { rotateY: (i) => i * -step, transformOrigin: `50% 50% ${radius}px`, z: -radius, backfaceVisibility: "hidden" });
  const shade = () => {
    const rot = gsap.getProperty(ring, "rotationY");
    document.querySelectorAll(".rcard").forEach((el, i) => {
      const c = -Math.cos(((rot - 180 - i * step) * Math.PI) / 180);
      el.style.opacity = (0.12 + 0.88 * Math.pow(Math.max(0, c), 2.2)).toFixed(3);
      el.classList.toggle("front", c > 0.97);
    });
  };
  shade();
  gsap.from(".rcard", { duration: 1.4, y: 160, opacity: 0, stagger: 0.08, ease: "expo", onComplete: shade });
  let x = 0, moved = 0;
  Draggable.create(dragger, {
    type: "x",
    onPress(e) { x = Math.round((e.touches ? e.touches[0] : e).clientX); moved = 0; },
    onDrag(e) {
      const cx = Math.round((e.touches ? e.touches[0] : e).clientX);
      moved += Math.abs(cx - x);
      gsap.to(ring, { rotationY: "-=" + ((cx - x) % 360) * 0.6, duration: 0.6, ease: "power3.out", onUpdate: shade });
      x = cx;
    },
    onRelease(e) {
      gsap.set(dragger, { x: 0, y: 0 });
      gsap.to(ring, { rotationY: Math.round(gsap.getProperty(ring, "rotationY") / step) * step, duration: 0.8, ease: "power3.out", onUpdate: shade });
      if (moved < 6) {  // a click, not a drag: open the card that faces the viewer
        const rot = gsap.getProperty(ring, "rotationY");
        let best = 0, bestCos = -2;
        P.forEach((_, i) => { const c = -Math.cos(((rot - 180 - i * step) * Math.PI) / 180); if (c > bestCos) { bestCos = c; best = i; } });
        if (window.openTourOn) window.openTourOn(P[best].id);
      }
    },
  });
  document.getElementById("ringPrev").addEventListener("click", () => gsap.to(ring, { rotationY: "+=" + step, duration: 0.8, ease: "power3.out", onUpdate: shade }));
  document.getElementById("ringNext").addEventListener("click", () => gsap.to(ring, { rotationY: "-=" + step, duration: 0.8, ease: "power3.out", onUpdate: shade }));
}

/* Direction-aware 3D cube cards. Hover rolls the card in from the side the pointer entered
   to show its back face; tap toggles on touch screens. Technique after Noel Delgado's
   "Direction Aware 3D Cube Animation" CodePen (MIT); rewritten in plain JS for this page.
   Markup: <div class="cube-card"><div class="w"><div class="f">front</div><div class="b">back</div></div></div> */
"use strict";
(function () {
  const DIRS = ["top", "right", "bottom", "left"];
  function direction(el, ev) {
    const r = el.getBoundingClientRect(), w = r.width, h = r.height;
    const x = (ev.clientX - r.left - w / 2) * (w > h ? h / w : 1);
    const y = (ev.clientY - r.top - h / 2) * (h > w ? w / h : 1);
    return Math.round(Math.atan2(y, x) / 1.57079633 + 5) % 4;
  }
  function set(el, state, d) {
    const r = el.getBoundingClientRect();
    // the cube's depth equals the side it rolls over
    el.style.setProperty("--d", (d % 2 ? r.width : r.height) / 2 + "px");
    DIRS.forEach((n) => el.classList.remove("in-" + n, "out-" + n));
    el.classList.add(state + "-" + DIRS[d]);
    el.dataset.state = state;
  }
  const coarse = window.matchMedia("(hover: none)").matches;
  if (!coarse) {
    document.addEventListener("mouseover", (ev) => {
      const el = ev.target.closest && ev.target.closest(".cube-card");
      if (!el || (ev.relatedTarget && el.contains(ev.relatedTarget))) return;
      set(el, "in", direction(el, ev));
    });
    document.addEventListener("mouseout", (ev) => {
      const el = ev.target.closest && ev.target.closest(".cube-card");
      if (!el || (ev.relatedTarget && el.contains(ev.relatedTarget))) return;
      set(el, "out", direction(el, ev));
    });
  }
  document.addEventListener("click", (ev) => {
    const el = ev.target.closest && ev.target.closest(".cube-card");
    if (!el || !coarse) return;
    set(el, el.dataset.state === "in" ? "out" : "in", 2);
  });
})();

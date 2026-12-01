/* Decorative chrome 3D objects (three.js, no image assets).
   Each element with data-obj="torusknot|ico|octa" gets its own small WebGL canvas.
   The chrome look comes from a matcap texture painted procedurally on a canvas. */
"use strict";
(function () {
  if (!window.THREE) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function chromeMatcap(dark) {
    const c = document.createElement("canvas");
    c.width = c.height = 512;
    const g = c.getContext("2d");
    // base: vertical studio gradient (sky, horizon line, floor)
    const lin = g.createLinearGradient(0, 0, 0, 512);
    const stops = dark
      ? [[0, "#f4f6f8"], [0.38, "#9aa1aa"], [0.5, "#23262b"], [0.53, "#565b63"], [0.75, "#191b1f"], [1, "#6b717a"]]
      : [[0, "#ffffff"], [0.36, "#c9ced5"], [0.49, "#3d4148"], [0.52, "#8a9099"], [0.74, "#2a2d33"], [1, "#b9bec5"]];
    stops.forEach(([o, col]) => lin.addColorStop(o, col));
    g.fillStyle = lin;
    g.fillRect(0, 0, 512, 512);
    // key highlight
    const hl = g.createRadialGradient(170, 140, 4, 170, 140, 150);
    hl.addColorStop(0, "rgba(255,255,255,1)");
    hl.addColorStop(0.25, "rgba(255,255,255,.75)");
    hl.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = hl;
    g.fillRect(0, 0, 512, 512);
    // rim darkening: matcap is a sphere, keep the edge darker
    const rim = g.createRadialGradient(256, 256, 170, 256, 256, 256);
    rim.addColorStop(0, "rgba(0,0,0,0)");
    rim.addColorStop(1, "rgba(0,0,0,.55)");
    g.fillStyle = rim;
    g.fillRect(0, 0, 512, 512);
    const t = new THREE.CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  }

  const geos = {
    dodeca: () => new THREE.DodecahedronGeometry(1.2, 0),
    ico: () => new THREE.IcosahedronGeometry(1.25, 0),
    octa: () => new THREE.OctahedronGeometry(1.3, 0),
  };
  // Smooth pseudo-random motion: layered slow sines with incommensurate frequencies.
  const rnd = (a, b) => a + Math.random() * (b - a);
  const wave = (t, p) => Math.sin(t * p[0] + p[1]) * 0.6 + Math.sin(t * p[2] + p[3]) * 0.3 + Math.sin(t * p[4] + p[5]) * 0.1;
  const params = () => [rnd(0.05, 0.09), rnd(0, 6.3), rnd(0.11, 0.17), rnd(0, 6.3), rnd(0.23, 0.31), rnd(0, 6.3)];

  const items = [];
  let mx = 0, my = 0, smx = 0, smy = 0;
  window.addEventListener("pointermove", (e) => {
    mx = e.clientX / window.innerWidth - 0.5;
    my = e.clientY / window.innerHeight - 0.5;
  }, { passive: true });

  function build(el) {
    const kind = el.dataset.obj;
    if (!geos[kind]) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    cam.position.set(0, 0, 6);
    const mat = new THREE.MeshMatcapMaterial({ matcap: chromeMatcap(document.documentElement.dataset.theme !== "light"), flatShading: true });
    const mesh = new THREE.Mesh(geos[kind](), mat);
    scene.add(mesh);
    const item = { el, renderer, scene, cam, mesh, mat, kind, visible: true,
      px: params(), py: params(), pz: params(), pf: params(), spin: rnd(0.025, 0.045) * (Math.random() < 0.5 ? -1 : 1), phase: rnd(0, 100) };
    const fit = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    };
    fit();
    new ResizeObserver(fit).observe(el);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((es) => es.forEach((e) => (item.visible = e.isIntersecting))).observe(el);
    }
    items.push(item);
  }

  document.querySelectorAll("[data-obj]").forEach(build);
  if (!items.length) return;

  // keep the chrome in step with the theme toggle
  new MutationObserver(() => {
    const dark = document.documentElement.dataset.theme !== "light";
    items.forEach((it) => { const old = it.mat.matcap; it.mat.matcap = chromeMatcap(dark); it.mat.needsUpdate = true; if (old) old.dispose(); });
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  let ssy = 0;
  function frame(now) {
    // ease pointer and scroll so the objects never snap
    smx += (mx - smx) * 0.03; smy += (my - smy) * 0.03;
    ssy += ((window.scrollY || 0) - ssy) * 0.05;
    for (const it of items) {
      if (!it.visible) continue;
      if (!reduce) {
        const t = now / 1000 + it.phase;
        it.mesh.rotation.x = wave(t, it.px) * 1.1 + smy * 0.35 + ssy * 0.0004;
        it.mesh.rotation.y = t * it.spin + wave(t, it.py) * 1.4;
        it.mesh.rotation.z = wave(t, it.pz) * 0.6 + smx * 0.3;
        it.mesh.position.y = wave(t, it.pf) * 0.14;
      }
      it.renderer.render(it.scene, it.cam);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

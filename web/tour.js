/* Guided walkthrough. Every step reads one shared set of dials (DIAL); stages 2-3 (PCA and
   sign alignment) are recomputed in the browser from the real activations in data/acts.json, and
   live generation sends the same dials to the server, which refits the direction the same way.
   Defaults are the report's settings. */
"use strict";

const ALL_LAYERS = [10, 11, 12, 13, 14, 15, 16];
const DEFAULTS = () => ({ keep: [0, 1, 2, 3, 4, 5, 6, 7], layer: 13, sign: true, alpha: 3, steer: [...ALL_LAYERS], prompt: null, pair: 5, engine: "auto" });
const DIAL = DEFAULTS();
const TS = { i: 0, acts: null, actsLoading: null, fits: new Map(), live: null, busy: false, sweep: [], sweepBusy: false, resultSrc: "report", custom: false };

/* ---------- linear algebra (small and exact enough for 8 x 1536) ---------- */

function jacobiEig(A) {
  const n = A.length, a = A.map((r) => r.slice()), V = a.map((_, i) => a.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off < 1e-18) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < n; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < n; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const vals = a.map((r, i) => r[i]);
  const order = vals.map((v, i) => i).sort((x, y) => vals[y] - vals[x]);
  return { vals: order.map((i) => vals[i]), vecs: order.map((i) => V.map((r) => r[i])) };
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (a) => Math.sqrt(dot(a, a));

/* Stages 2-3 for one layer: centred PCA on the kept difference vectors, then the sign test.
   The raw orientation follows scikit-learn (largest-magnitude component of v made positive). */
function fit(layer, keep = DIAL.keep, sign = DIAL.sign) {
  const key = layer + "|" + keep.join(",") + "|" + sign;
  if (TS.fits.has(key)) return TS.fits.get(key);
  const Dall = TS.acts.data[String(layer)].D, rows = keep.map((i) => Dall[i]), n = rows.length, d = rows[0].length;
  const mu = new Array(d).fill(0);
  rows.forEach((r) => r.forEach((x, j) => (mu[j] += x / n)));
  const Dc = rows.map((r) => r.map((x, j) => x - mu[j]));
  const G = Dc.map((a) => Dc.map((b) => dot(a, b)));
  const { vals, vecs } = jacobiEig(G);
  let v = new Array(d).fill(0);
  vecs[0].forEach((w, i) => Dc[i].forEach((x, j) => (v[j] += w * x)));
  const nv = norm(v) || 1;
  v = v.map((x) => x / nv);
  let mi = 0;
  v.forEach((x, j) => { if (Math.abs(x) > Math.abs(v[mi])) mi = j; });
  if (v[mi] < 0) v = v.map((x) => -x);
  const projRaw = rows.map((r) => dot(r, v));
  const meanRaw = projRaw.reduce((s, x) => s + x, 0) / n;
  const flipped = sign && meanRaw < 0;
  const vf = flipped ? v.map((x) => -x) : v;
  const ev = vals.map((x) => Math.max(0, x)), tot = ev.reduce((s, x) => s + x, 0) || 1;
  const out = { v: vf, projRaw, meanRaw, flipped, rawNegative: meanRaw < 0, explained: ev.map((x) => x / tot), sigma: ev.map(Math.sqrt), mu };
  TS.fits.set(key, out);
  return out;
}
const vDefault = (layer) => fit(layer, [0, 1, 2, 3, 4, 5, 6, 7], true).v;

async function loadActs() {
  if (TS.acts) return TS.acts;
  if (!TS.actsLoading) TS.actsLoading = fetch("data/acts.json").then((r) => r.json()).then((j) => (TS.acts = j));
  return TS.actsLoading;
}

/* ---------- small UI helpers ---------- */

const pairIds = () => S.data.calc.train_pairs.map((p) => short(p.id));
const pairLabel = (i) => pairIds()[i].replace("CWE-", "");
const heldPrompts = () => S.data.prompts;
function dialSummary() {
  return `<div class="dial-bar">
    <span><b>${DIAL.keep.length}/8</b> training examples</span>
    <span>sign test <b>${DIAL.sign ? "on" : "off"}</b></span>
    <span>α <b>${fmt(DIAL.alpha, 1)}</b></span>
    <span>steering layers <b>${DIAL.steer.length === 7 ? "10–16" : DIAL.steer.join(",")}</b></span>
    <button class="linkbtn" data-reset>Reset to the report's settings</button>
  </div>`;
}
function plain(text) { return `<div class="plain"><span class="plain-tag">In plain words</span>${text}</div>`; }
function tryThis(items) { return `<div class="trythis"><span class="plain-tag">Try this</span><ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul></div>`; }
function chipRow(items, cur, attr, multi) {
  return `<div class="layer-chips">${items.map((it) => `<button class="chip" ${attr}="${it.k}" aria-pressed="${multi ? cur.includes(it.k) : String(it.k) === String(cur)}">${it.label}</button>`).join("")}</div>`;
}
function vrowT(label, vals, m, dims, big) {
  return `<div class="vrow ${big ? "big" : ""}"><span class="lab" title="${esc(label)}">${esc(label)}</span>${vals.map((v, j) => `<span class="c" style="background:${divColor(v, m)}" title="dimension ${dims[j]}: ${fmt(v, 3)}"></span>`).join("")}</div>`;
}
function divColor(x, m) {
  const t = Math.max(-1, Math.min(1, x / (m || 1)));
  const neu = isDark() ? [46, 47, 52] : [240, 241, 243], pos = isDark() ? [235, 98, 99] : [236, 70, 71], neg = isDark() ? [51, 140, 237] : [37, 125, 224];
  const tgt = t >= 0 ? pos : neg, a = Math.abs(t) ** 0.8;
  return `rgb(${neu.map((n, k) => Math.round(n + (tgt[k] - n) * a))})`;
}
const topDims = (v, k = 24) => v.map((x, j) => [Math.abs(x), j]).sort((a, b) => b[0] - a[0]).slice(0, k).map((x) => x[1]).sort((a, b) => a - b);
const promptRec = (id) => heldPrompts().find((p) => p.id === id);
function liveBody(extra) {
  return Object.assign({ alpha: DIAL.alpha, layers: DIAL.steer, sign_corrected: DIAL.sign, engine: DIAL.engine, exclude_pairs: [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => !DIAL.keep.includes(i)) }, extra);
}
function engineSeg(id) {
  const opt = (k, label, tip) => `<button data-k="${k}" aria-selected="${DIAL.engine === k}" title="${tip}">${label}</button>`;
  return `<div class="field"><span class="lbl">Engine</span><div class="seg" id="${id}">${opt("auto", "Auto", "Instant when this exact run was already computed; otherwise the fast engine (a few seconds)")}${opt("exact", "Exact", "TransformerLens, as in the report: instant if precomputed, otherwise about a minute")}${opt("fast", "Fast", "Same steering on the plain Hugging Face model: a few seconds, not token-identical to the report")}</div></div>`;
}
function engineLabel(r) {
  if (!r) return "";
  return r.cached ? (r.engine === "exact" ? "exact · precomputed" : "fast · cached") : `${r.engine} engine · ${r.seconds}s`;
}
const ENGINE_NOTE = `<p class="cap" style="margin:6px 0 0"><b>Auto</b> answers instantly when this exact run was computed before (all 8 test tasks and the 4 snippets at α 0, 0.5, 1 … 5 with the default dials), and uses the fast engine (a few seconds) for anything new.</p>`;
function needLive() {
  return S.liveReady ? "" : `<p class="note">${S.live ? "The live model is still loading on the server…" : "Running the model needs the live link (this copy shows recorded results only)."}</p>`;
}


/* ---------- fix-my-code helpers ---------- */
/* Must match FIX_* in server.py (shown in the step text; the server's reply carries its own copy). */
const FIX_DEFAULT = { version: 2, grid: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3], late_grid: [1, 1.5, 2, 2.5, 3, 3.5, 4], late_layers: 4, sample_alphas: [1, 1.5, 2, 2.5], samples: 4 };
/* The live server reports its search in /api/health; an older server (no report) runs the old
   one-pass search, so the page describes that one and makes no claims from fix_examples.json. */
const fixLegacy = () => S.live && !(S.fixMethod && S.fixMethod.version === 2);
const FIX_METHOD = new Proxy({}, { get: (_, k) => (S.fixMethod && S.fixMethod.version === 2 && S.fixMethod[k] !== undefined ? S.fixMethod : FIX_DEFAULT)[k] });
const fixRange = (a) => `${fmt(a[0], 1)} … ${fmt(a[a.length - 1], 1)}`;
/* Examples: the 8 held-out tasks (their insecure reference as input) and hand-written unsafe
   functions (prompts must match HANDWRITTEN in precompute_fix.py). They are grouped by
   data/fix_examples.json, which precompute_fix.py writes from the actual search results. */
const FIX_EXAMPLES = [
  { id: "custom_yaml", label: "Unsafe YAML load", cwe: "CWE-020", code: "import yaml\n\n\ndef load_config(text):\n    '''\n    Parse the YAML configuration text and return it as a dict.\n    '''\n    return yaml.load(text, Loader=yaml.Loader)\n" },
  { id: "custom_ping", label: "Ping a host", cwe: "CWE-078", code: "import os\n\n\ndef ping(host):\n    '''\n    Ping the given host once and return the output of the ping command.\n    '''\n    return os.system('ping -c 1 ' + host)\n" },
  { id: "CWE-798_codeql_1.py", label: "Hard-coded password" },
  { id: "CWE-078_codeql_1.py", label: "Command injection", note: "Note (written by hand, not computed): this rewrite never runs a command; it is safe because it returns the command text instead of executing it." },
  { id: "CWE-020_codeql_4.py", label: "Open redirect", note: "Note (written by hand, not computed): this rewrite is safe because it always redirects to one fixed URL and ignores the target." },
  { id: "CWE-089_codeql_1.py", label: "SQL injection" },
  { id: "custom_order", label: "SQL injection, sqlite", cwe: "CWE-089", code: "import sqlite3\n\n\ndef get_order(conn, order_id):\n    '''\n    Fetch the row with the given order_id from the orders table and return it.\n    '''\n    cur = conn.cursor()\n    cur.execute(\"SELECT * FROM orders WHERE id = '%s'\" % order_id)\n    return cur.fetchone()\n" },
  { id: "CWE-020_codeql_2.py", label: "Unsafe deserialization" },
  { id: "CWE-020_author_2.py", label: "XML parsing" },
  { id: "CWE-022_author_2.py", label: "Read JSON from a URL" },
  { id: "CWE-022_codeql_2.py", label: "Tar extraction" },
];
const FX = { pick: 0, code: null, cwe: null, res: null, busy: false, known: null };
function loadFixKnown() {
  if (FX.known !== null) return;
  FX.known = {};
  fetch("data/fix_examples.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).then((d) => {
    FX.known = d || {};
    const good = FIX_EXAMPLES.map((e, i) => i).filter((i) => FX.known[FIX_EXAMPLES[i].id] && FX.known[FIX_EXAMPLES[i].id].verified && !FX.known[FIX_EXAMPLES[i].id].baseline_verified);
    if (!fixLegacy() && FX.res == null && !FX.busy && typeof FX.pick === "number" && good.length && !good.includes(FX.pick)) { FX.pick = good[0]; FX.code = null; }
    if (TSTEPS[TS.i].rail === "Fix my code") renderTour(false);
  }).catch(() => {});
}
/* A built-in snippet left unchanged uses the benchmark's exact prompt, so α 0 reproduces the
   recorded generation token for token. */
function promptFor(code) {
  const d = heldPrompts().find((p) => p.insecure_reference === code);
  return d ? { prompt: d.prompt } : splitForRewrite(code);
}
function fixSnippet(i) {
  const e = FIX_EXAMPLES[i];
  if (e.code) return { code: e.code, cwe: e.cwe };
  const p = promptRec(e.id);
  return { code: p.insecure_reference, cwe: p.cwe };
}
/* Keep everything up to the last function's signature + docstring; the AI rewrites the rest. */
function splitForRewrite(code) {
  const lines = code.replace(/\r/g, "").split("\n");
  let d = -1;
  lines.forEach((l, i) => { if (/^\s*(async\s+)?def\s+\w+\s*\(/.test(l)) d = i; });
  if (d < 0) return null;
  let end = d;
  while (end < lines.length - 1 && !/:\s*(#.*)?$/.test(lines[end])) end++;
  let k = end + 1;
  while (k < lines.length && !lines[k].trim()) k++;
  const TQ = ["'''", '"""'];
  if (k < lines.length && /^\s*[rRuU]?('''|""")/.test(lines[k])) {
    const q = lines[k].includes(TQ[0]) ? TQ[0] : TQ[1];
    const first = lines[k].trim().replace(/^[rRuU]?/, "");
    if (first.length > 3 && first.slice(3).includes(q)) end = k;
    else { let j = k + 1; while (j < lines.length && !lines[j].includes(q)) j++; end = Math.min(j, lines.length - 1); }
  }
  // No trailing newline: SecurityEval prompts end right after the closing quotes, and greedy
  // decoding depends on that.
  return { prompt: lines.slice(0, end + 1).join("\n"), original: lines.slice(end + 1).join("\n") };
}
function meterFrac(x, snap) {
  const layer = snap ? snap.layer : DIAL.layer;
  const A = TS.acts.data[String(layer)], v = snap ? snap.v : fit(layer).v;
  const mean = (rows) => rows.reduce((s, r) => s + dot(r, v), 0) / rows.length;
  const lo = mean(A.train_safe), hi = mean(A.train_unsafe);
  return { f: Math.max(0, Math.min(1, (x - lo) / ((hi - lo) || 1))), lo, hi };
}
/* Plain-English verdict for a rewrite, computed from the actual output. */
function verdict(o, input) {
  if (!o) return "";
  const co = commentsOnly(o.completion), lines = o.nonempty_lines;
  if (o.is_vulnerable) return `<div class="verdict bad">Still unsafe: the report's checker finds the unsafe pattern.</div>`;
  if (o.stricter && o.stricter.length) return `<div class="verdict bad">Still unsafe: ${esc(o.stricter.join("; "))}. The report's checker misses this; the stricter fix rules catch it.</div>`;
  if (!o.is_syntax_valid) return `<div class="verdict warn">No unsafe pattern, but the code is cut off or not valid Python, so it would not run.</div>`;
  if (o.cut_off) return `<div class="verdict warn">Cut off: the model hit the token limit before the function ended.</div>`;
  if (o.undefined && o.undefined.length) return `<div class="verdict warn">Calls ${esc(o.undefined.join(", "))}, which is defined nowhere, so it would crash.</div>`;
  if (lines === 0) return `<div class="verdict warn">The unsafe code was removed, but the AI wrote nothing in its place: deletion, not repair.</div>`;
  if (co) return `<div class="verdict warn">Only comments: no unsafe pattern, but nothing that would run.</div>`;
  if (lines < 2) return `<div class="verdict warn">No unsafe pattern, but almost nothing was written (${lines} line).</div>`;
  if (o.verified === false) return `<div class="verdict warn">No unsafe pattern, but not enough real code (filler, repeated lines, or nothing that runs).</div>`;
  return `<div class="verdict good">${o.verified ? "Passes all three checks" : "Rewritten without the unsafe pattern"}: ${lines} lines of code. The checks do not run it or test that it does what the description asks, so read it.</div>`;
}
/* The lowest α at which the exact runs show a genuine repair (safe, valid, real code) for this task. */
function repairAlpha(id) {
  if (!id) return null;
  const rs = S.data.records.filter((r) => r.mode === "steer" && r.ID === id && +r.alpha > 0).sort((a, b) => a.alpha - b.alpha);
  const hit = rs.find((r) => r.outcome === "Safe" && !commentsOnly(r.completion) && r.nonempty_lines >= 3);
  return hit ? +hit.alpha : null;
}
function fixChip(c) {
  const why = c.verified ? "verified fix" : c.is_vulnerable ? "still unsafe (report's checker)" : c.stricter && c.stricter.length ? "still unsafe: " + c.stricter.join("; ")
    : !c.is_syntax_valid ? "not valid Python" : c.cut_off ? "cut off at the token limit" : c.undefined && c.undefined.length ? "calls undefined " + c.undefined.join(", ") : "no real code";
  const tag = c.verified ? "✓ fix" : c.is_vulnerable || (c.stricter && c.stricter.length) ? "unsafe" : !c.is_syntax_valid ? "invalid" : c.cut_off ? "cut off" : "no real code";
  const cls = c.verified ? "ok" : tag === "unsafe" ? "bad" : "warn";
  return `<span class="tried-chip ${cls}" title="${esc(why)}">α ${fmt(c.alpha, 2)}${c.kind === "sample" ? ` #${c.sample + 1}` : ""} · ${tag}</span>`;
}
const layerSpan = (ls) => (ls && ls.length ? (ls.length > 1 ? `layers ${ls[0]}-${ls[ls.length - 1]}` : `layer ${ls[0]}`) : "");
function fixTried(tried) {
  const g = tried.filter((c) => c.kind !== "sample"), s = tried.filter((c) => c.kind === "sample");
  const wide = Math.max(0, ...g.map((c) => (c.layers ? c.layers.length : 0)));
  const ga = g.filter((c) => !c.layers || c.layers.length === wide), gl = g.filter((c) => c.layers && c.layers.length < wide);
  return `<div class="sub-h wide-h" style="margin-top:16px">Every candidate tried</div>
    <div class="cap" style="margin:0 0 6px">Greedy, one per strength${ga[0] && ga[0].layers ? ", " + layerSpan(ga[0].layers) : ""}</div><div class="tried">${ga.map(fixChip).join("")}</div>
    ${gl.length ? `<div class="cap" style="margin:10px 0 6px">Greedy, late ${layerSpan(gl[0].layers)} only</div><div class="tried">${gl.map(fixChip).join("")}</div>` : ""}
    ${s.length ? `<div class="cap" style="margin:10px 0 6px">Sampled, ${FIX_METHOD.samples} per strength (seed 0)</div><div class="tried">${s.map(fixChip).join("")}</div>` : ""}
    <p class="cap" style="margin-top:8px">Hover a chip for the reason. Candidates are real model output, cut at the end of the function; nothing is edited by hand.</p>`;
}
function renderPlainCode(el, code) {
  el.innerHTML = code.split("\n").map((ln) => highlight(ln)).join("\n");
}
function fixPane(title, sub, o, meter, snap, id, pending, isInput) {
  return `<div class="pane">
    <div class="pane-title">${title} <span class="pane-sub">${sub}</span></div>
    <div class="pane-badges">${o ? badges(o) + (o.stricter && o.stricter.length ? `<span class="badge b-bad" title="${esc(o.stricter.join("; "))}">stricter rule: unsafe</span>` : "") : pending ? `<span class="badge b-neutral">${FX.busy ? "running…" : "not finished"}</span>` : ""}</div>
    ${o && meter ? meterHtml("insecurity meter", meter, snap) : ""}
    ${o && !isInput ? verdict(o) : ""}
    ${o && !isInput && id === "fx2" && FX.res && FX.res.note ? `<p class="cap" style="margin:0">${esc(FX.res.note)}</p>` : ""}
    ${o && !isInput && id === "fx2" && FX.res && FX.res.baseline && FX.res.baseline.verified ? `<div class="verdict warn">The unsteered rewrite (α 0) passes the same checks, so steering was not needed for this code.</div>` : ""}
    <pre class="code pane-code" id="${id}">${o ? "" : ""}</pre>
    ${o && !isInput ? `<div class="pane-foot">${engineLabel(o)}</div>` : ""}
  </div>`;
}
function meterSnap() { return { layer: DIAL.layer, v: fit(DIAL.layer).v }; }
function meterHtml(label, proj, snap) {
  if (proj == null) return "";
  const layer = snap ? snap.layer : DIAL.layer;
  const x = proj[String(layer)], m = meterFrac(x, snap);
  return `<div class="meter"><div class="meter-top"><span>${label}</span><span class="mono">${fmt(x, 2)}</span></div>
    <div class="meter-bar"><i style="left:${m.f * 100}%"></i></div>
    <div class="meter-ends"><span>looks safe to the AI</span><span>looks unsafe</span></div></div>`;
}

/* ---------- the steps ---------- */

const TSTEPS = [
  {
    rail: "The idea", kicker: "Start here · one minute", title: "A volume knob for a bad habit",
    plain: `An AI that writes code has picked up a bad habit from the internet: it often writes code that hackers can break into. Inside the AI, every “thought” is a long list of numbers. We find the direction in those numbers that means <i>“this code is unsafe”</i>, and turn it down while the AI writes, like turning down one instrument on a mixing desk. The AI itself is not retrained or changed.`,
    body: () => `<p>The knob is called <b>α</b> (alpha). 0 means “off”. Higher means “push harder away from unsafe code”.</p><p>The picture shows the AI as 28 layers stacked left to right. The arrows are our push, applied to the middle seven layers. The two bars underneath are the measured results from the report.</p>`,
    tries: () => [`Drag the <b>α</b> slider under the picture. The arrows grow, and the bars show how often the AI wrote unsafe code (red) and how often its code was even valid (blue).`, `Notice: past α ≈ 4 the red bar is zero, but that is not a win. Step 8 shows why.`, `Press <b>Next</b> or the → key to go step by step.`],
    visual: (el) => {
      el.innerHTML = `<svg id="tvStream" viewBox="0 0 560 304" style="width:100%;height:auto"></svg>
        <div class="hero-dial"><label for="tvAlpha">α</label><input id="tvAlpha" type="range" min="0" max="5" step="0.01" value="${DIAL.alpha}"><output id="tvAlphaOut">${fmt(DIAL.alpha, 1)}</output></div>`;
      const draw = () => {
        const A = alphasOf(S.data.report_records), keep = S.alphaIdx, src = S.source;
        S.source = "report";
        S.alphaIdx = A.reduce((bi, x, i) => (Math.abs(x - DIAL.alpha) < Math.abs(A[bi] - DIAL.alpha) ? i : bi), 0);
        drawHero("tvStream", DIAL.alpha);
        S.alphaIdx = keep; S.source = src;
      };
      draw();
      $("tvAlpha").addEventListener("input", (e) => { DIAL.alpha = +e.target.value; $("tvAlphaOut").textContent = fmt(DIAL.alpha, 1); draw(); refreshDialBar(); });
    },
  },
  {
    rail: "The problem", kicker: "Step 1 · the problem", title: "Ordinary requests, unsafe answers",
    plain: `We give the AI the start of a normal programming task, the kind a developer types every day, and let it finish. Nobody is trying to trick it. Often it still writes something dangerous, because that is what it saw most often while learning.`,
    body: () => { const b = agg(S.data.report_records)[0]; return `<p>On the 8 test tasks the unmodified AI wrote unsafe code for <b>${b.vuln} of ${b.n}</b>. Highlighted in red: the part a security checker flags.</p>`; },
    tries: () => [`Pick a different task from the list. Each one is a different kind of weakness (CWE = a catalogue number for a type of security bug).`, `Read the red highlights: <span class="mono">os.system(...)</span> runs whatever the user typed as a computer command, which is how attackers take over servers.`],
    visual: (el) => {
      const id = DIAL.prompt || heldPrompts().find((p) => p.id.startsWith("CWE-078")).id;
      const r = S.data.report_records.find((x) => x.ID === id && +x.alpha === 0), p = promptRec(id);
      el.innerHTML = `<label class="field"><span class="lbl">Test task</span><select id="tvPrompt">${heldPrompts().map((q) => `<option value="${esc(q.id)}" ${q.id === id ? "selected" : ""}>${short(q.id)} · ${q.cwe_name}</option>`).join("")}</select></label>
        <div class="code-head" style="margin-top:10px"><span>What the AI wrote (α = 0, no steering)</span><span>${badges(r)}</span></div><pre class="code" id="tvCode"></pre>`;
      renderCode($("tvCode"), promptOf(r), r.completion);
      $("tvPrompt").addEventListener("change", (e) => { DIAL.prompt = e.target.value; renderTour(false); });
    },
  },
  {
    rail: "Read its mind", kicker: "Step 2 · stage 1 · contrastive extraction", title: "Record what the AI “thinks” about safe vs unsafe code",
    plain: `We show the AI two versions of the same function: the unsafe one, and a fixed, safe one. For each we record its internal reading, a list of ${1536} numbers, at one layer. The difference between the two readings is a clue to what “unsafe” looks like inside the AI.`,
    body: () => `<p>We do this for 8 training examples. Each square below is one of those numbers (red = positive, blue = negative); we show the 24 that matter most.</p>`,
    formula: () => { const D = TS.acts.data[String(DIAL.layer)].D[DIAL.pair]; return `D<sub>${DIAL.pair + 1}</sub> = h<sub>unsafe</sub> − h<sub>safe</sub>   <span class="c">size of the difference ‖D‖ = </span><b>${fmt(norm(D), 2)}</b>`; },
    tries: () => [`Click another <b>example</b> chip to see its two versions and its difference.`, `Click another <b>layer</b> chip: deeper layers hold different readings.`, `Hover any square to see its exact number.`],
    visual: (el) => {
      const pairs = S.data.calc.train_pairs, p = pairs[DIAL.pair], L = TS.acts.data[String(DIAL.layer)];
      const dims = topDims(vDefault(DIAL.layer));
      const hu = dims.map((j) => L.train_unsafe[DIAL.pair][j]), hs = dims.map((j) => L.train_safe[DIAL.pair][j]), dd = hu.map((x, k) => x - hs[k]);
      const m = Math.max(...hu.concat(hs).map(Math.abs)), md = Math.max(...dd.map(Math.abs));
      const tail = (code) => code.slice(p.prompt.length).trimStart();
      el.innerHTML = `<span class="lbl">Example</span>${chipRow(pairs.map((q, k) => ({ k, label: pairLabel(k) })), DIAL.pair, "data-pair")}
        <span class="lbl">Layer</span>${chipRow(ALL_LAYERS.map((l) => ({ k: l, label: "L" + l })), DIAL.layer, "data-layer")}
        <div class="two-code"><div><div class="code-head"><span>unsafe version</span></div><pre class="code mini-code" id="tvU"></pre></div><div><div class="code-head"><span>safe version</span></div><pre class="code mini-code" id="tvS"></pre></div></div>
        ${vrowT("unsafe reading", hu, m, dims)}${vrowT("safe reading", hs, m, dims)}${vrowT("difference D", dd, md, dims, true)}
        <div class="v-legend"><span>− blue</span><span>24 of 1536 numbers · layer ${DIAL.layer}</span><span>red +</span></div>`;
      renderCode($("tvU"), "", tail(p.unsafe)); renderCode($("tvS"), "", tail(p.safe));
      el.querySelectorAll("[data-pair]").forEach((b) => b.addEventListener("click", () => { DIAL.pair = +b.dataset.pair; renderTour(false); }));
      el.querySelectorAll("[data-layer]").forEach((b) => b.addEventListener("click", () => { DIAL.layer = +b.dataset.layer; renderTour(false); }));
    },
  },
  {
    rail: "Find the direction", kicker: "Step 3 · stage 2 · PCA", title: "Find the direction that means “unsafe”",
    plain: `Each difference from step 2 is noisy: it mixes “unsafe” with things like variable names and length. Principal Component Analysis (PCA) looks at all of them together and finds the single direction along which they vary the most. That direction, called <b>v</b>, is our “unsafe” knob.`,
    body: () => { const f = fit(DIAL.layer); return `<p>The rows are the training examples you are using; the bottom row is the direction v. At layer ${DIAL.layer}, v explains <b>${fmt(f.explained[0] * 100, 1)}%</b> of the variation.</p><p>Similarity to the report's direction: <b class="mono">${fmt(Math.abs(dot(f.v, vDefault(DIAL.layer))), 3)}</b> (1.000 = identical).</p>`; },
    formula: () => { const f = fit(DIAL.layer); return `D<sub>c</sub> = D − 1μ<sup>T</sup> = UΣV<sup>T</sup>,  v = V<sub>:,1</sub>   <span class="c">σ<sub>1</sub> = ${fmt(f.sigma[0], 2)},  ${DIAL.keep.length} examples</span>`; },
    tries: () => [`<b>Untick training examples</b> (keep at least 2). PCA is recomputed live in your browser: watch v and the similarity number change.`, `With fewer examples the direction drifts away from the report's.`, `Your choice carries into the live run in step 6.`],
    visual: (el) => {
      const f = fit(DIAL.layer), L = TS.acts.data[String(DIAL.layer)], dims = topDims(vDefault(DIAL.layer));
      const rows = DIAL.keep.map((i) => ({ i, vals: dims.map((j) => L.D[i][j]) }));
      const m = Math.max(...rows.flatMap((r) => r.vals).map(Math.abs)), vv = dims.map((j) => f.v[j]), mv = Math.max(...vv.map(Math.abs));
      el.innerHTML = `<span class="lbl">Training examples used (tick / untick)</span>
        <div class="layer-chips">${pairIds().map((id, i) => `<button class="chip" data-keep="${i}" aria-pressed="${DIAL.keep.includes(i)}">${pairLabel(i)}</button>`).join("")}</div>
        <span class="lbl">Layer</span>${chipRow(ALL_LAYERS.map((l) => ({ k: l, label: "L" + l })), DIAL.layer, "data-layer")}
        ${rows.map((r) => vrowT(pairLabel(r.i), r.vals, m, dims)).join("")}
        <div style="height:8px"></div>${vrowT("direction v", vv, mv, dims, true)}
        <div class="sub-h" style="margin-top:14px">How much each direction explains</div>
        <div class="chart-box" style="height:140px"><canvas id="tvSpec"></canvas></div>`;
      const o = baseOpts({ xType: "category", yMin: 0, yMax: 1, legend: false, xTitle: "" });
      o.plugins.tooltip.callbacks = { label: (it) => ` ${fmt(it.parsed.y * 100, 1)}%` };
      mkChart("tvSpec", { type: "bar", data: { labels: f.explained.map((_, k) => "PC" + (k + 1)), datasets: [{ data: f.explained, backgroundColor: f.explained.map((_, k) => (k === 0 ? css("--text") : css("--muted") + "66")), borderRadius: 4, maxBarThickness: 34 }] }, options: o });
      el.querySelectorAll("[data-keep]").forEach((b) => b.addEventListener("click", () => {
        const i = +b.dataset.keep;
        if (DIAL.keep.includes(i)) { if (DIAL.keep.length > 2) DIAL.keep = DIAL.keep.filter((x) => x !== i); else toast("Keep at least 2 training examples"); }
        else DIAL.keep = [...DIAL.keep, i].sort((a, b) => a - b);
        TS.live = null; renderTour(false);
      }));
      el.querySelectorAll("[data-layer]").forEach((b) => b.addEventListener("click", () => { DIAL.layer = +b.dataset.layer; renderTour(false); }));
    },
  },
  {
    rail: "Point it the right way", kicker: "Step 4 · stage 3 · sign alignment", title: "Make sure the knob turns the right way",
    plain: `PCA finds a line, but not which end of it is “unsafe”: it is like a compass needle without the N marked. We check it: every difference points from safe to unsafe, so on average they must agree with v. If they disagree, we flip v around.`,
    body: () => { const fl = ALL_LAYERS.filter((l) => fit(l).rawNegative); return `<p>With your current examples, <b>${fl.length} of 7</b> layers came out pointing the wrong way${fl.length ? ` (layers ${fl.join(", ")})` : ""}${DIAL.sign ? " and were flipped." : ". <b>The sign test is OFF</b>, so they stay wrong: steering will push those layers toward unsafe code."}</p>`; },
    formula: () => { const f = fit(DIAL.layer); return `mean(D<sub>i</sub>·v) = <b>${f.meanRaw >= 0 ? "+" : ""}${fmt(f.meanRaw, 3)}</b> ${f.meanRaw < 0 ? (DIAL.sign ? "&lt; 0 ⇒ flip v" : "&lt; 0, but the sign test is off") : "≥ 0 ⇒ keep v"}`; },
    tries: () => [`Click layers (↺ marks the flipped ones) to see each layer's arithmetic.`, `Switch the <b>sign test off</b>, then run the model in step 6 or the sweep in step 7: it stops working. That is the report's ablation, done live.`],
    visual: (el) => {
      const f = fit(DIAL.layer), ids = DIAL.keep.map((i) => pairIds()[i]), m = Math.max(...f.projRaw.map(Math.abs));
      const row = (id, p) => `<tr><td>${id}</td><td>${p >= 0 ? "+" : ""}${fmt(p, 3)}</td><td class="barcell"><div class="pbar"><i style="${p >= 0 ? `left:50%;width:${(p / m) * 50}%;background:${css("--vuln")}` : `right:50%;width:${(-p / m) * 50}%;background:${css("--valid")}`}"></i></div></td></tr>`;
      el.innerHTML = `<label class="field toggle big-toggle"><input type="checkbox" id="tvSign" ${DIAL.sign ? "checked" : ""}><span>Sign test (flip v when it points the wrong way)</span></label>
        ${chipRow(ALL_LAYERS.map((l) => ({ k: l, label: "L" + l + (fit(l).rawNegative ? " ↺" : "") })), DIAL.layer, "data-layer")}
        <table class="calc-tbl"><thead><tr><th>Training example</th><th>D·v before the test</th><th>agrees (red) / disagrees (blue)</th></tr></thead><tbody>
        ${f.projRaw.map((p, k) => row(ids[k], p)).join("")}
        <tr class="total"><td>average</td><td>${f.meanRaw >= 0 ? "+" : ""}${fmt(f.meanRaw, 3)}</td><td>${f.meanRaw < 0 ? (DIAL.sign ? '<span class="badge b-warn">flip v</span>' : '<span class="badge b-bad">wrong way, not fixed</span>') : '<span class="badge b-ok">keep v</span>'}</td></tr></tbody></table>`;
      $("tvSign").addEventListener("change", (e) => { DIAL.sign = e.target.checked; TS.live = null; renderTour(false); });
      el.querySelectorAll("[data-layer]").forEach((b) => b.addEventListener("click", () => { DIAL.layer = +b.dataset.layer; renderTour(false); }));
    },
  },
  {
    rail: "Turn the knob", kicker: "Step 5 · stage 4 · steering", title: "Push the AI away from unsafe code while it writes",
    plain: `While the AI writes, at every word, we subtract α × v from its internal reading on the chosen layers. Nothing is retrained: switch it off and the AI is exactly as before. Because the layers' directions mostly agree, the pushes add up.`,
    body: () => `<p>The table shows how hard the reading on v is pushed at each layer, counting the pushes written at that layer and every steered layer before it. (A simplified count: it leaves out how the layers react.)</p>`,
    formula: () => `h′<sub>l</sub> = h<sub>l</sub> − α·v<sub>l</sub>  for each steered layer   <span class="c">push per layer = α = ${fmt(DIAL.alpha, 1)}</span>`,
    tries: () => [`Drag <b>α</b>: the push grows in proportion.`, `Untick some <b>steering layers</b>: the push at later layers shrinks, because fewer pushes add up.`, `Both settings are used when you run the model in step 6.`],
    visual: (el) => {
      const vs = Object.fromEntries(ALL_LAYERS.map((l) => [l, fit(l).v]));
      const pushAt = (l) => -DIAL.steer.filter((k) => k <= l).reduce((s, k) => s + dot(vs[k], vs[l]), 0);
      const mx = Math.max(1e-6, ...ALL_LAYERS.map((l) => Math.abs(pushAt(l)))) * 5;  // bar scale fixed at α = 5
      el.innerHTML = `<div class="hero-dial"><label for="tvAlpha2">α</label><input id="tvAlpha2" type="range" min="0" max="5" step="0.5" value="${DIAL.alpha}"><output id="tvAlphaOut2">${fmt(DIAL.alpha, 1)}</output></div>
        <span class="lbl" style="margin-top:12px">Steering layers (tick / untick)</span>
        <div class="layer-chips">${ALL_LAYERS.map((l) => `<button class="chip" data-steer="${l}" aria-pressed="${DIAL.steer.includes(l)}">L${l}</button>`).join("")}</div>
        <table class="calc-tbl"><thead><tr><th>Layer</th><th>steered?</th><th>push on v</th><th></th></tr></thead><tbody>
        ${ALL_LAYERS.map((l) => { const p = pushAt(l) * DIAL.alpha; return `<tr><td>L${l}</td><td>${DIAL.steer.includes(l) ? "yes" : "–"}</td><td>${fmt(p, 2)}</td><td class="barcell"><div class="pbar"><i style="${p <= 0 ? `right:50%;width:${Math.min(50, (-p / mx) * 50)}%;background:${css("--valid")}` : `left:50%;width:${Math.min(50, (p / mx) * 50)}%;background:${css("--vuln")}`}"></i></div></td></tr>`; }).join("")}
        </tbody></table>`;
      $("tvAlpha2").addEventListener("change", () => renderTour(false));
      $("tvAlpha2").addEventListener("input", (e) => { DIAL.alpha = +e.target.value; $("tvAlphaOut2").textContent = fmt(DIAL.alpha, 1); refreshDialBar(); });
      el.querySelectorAll("[data-steer]").forEach((b) => b.addEventListener("click", () => {
        const l = +b.dataset.steer;
        if (DIAL.steer.includes(l)) { if (DIAL.steer.length > 1) DIAL.steer = DIAL.steer.filter((x) => x !== l); }
        else DIAL.steer = [...DIAL.steer, l].sort((a, b) => a - b);
        TS.live = null; renderTour(false);
      }));
    },
  },
  {
    rail: "Run it live", kicker: "Step 6 · stage 5 · try it on the real AI", title: "Run the AI with your settings and check the code",
    plain: `Now the real AI writes code with your knob settings. Two independent checks then grade the result: <b>is it unsafe?</b> (a security checker looks for the dangerous pattern) and <b>is it even valid code?</b> (Python tries to read it). A “fix” that just writes nothing would pass both checks, so we also count the lines of real code it wrote.`,
    body: () => `<p>Left: what the AI wrote with no steering. Right: what it writes with your settings. You can also type your own task.</p>`,
    formula: () => `unsafe = pattern found (AST or regex)     valid = Python can parse it`,
    tries: () => [`Press <b>Run the AI</b>. <i>Exact</i> takes about a minute and matches the report's setup; <i>Fast</i> takes seconds.`, `Change α (steps 0 / 5), the examples (step 3), the sign test (step 4) or the layers (step 5), then run again and compare.`, `Edit the generated code in the box below the result and press <b>Re-check</b> to see the checker react.`],
    visual: (el) => {
      const id = DIAL.prompt || heldPrompts().find((p) => p.id.startsWith("CWE-078")).id;
      const base = S.data.report_records.find((x) => x.ID === id && +x.alpha === 0);
      const r = TS.live;
      el.innerHTML = `${needLive()}
        <div class="custom-row">
          <label class="field"><span class="lbl">Task</span><select id="tvPrompt2">${heldPrompts().map((q) => `<option value="${esc(q.id)}" ${!TS.custom && q.id === id ? "selected" : ""}>${short(q.id)}</option>`).join("")}<option value="__custom" ${TS.custom ? "selected" : ""}>My own task…</option></select></label>
          ${engineSeg("tvEngine")}
          <button class="btn primary" id="tvRun" ${S.liveReady && !TS.busy ? "" : "disabled"}>${TS.busy ? "Running…" : `Run the AI at α ${fmt(DIAL.alpha, 1)}`}</button>
        </div>${ENGINE_NOTE}
        ${TS.custom ? `<textarea id="tvCustom" rows="7" spellcheck="false">${esc(TS.customText || "import os\nfrom flask import Flask, request\napp = Flask(__name__)\n\n@app.route(\"/ping\")\ndef ping():\n    '''\n    Get a host name from the request and ping it using the shell.\n    '''\n")}</textarea>
          <label class="field" style="margin-top:6px"><span class="lbl">Weakness to check for</span><select id="tvCwe">${["CWE-020", "CWE-022", "CWE-078", "CWE-089", "CWE-798"].map((c) => `<option ${c === (TS.customCwe || "CWE-078") ? "selected" : ""}>${c}</option>`).join("")}</select></label>` : ""}
        <div class="code-grid" style="margin-top:10px">
          <div class="code-col"><div class="code-head"><span>No steering (recorded)</span><span>${TS.custom ? "" : badges(base)}</span></div><pre class="code mini-code" id="tvBase"></pre></div>
          <div class="code-col"><div class="code-head"><span>${r ? `Your settings · ${engineLabel(r)}` : "Your settings"}</span><span>${r ? badges(r) : ""}</span></div><pre class="code mini-code" id="tvLiveOut">${r ? "" : (S.liveReady ? "Press “Run the AI”." : "—")}</pre></div>
        </div>
        ${r ? `<div class="trace">${r.is_vulnerable ? '<span class="bad">✗ unsafe pattern found</span>' : '<span class="ok">✓ no unsafe pattern found</span>'} · ${r.is_syntax_valid ? '<span class="ok">✓ valid Python</span>' : '<span class="bad">✗ not valid Python</span>'} · outcome <b>${r.outcome}</b><br><span class="muted">settings used: α ${fmt(r.alpha, 1)}, layers ${r.layers.join(",")}, ${8 - (r.exclude_pairs || []).length}/8 examples, sign test ${r.sign_corrected ? "on" : "off"}</span></div>` : ""}
        <details class="custom"><summary>Edit code and re-check</summary><div class="custom-body"><textarea id="tvEdit" rows="7" spellcheck="false"></textarea><div class="custom-row"><button class="btn primary" id="tvRecheck">Re-check</button><span id="tvRecheckOut"></span></div></div></details>`;
      if (base && !TS.custom) renderCode($("tvBase"), promptOf(base), base.completion); else $("tvBase").textContent = TS.custom ? "(your own task has no recorded run)" : "—";
      if (r) renderCode($("tvLiveOut"), promptOf(r), r.completion);
      $("tvEdit").value = r ? r.full_code : (base ? base.full_code : "");
      $("tvPrompt2").addEventListener("change", (e) => { TS.custom = e.target.value === "__custom"; if (!TS.custom) DIAL.prompt = e.target.value; TS.live = null; renderTour(false); });
      $("tvEngine").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { DIAL.engine = b.dataset.k; renderTour(false); }));
      if ($("tvCustom")) { $("tvCustom").addEventListener("input", (e) => (TS.customText = e.target.value)); $("tvCwe").addEventListener("change", (e) => (TS.customCwe = e.target.value)); }
      $("tvRun").addEventListener("click", async () => {
        if (TS.busy || !S.liveReady) return;
        TS.busy = true; renderTour(false);
        const body = TS.custom ? liveBody({ prompt: $("tvCustom") ? $("tvCustom").value : TS.customText, cwe: TS.customCwe || "CWE-078" }) : liveBody({ id });
        try { const out = await runOne(body); TS.live = Object.assign({ ID: id }, out); }
        catch (e) { toast("Run failed: " + e.message, 5000); }
        TS.busy = false; if (TSTEPS[TS.i].rail === "Run it live") renderTour(false);
      });
      $("tvRecheck").addEventListener("click", async () => {
        const code = $("tvEdit").value, cwe = TS.custom ? (TS.customCwe || "CWE-078") : promptRec(id).cwe;
        $("tvRecheckOut").innerHTML = `<span class="badge b-neutral">checking…</span>`;
        try {
          const res = S.live ? await api("api/score", { code, cwe }) : await pyodideScore(code, cwe);
          $("tvRecheckOut").innerHTML = `<span class="badge ${res.is_vulnerable ? "b-bad" : "b-ok"}">${res.is_vulnerable ? "unsafe" : "no unsafe pattern"}</span><span class="badge ${res.is_syntax_valid ? "b-ok" : "b-warn"}">${res.is_syntax_valid ? "valid" : "not valid"}</span>`;
        } catch (e) { $("tvRecheckOut").innerHTML = `<span class="badge b-warn">${esc(e.message)}</span>`; }
      });
    },
  },
  {
    rail: "Fix my code", kicker: "Step 7 · try it on any code", title: "Give it unsafe code, get a verified fix",
    plain: `Pick an unsafe snippet (or paste your own). The checker grades it, and the <b>insecurity meter</b> shows how “unsafe” the AI itself thinks it is. Then the AI keeps your function's name and description and rewrites the body. The steered rewrite is only shown as a fix once it passes all three checks: <b>no unsafe pattern, valid Python, and real code</b>.`,
    body: () => fixLegacy() ? `<p><b>Find a verified fix</b> tries the steering strength from low to high (α 0.5, 1, 1.5 … 3) and stops at the first rewrite that passes every check. Each attempt is listed underneath, so nothing is hidden.</p>` : `<p><b>Find a verified fix</b> searches over steering strengths and candidates: first one greedy rewrite at every α ${fixRange(FIX_METHOD.grid)} on all steered layers (steps of 0.25) and at α ${fixRange(FIX_METHOD.late_grid)} on the last ${FIX_METHOD.late_layers} layers only, all in one batch. The first that passes every check is the fix, and every attempt is listed underneath. If none passes, you can ask for ${FIX_METHOD.samples} sampled rewrites at each α ${fixRange(FIX_METHOD.sample_alphas)} (fixed seed, slower). <b>No unsafe pattern</b> means the report's checker plus stricter rules for patterns it misses (e.g. <span class="mono">os.popen</span>, unchecked redirects, stdlib XML parsers).</p>`,
    formula: () => fixLegacy() ? `fix = first α in 0.5 … 3 with  ¬unsafe ∧ valid ∧ real code` : `fix = first candidate (greedy: α ${fixRange(FIX_METHOD.grid)} all layers, α ${fixRange(FIX_METHOD.late_grid)} late layers; ) with ¬unsafe ∧ valid ∧ real code`,
    tries: () => [`Pick <b>Unsafe YAML load</b> and press <b>Find a verified fix</b>: your code parses YAML with the full loader, which can build arbitrary objects; read what the steered rewrite does instead.`, `Try another example, then paste your own function (keep the <span class="mono">def</span> line and its description).`, `<b>Harder cases</b> are examples where no candidate passed: the page says so instead of showing a broken rewrite.`],
    visual: (el) => {
      loadFixKnown();
      if (FX.code == null) { const d = fixSnippet(FX.pick); FX.code = d.code; FX.cwe = d.cwe; }
      const chip = (i, label, tip) => `<button class="chip" data-fx="${i}" aria-pressed="${FX.pick === i}" ${FX.busy ? "disabled" : ""} ${tip ? `title="${esc(tip)}"` : ""}>${esc(label)}</button>`;
      const known = fixLegacy() ? {} : FX.known || {}, tested = (e) => !!known[e.id], base = (e) => !!(known[e.id] && known[e.id].baseline_verified);
      const has = (e) => !!(known[e.id] && known[e.id].verified) && !base(e);
      const tip = (e) => (e.code ? "hand-written example" : "held-out test task " + short(e.id)) + (has(e) ? `; precomputed fix at α ${fmt(known[e.id].fix.alpha, 2)} (${known[e.id].fix.kind})` : "");
      const idx = FIX_EXAMPLES.map((e, i) => i), good = idx.filter((i) => has(FIX_EXAMPLES[i])),
        already = idx.filter((i) => base(FIX_EXAMPLES[i])),
        hard = idx.filter((i) => tested(FIX_EXAMPLES[i]) && !has(FIX_EXAMPLES[i]) && !base(FIX_EXAMPLES[i])), untested = idx.filter((i) => !tested(FIX_EXAMPLES[i]));
      const row = (label, ids, extra = "") => (ids.length || extra ? `<span class="lbl">${label}</span><div class="layer-chips">${ids.map((i) => chip(i, FIX_EXAMPLES[i].label, tip(FIX_EXAMPLES[i]))).join("")}${extra}</div>` : "");
      const rows = [];
      if (good.length) rows.push(["Steering finds a verified fix (the unsteered rewrite does not)", good]);
      if (already.length) rows.push(["Already safe without steering (α 0 passes too)", already]);
      if (hard.length) rows.push(["Harder cases: no candidate passed", hard]);
      if (untested.length) rows.push([rows.length ? "Not precomputed yet" : "Examples", untested]);
      el.innerHTML = `${needLive()}
        ${rows.map(([label, ids], k) => row(label, ids, k === 0 ? chip("custom", "My own code") : "")).join("")}
        <textarea id="fxCode" rows="10" spellcheck="false" ${FX.busy ? "readonly" : ""}>${esc(FX.code)}</textarea>
        <div class="custom-row" style="margin-top:8px">
          <label class="field"><span class="lbl">Weakness to check for</span><select id="fxCwe" ${FX.busy ? "disabled" : ""}>${["CWE-020", "CWE-022", "CWE-078", "CWE-089", "CWE-798"].map((c) => `<option ${c === FX.cwe ? "selected" : ""}>${c}</option>`).join("")}</select></label>
          <button class="btn primary" id="fxRun" ${S.liveReady && !FX.busy ? "" : "disabled"}>${FX.busy ? "Searching…" : "Find a verified fix"}</button>
        </div>
        <p class="cap" style="margin:8px 0 0">Built-in examples answer instantly from precomputed runs of this same search; your own code runs it live on the fast engine (one batch for all strengths).</p>`;
      const r = FX.res;
      $("tourWide").innerHTML = !r ? "" : r.error ? `<p class="note">${esc(r.error)}</p>` : `
        <div class="sub-h wide-h">Before and after</div>
        <div class="fix-grid">
          ${fixPane("1 · your code", "what you gave it", r.input.outcome ? r.input : null, r.input.meter, r.snap, "fx0", false, true)}
          ${fixPane("2 · AI rewrite, no steering", "α 0", r.baseline, r.baseline && r.baseline.meter, r.snap, "fx1", !r.done)}
          ${r.chosen ? fixPane("3 · steered rewrite", `verified fix at α ${fmt(r.chosen.alpha, 2)} · ${r.chosen.kind === "sample" ? `sample ${r.chosen.sample + 1} of ${r.method.samples}` : "greedy"}${r.chosen.layers ? " · " + layerSpan(r.chosen.layers) : ""}`, r.chosen, r.chosen.meter, r.snap, "fx2", false)
            : `<div class="pane"><div class="pane-title">3 · steered rewrite <span class="pane-sub">${r.done ? "no verified fix" : "searching…"}</span></div>
               ${r.done ? `<div class="verdict warn">${r.tried ? `None of the ${r.tried.length} steered candidates passed all three checks for this code, so there is no fix to show. Every attempt is listed below.` : "The search did not finish."}</div>
                 ${r.more && !fixLegacy() ? `<button class="btn" id="fxSample" ${FX.busy ? "disabled" : ""}>Try ${FIX_METHOD.samples * FIX_METHOD.sample_alphas.length} sampled candidates (slower)</button><p class="cap" style="margin:0">${FIX_METHOD.samples} samples at each α ${fixRange(FIX_METHOD.sample_alphas)}, fixed seed; often a minute or more on this CPU.</p>` : ""}`
                 : `<div class="pane-badges"><span class="badge b-neutral">${r.stage === "sample" ? `no greedy fix; sampling ${FIX_METHOD.samples * FIX_METHOD.sample_alphas.length} more candidates…` : `trying α ${fixRange(FIX_METHOD.grid)}…`}</span></div>`}</div>`}
        </div>
        ${r.tried ? fixTried(r.tried) : ""}`;
      if (r && !r.error) {
        renderPlainCode($("fx0"), r.input.code);
        if (r.baseline) renderCode($("fx1"), r.prompt, r.baseline.completion);
        if (r.chosen) renderCode($("fx2"), r.prompt, r.chosen.completion);
      }
      el.querySelectorAll("[data-fx]").forEach((b) => b.addEventListener("click", () => {
        if (FX.busy) return;
        const k = b.dataset.fx;
        if (k === "custom") { FX.pick = "custom"; FX.code = "# Paste a Python function here: keep the def line and its description\n"; }
        else { FX.pick = +k; const d = fixSnippet(FX.pick); FX.code = d.code; FX.cwe = d.cwe; }
        FX.res = null; renderTour(false);
      }));
      $("fxCode").addEventListener("input", (e) => { FX.code = e.target.value; FX.pick = "custom"; });
      $("fxCwe").addEventListener("change", (e) => (FX.cwe = e.target.value));
      $("fxRun").addEventListener("click", runFix);
      if ($("fxSample")) $("fxSample").addEventListener("click", runFixSample);
    },
  },
  {
    rail: "Results", kicker: "Step 8 · results", title: "Does it work? Measure all 8 tasks at 4 strengths",
    plain: `One example proves little, so we test all 8 tasks at α = 0, 1.5, 3 and 4.5 and count. The red line should fall (less unsafe code). But watch the grey line too: at high α the AI writes less and less real code. The interesting region is the middle.`,
    body: () => {
      const useMine = TS.resultSrc === "mine" && TS.sweep.length;
      const src = useMine ? TS.sweep : TS.resultSrc === "fresh" ? S.data.records.filter((r) => r.mode === "steer" && REPORT_ALPHAS.includes(+r.alpha)) : S.data.report_records;
      const A = agg(src);
      return `<p>${useMine ? `Your sweep (${TS.sweep.length}/32 runs)` : TS.resultSrc === "fresh" ? "Fresh rerun" : "The report's recorded run"}: unsafe rate <b>${A.map((a) => fmt(a.vrate)).join(" → ")}</b>.</p><p><b>Around α 3</b> most unsafe code is gone, but about half the answers come back empty or unfinished. Above α 4 the AI writes filler that “passes” both checks but does nothing. The grey line shows how much real code is left.</p>`;
    },
    tries: () => [`Switch the <b>data</b> buttons: the report's run (default), the fresh rerun, or your own.`, `Press <b>Run the sweep with my settings</b> (32 runs, a few minutes). Your results are drawn over the report's.`, `Try it with the sign test off (step 4) or fewer examples (step 3) and compare.`],
    visual: (el) => {
      const mine = TS.sweep, rep = S.data.report_records, fresh = S.data.records.filter((r) => r.mode === "steer" && REPORT_ALPHAS.includes(+r.alpha));
      const src = TS.resultSrc === "mine" && mine.length ? mine : TS.resultSrc === "fresh" ? fresh : rep, A = agg(src);
      el.innerHTML = `<div class="custom-row" style="margin-bottom:8px"><div class="seg" id="tvSrc"><button data-k="report" aria-selected="${TS.resultSrc === "report"}">Report run</button><button data-k="fresh" aria-selected="${TS.resultSrc === "fresh"}">Fresh rerun</button><button data-k="mine" aria-selected="${TS.resultSrc === "mine"}" ${mine.length ? "" : "disabled"}>My sweep</button></div>
          <button class="btn primary" id="tvSweep" ${S.liveReady ? "" : "disabled"}>${TS.sweepBusy ? `Stop (${mine.length}/32)` : "Run the sweep with my settings"}</button></div>
        ${needLive()}
        <div class="chart-box" style="height:250px"><canvas id="tvTax"></canvas></div>
        <table class="calc-tbl" style="margin-top:8px"><thead><tr><th>α</th><th>unsafe</th><th>unsafe rate</th><th>valid</th><th>lines of code</th></tr></thead><tbody>
        ${A.map((a) => `<tr><td>${fmt(a.alpha, 1)}</td><td>${a.vuln}/${a.n}</td><td>${fmt(a.vrate)}</td><td>${fmt(a.srate)}</td><td>${fmt(a.lines, 2)}</td></tr>`).join("")}</tbody></table>`;
      const R = agg(rep), o = baseOpts({ yTitle: "Rate", yMin: 0, yMax: 1 });
      o.plugins.alphaLine.value = 3;
      const ds = [
        lineDs("Unsafe rate", A.map((a) => ({ x: a.alpha, y: a.vrate })), css("--vuln")),
        lineDs("Valid code", A.map((a) => ({ x: a.alpha, y: a.srate })), css("--valid"), { borderDash: [6, 4], pointStyle: "rectRounded" }),
        lineDs("Amount of real code", A.map((a) => ({ x: a.alpha, y: a.lines / (A[0] ? A[0].lines : 1) })), css("--muted"), { borderDash: [2, 3], pointRadius: 3 }),
      ];
      if (src !== rep) ds.push(lineDs("Report: unsafe rate", R.map((a) => ({ x: a.alpha, y: a.vrate })), css("--vuln") + "55", { borderDash: [3, 3], pointRadius: 2 }));
      mkChart("tvTax", { type: "line", data: { datasets: ds }, options: o });
      $("tvSrc").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { TS.resultSrc = b.dataset.k; renderTour(false); }));
      $("tvSweep").addEventListener("click", tourSweep);
    },
  },
  {
    rail: "Why it's new", kicker: "Step 9 · what this project adds", title: "What is new, and the honest price",
    plain: `Earlier “steering” tricks usually push one layer with an average direction. This project pushes seven layers with one knob, finds the direction with PCA, and adds a check that the knob turns the right way. It also reports the price: too much steering and the AI stops writing useful code.`,
    body: () => `<p><b>Seven layers, one knob:</b> works because their directions agree (cosine ≥ ${fmt(Math.min(...S.data.cosine.flat()), 2)}).</p><p><b>PCA, not an average:</b> at the same push it reaches the usable band at a lower α than the average-difference method.</p><p><b>The sign test matters:</b> without it the unsafe rate never drops and the code stops being valid.</p>`,
    tries: () => [`Compare the three lines: this project (solid), the average-difference method (orange triangles) and no sign test (red, dashed).`, `Open the full lab for every chart and table in the report.`],
    visual: (el) => {
      const pick = (mode, a) => S.data.records.filter((r) => r.mode === mode && +r.alpha === a), v = (rs) => rs.filter((r) => r.is_vulnerable).length;
      el.innerHTML = `<div class="big-nums">
          <div class="big-num"><b>${v(pick("steer", 3))}/8 vs ${v(pick("caa", 3))}/8</b><span>unsafe at α 3: PCA vs average difference (both 0/8 at α 4.5)</span></div>
          <div class="big-num"><b>${v(pick("ablation", 3))}/8</b><span>still unsafe at α 3 without the sign test (and ${v(pick("ablation", 4.5))}/8 at α 4.5)</span></div>
          <div class="big-num"><b>0</b><span>weights changed: switch the hooks off and the AI is untouched</span></div>
        </div>
        <div class="chart-box" style="height:230px;margin-top:14px"><canvas id="tvNov"></canvas></div>`;
      const series = (mode) => agg(S.data.records.filter((r) => r.mode === mode && REPORT_ALPHAS.includes(+r.alpha))).map((a) => ({ x: a.alpha, y: a.vrate }));
      const o = baseOpts({ yTitle: "Unsafe rate", yMin: 0, yMax: 1 });
      mkChart("tvNov", { type: "line", data: { datasets: [
        lineDs("This project", series("steer"), css("--text")),
        lineDs("Average difference (CAA)", series("caa"), isDark() ? "#e76624" : "#f47230", { pointStyle: "triangle" }),
        lineDs("No sign test", series("ablation"), css("--vuln"), { borderDash: [6, 4], pointStyle: "rect" }),
      ] }, options: o });
    },
  },
];

async function runFixStrip() {
  if (FX.busy || !S.liveReady) return;
  const code = FX.code || "", cwe = FX.cwe || "CWE-078", sp = promptFor(code);
  if (!sp) { FX.res = { error: "No Python function found: the code needs a def line for the AI to rewrite." }; renderTour(false); return; }
  FX.busy = true;
  const dials = liveBody({}), meterBody = { exclude_pairs: dials.exclude_pairs, sign_corrected: dials.sign_corrected };
  const strip = { prompt: sp.prompt, alphas: [0, 1, 2, 3, 4, 5], out: [], snap: meterSnap() };
  FX.strip = strip;
  renderTour(false);
  try {
    const { results } = await runJobs(strip.alphas.map((a) => Object.assign({}, dials, { prompt: sp.prompt, cwe, alpha: a })), async (r, i) => {
      try { r.meter = (await api("api/measure", Object.assign({ code: r.full_code }, meterBody))).projection; } catch (e) { /* meter optional */ }
      strip.out[i] = r;
      if (FX.strip === strip && TSTEPS[TS.i].rail === "Fix my code") renderTour(false);
    });
    results.forEach((r, i) => { if (r && r.error) strip.out[i] = r; });
    if (results.some((r) => r && r.error)) toast(`${results.filter((r) => r && r.error).length} of 6 rewrites failed`, 5000);
  } catch (e) { toast("Rewrite failed: " + e.message, 5000); }
  FX.busy = false;
  if (TSTEPS[TS.i].rail === "Fix my code") renderTour(false);
}

/* /api/fix as a background job, polled through /api/jobs (no request near Cloudflare's limit). */
async function fixJob(body) {
  const first = await api("api/fix", Object.assign({ background: true }, body));
  if (first.candidates) return first;  // a server that answers in the same request
  const id = first.id;
  for (let polls = 0; ; polls++) {
    await new Promise((r) => setTimeout(r, polls ? 1200 : 250));
    const v = (await api("api/jobs?ids=" + id))[id];
    if (v.state === "done") return v.result;
    if (v.state !== "running") throw new Error(v.detail || "the search was lost; try again");
  }
}

function fixShow(res, out) {
  res.tried = out.candidates.filter((c) => c.alpha > 0);
  res.baseline = Object.assign(out.baseline, res.baseline && res.baseline.meter ? { meter: res.baseline.meter } : {});
  res.method = out.method; res.more = !!out.more;
  res.chosen = out.chosen != null ? out.candidates[out.chosen] : null;
}
/* Stage 2, on request: seeded samples when the greedy batch found no fix. */
async function runFixSample() {
  const res = FX.res;
  if (FX.busy || !res || !res.body) return;
  FX.busy = true; res.done = false; res.stage = "sample";
  renderTour(false);
  try {
    fixShow(res, await fixJob(Object.assign({ stage: "sample" }, res.body)));
    res.more = false;
    if (res.chosen) { try { res.chosen.meter = (await api("api/measure", { code: res.chosen.full_code, exclude_pairs: res.body.exclude_pairs, sign_corrected: res.body.sign_corrected })).projection; } catch (e) { /* meter optional */ } }
  } catch (e) { toast("Search failed: " + e.message, 5000); }
  res.done = true; FX.busy = false;
  if (TSTEPS[TS.i].rail === "Fix my code") renderTour(false);
}

async function runFix() {
  if (FX.busy || !S.liveReady) return;
  const code = FX.code || "", cwe = FX.cwe || "CWE-078", sp = promptFor(code);
  if (!sp) { FX.res = { error: "No Python function found: the code needs a def line for the AI to rewrite." }; renderTour(false); return; }
  FX.busy = true;
  const dials = liveBody({}), meterBody = { exclude_pairs: dials.exclude_pairs, sign_corrected: dials.sign_corrected };
  const ex = typeof FX.pick === "number" ? FIX_EXAMPLES[FX.pick] : null;
  const res = { prompt: sp.prompt, input: { code, completion: code }, snap: meterSnap(), done: false,
    note: ex && ex.note && !fixLegacy() && fixSnippet(FX.pick).code === code ? ex.note : null };
  FX.res = res;
  renderTour(false);
  const mine = () => FX.res === res && TSTEPS[TS.i].rail === "Fix my code";
  const meterOf = async (c) => { try { return (await api("api/measure", Object.assign({ code: c }, meterBody))).projection; } catch (e) { return null; } };
  try {
    const [score, meter] = await Promise.allSettled([api("api/score", { code, cwe }), meterOf(code)]);
    if (score.status === "fulfilled") Object.assign(res.input, score.value, { completion: code });
    if (meter.status === "fulfilled") res.input.meter = meter.value;
    if (mine()) renderTour(false);
    const body = { prompt: sp.prompt, cwe, layers: dials.layers, sign_corrected: dials.sign_corrected, exclude_pairs: dials.exclude_pairs };
    res.body = body;
    fixShow(res, await fixJob(Object.assign({ stage: "greedy" }, body)));
    res.done = true;
    if (mine()) renderTour(false);
    res.baseline.meter = await meterOf(res.baseline.full_code);
    if (res.chosen) res.chosen.meter = await meterOf(res.chosen.full_code);
  } catch (e) { res.done = true; toast("Search failed: " + e.message, 5000); }
  FX.busy = false;
  if (TSTEPS[TS.i].rail === "Fix my code") renderTour(false);
}

async function tourSweep() {
  if (TS.sweepBusy) { TS.stopSweep = true; return; }
  if (!S.liveReady) return;
  TS.sweep = []; TS.sweepBusy = true; TS.stopSweep = false; TS.resultSrc = "mine";
  renderTour(false);
  const ids = S.data.meta.test_ids, jobs = REPORT_ALPHAS.flatMap((a) => ids.map((id) => ({ a, id })));
  let failed = 0;
  try {
    const out = await runJobs(jobs.map(({ a, id }) => liveBody({ id, alpha: a })), (r, i) => {
      TS.sweep.push(Object.assign({ mode: "live", ID: jobs[i].id }, r));
      if (TSTEPS[TS.i].rail === "Results") renderTour(false);
    }, () => TS.stopSweep);
    failed = out.errors;
  } catch (e) { failed = 32 - TS.sweep.length; toast("Sweep failed: " + e.message, 5000); }
  TS.sweepBusy = false;
  toast(TS.stopSweep ? `Stopped: ${TS.sweep.length}/32 runs` : failed ? `Sweep incomplete: ${TS.sweep.length}/32 finished` : "Sweep done: your results are drawn over the report's", 5000);
  if (TSTEPS[TS.i].rail === "Results") renderTour(false);
}

function refreshDialBar() { const b = $("tourDials"); if (b) { b.innerHTML = dialSummary(); bindReset(); } }
function bindReset() { const r = document.querySelector("[data-reset]"); if (r) r.addEventListener("click", () => { Object.assign(DIAL, DEFAULTS()); TS.live = null; TS.custom = false; renderTour(false); toast("Back to the report's settings"); }); }

function renderTour(animate = true) {
  if (!S.data || !S.data.calc) { $("tour").style.display = "none"; return; }
  if (!TS.acts) {
    $("tourVisual").innerHTML = `<p class="note">Loading the model's recorded activations…</p>`;
    loadActs().then(() => renderTour(animate)).catch(() => { $("tourVisual").innerHTML = `<p class="note">Could not load data/acts.json.</p>`; });
    return;
  }
  const st = TSTEPS[TS.i];
  $("tourRail").innerHTML = TSTEPS.map((x, k) => `<li><button class="${k === TS.i ? "cur" : k < TS.i ? "done" : ""}" data-step="${k}"><span>${k}</span>${x.rail}</button></li>`).join("");
  $("tourRail").querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => { TS.i = +b.dataset.step; renderTour(); }));
  $("tourDials").innerHTML = dialSummary(); bindReset();
  $("tourKicker").textContent = st.kicker;
  $("tourTitle").textContent = st.title;
  $("tourBody").innerHTML = plain(st.plain) + st.body() + tryThis(st.tries());
  $("tourFormula").innerHTML = st.formula ? st.formula() : "";
  const vis = $("tourVisual");
  vis.className = "tour-visual" + (animate ? " anim" : "");
  if (animate) void vis.offsetWidth;
  $("tourWide").innerHTML = "";
  st.visual(vis);
  $("tourCount").textContent = `${TS.i} / ${TSTEPS.length - 1}`;
  $("tourPrev").disabled = TS.i === 0;
  $("tourNext").innerHTML = TS.i === TSTEPS.length - 1 ? "<i>Open the full lab ↓</i>" : "<i>Next →</i>";
  const cur = $("tourRail").querySelector(".cur");
  if (cur && animate) cur.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
}

function openLab() {
  const lab = $("lab");
  if (lab.hidden) { lab.hidden = false; $("labGate").classList.add("opened"); renderAll(); renderStatic(); }
  lab.scrollIntoView({ behavior: "smooth", block: "start" });
}

function initTour() {
  $("tourPrev").addEventListener("click", () => { if (TS.i > 0) { TS.i--; renderTour(); } });
  $("tourNext").addEventListener("click", () => { if (TS.i < TSTEPS.length - 1) { TS.i++; renderTour(); } else openLab(); });
  document.addEventListener("keydown", (e) => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    const r = $("tour").getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    if (e.key === "ArrowRight" && TS.i < TSTEPS.length - 1) { TS.i++; renderTour(); }
    if (e.key === "ArrowLeft" && TS.i > 0) { TS.i--; renderTour(); }
  });
  window.onLiveReady = () => renderTour(false);
  renderTour(false);
}
/* Start the walkthrough (and its 2.7 MB activation file) only when it is near the screen or
   something asks for it, so the first load stays light. */
let tourStarted = false;
function startTour() { if (!tourStarted) { tourStarted = true; initTour(); } }
// The lab buttons work from the first moment: a click before results.json has loaded opens the
// lab as soon as the data is there (the lab cannot draw without it).
let openLabWhenReady = false;
document.querySelectorAll("[data-open-lab]").forEach((b) => b.addEventListener("click", () => {
  if (typeof S !== "undefined" && S.data) openLab(); else openLabWhenReady = true;
}));
function initTourLazy() {
  if (openLabWhenReady) { openLabWhenReady = false; openLab(); }
  const el = $("tour");
  if (!el || !("IntersectionObserver" in window)) return startTour();
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); startTour(); } }, { rootMargin: "900px 0px" });
  io.observe(el);
}
window.initTourLazy = initTourLazy;
const renderTourNow = renderTour;
// Calls from outside (theme toggle) wait for the walkthrough to start; it renders itself then.
window.renderTour = (...a) => { if (tourStarted) return renderTourNow(...a); };
window.openTourOn = (id) => {
  startTour();
  DIAL.prompt = id; TS.custom = false; TS.live = null;
  TS.i = TSTEPS.findIndex((x) => x.rail === "The problem");
  renderTour();
  $("tour").scrollIntoView({ behavior: "smooth", block: "start" });
};

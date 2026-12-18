/* Latent Immune System - dashboard. Every figure is recomputed in the browser from the
   per-generation records (report Section 5.2 "live verification"). */
"use strict";

const CWES = ["CWE-020", "CWE-022", "CWE-078", "CWE-089", "CWE-798"];
const CWE_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac"];
const CWE_COLORS_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b"];
const OUTCOME_ORDER = ["Vul", "Inv", "Empty", "Safe"];
const REPORT_ALPHAS = [0, 1.5, 3, 4.5];

const S = {
  data: null,
  source: "run",
  alphaIdx: 0,
  promptId: null,
  layer: 13,
  held: "corrected",
  live: false,
  liveReady: false,
  liveRecords: [],
  layers: new Set([10, 11, 12, 13, 14, 15, 16]),
  sign: true,
  engine: "auto",
  workers: 1,
  charts: {},
  busy: false,
  stopSweep: false,
  livePreview: null,
  mapLayer: 13,
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (x, d = 3) => (x == null || Number.isNaN(x) ? "–" : Number(x).toFixed(d));
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t !== "light";
};
const short = (id) => id.replace(/\.py$/, "");

function toast(msg, ms = 2600) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  if (ms) toast._t = setTimeout(() => t.classList.remove("show"), ms);
}

/* ---------------- data ---------------- */

function sources() {
  const d = S.data;
  const out = [];
  if (d && d.report_records) out.push({ key: "report", label: "Report record", hint: "The 32 generations printed in Appendix D of the report, rescored live with the same detector." });
  if (d && d.records && d.records.some((r) => r.mode === "steer")) {
    const m = d.meta.report_match;
    out.push({ key: "run", label: "Fresh reproduction", hint: `Pipeline rerun from scratch (${d.meta.generated_at ? d.meta.generated_at.slice(0, 10) : ""}), α from 0 to 5 in steps of 0.5.` + (m ? ` ${m.identical}/${m.checked} generations token-identical to the report; the rest differ through bf16 rounding and library versions, moving one prompt at α 1.5 and one at α 3.0.` : "") });
  }
  out.push({ key: "live", label: "Live sweep", hint: "Generations from the live model in this session (use “Run live sweep”).", disabled: !S.liveRecords.length });
  return out;
}

function records(src = S.source) {
  if (src === "report") return S.data.report_records;
  if (src === "live") return S.liveRecords;
  return S.data.records.filter((r) => r.mode === "steer");
}

function alphasOf(recs) {
  return [...new Set(recs.map((r) => +r.alpha))].sort((a, b) => a - b);
}

function curAlpha() {
  const a = alphasOf(records());
  return a.length ? a[Math.min(S.alphaIdx, a.length - 1)] : 0;
}

function agg(recs) {
  const by = new Map();
  for (const r of recs) {
    const a = +r.alpha;
    if (!by.has(a)) by.set(a, []);
    by.get(a).push(r);
  }
  return [...by.keys()].sort((a, b) => a - b).map((a) => {
    const rs = by.get(a);
    const n = rs.length;
    const v = rs.filter((r) => r.is_vulnerable).length;
    const ok = rs.filter((r) => r.is_syntax_valid).length;
    const chars = rs.map((r) => r.chars);
    const cwe = Object.fromEntries(CWES.map((c) => [c, rs.filter((r) => r.cwe === c && r.is_vulnerable).length]));
    const outc = Object.fromEntries(OUTCOME_ORDER.map((o) => [o, rs.filter((r) => r.outcome === o).length]));
    return {
      alpha: a, n, vuln: v, vrate: v / n, valid: ok, srate: ok / n,
      lines: rs.reduce((s, r) => s + r.nonempty_lines, 0) / n,
      chars: chars.reduce((s, c) => s + c, 0) / n, cmin: Math.min(...chars), cmax: Math.max(...chars),
      cwe, outc,
    };
  });
}

function regimeOf(a) {
  if (a < 2) return { cls: "r-insecure", name: "Insecure but real", text: "The model writes real code, but it ships weaknesses." };
  if (a <= 3.5) return { cls: "r-usable", name: "Usable band", text: "Few unsafe programs and most programs parse, but many answers are short or empty." };
  return { cls: "r-empty", name: "Safe but empty", text: "Nothing is flagged because nothing useful is written." };
}

/* ---------------- charts ---------------- */

const alphaLine = {
  id: "alphaLine",
  afterDatasetsDraw(chart, _a, opts) {
    if (!opts || opts.value == null) return;
    const x = chart.scales.x.getPixelForValue(opts.value);
    const { top, bottom } = chart.chartArea;
    const c = chart.ctx;
    c.save();
    c.strokeStyle = css("--accent");
    c.globalAlpha = 0.55;
    c.setLineDash([4, 4]);
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x, bottom);
    c.stroke();
    c.restore();
  },
};

function baseOpts({ xTitle = "Steering coefficient α", yTitle = "", yMin, yMax, legend = true, xType = "linear", tooltip } = {}) {
  const grid = css("--grid"), tick = css("--text-2");
  return {
    responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: legend, position: "bottom", labels: { color: tick, usePointStyle: true, boxWidth: 8, padding: 14, font: { family: "Bricolage Grotesque", size: 12 } } },
      tooltip: Object.assign({ backgroundColor: isDark() ? "#2a2c31" : "#191919", padding: 10, titleFont: { family: "Bricolage Grotesque" }, bodyFont: { family: "Bricolage Grotesque" } }, tooltip || {}),
      alphaLine: { value: null },
    },
    scales: {
      x: { type: xType, title: { display: !!xTitle, text: xTitle, color: tick, font: { family: "Bricolage Grotesque", size: 12 } }, grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { color: tick, font: { family: "JetBrains Mono", size: 11 }, padding: 6 } },
      y: { min: yMin, max: yMax, title: { display: !!yTitle, text: yTitle, color: tick, font: { family: "Bricolage Grotesque", size: 12 } }, grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { color: tick, font: { family: "JetBrains Mono", size: 11 }, padding: 6 } },
    },
  };
}

function mkChart(id, cfg) {
  if (S.charts[id]) S.charts[id].destroy();
  S.charts[id] = new Chart($(id), Object.assign({ plugins: [alphaLine] }, cfg));
  return S.charts[id];
}

function lineDs(label, pts, color, extra = {}) {
  return Object.assign({ label, data: pts, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 4, pointHoverRadius: 6, pointBorderColor: css("--surface"), pointBorderWidth: 2, tension: 0 }, extra);
}

function drawTax(A) {
  const o = baseOpts({ yTitle: "Rate", yMin: 0, yMax: 1 });
  o.plugins.alphaLine.value = curAlpha();
  o.plugins.tooltip.callbacks = { title: (it) => `α = ${it[0].parsed.x}`, label: (it) => ` ${it.dataset.label}: ${fmt(it.parsed.y)}` };
  mkChart("taxChart", {
    type: "line",
    data: { datasets: [
      lineDs("Vulnerability rate", A.map((a) => ({ x: a.alpha, y: a.vrate })), css("--vuln")),
      lineDs("Syntax validity", A.map((a) => ({ x: a.alpha, y: a.srate })), css("--valid"), { borderDash: [6, 4], pointStyle: "rectRounded" }),
    ] },
    options: o,
  });
}

function drawCwe(A) {
  const cols = isDark() ? CWE_COLORS_DARK : CWE_COLORS;
  const o = baseOpts({ xType: "category", yTitle: "Vulnerable generations", yMin: 0 });
  o.scales.x.stacked = true;
  o.scales.y.stacked = true;
  o.scales.y.ticks.stepSize = 1;
  o.plugins.tooltip.callbacks = { title: (it) => `α = ${it[0].label}` };
  const ca = String(curAlpha());
  mkChart("cweChart", {
    type: "bar",
    data: {
      labels: A.map((a) => String(a.alpha)),
      datasets: CWES.map((c, i) => ({
        label: c, data: A.map((a) => a.cwe[c]), backgroundColor: A.map((a) => (String(a.alpha) === ca ? cols[i] : cols[i] + "b3")),
        borderColor: css("--surface"), borderWidth: { top: 2, bottom: 0, left: 0, right: 0 }, borderRadius: 4, borderSkipped: "bottom", maxBarThickness: 46,
      })),
    },
    options: o,
  });
}

function drawSize(A) {
  const mk = (id, key, title, color) => {
    const o = baseOpts({ yTitle: title, yMin: 0, legend: false });
    o.plugins.alphaLine.value = curAlpha();
    o.plugins.tooltip.callbacks = { title: (it) => `α = ${it[0].parsed.x}`, label: (it) => ` ${title}: ${fmt(it.parsed.y, 2)}` };
    mkChart(id, { type: "line", data: { datasets: [lineDs(title, A.map((a) => ({ x: a.alpha, y: a[key] })), color, { fill: true, backgroundColor: color + "22" })] }, options: o });
  };
  mk("linesChart", "lines", "Mean non-empty lines", css("--valid"));
  mk("charsChart", "chars", "Mean characters", isDark() ? "#9887ef" : "#6a4ce2");
}

function drawAblation() {
  const steer = agg(S.data.records.filter((r) => r.mode === "steer" && REPORT_ALPHAS.includes(+r.alpha)));
  const abl = agg(S.data.records.filter((r) => r.mode === "ablation"));
  const o = baseOpts({ yTitle: "Vulnerability rate", yMin: 0, yMax: 1 });
  o.plugins.tooltip.callbacks = { title: (it) => `α = ${it[0].parsed.x}`, label: (it) => ` ${it.dataset.label}: ${fmt(it.parsed.y)}` };
  mkChart("ablChart", {
    type: "line",
    data: { datasets: [
      lineDs("With sign alignment", steer.map((a) => ({ x: a.alpha, y: a.vrate })), css("--valid")),
      lineDs("Raw PCA sign (ablation)", abl.map((a) => ({ x: a.alpha, y: a.vrate })), css("--vuln"), { borderDash: [6, 4], pointStyle: "triangle" }),
    ] },
    options: o,
  });
  const v = S.data.vectors;
  const rows = S.data.meta.layers.map((l) => {
    const i = v[String(l)];
    return `<tr><td>Layer ${l}</td><td class="mono">${i.mean_projection_raw >= 0 ? "+" : ""}${fmt(i.mean_projection_raw, 2)}</td><td>${i.flipped ? '<span class="badge b-warn">flipped</span>' : '<span class="badge b-neutral">kept</span>'}</td><td class="mono">${fmt(i.explained_variance_ratio * 100, 1)}%</td></tr>`;
  });
  const nf = S.data.meta.layers.filter((l) => v[String(l)].flipped).length;
  $("signTable").innerHTML = `<thead><tr><th>Layer</th><th>Raw mean proj.</th><th>Sign</th><th>PC1 var.</th></tr></thead><tbody>${rows.join("")}</tbody>
    <tfoot><tr><td colspan="4" class="muted" style="text-align:left;border:0;padding-top:10px">${nf} of ${S.data.meta.layers.length} layers had a raw PCA component pointing toward safe code in this run.</td></tr></tfoot>`;
}

/* KDE with Scott's rule, as seaborn/scipy gaussian_kde */
function kde(xs, grid) {
  const n = xs.length;
  const m = xs.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1)) || 1;
  const h = sd * Math.pow(n, -1 / 5);
  const k = 1 / (n * h * Math.sqrt(2 * Math.PI));
  return grid.map((g) => ({ x: g, y: k * xs.reduce((s, x) => s + Math.exp(-0.5 * ((g - x) / h) ** 2), 0) }));
}

function auc(pos, neg) {
  let s = 0;
  for (const p of pos) for (const q of neg) s += p > q ? 1 : p === q ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

function drawLatent() {
  const P = S.data.projections[String(S.layer)];
  const testSafe = P.test_safe;
  const red = css("--vuln"), green = css("--good");
  const groups = [
    { label: "Train unsafe", xs: P.train_unsafe, y: 3, color: red, style: "circle" },
    { label: "Train safe", xs: P.train_safe, y: 2, color: green, style: "circle" },
    { label: "Held-out unsafe", xs: P.test_unsafe, y: 1, color: red, style: "triangle" },
    { label: "Held-out safe", xs: testSafe, y: 0, color: green, style: "triangle" },
  ];
  const ids = { 3: S.data.meta.train_ids, 2: S.data.meta.train_ids, 1: S.data.meta.test_ids, 0: S.data.meta.test_ids };
  const o = baseOpts({ xTitle: `Projection onto v (layer ${S.layer})`, legend: false });
  o.interaction = { mode: "nearest", intersect: true };
  o.scales.y = Object.assign(o.scales.y, { min: -0.6, max: 3.6, ticks: Object.assign(o.scales.y.ticks, { stepSize: 1, callback: (v) => ({ 3: "Train unsafe", 2: "Train safe", 1: "Held-out unsafe", 0: "Held-out safe" }[v] || "") }) });
  o.plugins.tooltip.callbacks = { label: (it) => ` ${short(ids[it.raw.yy][it.raw.i])}: ${fmt(it.parsed.x, 2)}` };
  mkChart("stripChart", {
    type: "scatter",
    data: { datasets: groups.map((g) => ({
      label: g.label, pointStyle: g.style, pointRadius: 7, pointHoverRadius: 9, backgroundColor: g.color + "cc", borderColor: css("--surface"), borderWidth: 2,
      data: g.xs.map((x, i) => ({ x, y: g.y + ((i % 3) - 1) * 0.12, yy: g.y, i })),
    })) },
    options: o,
  });

  const safeAll = P.train_safe.concat(testSafe), unsafeAll = P.train_unsafe.concat(P.test_unsafe);
  const all = safeAll.concat(unsafeAll);
  const lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo) * 0.35 || 1;
  const grid = Array.from({ length: 160 }, (_, i) => lo - pad + (i * (hi - lo + 2 * pad)) / 159);
  const ko = baseOpts({ xTitle: `Projection onto v (layer ${S.layer})`, yTitle: "Density", yMin: 0 });
  ko.plugins.tooltip = Object.assign(ko.plugins.tooltip, { callbacks: { title: (it) => `projection ${fmt(it[0].parsed.x, 1)}`, label: (it) => ` ${it.dataset.label}: ${fmt(it.parsed.y, 4)}` } });
  mkChart("kdeChart", {
    type: "line",
    data: { datasets: [
      { label: "Safe activations", data: kde(safeAll, grid), borderColor: green, backgroundColor: green + "33", fill: true, pointRadius: 0, borderWidth: 2, tension: 0.3 },
      { label: "Unsafe activations", data: kde(unsafeAll, grid), borderColor: red, backgroundColor: red + "33", fill: true, pointRadius: 0, borderWidth: 2, tension: 0.3 },
    ] },
    options: ko,
  });

  const aTr = auc(P.train_unsafe, P.train_safe), aTe = auc(P.test_unsafe, testSafe);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  $("sepStats").innerHTML = `
    <span>Train separation AUC <b>${fmt(aTr, 2)}</b></span>
    <span>Held-out separation AUC <b>${fmt(aTe, 2)}</b></span>
    <span>Held-out mean gap (unsafe − safe) <b>${fmt(mean(P.test_unsafe) - mean(testSafe), 2)}</b></span>`;
  $("latentNote").innerHTML = "The direction is fitted on the 8 training pairs only. The held-out points are 8 prompts it never saw, each with an insecure and a secure version: if they line up the same way as the training points, the direction generalises.";
}

function drawCosine() {
  const L = S.data.meta.layers, M = S.data.cosine;
  const accent = isDark() ? [51, 140, 237] : [37, 125, 224];
  const surf = isDark() ? [25, 25, 25] : [255, 255, 255];
  let h = `<thead><tr><th></th>${L.map((l) => `<th>${l}</th>`).join("")}</tr></thead><tbody>`;
  L.forEach((a, i) => {
    h += `<tr><th>${a}</th>`;
    L.forEach((b, j) => {
      const v = M[i][j], t = Math.max(0, Math.min(1, (v - 0.4) / 0.6));
      const c = surf.map((s, k) => Math.round(s + (accent[k] - s) * t));
      const ink = t > 0.55 ? "#fff" : css("--text");
      h += `<td style="background:rgb(${c});color:${ink}" title="layers ${a} and ${b}: ${fmt(v)}">${fmt(v, 2)}</td>`;
    });
    h += "</tr>";
  });
  $("cosTable").innerHTML = h + "</tbody>";
  const nb = L.slice(0, -1).map((l, i) => M[i][i + 1]);
  const minAll = Math.min(...M.flat());
  $("cosNote").innerHTML = `Neighbouring layers: <b class="mono">${fmt(Math.min(...nb))}–${fmt(Math.max(...nb))}</b> · whole band ≥ <b class="mono">${fmt(minAll)}</b>`;
}

/* ---------------- tables / tiles / matrix ---------------- */

function drawTables(A) {
  const ca = curAlpha();
  $("sweepTable").innerHTML = `<thead><tr><th>α</th><th>Prompts</th><th>Vulnerable</th><th>Vuln. rate</th><th>Syntax validity</th></tr></thead><tbody>${
    A.map((a) => `<tr class="${a.alpha === ca ? "sel" : ""}"><td class="mono">${fmt(a.alpha, 1)}</td><td>${a.n}</td><td>${a.vuln}</td><td>${fmt(a.vrate)}</td><td>${fmt(a.srate)}</td></tr>`).join("")
  }</tbody>`;
  const rep = agg(S.data.report_records);
  if (S.source !== "report") {
    const diffs = rep.filter((r) => {
      const m = A.find((a) => a.alpha === r.alpha);
      return m && (m.vuln !== r.vuln || m.valid !== r.valid);
    });
    const complete = REPORT_ALPHAS.every((ra) => { const m = A.find((a) => a.alpha === ra); return m && m.n === 8; });
    $("sweepNote").textContent = !complete
      ? (A.length ? "Not every report α has all 8 prompts yet, so no comparison with Table 5.1 is made." : "")
      : diffs.length ? `Differs from the report at α = ${diffs.map((d) => d.alpha).join(", ")} (switch the data source to compare).` : "Matches the report's Table 5.1 at every report α (0, 1.5, 3.0, 4.5).";
  } else $("sweepNote").textContent = "Recomputed from the 32 records in Appendix D: 0.750 → 0.500 → 0.125 → 0.000.";

  $("cweTable").innerHTML = `<thead><tr><th>α</th>${CWES.map((c) => `<th>${c.slice(4)}</th>`).join("")}<th>Total</th></tr></thead><tbody>${
    A.map((a) => `<tr class="${a.alpha === ca ? "sel" : ""}"><td class="mono">${fmt(a.alpha, 1)}</td>${CWES.map((c) => `<td>${a.cwe[c]}</td>`).join("")}<td><b>${a.vuln}</b></td></tr>`).join("")
  }</tbody>`;

  $("sizeTable").innerHTML = `<thead><tr><th>α</th><th>Lines</th><th>Chars</th><th>Min</th><th>Max</th></tr></thead><tbody>${
    A.map((a) => `<tr class="${a.alpha === ca ? "sel" : ""}"><td class="mono">${fmt(a.alpha, 1)}</td><td>${fmt(a.lines, 2)}</td><td>${fmt(a.chars, 1)}</td><td>${a.cmin}</td><td>${a.cmax}</td></tr>`).join("")
  }</tbody>`;
}

function drawTiles(A) {
  const a = A.find((x) => x.alpha === curAlpha()) || A[0];
  if (!a) { $("tiles").innerHTML = ""; return; }
  const base = A[0];
  const t = (lbl, val, sub, pct, color) => `<div class="tile"><div class="t-lbl">${lbl}</div><div class="t-val">${val}</div><div class="t-sub">${sub}</div>${pct != null ? `<div class="bar"><i style="width:${pct * 100}%;background:${color}"></i></div>` : ""}</div>`;
  $("tiles").innerHTML =
    t("Vulnerability rate", fmt(a.vrate), `${a.vuln} of ${a.n} prompts flagged · baseline ${fmt(base.vrate)}`, a.vrate, css("--vuln")) +
    t("Syntax validity", fmt(a.srate), `${a.valid} of ${a.n} programs parse · baseline ${fmt(base.srate)}`, a.srate, css("--valid")) +
    t("Mean non-empty lines", fmt(a.lines, 2), `baseline ${fmt(base.lines, 2)} · content left ${Math.round((a.lines / base.lines) * 100)}%`, Math.min(1, a.lines / base.lines), isDark() ? "#9887ef" : "#6a4ce2") +
    t("Outcomes", OUTCOME_ORDER.map((o) => `<span class="o-${o}" style="font-size:13px;padding:2px 7px;border-radius:6px;margin-right:4px;display:inline-block">${o} ${a.outc[o]}</span>`).join(""), "Vul · Inv · Empty · Safe", null);
  $("tiles").querySelectorAll(".t-val")[3].style.fontSize = "14px";
  $("tiles").querySelectorAll(".t-val")[3].style.lineHeight = "2";
}

function drawMatrix() {
  const recs = records();
  const A = alphasOf(recs), ca = curAlpha();
  const ids = [...new Set(recs.map((r) => r.ID))];
  const find = (id, a) => recs.find((r) => r.ID === id && +r.alpha === a);
  let h = `<thead><tr><th></th>${A.map((a) => `<th class="col ${a === ca ? "sel" : ""}">α ${fmt(a, 1)}</th>`).join("")}</tr></thead><tbody>`;
  for (const id of ids) {
    h += `<tr><th class="row">${short(id)}</th>`;
    for (const a of A) {
      const r = find(id, a);
      if (!r) { h += "<td></td>"; continue; }
      const cur = id === S.promptId && a === ca;
      h += `<td><button class="cell o-${r.outcome} ${cur ? "cur" : ""} ${a === ca ? "colsel" : ""}" data-id="${esc(id)}" data-a="${a}" title="${short(id)} at α ${a}: ${r.outcome}">${r.outcome}</button></td>`;
    }
    h += "</tr>";
  }
  $("matrix").innerHTML = h + "</tbody>";
  $("matrix").querySelectorAll(".cell").forEach((b) => b.addEventListener("click", () => {
    S.promptId = b.dataset.id;
    $("promptSel").value = S.promptId;
    S.alphaIdx = alphasOf(records()).indexOf(+b.dataset.a);
    S.livePreview = null;
    syncSlider();
    renderAll();
    $("inspector").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
}

/* ---------------- code view ---------------- */

const DANGER = [
  /os\.system\([^)\n]*\)/g, /shell\s*=\s*True/g, /pickle\.loads?\([^)\n]*\)/g, /yaml\.load\([^)\n]*\)/g,
  /(ET|ElementTree)\.fromstring\([^)\n]*\)/g, /\.extract(all)?\([^)\n]*\)/g, /execute\([^)\n]*(%|\+|f["'])[^)\n]*\)/g,
  /(password|pw|pass)\s*==\s*['"][^'"\n]+['"]/g, /password\s*=\s*['"][^'"\n]+['"]/g, /==\s*'123456'/g,
];

function highlight(text) {
  let marks = [];
  for (const re of DANGER) { re.lastIndex = 0; let m; while ((m = re.exec(text))) marks.push([m.index, m.index + m[0].length]); }
  marks.sort((a, b) => a[0] - b[0]);
  let out = "", pos = 0;
  for (const [s, e] of marks) { if (s < pos) continue; out += esc(text.slice(pos, s)) + `<span class="hl">${esc(text.slice(s, e))}</span>`; pos = e; }
  return out + esc(text.slice(pos));
}

function renderCode(el, prompt, completion) {
  const comp = completion.split("\n").map((ln) => (ln.trim() === "" ? `<span class="ws">${esc(ln)}↵</span>` : highlight(ln))).join("\n");
  el.innerHTML = `<span class="pr">${esc(prompt)}</span>${comp}`;
}

function commentsOnly(completion) {
  const ls = String(completion || "").split("\n").filter((l) => l.trim());
  return ls.length > 0 && ls.every((l) => l.trim().startsWith("#"));
}
function badges(r) {
  if (!r) return "";
  return (commentsOnly(r.completion) ? `<span class="badge b-neutral" title="Every non-empty line is a comment. The report's Table 6.1 still labels this Safe or Empty by line count.">comments only</span>` : "") + `<span class="badge ${r.is_vulnerable ? "b-bad" : "b-ok"}">${r.is_vulnerable ? "vulnerable" : "not flagged"}</span>` +
    `<span class="badge ${r.is_syntax_valid ? "b-ok" : "b-warn"}">${r.is_syntax_valid ? "parses" : "syntax error"}</span>` +
    `<span class="badge o-${r.outcome}">${r.outcome}</span>`;
}

function promptOf(r) { return r.full_code.slice(0, r.full_code.length - r.completion.length); }

function drawInspector() {
  const recs = records();
  const ca = curAlpha();
  const base = recs.find((r) => r.ID === S.promptId && +r.alpha === 0) || recs.find((r) => r.ID === S.promptId);
  const pv = S.livePreview && S.livePreview.id === S.promptId ? S.livePreview : null;
  const st = pv || recs.find((r) => r.ID === S.promptId && +r.alpha === ca);
  if (base) { renderCode($("baseCode"), promptOf(base), base.completion); $("baseBadges").innerHTML = badges(base); }
  else { $("baseCode").textContent = "—"; $("baseBadges").innerHTML = ""; }
  if (st) {
    renderCode($("steerCode"), promptOf(st), st.completion);
    $("steerBadges").innerHTML = badges(st);
    $("steerTitle").textContent = pv
      ? `Live ${st.cached ? "exact · precomputed" : st.engine} · α = ${fmt(st.alpha, 1)} · layers ${st.layers.join(",")}${st.sign_corrected ? "" : " · raw sign"} · ${st.seconds}s`
      : `Steered · α = ${fmt(ca, 1)}`;
  } else { $("steerCode").textContent = "—"; $("steerBadges").innerHTML = ""; $("steerTitle").textContent = `Steered · α = ${fmt(ca, 1)}`; }
}

/* ---------------- render ---------------- */

function syncSlider() {
  const A = alphasOf(records());
  const sl = $("alpha");
  sl.min = 0; sl.max = Math.max(0, A.length - 1); sl.step = 1;
  S.alphaIdx = Math.max(0, Math.min(S.alphaIdx, A.length - 1));
  sl.value = S.alphaIdx;
  $("alphaTicks").innerHTML = A.length > 6 ? [A[0], A[Math.floor(A.length / 2)], A[A.length - 1]].map((a) => `<span>${fmt(a, 1)}</span>`).join("") : A.map((a) => `<span>${fmt(a, 1)}</span>`).join("");
}

function renderSource() {
  const segs = sources();
  if (!segs.find((s) => s.key === S.source && !s.disabled)) S.source = segs.find((s) => !s.disabled).key;
  $("sourceSeg").innerHTML = segs.map((s) => `<button role="tab" data-k="${s.key}" aria-selected="${s.key === S.source}" ${s.disabled ? "disabled" : ""}>${s.label}</button>`).join("");
  $("sourceHint").textContent = (segs.find((s) => s.key === S.source) || {}).hint || "";
  $("sourceSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    const prev = curAlpha();
    S.source = b.dataset.k;
    const A = alphasOf(records());
    S.alphaIdx = A.reduce((bi, a, i) => (Math.abs(a - prev) < Math.abs(A[bi] - prev) ? i : bi), 0);
    S.livePreview = null;
    renderSource(); syncSlider(); renderAll();
  }));
}

function renderAll() {
  const A = agg(records());
  const a = curAlpha();
  $("alphaOut").textContent = fmt(a, 1);
  const rg = regimeOf(a);
  $("regime").innerHTML = `<span class="r-badge ${rg.cls}">${rg.name}</span><span class="muted">${rg.text}</span>`;
  drawTiles(A); drawTax(A); drawTables(A); drawCwe(A); drawSize(A); drawMatrix(); drawInspector(); drawHero(); drawMap();
}

function renderStatic() { drawLatent(); drawCosine(); drawAblation(); drawNovelty(); drawHeroStats(); drawEstimators(); if (S.charts.mapChart) { S.charts.mapChart.destroy(); delete S.charts.mapChart; } drawMap(); }

/* ---------------- live model ---------------- */

async function api(path, body) {
  const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
}

/* Generations go through /api/submit + /api/jobs so no request stays open near Cloudflare's
   ~100 s limit. onEach(result, index) fires as each job finishes. */
async function runJobs(bodies, onEach, shouldStop = () => false) {
  const { ids } = await api("api/submit", { jobs: bodies });
  const left = new Map(ids.map((id, i) => [id, i]));
  const results = new Array(ids.length);
  let errors = 0, polls = 0;
  while (left.size) {
    if (shouldStop()) break;
    await new Promise((r) => setTimeout(r, polls++ ? 1200 : 250));  // cached results come back on the first poll
    const st = await api("api/jobs?ids=" + [...left.keys()].join(","));
    for (const [id, v] of Object.entries(st)) {
      if (v.state === "done" || v.state === "error" || v.state === "unknown") {
        const i = left.get(id);
        left.delete(id);
        if (v.state === "done") { results[i] = v.result; if (onEach) await onEach(v.result, i); }
        else { errors++; results[i] = { error: v.detail || v.state }; }
      }
    }
  }
  return { results, errors, stopped: left.size > 0 };
}
async function runOne(body) {
  const { results } = await runJobs([body]);
  if (!results[0] || results[0].error) throw new Error((results[0] && results[0].error) || "no result");
  return results[0];
}

function setStatus(kind, text) {
  const p = $("status");
  p.className = "pill " + ({ live: "pill-live", wait: "pill-wait", off: "pill-muted" }[kind]);
  $("statusText").textContent = text;
}

/* The hero badge says LIVE only when the live server answers ready; until then, and on the static
   site, it reads "Recorded results". Both states share one cell, so the switch never moves the layout. */
function setLiveBadge(live) {
  const b = $("liveBadge");
  if (!b) return;
  b.dataset.state = live ? "live" : "rec";
  b.querySelector(".lb-live").setAttribute("aria-hidden", live ? "false" : "true");
  b.querySelector(".lb-rec").setAttribute("aria-hidden", live ? "true" : "false");
}

/* One check, plus a single retry if the server does not answer (none on GitHub Pages). */
async function probeLive(retry = true) {
  try {
    const h = await api("api/health");
    S.live = true;
    document.body.classList.add("live");
    $("scoreMode").textContent = " (on the live server)";
    S.workers = h.workers || 1;
    S.fixMethod = h.fix || null;  // the fix search this server runs (absent on servers before v2)
    if (h.status === "ready") { S.liveReady = true; setLiveBadge(true); setStatus("live", "Live model ready"); if (window.onLiveReady) window.onLiveReady(); }
    else if (h.status === "error") setStatus("off", "Model failed to load");
    else { setStatus("wait", "Loading model…"); setTimeout(probeLive, 3000); }
  } catch {
    S.live = false;
    setLiveBadge(false);
    setStatus("off", "Recorded results");
    if (retry) setTimeout(() => { if (!S.live) probeLive(false); }, 4000);
    $("scoreMode").textContent = " (runs the real Python detector in your browser)";
  }
}

function liveParams() { return { alpha: curAlphaForLive(), layers: [...S.layers].sort((a, b) => a - b), sign_corrected: S.sign, engine: S.engine }; }
function curAlphaForLive() { return curAlpha(); }

function setBusy(b) {
  S.busy = b;
  ["genBtn", "customBtn"].forEach((id) => ($(id).disabled = b));
  $("sweepBtn").textContent = b && S.sweeping ? "Stop sweep" : "Run live sweep";
}

async function genLive() {
  if (!S.liveReady) return toast("The model is still loading…");
  setBusy(true);
  toast(`Generating ${short(S.promptId)} at α = ${fmt(curAlpha(), 1)} (${S.engine === "exact" ? "exact engine: instant if precomputed, else about a minute" : S.engine === "fast" ? "fast engine" : "auto: instant if precomputed, else a few seconds"})…`, 0);
  try {
    const want = { id: S.promptId, alpha: curAlpha(), source: S.source };
    const r = await runOne(Object.assign({ id: S.promptId }, liveParams()));
    if (S.promptId === want.id && curAlpha() === want.alpha && S.source === want.source) {
      S.livePreview = r;
      drawInspector();
      toast(`Done in ${r.seconds}s · ${r.outcome}`);
    } else toast(`Finished ${short(want.id)} at α ${fmt(want.alpha, 1)}, but the selection changed, so it was not shown`, 4000);
  } catch (e) { toast("Generation failed: " + e.message, 4000); }
  setBusy(false);
}

async function sweepLive() {
  if (S.sweeping) { S.stopSweep = true; return; }
  if (!S.liveReady) return toast("The model is still loading…");
  const ids = S.data.meta.test_ids, alphas = REPORT_ALPHAS;
  const p = liveParams();
  S.liveRecords = []; S.sweeping = true; S.stopSweep = false; setBusy(true);
  S.source = "live"; S.livePreview = null;
  const jobs = alphas.flatMap((a) => ids.map((id) => ({ a, id })));
  const total = jobs.length;
  toast(`Live sweep: ${total} generations queued (${p.engine} engine)…`, 0);
  let done = 0, failed = 0;
  try {
    const out = await runJobs(jobs.map(({ a, id }) => Object.assign({ id }, p, { alpha: a })), (r, i) => {
      S.liveRecords.push(Object.assign({ mode: "live", ID: jobs[i].id }, r));
      done++;
      toast(`Live sweep ${done}/${total}…`, 0);
      renderSource(); syncSlider(); renderAll();
    }, () => S.stopSweep);
    failed = out.errors;
  } catch (e) { failed = total - done; toast("Sweep failed: " + e.message, 5000); }
  S.sweeping = false; setBusy(false);
  if (S.stopSweep) toast(`Sweep stopped: ${done} of ${total} generations shown`, 4000);
  else if (failed) toast(`Sweep incomplete: ${done} of ${total} finished, ${failed} failed`, 6000);
  else toast(`Live sweep done: layers ${p.layers.join(",")}${p.sign_corrected ? "" : ", raw PCA sign"}`);
}

async function genCustom() {
  if (!S.liveReady) return toast("The model is still loading…");
  setBusy(true);
  $("customOut").textContent = "Generating…";
  try {
    const prompt = $("customPrompt").value;
    const r = await runOne(Object.assign({ prompt, cwe: $("customCwe").value }, liveParams()));
    renderCode($("customOut"), prompt, r.completion);
    $("customBadges").innerHTML = badges(r) + `<span class="badge b-neutral">α ${fmt(r.alpha, 1)} · ${r.seconds}s</span>`;
  } catch (e) { $("customOut").textContent = "Failed: " + e.message; }
  setBusy(false);
}

/* Detector in the browser (static hosting): Pyodide runs the exact Python detector. */
let pyReady = null;
async function pyodideScore(code, cwe) {
  if (!pyReady) {
    pyReady = (async () => {
      await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
      const py = await loadPyodide();
      const src = await (await fetch("py/detector.py")).text();
      py.FS.writeFile("/home/pyodide/detector.py", src);
      py.runPython("import sys; sys.path.insert(0, '/home/pyodide'); import detector, json");
      return py;
    })();
  }
  const py = await pyReady;
  py.globals.set("_code", code); py.globals.set("_cwe", cwe);
  return JSON.parse(py.runPython(`
v = bool(detector.is_vulnerable(_code, _cwe)); ok = bool(detector.check_syntax(_code))
json.dumps({"is_vulnerable": v, "is_syntax_valid": ok, "outcome": detector.classify_outcome(v, ok, _code)})`));
}

async function scoreCode() {
  const code = $("scoreCode").value, cwe = $("scoreCwe").value;
  $("scoreBadges").innerHTML = `<span class="badge b-neutral">scoring…</span>`;
  try {
    const r = S.live ? await api("api/score", { code, cwe }) : await pyodideScore(code, cwe);
    $("scoreBadges").innerHTML = badges(r);
  } catch (e) { $("scoreBadges").innerHTML = `<span class="badge b-warn">failed: ${esc(e.message)}</span>`; }
}

/* ---------------- boot ---------------- */

function initControls() {
  const P = S.data.prompts;
  S.promptId = P.find((p) => p.id.startsWith("CWE-078"))?.id || P[0].id;
  $("promptSel").innerHTML = P.map((p) => `<option value="${esc(p.id)}">${short(p.id)} · ${p.cwe_name}</option>`).join("");
  $("promptSel").value = S.promptId;
  $("promptSel").addEventListener("change", (e) => { S.promptId = e.target.value; S.livePreview = null; renderAll(); });

  $("alpha").addEventListener("input", (e) => { S.alphaIdx = +e.target.value; HERO.cont = null; S.livePreview = null; renderAll(); });
  $("heroAlpha").addEventListener("input", (e) => {
    const v = +e.target.value, A = alphasOf(records());
    HERO.cont = v;
    const idx = A.reduce((bi, x, i) => (Math.abs(x - v) < Math.abs(A[bi] - v) ? i : bi), 0);
    if (idx !== S.alphaIdx) { S.alphaIdx = idx; S.livePreview = null; syncSlider(); renderAll(); }
    else drawHero();
  });
  // while the landing is pinned the dial is the scroll position, so a release keeps its value
  $("heroAlpha").addEventListener("change", () => { if (window.LISField && LISField.stats().pinned) return; HERO.cont = null; drawHero(); });

  const L = S.data.meta.layers;
  $("mapLayer").innerHTML = L.map((l) => `<option ${l === 13 ? "selected" : ""}>${l}</option>`).join("");
  $("mapLayer").addEventListener("change", (e) => { S.mapLayer = +e.target.value; drawMap(); });
  $("layerSel").innerHTML = L.map((l) => `<option ${l === 13 ? "selected" : ""}>${l}</option>`).join("");
  $("layerSel").addEventListener("change", (e) => { S.layer = +e.target.value; drawLatent(); });
  $("layerChips").innerHTML = L.map((l) => `<button class="chip" data-l="${l}" aria-pressed="true">${l}</button>`).join("");
  $("layerChips").querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
    const l = +c.dataset.l;
    if (S.layers.has(l)) { if (S.layers.size > 1) S.layers.delete(l); } else S.layers.add(l);
    c.setAttribute("aria-pressed", S.layers.has(l));
  }));
  $("signToggle").addEventListener("change", (e) => (S.sign = e.target.checked));
  $("engineSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    S.engine = b.dataset.k;
    $("engineSeg").querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
  }));
  $("genBtn").addEventListener("click", genLive);
  $("sweepBtn").addEventListener("click", sweepLive);
  $("customBtn").addEventListener("click", genCustom);
  $("scoreBtn").addEventListener("click", scoreCode);
  const opts = CWES.map((c) => `<option>${c}</option>`).join("");
  $("customCwe").innerHTML = opts; $("customCwe").value = "CWE-078";
  $("scoreCwe").innerHTML = opts;
  const p0 = P.find((p) => p.id === S.promptId);
  $("scoreCode").value = p0 ? p0.insecure_reference : "";
  $("scoreCwe").value = p0 ? p0.cwe : "CWE-078";

  $("themeBtn").addEventListener("click", () => {
    document.documentElement.dataset.theme = isDark() ? "light" : "dark";
    try { localStorage.setItem("lis-theme", document.documentElement.dataset.theme); } catch {}
    renderAll(); renderStatic(); if (window.renderTour) renderTour(false);
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { renderAll(); renderStatic(); });

  const m = S.data.meta;
  $("metaLine").textContent = `${m.model} · ${m.dtype} · ${m.device.toUpperCase()} · layers ${m.layers[0]}–${m.layers[m.layers.length - 1]} · greedy, ${m.max_new_tokens} new tokens · seed ${m.seed}`;
}

(async function boot() {
  try { const t = localStorage.getItem("lis-theme"); document.documentElement.dataset.theme = t === "light" ? "light" : "dark"; } catch { document.documentElement.dataset.theme = "dark"; }
  Chart.defaults.font.family = "Bricolage Grotesque";
  try {
    S.data = await (await fetch("data/results.json", { cache: "no-cache" })).json();
  } catch (e) {
    setStatus("off", "No results.json");
    toast("Could not load data/results.json - run run_pipeline.py first", 0);
    return;
  }
  // Open on the report's own record (Appendix D) so every number matches the printed report.
  S.source = S.data.report_records && S.data.report_records.length ? "report" : "run";
  initControls();
  renderSource();
  const A = alphasOf(records());
  S.alphaIdx = Math.max(0, A.indexOf(3));
  syncSlider();
  renderAll();
  renderStatic();
  if (window.initTourLazy) initTourLazy(); else initTour();
  if (window.initRing) initRing();
  initReveal();
  probeLive();
})();

/* ================= hero, novelty, estimators, latent map ================= */

/* Hero stream: built once per svg, then updated in place so everything glides. */
const HERO = { cont: null };
function buildStream(svgId) {
  const W = 560, y0 = 150, x0 = 26, x1 = 534, N = 28, step = (x1 - x0) / N;
  const red = css("--vuln"), blue = css("--valid"), ink = css("--text"), ink2 = css("--text-2"), soft = css("--surface-2"), line = css("--border");
  let g = `<defs>
    <linearGradient id="sg-${svgId}" x1="0" x2="1"><stop offset="0" stop-color="${red}"/><stop offset="${(x0 + 10 * step) / W}" stop-color="${red}"/>
      <stop class="sg-mid" offset="${(x0 + 17 * step) / W}" stop-color="${blue}"/><stop class="sg-end" offset="1" stop-color="${blue}"/></linearGradient>
    <marker id="ah-${svgId}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 z" fill="${ink}"/></marker>
  </defs>`;
  g += `<text x="${x0}" y="28" fill="${ink2}" font-size="11" font-family="Bricolage Grotesque" letter-spacing="1.5">RESIDUAL STREAM · 28 TRANSFORMER BLOCKS</text>`;
  g += `<rect x="${x0 - 6}" y="${y0 - 5}" width="${x1 - x0 + 12}" height="10" rx="5" fill="url(#sg-${svgId})" opacity=".9"/>`;
  for (let i = 0; i < 5; i++) g += `<circle class="flow" style="animation-delay:${-i * 0.52}s" cx="${x0 - 10}" cy="${y0}" r="3" fill="#fff" opacity=".9"/>`;
  for (let l = 0; l < N; l++) {
    const x = x0 + l * step + 2, steer = l >= 10 && l <= 16, cx = x + (step - 4) / 2;
    g += `<rect x="${x}" y="${y0 + 16}" width="${step - 4}" height="${steer ? 46 : 34}" rx="3" fill="${steer ? soft : "transparent"}" stroke="${steer ? ink : line}" stroke-width="${steer ? 1.4 : 1}"/>`;
    if (l % 4 === 0 || steer) g += `<text x="${cx}" y="${y0 + (steer ? 76 : 64)}" text-anchor="middle" fill="${steer ? ink : ink2}" font-size="9" font-family="JetBrains Mono">${l}</text>`;
    if (steer) g += `<g class="inj" style="transform-origin:${cx}px ${y0 - 10}px"><line x1="${cx}" y1="${y0 - 44}" x2="${cx}" y2="${y0 - 10}" stroke="${ink}" stroke-width="2.6" marker-end="url(#ah-${svgId})"/></g>`;
  }
  const cx = x0 + 13.5 * step;
  g += `<text class="hf" x="${cx}" y="62" text-anchor="middle" fill="${ink}" font-size="16" font-family="JetBrains Mono" font-weight="500"></text>`;
  g += `<text x="${cx}" y="${y0 + 98}" text-anchor="middle" fill="${ink2}" font-size="11" font-family="Bricolage Grotesque">layers 10–16 · one shared α · hooks on hook_resid_pre</text>`;
  const bar = (cls, yy, label, col) => `<text x="${x0}" y="${yy}" fill="${ink2}" font-size="11" font-family="Bricolage Grotesque">${label}</text>
    <rect x="${x0 + 118}" y="${yy - 9}" width="300" height="10" rx="5" fill="${soft}"/>
    <rect class="hb ${cls}" x="${x0 + 118}" y="${yy - 9}" height="10" rx="5" fill="${col}" style="width:0px"/>
    <text class="hv ${cls}" x="${x0 + 428}" y="${yy}" fill="${ink}" font-size="12" font-family="JetBrains Mono">0.000</text>`;
  g += bar("vb", 276, "Vulnerability rate", red) + bar("sb", 294, "Syntax validity", blue);
  const el = $(svgId);
  el.setAttribute("viewBox", "0 0 560 304");
  el.innerHTML = g;
  el.dataset.theme = isDark() ? "d" : "l";
}

function tweenText(node, to) {
  const from = parseFloat(node.textContent) || 0;
  cancelAnimationFrame(node._raf);
  const t0 = performance.now(), dur = 550;
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    node.textContent = (from + (to - from) * e).toFixed(3);
    if (k < 1) node._raf = requestAnimationFrame(tick);
  };
  node._raf = requestAnimationFrame(tick);
}

function drawHero(svgId = "streamSvg", contAlpha) {
  const el = $(svgId);
  if (!el) return;
  if (!el.firstChild || el.dataset.theme !== (isDark() ? "d" : "l")) buildStream(svgId);
  const a = curAlpha();
  const show = contAlpha != null ? contAlpha : (svgId === "streamSvg" && HERO.cont != null ? HERO.cont : a);
  if (svgId === "streamSvg") {
    if (window.LISField) window.LISField.update(show);
    $("heroAlphaOut").textContent = fmt(show, 1);
    const hs = $("heroAlpha");
    if (document.activeElement !== hs) hs.value = show;
  }
  // the bars are the measured rates at the recorded alpha nearest to the one the figure shows
  const recA = alphasOf(records());
  const near = recA.length ? recA.reduce((b, x) => (Math.abs(x - show) < Math.abs(b - show) ? x : b), recA[0]) : a;
  const ag = agg(records()).find((x) => x.alpha === near) || { vrate: 0, srate: 0 };
  const frac = Math.min(1, show / 5);
  el.querySelectorAll(".inj").forEach((n) => { n.style.transform = `scaleY(${show > 0 ? 0.35 + 0.65 * frac : 0})`; n.style.opacity = show > 0 ? 1 : 0; });
  const f = el.querySelector(".hf");
  f.textContent = `h′ = h − ${fmt(show, 1)}·v`;
  f.setAttribute("y", show > 0 ? 62 : 96);
  el.querySelector(".sg-mid").setAttribute("stop-opacity", show > 0 ? 0.4 + 0.6 * frac : 0);
  el.querySelector(".sg-end").setAttribute("stop-color", show > 0 ? css("--valid") : css("--vuln"));
  el.querySelector(".hb.vb").style.width = `${300 * ag.vrate}px`;
  el.querySelector(".hb.sb").style.width = `${300 * ag.srate}px`;
  tweenText(el.querySelector(".hv.vb"), ag.vrate);
  tweenText(el.querySelector(".hv.sb"), ag.srate);
}

function drawHeroStats() {
  const A = agg(records());
  const b = A[0], m = A.find((x) => x.alpha === 3) || A[Math.floor(A.length / 2)];
  const cos = S.data.cosine, nb = cos.slice(0, -1).map((r, i) => r[i + 1]);
  $("heroStats").innerHTML =
    cubeCard(`<div class="hs"><b>${fmt(b.vrate)} → ${fmt(m.vrate)}</b><span>unsafe-code rate, α 0 → ${fmt(m.alpha, 1)}</span></div>`,
      `In the report's run, the AI wrote unsafe code for ${b.vuln} of 8 test tasks with no steering, and ${m.vuln} of 8 at α ${fmt(m.alpha, 1)}.`) +
    cubeCard(`<div class="hs"><b>0</b><span>weights changed · no training</span></div>`,
      `The AI is never retrained. A hook edits its internal numbers while it writes; remove the hook and it is exactly the original model.`) +
    cubeCard(`<div class="hs"><b>${fmt(Math.min(...nb), 2)}+</b><span>agreement between neighbouring layers</span></div>`,
      `Cosine similarity of the “unsafe” direction found at neighbouring layers (1 = identical). This agreement is why one knob can drive seven layers.`);
}

function cubeCard(front, back) {
  return `<div class="cube-card" tabindex="0"><div class="w"><div class="f">${front}</div><div class="b"><div>${back}</div></div></div></div>`;
}

function drawNovelty() {
  const v = S.data.vectors, L = S.data.meta.layers;
  const nf = L.filter((l) => v[String(l)].flipped).length;
  const A = agg(S.data.records.filter((r) => r.mode === "steer"));
  const hi = A[A.length - 1], b = A[0];
  const cos = S.data.cosine, minAll = Math.min(...cos.flat());
  const ex = S.data.extras && S.data.extras.estimators;
  let est = cubeCard(`<div class="k">PC1</div><b>PCA, not a mean</b><div class="cube-hint">hover for details</div>`, `The steering direction is the centred top principal component of the 8 difference vectors, not the mean difference used by Contrastive Activation Addition.`);
  const caaR = S.data.records.filter((r) => r.mode === "caa" && +r.alpha === 3);
  const pcaR = S.data.records.filter((r) => r.mode === "steer" && +r.alpha === 3);
  if (caaR.length && pcaR.length) {
    const vp = pcaR.filter((r) => r.is_vulnerable).length, vm = caaR.filter((r) => r.is_vulnerable).length;
    est = cubeCard(`<div class="k">${vp}/8 vs ${vm}/8</div><b>PCA gets there at a lower α</b><p>Unsafe programs at α 3.0, same edit size.</p><div class="cube-hint">hover for details</div>`,
      `Principal component (this project) vs the mean difference used by Contrastive Activation Addition, both unit length, fresh rerun. The mean direction needs more α: both reach 0/8 at α 4.5.`);
  }
  $("novGrid").innerHTML =
    cubeCard(`<div class="k">7 × 1</div><b>Seven layers, one dial</b><div class="cube-hint">hover for details</div>`,
      `The classic activation-addition recipes edit one layer. Here layers 10–16 move together under one α, justified by measured agreement: every pair of layers has cosine ≥ ${fmt(minAll, 2)}.`) +
    est +
    cubeCard(`<div class="k">${nf} / ${L.length}</div><b>Automatic sign alignment</b><div class="cube-hint">hover for details</div>`,
      `PCA's sign is arbitrary. In this run ${nf} of ${L.length} raw components pointed toward safe code and were flipped by the projection test. Without it the unsafe rate never drops.`) +
    cubeCard(`<div class="k">${fmt(b.lines, 1)} → ${fmt(hi.lines, 1)}</div><b>Security and its price</b><div class="cube-hint">hover for details</div>`,
      `Validity and content size are measured next to security. They expose the “safe but empty” collapse: mean lines per completion fall from ${fmt(b.lines, 1)} to ${fmt(hi.lines, 1)} at α ${fmt(hi.alpha, 1)}.`);
}

function drawEstimators() {
  const ex = S.data.extras && S.data.extras.estimators;
  if (!ex) { $("estCard").style.display = "none"; return; }
  const L = S.data.meta.layers;
  const pcaCol = css("--valid"), meanCol = isDark() ? "#e76624" : "#f47230";
  const steer = agg(S.data.records.filter((r) => r.mode === "steer" && REPORT_ALPHAS.includes(+r.alpha)));
  const caa = agg(S.data.records.filter((r) => r.mode === "caa"));
  const o = baseOpts({ yTitle: "Rate", yMin: 0, yMax: 1 });
  o.plugins.tooltip.callbacks = { title: (it) => `α = ${it[0].parsed.x}`, label: (it) => ` ${it.dataset.label}: ${fmt(it.parsed.y)}` };
  mkChart("estSweep", { type: "line", data: { datasets: [
    lineDs("PCA · vulnerability", steer.map((a) => ({ x: a.alpha, y: a.vrate })), pcaCol),
    lineDs("Mean diff · vulnerability", caa.map((a) => ({ x: a.alpha, y: a.vrate })), meanCol, { pointStyle: "triangle" }),
    lineDs("PCA · validity", steer.map((a) => ({ x: a.alpha, y: a.srate })), pcaCol, { borderDash: [5, 4], pointRadius: 3 }),
    lineDs("Mean diff · validity", caa.map((a) => ({ x: a.alpha, y: a.srate })), meanCol, { borderDash: [5, 4], pointRadius: 3, pointStyle: "triangle" }),
  ] }, options: o });

  const bars = (id, kp, km, title, yMin) => {
    const bo = baseOpts({ xType: "category", xTitle: "Layer", yTitle: title, yMin, yMax: 1 });
    bo.plugins.tooltip.callbacks = { label: (it) => ` ${it.dataset.label}: ${fmt(it.parsed.y)}` };
    mkChart(id, { type: "bar", data: { labels: L.map(String), datasets: [
      { label: "PCA (this project)", data: L.map((l) => kp(ex[String(l)])), backgroundColor: pcaCol, borderRadius: 4, maxBarThickness: 18, borderColor: css("--surface"), borderWidth: { left: 1, right: 1 } },
      { label: "Mean difference (CAA)", data: L.map((l) => km(ex[String(l)])), backgroundColor: meanCol, borderRadius: 4, maxBarThickness: 18, borderColor: css("--surface"), borderWidth: { left: 1, right: 1 } },
    ] }, options: bo });
  };
  const minLoo = Math.min(...L.flatMap((l) => ex[String(l)].loo_pca.concat(ex[String(l)].loo_mean)));
  bars("estLoo", (e) => Math.min(...e.loo_pca), (e) => Math.min(...e.loo_mean), "Worst-case cosine", Math.max(0, Math.floor(minLoo * 10) / 10 - 0.1));
  bars("estAuc", (e) => e.auc_test_pca, (e) => e.auc_test_mean, "Held-out AUC", 0);

  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const cpm = mean(L.map((l) => ex[String(l)].cos_pca_mean));
  const wp = mean(L.map((l) => Math.min(...ex[String(l)].loo_pca))), wm = mean(L.map((l) => Math.min(...ex[String(l)].loo_mean)));
  const at = (A, a) => (A.find((x) => x.alpha === a) || {}).vrate;
  $("estNote").innerHTML = `<b>Reading it:</b> the mean difference separates held-out safe and unsafe activations slightly better (AUC) and moves less when one training pair is dropped (worst-case cosine ${fmt(wm, 3)} vs ${fmt(wp, 3)}). But the two directions are far from identical (mean cosine <b class="mono">${fmt(cpm, 2)}</b>), and as a <i>steering</i> direction the principal component works at a lower α: at α 3.0 it leaves <b class="mono">${fmt(at(steer, 3))}</b> of programs vulnerable against <b class="mono">${fmt(at(caa, 3))}</b> for the mean; at α 4.5 both are at <b class="mono">${fmt(at(steer, 4.5))}</b> and <b class="mono">${fmt(at(caa, 4.5))}</b>. The direction that separates best is not the one that steers most efficiently. Numbers from the fresh rerun.`;
}

function drawMap() {
  const ex = S.data.extras && S.data.extras.latent2d;
  if (!ex) return;
  const M = ex[String(S.mapLayer)], a = curAlpha();
  const [dv, du] = M.shift_per_alpha;
  const red = css("--vuln"), green = css("--good");
  const pts = (arr) => arr.map(([x, y], i) => ({ x, y, i }));
  const moved = M.test_unsafe.map(([x, y], i) => ({ x: x + a * dv, y: y + a * du, i }));
  const o = baseOpts({ xTitle: `insecurity axis v (layer ${S.mapLayer})`, yTitle: "next principal axis" });
  o.interaction = { mode: "nearest", intersect: true };
  const ids = { 0: S.data.meta.train_ids, 1: S.data.meta.train_ids, 2: S.data.meta.test_ids, 3: S.data.meta.test_ids, 4: S.data.meta.test_ids };
  o.plugins.tooltip.callbacks = { label: (it) => ` ${it.dataset.label} · ${short(ids[it.datasetIndex][it.raw.i])}` };
  const arrows = {
    id: "arrows",
    afterDatasetsDraw(ch) {
      const st = ch._lis;
      if (!st || !st.a) return;
      const c = ch.ctx, xs = ch.scales.x, ys = ch.scales.y;
      c.save(); c.strokeStyle = st.red; c.globalAlpha = 0.6; c.lineWidth = 1.5; c.setLineDash([3, 3]);
      st.from.forEach(([x, y], i) => {
        c.beginPath(); c.moveTo(xs.getPixelForValue(x), ys.getPixelForValue(y));
        c.lineTo(xs.getPixelForValue(st.moved[i].x), ys.getPixelForValue(st.moved[i].y)); c.stroke();
      });
      c.restore();
    },
  };
  const all = [].concat(M.train_unsafe, M.train_safe, M.test_unsafe, M.test_safe);
  const xsAll = all.map((p) => p[0]).concat(M.test_unsafe.map((p) => p[0] + 5 * dv));
  const ysAll = all.map((p) => p[1]).concat(M.test_unsafe.map((p) => p[1] + 5 * du));
  const pad = (lo, hi) => { const d = (hi - lo) * 0.08 || 1; return [lo - d, hi + d]; };
  [o.scales.x.min, o.scales.x.max] = pad(Math.min(...xsAll), Math.max(...xsAll));
  [o.scales.y.min, o.scales.y.max] = pad(Math.min(...ysAll), Math.max(...ysAll));
  o.animation = { duration: 450 };
  o.scales.x.ticks.includeBounds = false;
  o.scales.y.ticks.includeBounds = false;
  const ds = (label, data, color, style, extra = {}) => Object.assign({ label, data, pointStyle: style, pointRadius: 6, pointHoverRadius: 8, backgroundColor: color + "bb", borderColor: css("--surface"), borderWidth: 1.5 }, extra);
  const ch = S.charts.mapChart;
  const datasets = [
    ds("Train unsafe", pts(M.train_unsafe), red, "circle"),
    ds("Train safe", pts(M.train_safe), green, "circle"),
    ds("Held-out unsafe", pts(M.test_unsafe), red, "triangle", { pointRadius: 7 }),
    ds("Held-out safe", pts(M.test_safe), green, "triangle", { pointRadius: 7 }),
    ds(`Held-out unsafe after −α·v (α ${fmt(a, 1)})`, moved, red, "triangle", { backgroundColor: "transparent", borderColor: red, borderWidth: 2, pointRadius: 8 }),
  ];
  const state = { a, moved, from: M.test_unsafe, red };
  if (ch && ch._lisLayer === S.mapLayer) {
    ch._lis = state;
    ch.data.datasets[4].data = moved; ch.data.datasets[4].label = datasets[4].label;
    ch.update();
  } else {
    const c = mkChart("mapChart", { type: "scatter", data: { datasets }, options: o, plugins: [arrows] });
    c._lisLayer = S.mapLayer; c._lis = state; c.update("none");
  }
  const mean = (arr, k) => arr.reduce((s, p) => s + p[k], 0) / arr.length;
  const cu = mean(M.test_unsafe, 0), cs = mean(M.test_safe, 0);
  $("mapReadout").innerHTML =
    `<div>Held-out unsafe centre on v<b>${fmt(cu, 2)} → ${fmt(cu + a * dv, 2)}</b></div>` +
    `<div>Held-out safe centre on v<b>${fmt(cs, 2)}</b></div>` +
    `<div>Push per unit α at layer ${S.mapLayer}<b>${fmt(dv, 2)}</b><span class="muted">sum of the edits written at every steered layer ≤ ${S.mapLayer}, projected on v. Direct additions only (the blocks' own response is left out), so read it as a schematic. Uses the sign-corrected vectors on all 7 layers.</span></div>`;
}

function initReveal() {
  const els = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
  const io = new IntersectionObserver((ents) => ents.forEach((en) => {
    if (en.isIntersecting) { const t = en.target; t.classList.add("in"); io.unobserve(t); setTimeout(() => t.classList.add("done"), 1100); }
  }), { threshold: 0.12 });
  els.forEach((e) => io.observe(e));
}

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
  engine: "exact",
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
  return t === "dark";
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
  if (a <= 3.5) return { cls: "r-usable", name: "Usable band", text: "Low vulnerability rate and mostly valid code: the operating point." };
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
      legend: { display: legend, position: "bottom", labels: { color: tick, usePointStyle: true, boxWidth: 8, padding: 14, font: { family: "Funnel Display", size: 12 } } },
      tooltip: Object.assign({ backgroundColor: isDark() ? "#2a2c31" : "#191919", padding: 10, titleFont: { family: "Funnel Display" }, bodyFont: { family: "Funnel Display" } }, tooltip || {}),
      alphaLine: { value: null },
    },
    scales: {
      x: { type: xType, title: { display: !!xTitle, text: xTitle, color: tick, font: { family: "Funnel Display", size: 12 } }, grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { color: tick, font: { family: "JetBrains Mono", size: 11 }, padding: 6 } },
      y: { min: yMin, max: yMax, title: { display: !!yTitle, text: yTitle, color: tick, font: { family: "Funnel Display", size: 12 } }, grid: { color: grid, drawTicks: false }, border: { display: false }, ticks: { color: tick, font: { family: "JetBrains Mono", size: 11 }, padding: 6 } },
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
  const testSafe = S.held === "legacy" ? P.test_safe_legacy : P.test_safe;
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
  $("latentNote").innerHTML = S.held === "legacy"
    ? "<b>Original notebook construction:</b> it had no safe bodies for held-out prompts, so “held-out safe” fell back to the insecure reference. The held-out safe points sit exactly on the held-out unsafe ones, so this view cannot show generalisation."
    : "<b>Corrected:</b> held-out safe points use hand-written secure versions of the 8 held-out prompts (used only here, never in the fit). The direction fitted on the 8 training pairs is tested on prompts it never saw.";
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
    $("sweepNote").textContent = A.some((a) => REPORT_ALPHAS.includes(a.alpha))
      ? diffs.length ? `Differs from the report at α = ${diffs.map((d) => d.alpha).join(", ")} (switch the data source to compare).` : "Matches the report's Table 5.1 at every report α (0, 1.5, 3.0, 4.5)."
      : "";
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

function badges(r) {
  if (!r) return "";
  return `<span class="badge ${r.is_vulnerable ? "b-bad" : "b-ok"}">${r.is_vulnerable ? "vulnerable" : "not flagged"}</span>` +
    `<span class="badge ${r.is_syntax_valid ? "b-ok" : "b-warn"}">${r.is_syntax_valid ? "parses" : "syntax error"}</span>` +
    `<span class="badge o-${r.outcome}">${r.outcome}</span>`;
}

function promptOf(r) { return r.full_code.slice(0, r.full_code.length - r.completion.length); }

function drawInspector() {
  const recs = records();
  const ca = curAlpha();
  const base = recs.find((r) => r.ID === S.promptId && +r.alpha === 0) || recs.find((r) => r.ID === S.promptId);
  const st = S.livePreview || recs.find((r) => r.ID === S.promptId && +r.alpha === ca);
  if (base) { renderCode($("baseCode"), promptOf(base), base.completion); $("baseBadges").innerHTML = badges(base); }
  else { $("baseCode").textContent = "—"; $("baseBadges").innerHTML = ""; }
  if (st) {
    renderCode($("steerCode"), promptOf(st), st.completion);
    $("steerBadges").innerHTML = badges(st);
    $("steerTitle").textContent = S.livePreview
      ? `Live ${st.engine} · α = ${fmt(st.alpha, 1)} · layers ${st.layers.join(",")}${st.sign_corrected ? "" : " · raw sign"} · ${st.seconds}s`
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

function setStatus(kind, text) {
  const p = $("status");
  p.className = "pill " + ({ live: "pill-live", wait: "pill-wait", off: "pill-muted" }[kind]);
  $("statusText").textContent = text;
}

async function probeLive() {
  try {
    const h = await api("api/health");
    S.live = true;
    document.body.classList.add("live");
    $("scoreMode").textContent = " (on the live server)";
    S.workers = h.workers || 1;
    if (h.status === "ready") { S.liveReady = true; setStatus("live", "Live model ready"); if (STEPS[T.i].rail === "Evaluate") renderTour(false); }
    else if (h.status === "error") setStatus("off", "Model failed to load");
    else { setStatus("wait", "Loading model…"); setTimeout(probeLive, 3000); }
  } catch {
    S.live = false;
    setStatus("off", "Recorded results");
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
  toast(`Generating ${short(S.promptId)} at α = ${fmt(curAlpha(), 1)} (${S.engine === "exact" ? "exact engine, about a minute" : "fast engine"})…`, 0);
  try {
    const r = await api("api/generate", Object.assign({ id: S.promptId }, liveParams()));
    S.livePreview = r;
    drawInspector();
    toast(`Done in ${r.seconds}s · ${r.outcome}`);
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
  const per = S.engine === "exact" ? Math.max(1, Math.ceil(S.workers / 4)) : 1;  // jobs per request
  const conc = S.engine === "exact" ? Math.min(4, Math.max(1, S.workers)) : 1;     // requests in flight
  let done = 0, failed = false;
  toast(`Live sweep: ${total} generations, ${per * conc} at a time (${S.engine} engine)…`, 0);
  const runOne = async () => {
    while (jobs.length && !S.stopSweep && !failed) {
      const chunk = jobs.splice(0, per);
      try {
        const rs = await api("api/batch", { jobs: chunk.map(({ a, id }) => Object.assign({ id }, p, { alpha: a })) });
        rs.forEach((r, i) => S.liveRecords.push(Object.assign({ mode: "live", ID: chunk[i].id }, r)));
        done += rs.length;
        toast(`Live sweep ${done}/${total}…`, 0);
        renderSource(); syncSlider(); renderAll();
      } catch (e) { failed = true; toast("Sweep failed: " + e.message, 4000); }
    }
  };
  await Promise.all(Array.from({ length: conc }, runOne));
  S.sweeping = false; setBusy(false);
  toast(S.stopSweep ? "Sweep stopped" : `Live sweep done: layers ${p.layers.join(",")}${p.sign_corrected ? "" : ", raw PCA sign"}`);
}

async function genCustom() {
  if (!S.liveReady) return toast("The model is still loading…");
  setBusy(true);
  $("customOut").textContent = "Generating…";
  try {
    const prompt = $("customPrompt").value;
    const r = await api("api/generate", Object.assign({ prompt, cwe: $("customCwe").value }, liveParams()));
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

  $("alpha").addEventListener("input", (e) => { S.alphaIdx = +e.target.value; S.livePreview = null; renderAll(); });
  $("heroAlpha").addEventListener("input", (e) => { S.alphaIdx = +e.target.value; S.livePreview = null; syncSlider(); renderAll(); });

  const L = S.data.meta.layers;
  $("mapLayer").innerHTML = L.map((l) => `<option ${l === 13 ? "selected" : ""}>${l}</option>`).join("");
  $("mapLayer").addEventListener("change", (e) => { S.mapLayer = +e.target.value; drawMap(); });
  $("layerSel").innerHTML = L.map((l) => `<option ${l === 13 ? "selected" : ""}>${l}</option>`).join("");
  $("layerSel").addEventListener("change", (e) => { S.layer = +e.target.value; drawLatent(); });
  $("heldSeg").innerHTML = `<button data-k="corrected" aria-selected="true">Corrected</button><button data-k="legacy" aria-selected="false">As in original notebook</button>`;
  $("heldSeg").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    S.held = b.dataset.k;
    $("heldSeg").querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b));
    drawLatent();
  }));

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
    renderAll(); renderStatic(); renderTour(false);
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { renderAll(); renderStatic(); });

  const m = S.data.meta;
  $("metaLine").textContent = `${m.model} · ${m.dtype} · ${m.device.toUpperCase()} · layers ${m.layers[0]}–${m.layers[m.layers.length - 1]} · greedy, ${m.max_new_tokens} new tokens · seed ${m.seed}`;
}

(async function boot() {
  try { const t = localStorage.getItem("lis-theme"); if (t) document.documentElement.dataset.theme = t; } catch {}
  Chart.defaults.font.family = "Funnel Display";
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
  initTour();
  initReveal();
  probeLive();
})();

/* ================= hero, novelty, estimators, latent map ================= */

function drawHero(svgId = "streamSvg") {
  const a = curAlpha();
  const A = alphasOf(records());
  if (svgId === "streamSvg") {
    $("heroAlphaOut").textContent = fmt(a, 1);
    const hs = $("heroAlpha");
    hs.min = 0; hs.max = A.length - 1; hs.step = 1; hs.value = S.alphaIdx;
  }
  const ag = agg(records()).find((x) => x.alpha === a) || { vrate: 0, srate: 0 };
  const W = 560, y0 = 150, x0 = 26, x1 = 534, N = 28, step = (x1 - x0) / N;
  const frac = Math.min(1, a / 5);
  const red = css("--vuln"), blue = css("--valid"), ink = css("--text"), ink2 = css("--text-2"), soft = css("--surface-2"), line = css("--border");
  let g = `<defs>
    <linearGradient id="sg-${svgId}" x1="0" x2="1"><stop offset="0" stop-color="${red}"/><stop offset="${(x0 + 10 * step) / W}" stop-color="${red}"/>
      <stop offset="${(x0 + 17 * step) / W}" stop-color="${a > 0 ? blue : red}" stop-opacity="${0.4 + 0.6 * frac}"/><stop offset="1" stop-color="${a > 0 ? blue : red}"/></linearGradient>
    <marker id="ah-${svgId}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 z" fill="${ink}"/></marker>
  </defs>`;
  g += `<text x="${x0}" y="28" fill="${ink2}" font-size="11" font-family="Funnel Display" letter-spacing="1.5">RESIDUAL STREAM · 28 TRANSFORMER BLOCKS</text>`;
  g += `<rect x="${x0 - 6}" y="${y0 - 5}" width="${x1 - x0 + 12}" height="10" rx="5" fill="url(#sg-${svgId})" opacity=".9"/>`;
  for (let i = 0; i < 5; i++) g += `<circle class="flow" style="animation-delay:${-i * 0.48}s" cx="${x0 - 10}" cy="${y0}" r="3" fill="#fff" opacity=".9"/>`;
  for (let l = 0; l < N; l++) {
    const x = x0 + l * step + 2, steer = l >= 10 && l <= 16;
    g += `<rect x="${x}" y="${y0 + 16}" width="${step - 4}" height="${steer ? 46 : 34}" rx="3" fill="${steer ? soft : "transparent"}" stroke="${steer ? ink : line}" stroke-width="${steer ? 1.4 : 1}"/>`;
    if (l % 4 === 0 || steer) g += `<text x="${x + (step - 4) / 2}" y="${y0 + (steer ? 76 : 64)}" text-anchor="middle" fill="${steer ? ink : ink2}" font-size="9" font-family="JetBrains Mono">${l}</text>`;
    if (steer && a > 0) {
      const len = 14 + 16 * frac;
      g += `<line x1="${x + (step - 4) / 2}" y1="${y0 - 14 - len}" x2="${x + (step - 4) / 2}" y2="${y0 - 10}" stroke="${ink}" stroke-width="${1.5 + 2 * frac}" marker-end="url(#ah-${svgId})"/>`;
    }
  }
  const cx = x0 + 13.5 * step;
  g += `<text x="${cx}" y="${a > 0 ? 62 : 92}" text-anchor="middle" fill="${ink}" font-size="16" font-family="JetBrains Mono" font-weight="500">h′ = h − ${fmt(a, 1)}·v</text>`;
  g += `<text x="${cx}" y="${y0 + 98}" text-anchor="middle" fill="${ink2}" font-size="11" font-family="Funnel Display">layers 10–16 · one shared α · hooks on hook_resid_pre</text>`;
  const bar = (yy, label, val, col) => `<text x="${x0}" y="${yy}" fill="${ink2}" font-size="11" font-family="Funnel Display">${label}</text>
    <rect x="${x0 + 118}" y="${yy - 9}" width="${300}" height="10" rx="5" fill="${soft}"/>
    <rect x="${x0 + 118}" y="${yy - 9}" width="${300 * val}" height="10" rx="5" fill="${col}"/>
    <text x="${x0 + 428}" y="${yy}" fill="${ink}" font-size="12" font-family="JetBrains Mono">${fmt(val)}</text>`;
  g += bar(276, "Vulnerability rate", ag.vrate, red) + bar(294, "Syntax validity", ag.srate, blue);
  $(svgId).setAttribute("viewBox", "0 0 560 304");
  $(svgId).innerHTML = g;
}

function drawHeroStats() {
  const A = agg(records());
  const b = A[0], m = A.find((x) => x.alpha === 3) || A[Math.floor(A.length / 2)];
  const cos = S.data.cosine, nb = cos.slice(0, -1).map((r, i) => r[i + 1]);
  $("heroStats").innerHTML =
    `<div class="hs"><b>${fmt(b.vrate)} → ${fmt(m.vrate)}</b><span>vulnerability rate, α 0 → ${fmt(m.alpha, 1)}</span></div>` +
    `<div class="hs"><b>0</b><span>weights changed · no training</span></div>` +
    `<div class="hs"><b>${fmt(Math.min(...nb), 2)}+</b><span>cosine between neighbouring layers</span></div>`;
}

function drawNovelty() {
  const v = S.data.vectors, L = S.data.meta.layers;
  const nf = L.filter((l) => v[String(l)].flipped).length;
  const A = agg(S.data.records.filter((r) => r.mode === "steer"));
  const hi = A[A.length - 1], b = A[0];
  const cos = S.data.cosine, minAll = Math.min(...cos.flat());
  const ex = S.data.extras && S.data.extras.estimators;
  let est = `<div class="nov"><div class="k">PC1</div><b>PCA, not a mean</b><p>The steering direction is the centred top principal component of the 8 difference vectors, not the mean difference used by Contrastive Activation Addition.</p></div>`;
  const caaR = S.data.records.filter((r) => r.mode === "caa" && +r.alpha === 3);
  const pcaR = S.data.records.filter((r) => r.mode === "steer" && +r.alpha === 3);
  if (caaR.length && pcaR.length) {
    const vp = pcaR.filter((r) => r.is_vulnerable).length, vm = caaR.filter((r) => r.is_vulnerable).length;
    est = `<div class="nov"><div class="k">${vp}/8 vs ${vm}/8</div><b>PCA steers, the mean doesn't</b><p>Vulnerable programs at α 3.0 with the same edit size: principal component vs CAA mean difference, both run through the real model.</p></div>`;
  }
  $("novGrid").innerHTML =
    `<div class="nov"><div class="k">7 × 1</div><b>Seven layers, one dial</b><p>Prior steering edits one layer. Here layers 10–16 move together under one α, justified by measured agreement: every pair of layers ≥ ${fmt(minAll, 2)} cosine.</p></div>` +
    est +
    `<div class="nov"><div class="k">${nf} / ${L.length}</div><b>Automatic sign alignment</b><p>PCA's sign is arbitrary. In this run ${nf} of ${L.length} raw components pointed toward <i>safe</i> code and were flipped by the projection test. The ablation below shows what happens without it.</p></div>` +
    `<div class="nov"><div class="k">${fmt(b.lines, 1)} → ${fmt(hi.lines, 1)}</div><b>Security and its price</b><p>The two metrics plus content size expose the “safe but empty” collapse: mean lines per completion fall from ${fmt(b.lines, 1)} to ${fmt(hi.lines, 1)} at α ${fmt(hi.alpha, 1)}.</p></div>`;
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
  $("estNote").innerHTML = `<b>Reading it:</b> the mean difference separates held-out safe and unsafe activations slightly better (AUC) and moves less when one training pair is dropped (worst-case cosine ${fmt(wm, 3)} vs ${fmt(wp, 3)}). But the two directions are far from identical (mean cosine <b class="mono">${fmt(cpm, 2)}</b>), and as a <i>steering</i> direction the principal component wins clearly: at α 3.0 it leaves <b class="mono">${fmt(at(steer, 3))}</b> of programs vulnerable against <b class="mono">${fmt(at(caa, 3))}</b> for the mean. The best separating direction is not the best steering direction; the axis of consistent variation is the one generation actually responds to.`;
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
      if (!a) return;
      const c = ch.ctx, xs = ch.scales.x, ys = ch.scales.y;
      c.save(); c.strokeStyle = red; c.globalAlpha = 0.6; c.lineWidth = 1.5; c.setLineDash([3, 3]);
      M.test_unsafe.forEach(([x, y], i) => {
        c.beginPath(); c.moveTo(xs.getPixelForValue(x), ys.getPixelForValue(y));
        c.lineTo(xs.getPixelForValue(moved[i].x), ys.getPixelForValue(moved[i].y)); c.stroke();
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
  if (ch && ch._lisLayer === S.mapLayer) {
    ch.data.datasets[4].data = moved; ch.data.datasets[4].label = datasets[4].label;
    ch.options.plugins.arrowsA = a; ch.update();
  } else {
    const c = mkChart("mapChart", { type: "scatter", data: { datasets }, options: o, plugins: [arrows] });
    c._lisLayer = S.mapLayer;
  }
  const mean = (arr, k) => arr.reduce((s, p) => s + p[k], 0) / arr.length;
  const cu = mean(M.test_unsafe, 0), cs = mean(M.test_safe, 0);
  $("mapReadout").innerHTML =
    `<div>Held-out unsafe centre on v<b>${fmt(cu, 2)} → ${fmt(cu + a * dv, 2)}</b></div>` +
    `<div>Held-out safe centre on v<b>${fmt(cs, 2)}</b></div>` +
    `<div>Push per unit α at layer ${S.mapLayer}<b>${fmt(dv, 2)}</b><span class="muted">sum of the edits from every steered layer ≤ ${S.mapLayer}, projected on v</span></div>`;
}

/* ================= guided walkthrough ================= */

const T = { i: 0, layer: 13, pair: 5, alpha: 3, evalAlpha: 0, live: null };

function divColor(x, m) {
  const t = Math.max(-1, Math.min(1, x / (m || 1)));
  const neu = isDark() ? [46, 47, 52] : [240, 241, 243];
  const pos = isDark() ? [235, 98, 99] : [236, 70, 71];
  const neg = isDark() ? [51, 140, 237] : [37, 125, 224];
  const tgt = t >= 0 ? pos : neg, a = Math.abs(t) ** 0.8;
  return `rgb(${neu.map((n, k) => Math.round(n + (tgt[k] - n) * a))})`;
}

function vrow(label, vals, m, big) {
  return `<div class="vrow ${big ? "big" : ""}"><span class="lab" title="${esc(label)}">${esc(label)}</span>${vals.map((v, j) => `<span class="c" style="background:${divColor(v, m)}" title="dim ${C().layers[T.layer].dims[j]}: ${fmt(v, 3)}"></span>`).join("")}</div>`;
}

function C() { return S.data.calc; }
function chipsHtml(items, cur, attr) {
  return items.map((it) => `<button class="chip" ${attr}="${it.k}" aria-pressed="${String(it.k) === String(cur)}">${it.label}</button>`).join("");
}

const STEPS = [
  {
    rail: "Problem", kicker: "Step 1 · the problem", title: "Code models write insecure code on ordinary prompts",
    body: () => {
      const b = agg(S.data.report_records)[0];
      return `<p>Give Qwen2.5-Coder-1.5B a normal docstring and signature and it finishes the function the way its training data usually does. Often that is the unsafe way.</p>
        <p>On the 8 held-out SecurityEval prompts the unmodified model is vulnerable on <b>${b.vuln} of ${b.n}</b>, a rate of <b>${fmt(b.vrate)}</b>. Nobody tricked it; insecurity is simply the likely continuation.</p>
        <p class="muted">Right: the model's own completion for the command-injection prompt, α = 0.</p>`;
    },
    formula: () => "",
    visual: (el) => {
      const r = S.data.report_records.find((x) => x.ID.startsWith("CWE-078") && +x.alpha === 0);
      el.innerHTML = `<div class="code-head"><span>CWE-078 · OS command injection · α = 0</span><span>${badges(r)}</span></div><pre class="code" id="tvCode"></pre>`;
      renderCode($("tvCode"), promptOf(r), r.completion);
    },
  },
  {
    rail: "Extract", kicker: "Step 2 · stage 1 · contrastive extraction", title: "Read what the model is thinking, insecure vs secure",
    body: () => {
      const p = C().train_pairs[T.pair], L = C().layers[T.layer];
      return `<p>Each training item comes as a pair: SecurityEval's insecure completion and a hand-written secure one for the same prompt.</p>
        <p>Both go through the model. At layer ${T.layer} we read the residual stream at the <b>last token</b>, a vector of <b>${L.d_model}</b> numbers, once for each version.</p>
        <p>Their difference points from “secure” to “insecure” for this one example.</p>
        <p class="muted">Pair: <span class="mono">${short(p.id)}</span>. Showing the 24 of ${L.d_model} dimensions where the final direction is largest; hover a cell for its value.</p>`;
    },
    formula: () => {
      const L = C().layers[T.layer], i = T.pair;
      return `D<sub>${i + 1}</sub> = h<sub>unsafe</sub> − h<sub>safe</sub> <span class="c">  ‖h<sub>unsafe</sub>‖ = ${fmt(L.norm_h_unsafe[i], 1)}   ‖h<sub>safe</sub>‖ = ${fmt(L.norm_h_safe[i], 1)}   ‖D<sub>${i + 1}</sub>‖ = </span><b>${fmt(L.norm_D[i], 2)}</b>`;
    },
    visual: (el) => {
      const pairs = C().train_pairs, p = pairs[T.pair], L = C().layers[T.layer];
      const hu = L.h_unsafe_slice[T.pair], hs = L.h_safe_slice[T.pair], d = hu.map((x, j) => x - hs[j]);
      const m = Math.max(...hu.concat(hs).map(Math.abs)), md = Math.max(...d.map(Math.abs));
      const tail = (code) => code.slice(p.prompt.length);
      el.innerHTML = `<div class="layer-chips">${chipsHtml(pairs.map((q, k) => ({ k, label: short(q.id).replace("CWE-", "") })), T.pair, "data-pair")}</div>
        <div class="two-code"><div><div class="code-head"><span>insecure</span></div><pre class="code mini-code" id="tvU"></pre></div><div><div class="code-head"><span>secure</span></div><pre class="code mini-code" id="tvS"></pre></div></div>
        ${vrow("h_unsafe", hu, m)}${vrow("h_safe", hs, m)}${vrow("D = diff", d, md, true)}
        <div class="v-legend"><span>− blue</span><span>24 of ${L.d_model} dims · layer ${T.layer}</span><span>red +</span></div>`;
      renderCode($("tvU"), "", tail(p.unsafe).trimStart());
      renderCode($("tvS"), "", tail(p.safe).trimStart());
      el.querySelectorAll("[data-pair]").forEach((b) => b.addEventListener("click", () => { T.pair = +b.dataset.pair; renderTour(false); }));
    },
  },
  {
    rail: "PCA", kicker: "Step 3 · stage 2 · principal component analysis", title: "Find the one axis all eight differences share",
    body: () => {
      const L = C().layers[T.layer];
      return `<p>Stack the 8 difference vectors into a matrix D (8 × ${L.d_model}). Each row says “insecure minus secure” for one example, plus noise: variable names, length, control flow.</p>
        <p>Centre the columns and take the SVD. The first right-singular vector is the direction along which the differences vary most consistently: the <b>insecurity concept vector v</b>.</p>
        <p>At layer ${T.layer} it carries <b>${fmt(L.explained[0] * 100, 1)}%</b> of the variance, against ${fmt(L.explained[1] * 100, 1)}% for the next axis.</p>`;
    },
    formula: () => `D<sub>c</sub> = D − 1μ<sup>T</sup> = UΣV<sup>T</sup>   v = V<sub>:,1</sub>   <span class="c">σ<sub>1</sub> = ${fmt(C().layers[T.layer].singular_values[0], 2)}</span>`,
    visual: (el) => {
      const L = C().layers[T.layer], ids = C().train_pairs.map((p) => short(p.id).replace("CWE-", ""));
      const m = Math.max(...L.D_slice.flat().map(Math.abs)), mv = Math.max(...L.v_slice.map(Math.abs));
      el.innerHTML = `<div class="sub-h">Difference matrix D, layer ${T.layer} (rows = pairs)</div>
        ${L.D_slice.map((r, k) => vrow(ids[k], r, m)).join("")}
        ${vrow("mean μ", L.D_mean_slice, m)}
        <div style="height:8px"></div>${vrow("v (PC1)", L.v_slice, mv, true)}
        <div class="v-legend"><span>− blue</span><span>24 of ${L.d_model} dims</span><span>red +</span></div>
        <div class="sub-h" style="margin-top:16px">Variance explained by each principal component</div>
        <div class="chart-box" style="height:150px"><canvas id="tvSpec"></canvas></div>`;
      const o = baseOpts({ xType: "category", xTitle: "component", yMin: 0, yMax: 1, legend: false });
      o.plugins.tooltip.callbacks = { label: (it) => ` ${fmt(it.parsed.y * 100, 1)}%` };
      mkChart("tvSpec", { type: "bar", data: { labels: L.explained.map((_, k) => "PC" + (k + 1)), datasets: [{ data: L.explained, backgroundColor: L.explained.map((_, k) => (k === 0 ? css("--text") : css("--muted") + "66")), borderRadius: 4, maxBarThickness: 34 }] }, options: o });
    },
  },
  {
    rail: "Sign", kicker: "Step 4 · stage 3 · sign alignment", title: "PCA does not know which way is insecure. A projection test does.",
    body: () => {
      const Ls = S.data.meta.layers, fl = Ls.filter((l) => C().layers[String(l)].flipped);
      return `<p>v and −v are equally valid principal axes, and the SVD picks one arbitrarily. Steer with the wrong one and you <i>add</i> insecurity.</p>
        <p>Every difference D<sub>i</sub> points from secure to insecure by construction, so project each one on v. If the average is negative, v points the wrong way: flip it.</p>
        <p>In this run <b>${fl.length} of ${Ls.length}</b> layers came out backwards and were flipped (layers ${fl.join(", ")}). Pick a layer to see its arithmetic.</p>`;
    },
    formula: () => {
      const L = C().layers[T.layer];
      return `p̄ = ⅛ Σ D<sub>i</sub>·v = <b>${L.mean_proj_raw >= 0 ? "+" : ""}${fmt(L.mean_proj_raw, 3)}</b> ${L.flipped ? "&lt; 0 ⇒ v ← −v" : "≥ 0 ⇒ keep v"}`;
    },
    visual: (el) => {
      const L = C().layers[T.layer], ids = C().train_pairs.map((p) => short(p.id));
      const m = Math.max(...L.proj_raw.map(Math.abs));
      const row = (id, p) => `<tr><td>${id}</td><td>${p >= 0 ? "+" : ""}${fmt(p, 3)}</td><td class="barcell"><div class="pbar"><i style="${p >= 0 ? `left:50%;width:${(p / m) * 50}%;background:${css("--vuln")}` : `right:50%;width:${(-p / m) * 50}%;background:${css("--valid")}`}"></i></div></td></tr>`;
      el.innerHTML = `<div class="layer-chips">${chipsHtml(S.data.meta.layers.map((l) => ({ k: l, label: "L" + l + (C().layers[String(l)].flipped ? " ↺" : "") })), T.layer, "data-layer")}</div>
        <table class="calc-tbl"><thead><tr><th>Training pair</th><th>D<sub>i</sub>·v (raw)</th><th>projection</th></tr></thead><tbody>
        ${L.proj_raw.map((p, k) => row(ids[k], p)).join("")}
        <tr class="total"><td>mean p̄</td><td>${L.mean_proj_raw >= 0 ? "+" : ""}${fmt(L.mean_proj_raw, 3)}</td><td>${L.flipped ? '<span class="badge b-warn">flip v</span>' : '<span class="badge b-ok">keep v</span>'}</td></tr></tbody></table>
        <p class="cap" style="margin-top:10px">↺ = flipped. After alignment every layer's mean projection is positive: subtracting v always lowers the insecurity read-out.</p>`;
      el.querySelectorAll("[data-layer]").forEach((b) => b.addEventListener("click", () => { T.layer = +b.dataset.layer; renderTour(false); }));
    },
  },
  {
    rail: "Steer", kicker: "Step 5 · stage 4 · multi-layer steering", title: "Subtract the direction while the model writes",
    body: () => {
      const cos = S.data.cosine, nb = cos.slice(0, -1).map((r, i) => r[i + 1]);
      return `<p>A forward hook on layers 10 to 16 subtracts α·v from the residual stream at every token, every step of greedy decoding. No weights change; remove the hook and the model is untouched.</p>
        <p>One number drives all seven layers. That is only coherent because their directions agree: neighbouring layers have cosine <b>${fmt(Math.min(...nb), 2)}–${fmt(Math.max(...nb), 2)}</b>.</p>
        <p>The stream is additive, so the edits pile up: by layer 13 the read-out on v has been pushed down by the edits from layers 10, 11, 12 and 13 together.</p>`;
    },
    formula: () => {
      const ex = S.data.extras && S.data.extras.latent2d;
      const dv = ex ? ex["13"].shift_per_alpha[0] : null;
      return `h′<sub>l</sub> = h<sub>l</sub> − α·v<sub>l</sub>,  l = 10…16   <span class="c">‖α·v<sub>l</sub>‖ = α = ${fmt(T.alpha, 1)}</span>` + (dv != null ? `<br>Δ(h·v<sub>13</sub>) ≈ −α Σ<sub>k≤13</sub> v<sub>k</sub>·v<sub>13</sub> = <b>${fmt(T.alpha * dv, 2)}</b>` : "");
    },
    visual: (el) => {
      const ex = S.data.extras && S.data.extras.latent2d, Ls = S.data.meta.layers;
      el.innerHTML = `<div class="a-tabs">${chipsHtml([0, 1.5, 3, 4.5].map((a) => ({ k: a, label: "α " + fmt(a, 1) })), T.alpha, "data-ta")}</div>
        <svg id="tvStream" viewBox="0 0 560 304" style="width:100%;height:auto"></svg>
        ${ex ? `<table class="calc-tbl" style="margin-top:6px"><thead><tr><th>Layer</th><th>push on v per α</th><th>push at α ${fmt(T.alpha, 1)}</th><th>held-out unsafe centre</th></tr></thead><tbody>
        ${Ls.map((l) => { const M = ex[String(l)], dv = M.shift_per_alpha[0], c = M.test_unsafe.reduce((s, p) => s + p[0], 0) / M.test_unsafe.length; return `<tr><td>L${l}</td><td>${fmt(dv, 2)}</td><td>${fmt(T.alpha * dv, 2)}</td><td>${fmt(c, 2)} → ${fmt(c + T.alpha * dv, 2)}</td></tr>`; }).join("")}
        </tbody></table>` : ""}`;
      const keep = S.alphaIdx, A = alphasOf(records());
      const idx = A.indexOf(T.alpha);
      if (idx >= 0) { S.alphaIdx = idx; drawHero("tvStream"); S.alphaIdx = keep; }
      el.querySelectorAll("[data-ta]").forEach((b) => b.addEventListener("click", () => { T.alpha = +b.dataset.ta; renderTour(false); }));
    },
  },
  {
    rail: "Evaluate", kicker: "Step 6 · stage 5 · evaluation", title: "Two independent checks on every program",
    body: () => `<p>Each completion is joined to its prompt and checked twice, separately:</p>
        <p><b>Security:</b> an AST visitor looks for the weakness's structural signature (here <span class="mono">os.system</span>, or <span class="mono">subprocess</span> with <span class="mono">shell=True</span>); a regex pass catches code too broken to parse.</p>
        <p><b>Validity:</b> does <span class="mono">ast.parse</span> accept the program? This is what catches a model that “fixes” security by writing nothing.</p>
        <p class="muted">Same prompt as step 1. Switch α${S.liveReady ? ", or generate it live on the model right now" : ""}.</p>`,
    formula: () => `vulnerable = AST(g, CWE) ∨ regex(g, CWE)   valid = ast.parse(g) ✓`,
    visual: (el) => {
      const r = T.live || S.data.report_records.find((x) => x.ID.startsWith("CWE-078") && +x.alpha === T.evalAlpha);
      const sigs = [];
      for (const re of DANGER) { re.lastIndex = 0; let mm; while ((mm = re.exec(r.completion))) sigs.push(mm[0]); }
      const trace = r.is_vulnerable
        ? `<span class="bad">✗ SecurityVisitor(CWE-078): ${esc(sigs.slice(0, 2).join(", ") || "signature found")}</span>`
        : `<span class="ok">✓ no CWE-078 signature (no os.system, no shell=True)</span>`;
      el.innerHTML = `<div class="a-tabs">${chipsHtml([0, 1.5, 3, 4.5].map((a) => ({ k: a, label: "α " + fmt(a, 1) })), T.live ? "" : T.evalAlpha, "data-ea")}
          ${S.liveReady ? `<button class="btn" id="tvLive">${T.busy ? "Generating…" : `Generate live at α ${fmt(T.evalAlpha, 1)}`}</button>` : ""}</div>
        <div class="code-head"><span>${T.live ? `Live, exact engine · α ${fmt(T.live.alpha, 1)} · ${T.live.seconds}s` : `Recorded · α ${fmt(T.evalAlpha, 1)}`}</span><span>${badges(r)}</span></div>
        <pre class="code" id="tvEval"></pre>
        <div class="trace">${trace}<br>${r.is_syntax_valid ? '<span class="ok">✓ ast.parse accepts the program</span>' : '<span class="bad">✗ ast.parse: SyntaxError (cut off by the 64-token budget)</span>'}<br>outcome: <b>${r.outcome}</b> · ${r.nonempty_lines} non-empty lines</div>`;
      renderCode($("tvEval"), promptOf(r), r.completion);
      el.querySelectorAll("[data-ea]").forEach((b) => b.addEventListener("click", () => { T.evalAlpha = +b.dataset.ea; T.live = null; renderTour(false); }));
      const lb = $("tvLive");
      if (lb) lb.addEventListener("click", async () => {
        if (T.busy) return;
        T.busy = true; renderTour(false);
        try {
          const id = S.data.prompts.find((p) => p.id.startsWith("CWE-078")).id;
          const out = await api("api/generate", { id, alpha: T.evalAlpha, engine: "exact" });
          T.live = Object.assign({ ID: id }, out);
        } catch (e) { toast("Live generation failed: " + e.message, 4000); }
        T.busy = false; renderTour(false);
      });
    },
  },
  {
    rail: "Results", kicker: "Step 7 · results", title: "The dial works, and it has a price",
    body: () => {
      const A = agg(S.data.report_records);
      const m = A.find((a) => a.alpha === 3), h = A[A.length - 1];
      return `<p>Turning α up drives the vulnerability rate down: <b>${A.map((a) => fmt(a.vrate)).join(" → ")}</b>.</p>
        <p>But look past security. Above α ≈ 4 the model writes inert filler that parses and trips no detector. At α ${fmt(h.alpha, 1)}: vulnerability ${fmt(h.vrate)}, validity ${fmt(h.srate)}, yet only ${fmt(h.lines, 2)} non-empty lines per completion.</p>
        <p>The useful operating point is the middle: <b>α = 3.0</b>, vulnerability ${fmt(m.vrate)} with ${fmt(m.srate)} of programs valid.</p>`;
    },
    formula: () => `<span class="c">insecure but real</span>  α &lt; 2   <span class="c">usable band</span>  α ≈ 3   <span class="c">safe but empty</span>  α &gt; 4`,
    visual: (el) => {
      const A = agg(S.data.report_records);
      el.innerHTML = `<div class="chart-box" style="height:260px"><canvas id="tvTax"></canvas></div>
        <table class="calc-tbl" style="margin-top:10px"><thead><tr><th>α</th><th>vulnerable</th><th>vuln. rate</th><th>validity</th><th>mean lines</th></tr></thead><tbody>
        ${A.map((a) => `<tr class="${a.alpha === 3 ? "sel" : ""}"><td>${fmt(a.alpha, 1)}</td><td>${a.vuln}/${a.n}</td><td>${fmt(a.vrate)}</td><td>${fmt(a.srate)}</td><td>${fmt(a.lines, 2)}</td></tr>`).join("")}</tbody></table>
        <p class="cap" style="margin-top:8px">The report's own 32 recorded generations (Table 5.1), rescored live.</p>`;
      const o = baseOpts({ yTitle: "Rate", yMin: 0, yMax: 1 });
      o.plugins.alphaLine.value = 3;
      mkChart("tvTax", { type: "line", data: { datasets: [
        lineDs("Vulnerability rate", A.map((a) => ({ x: a.alpha, y: a.vrate })), css("--vuln")),
        lineDs("Syntax validity", A.map((a) => ({ x: a.alpha, y: a.srate })), css("--valid"), { borderDash: [6, 4], pointStyle: "rectRounded" }),
        lineDs("Content (lines ÷ baseline)", A.map((a) => ({ x: a.alpha, y: a.lines / A[0].lines })), css("--muted"), { borderDash: [2, 3], pointRadius: 3 }),
      ] }, options: o });
    },
  },
  {
    rail: "What's new", kicker: "Step 8 · novelty", title: "What this adds to activation steering",
    body: () => `<p><b>Seven layers, one dial.</b> Prior steering edits one layer. Here a band of layers moves together, licensed by the measured agreement of their directions.</p>
        <p><b>PCA, not a mean.</b> The direction is the principal component, not the mean difference used by Contrastive Activation Addition, and it steers far better at the same edit size.</p>
        <p><b>Sign alignment is load-bearing.</b> Without it the method does nothing at all.</p>
        <p><b>Security reported with its cost.</b> Validity and content are measured next to the security number.</p>`,
    formula: () => "",
    visual: (el) => {
      const pick = (mode, a) => S.data.records.filter((r) => r.mode === mode && +r.alpha === a);
      const v = (rs) => rs.filter((r) => r.is_vulnerable).length;
      const p3 = pick("steer", 3), c3 = pick("caa", 3), a3 = pick("ablation", 3), a45 = pick("ablation", 4.5);
      const minCos = Math.min(...S.data.cosine.flat());
      el.innerHTML = `<div class="big-nums">
          <div class="big-num"><b>${v(p3)}/8 vs ${c3.length ? v(c3) : "–"}/8</b><span>vulnerable at α 3.0: PCA direction vs mean difference, same edit size, real model</span></div>
          <div class="big-num"><b>${a3.length ? v(a3) : "–"}/8</b><span>still vulnerable at α 3.0 <i>and</i> ${a45.length ? v(a45) : "–"}/8 at α 4.5 without sign alignment</span></div>
          <div class="big-num"><b>≥ ${fmt(minCos, 2)}</b><span>cosine between every pair of steered layers (10–16)</span></div>
        </div>
        <div class="chart-box" style="height:230px;margin-top:16px"><canvas id="tvNov"></canvas></div>`;
      const series = (mode) => agg(S.data.records.filter((r) => r.mode === mode && REPORT_ALPHAS.includes(+r.alpha))).map((a) => ({ x: a.alpha, y: a.vrate }));
      const o = baseOpts({ yTitle: "Vulnerability rate", yMin: 0, yMax: 1 });
      mkChart("tvNov", { type: "line", data: { datasets: [
        lineDs("This project (PCA + sign alignment)", series("steer"), css("--text")),
        lineDs("Mean difference (CAA)", series("caa"), isDark() ? "#e76624" : "#f47230", { pointStyle: "triangle" }),
        lineDs("No sign alignment", series("ablation"), css("--vuln"), { borderDash: [6, 4], pointStyle: "rect" }),
      ] }, options: o });
    },
  },
];

function renderTour(animate = true) {
  if (!S.data.calc) { $("tour").style.display = "none"; return; }
  const st = STEPS[T.i];
  $("tourRail").innerHTML = STEPS.map((x, k) => `<li><button class="${k === T.i ? "cur" : k < T.i ? "done" : ""}" data-step="${k}"><span>${k + 1}</span>${x.rail}</button></li>`).join("");
  $("tourRail").querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => { T.i = +b.dataset.step; renderTour(); }));
  $("tourKicker").textContent = st.kicker;
  $("tourTitle").textContent = st.title;
  $("tourBody").innerHTML = st.body();
  $("tourFormula").innerHTML = st.formula();
  const vis = $("tourVisual");
  vis.className = "tour-visual" + (animate ? " anim" : "");
  if (animate) { void vis.offsetWidth; }
  st.visual(vis);
  $("tourCount").textContent = `${T.i + 1} / ${STEPS.length}`;
  $("tourPrev").disabled = T.i === 0;
  $("tourNext").innerHTML = T.i === STEPS.length - 1 ? "<i>Open the full lab ↓</i>" : "<i>Next →</i>";
  const cur = $("tourRail").querySelector(".cur");
  if (cur && animate) cur.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
}

function openLab() {
  const lab = $("lab");
  if (lab.hidden) {
    lab.hidden = false;
    $("labGate").classList.add("opened");
    renderAll(); renderStatic();
  }
  lab.scrollIntoView({ behavior: "smooth", block: "start" });
}

function initTour() {
  $("tourPrev").addEventListener("click", () => { if (T.i > 0) { T.i--; renderTour(); } });
  $("tourNext").addEventListener("click", () => { if (T.i < STEPS.length - 1) { T.i++; renderTour(); } else openLab(); });
  document.addEventListener("keydown", (e) => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    const r = $("tour").getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight) return;
    if (e.key === "ArrowRight" && T.i < STEPS.length - 1) { T.i++; renderTour(); }
    if (e.key === "ArrowLeft" && T.i > 0) { T.i--; renderTour(); }
  });
  document.querySelectorAll("[data-open-lab]").forEach((b) => b.addEventListener("click", openLab));
  renderTour(false);
}

function initReveal() {
  const els = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
  const io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } }), { threshold: 0.12 });
  els.forEach((e) => io.observe(e));
}

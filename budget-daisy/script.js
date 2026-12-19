/* Budget Daisy: federal spending and revenue as a zoomable sunburst, with a ranked
   list beside it (below it on phones) that does the same job for touch screens.

   The top of the file is pure functions (colours, labels, numbers), which the tests
   load without a browser. Everything that touches d3 or the page is inside the
   DOMContentLoaded handler at the bottom. */

/* Each spending function's colour, fixed so a function looks the same in every
   year and at every zoom. Picked so neighbours in the usual order differ in hue or
   lightness; every slice also carries a label or a list row, so colour is never
   the only way to tell them apart. */
const FUNCTION_COLOURS = {
  "Social security and welfare": "#3566c8",
  "Health": "#1c9a86",
  "Education": "#e07b29",
  "Defence": "#6b7f2a",
  "General public services": "#6e5bb5",
  "Public order and safety": "#a1458d",
  "Housing and community amenities": "#b85c4a",
  "Recreation and culture": "#d1a020",
  "Fuel and energy": "#d4507a",
  "Agriculture, forestry and fishing": "#4f9a3f",
  "Mining, manufacturing and construction": "#8a6440",
  "Transport and communication": "#2a93c4",
  "Other economic affairs": "#9a7bb8",
  "Other purposes": "#5f6f80",
  "GST revenue provision to the states (2000-01 to 2006-07)": "#8c8a4a",
  "Other net advances (not allocated to functions)": "#a08a7a",
  "Taxation receipts": "#3566c8",
  "Non-taxation receipts": "#d1a020"
};
/* For anything not named above (rows that appear only in some years). */
const SPARE_COLOURS = ["#8f9aa6", "#7d8b6a", "#a3836b", "#6f8fa8"];

const ROOT_LABEL = { budget: "All spending", revenue: "All revenue" };
const KIND_NOUN = { budget: "spending", revenue: "revenue" };
const PATH_SEPARATOR = "~";
const DARK_TEXT = "#16202c";

/* ---------- Colour ---------- */

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
}

function rgbToHex(rgb) {
  return "#" + rgb.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
}

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/* sRGB hex to OKLCH ([lightness 0-1, chroma, hue in degrees]). */
function hexToOklch(hex) {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, bb), ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360];
}

function oklchToRgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ].map(toGamma);
}

/* OKLCH to hex, pulling chroma in until the colour fits in sRGB. */
function oklchToHex(L, C, H) {
  let c = C;
  for (let i = 0; i < 30; i += 1) {
    const rgb = oklchToRgb(L, c, H);
    if (rgb.every((v) => v >= -0.001 && v <= 1.001)) return rgbToHex(rgb);
    c *= 0.9;
  }
  return rgbToHex(oklchToRgb(L, 0, H));
}

/* Colours for a parent's sub-slices. They need to stand apart from each other and
   from the parent ring beside them, more than they need to look like the parent:
   hues fan out up to 75 degrees either side of the parent's, and lightness
   alternates between lighter and darker steps. */
function childColours(parentHex, count) {
  const [L, C, H] = hexToOklch(parentHex);
  const step = count > 1 ? Math.min(34, 150 / (count - 1)) : 0;
  const chroma = Math.min(0.16, Math.max(0.09, C));
  return Array.from({ length: count }, (_, i) => {
    const hue = H + (count > 1 ? (i - (count - 1) / 2) * step : 22);
    const lightness = Math.min(0.84, Math.max(0.4, L + (i % 2 === 0 ? 0.14 : -0.08)));
    return oklchToHex(lightness, chroma, (hue + 360) % 360);
  });
}

/* Dark or white text, whichever stands out more on the colour. */
function textOn(hex) {
  const lum = (h) => {
    const [r, g, b] = hexToRgb(h).map(toLinear);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const bg = lum(hex);
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return contrast(bg, lum(DARK_TEXT)) >= contrast(bg, 1) ? DARK_TEXT : "#ffffff";
}

/* One colour per path ("Health~Medical services and benefits"), the same in every
   year: sub-slices are coloured from every year's list of siblings together, so a
   row missing from one year doesn't shift its neighbours' colours. */
function buildColourMap(trees) {
  const order = new Map();
  const walk = (node, path) => {
    const kids = node.children || [];
    if (!order.has(path)) order.set(path, []);
    const list = order.get(path);
    kids.forEach((kid) => {
      if (!list.includes(kid.name)) list.push(kid.name);
      walk(kid, path ? `${path}${PATH_SEPARATOR}${kid.name}` : kid.name);
    });
  };
  trees.forEach((tree) => walk(tree, ""));
  const colours = new Map();
  let spare = 0;
  (order.get("") || []).forEach((name) => {
    colours.set(name, FUNCTION_COLOURS[name] || SPARE_COLOURS[spare++ % SPARE_COLOURS.length]);
  });
  const paint = (path) => {
    const kids = order.get(path) || [];
    const shades = childColours(colours.get(path), kids.length);
    kids.forEach((name, i) => {
      const kidPath = `${path}${PATH_SEPARATOR}${name}`;
      colours.set(kidPath, shades[i]);
      paint(kidPath);
    });
  };
  (order.get("") || []).forEach(paint);
  return colours;
}

/* ---------- Data ---------- */

/* The PBO tree as the chart needs it. Each node's `value` is its net amount, as
   published. Slices can't be negative, so negative rows (recoveries, interest
   received) become `offsets` on their parent rather than slices, and where a
   parent's published total is more than its rows add up to, the rest becomes an
   "Other" slice. */
function normalise(raw) {
  const kids = (raw.children || []).map(normalise);
  if (!kids.length) return { name: raw.name, value: raw.budget || 0, children: [], offsets: [] };
  const net = kids.reduce((sum, k) => sum + k.value, 0);
  const children = kids.filter((k) => k.value > 0);
  const offsets = kids.filter((k) => k.value < 0).map((k) => ({ name: k.name, value: k.value }));
  const value = typeof raw.budget === "number" ? raw.budget : net;
  const rest = value - net;
  if (typeof raw.budget === "number" && rest > Math.abs(value) * 0.005) {
    children.push({ name: "Other", value: rest, children: [], offsets: [], residual: true });
  }
  return { name: raw.name, value, children, offsets };
}

function findPath(tree, names) {
  let node = tree;
  for (const name of names) {
    node = (node.children || []).find((c) => c.name === name);
    if (!node) return null;
  }
  return node;
}

/* "2026-27" -> 2026 */
function fiscalStart(year) {
  return parseInt(String(year).slice(0, 4), 10);
}

/* Whether a year's figures are still Budget estimates rather than outcomes. */
function isEstimate(year, now = new Date()) {
  const end = fiscalStart(year) + 1;
  return end > now.getFullYear() || (end === now.getFullYear() && now.getMonth() < 6);
}

/* A row's share of the year's total, in every year it appears: [[start year, %]]. */
function shareSeries(trees, years, names) {
  return years.map((year) => {
    const tree = trees.get(year);
    const node = tree && findPath(tree, names);
    return node && tree.value > 0 ? [fiscalStart(year), (node.value / tree.value) * 100] : null;
  }).filter(Boolean);
}

/* Population (people) at a decimal year from [[year, millions]] points. Past the
   last point it grows at the rate of the last five years; `projected` says so. */
function populationAt(series, when) {
  if (!series || !series.length) return null;
  const last = series[series.length - 1];
  if (when <= last[0]) {
    let i = series.findIndex((p) => p[0] >= when);
    if (i <= 0) return { people: series[Math.max(0, i)][1] * 1e6, projected: false };
    const [a, b] = [series[i - 1], series[i]];
    const t = (when - a[0]) / (b[0] - a[0]);
    return { people: (a[1] + (b[1] - a[1]) * t) * 1e6, projected: false };
  }
  const earlier = series.filter((p) => p[0] <= last[0] - 5);
  const base = earlier.length ? earlier[earlier.length - 1] : series[0];
  const rate = (last[1] / base[1]) ** (1 / (last[0] - base[0])) - 1;
  return { people: last[1] * (1 + rate) ** (when - last[0]) * 1e6, projected: true };
}

/* ---------- Words and numbers ---------- */

function trimZeros(text) {
  return text.replace(/\.0$/, "");
}

/* "$806.6 billion", "$950 million" */
function formatMoney(value) {
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${sign}$${trimZeros((abs / 1e12).toFixed(2))} trillion`;
  if (abs >= 1e9) return `${sign}$${trimZeros((abs / 1e9).toFixed(1))} billion`;
  if (abs >= 1e6) return `${sign}$${trimZeros((abs / 1e6).toFixed(abs >= 1e8 ? 0 : 1))} million`;
  return `${sign}$${Math.round(abs).toLocaleString("en-AU")}`;
}

/* "$47.3bn", "$950m": for labels on the chart. */
function formatShort(value) {
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${sign}$${trimZeros((abs / 1e9).toFixed(abs >= 1e11 ? 0 : 1))}bn`;
  if (abs >= 1e6) return `${sign}$${trimZeros((abs / 1e6).toFixed(0))}m`;
  return `${sign}$${Math.round(abs).toLocaleString("en-AU")}`;
}

function formatShare(pct) {
  if (pct >= 10) return `${pct.toFixed(0)}%`;
  if (pct >= 0.1) return `${trimZeros(pct.toFixed(1))}%`;
  return "under 0.1%";
}

/* "$4,410" a person a year, plus a daily figure when that reads better. */
function formatPerPerson(value, people) {
  if (!people) return null;
  const year = value / people;
  const dollars = (v) => `$${Math.round(v).toLocaleString("en-AU")}`;
  if (Math.abs(year) >= 1000) return `${dollars(year)} a year, ${dollars(year / 365)} a day`;
  if (Math.abs(year) >= 1) return `${dollars(year)} a year`;
  return `${Math.round(year * 100)}c a year`;
}

/* A name in two lines of as even a width as the words allow. */
function wrapTwo(text, measure) {
  const words = String(text).split(" ");
  if (words.length < 2) return [text];
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...lines.map(measure));
    if (!best || width < best.width) best = { lines, width };
  }
  return best.lines;
}

/* Text cut at a word, with an ellipsis, to fit `width`; null if not even a word fits. */
function truncateWords(text, width, measure) {
  const words = String(text).split(" ");
  for (let n = words.length - 1; n > 0; n -= 1) {
    const cut = `${words.slice(0, n).join(" ").replace(/[,;:-]$/, "")}…`;
    if (measure(cut) <= width) return cut;
  }
  return null;
}

/* The best label for a slice: curved along the ring, or running out along the
   radius for a thin slice, in one or two lines, with the amount when there is
   room, as big as fits from 13px down to 8px. `geom` is the slice's target shape
   {x0, x1 (angles), y0, y1 (radii)}; `measure(text, size)` gives a width in px.
   Returns {mode, lines, size} or null when nothing readable fits. */
function fitLabel(name, amount, geom, measure) {
  const angle = geom.x1 - geom.x0;
  const thick = geom.y1 - geom.y0;
  const mid = (geom.y0 + geom.y1) / 2;
  if (angle <= 0 || thick < 10) return null;
  let best = null;
  const consider = (mode, lines, size, score) => {
    if (!best || score > best.score) best = { mode, lines, size, score };
  };
  for (const size of [13, 12, 11, 10, 9, 8]) {
    const lineH = size * 1.15;
    const fits = (line) => measure(line, size);
    const nameOptions = [[name], wrapTwo(name, fits)];
    nameOptions.forEach((nameLines) => {
      [true, false].forEach((withAmount) => {
        const lines = withAmount ? [...nameLines, amount] : nameLines;
        const height = lines.length * lineH;
        const bonus = (withAmount ? 14 : 0) - (nameLines.length - 1) * 3;
        /* Curved: each line follows its own radius; the inner lines are shorter. */
        if (height <= thick - 4) {
          const inner = mid - height / 2 + lineH / 2;
          const room = Math.min(angle, Math.PI * 1.9) * inner - 10;
          if (lines.every((line) => fits(line) <= room)) consider("curved", lines, size, size * 10 + bonus + 4);
        }
        /* Radial: lines run outwards, side by side across the slice. */
        const across = angle * (geom.y0 + 6) - 2;
        if (height <= across && lines.every((line) => fits(line) <= thick - 10)) {
          consider("radial", lines, size, size * 10 + bonus);
        }
      });
    });
    if (best && best.size === size) break;
  }
  if (best) return { mode: best.mode, lines: best.lines, size: best.size };
  /* Last resort: the start of the name along the ring, cut at a word. */
  for (const size of [10, 9, 8]) {
    if (size * 1.15 > thick - 4) continue;
    const cut = truncateWords(name, Math.min(angle, Math.PI * 1.9) * mid - 10, (t) => measure(t, size));
    if (cut && cut.length >= 8) return { mode: "curved", lines: [cut], size };
  }
  return null;
}

/* A point at `angle` (0 at twelve o'clock, clockwise) and radius `r`. */
function polar(angle, r) {
  return [r * Math.sin(angle), -r * Math.cos(angle)];
}

/* An arc path at radius r through the middle of a slice, running so the text on
   it reads upright: clockwise across the top half, anticlockwise across the bottom. */
function labelArcPath(x0, x1, r) {
  const midAngle = (x0 + x1) / 2;
  const span = Math.min(x1 - x0, Math.PI * 1.98);
  const a0 = midAngle - span / 2;
  const a1 = midAngle + span / 2;
  const large = span > Math.PI ? 1 : 0;
  const fmt = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
  if (Math.cos(midAngle) >= 0) return `M${fmt(polar(a0, r))}A${r},${r} 0 ${large} 1 ${fmt(polar(a1, r))}`;
  return `M${fmt(polar(a1, r))}A${r},${r} 0 ${large} 0 ${fmt(polar(a0, r))}`;
}

/* The radius of each line of a curved label: the first line on the outside across
   the top half, on the inside across the bottom (where the text is turned round). */
function curvedLineRadii(geom, count, size) {
  const mid = (geom.y0 + geom.y1) / 2;
  const lineH = size * 1.15;
  const top = Math.cos((geom.x0 + geom.x1) / 2) >= 0;
  return Array.from({ length: count }, (_, i) => {
    const offset = (i - (count - 1) / 2) * lineH;
    return top ? mid - offset : mid + offset;
  });
}

/* ---------- The page ---------- */

document.addEventListener("DOMContentLoaded", () => {
  if (!window.budgetData || typeof d3 === "undefined") return;
  const DURATION = 750;
  const datasets = { budget: window.budgetData, revenue: window.revenueData || {} };
  const params = new URLSearchParams(window.location.search);

  const state = {
    kind: params.get("view") === "revenue" ? "revenue" : "budget",
    year: null,
    focus: [],
    selected: null,
    hovered: null
  };
  let population = null;

  /* Normalised trees and colour maps, worked out once per dataset. */
  const prepared = {};
  function prepare(kind) {
    if (prepared[kind]) return prepared[kind];
    const years = Object.keys(datasets[kind]).sort();
    const trees = new Map(years.map((y) => [y, normalise(datasets[kind][y])]));
    trees.forEach((tree) => {
      tree.value = tree.children.reduce((sum, c) => sum + c.value, 0) + tree.offsets.reduce((s, o) => s + o.value, 0);
    });
    prepared[kind] = { years, trees, colours: buildColourMap([...trees.values()]) };
    return prepared[kind];
  }

  function defaultYear(years) {
    const now = new Date();
    const start = now.getMonth() < 6 ? now.getFullYear() - 1 : now.getFullYear();
    return years.find((y) => fiscalStart(y) === start) || years[years.length - 1];
  }

  /* ---- Elements ---- */
  const svg = d3.select("#sunburst");
  const chartBox = document.getElementById("daisyChart");
  const yearSelect = document.getElementById("yearSelect");
  const crumbs = document.getElementById("daisyCrumbs");
  const details = document.getElementById("daisyDetails");
  const list = document.getElementById("daisyList");
  const tooltip = document.getElementById("daisyTooltip");
  const kindButtons = [...document.querySelectorAll("[data-kind]")];

  const measureCanvas = document.createElement("canvas").getContext("2d");
  const fontFamily = getComputedStyle(document.body).fontFamily || "sans-serif";
  const measureCache = new Map();
  function measure(text, size) {
    const key = `${size}|${text}`;
    if (!measureCache.has(key)) {
      measureCanvas.font = `600 ${size}px ${fontFamily}`;
      measureCache.set(key, measureCanvas.measureText(text).width);
    }
    return measureCache.get(key);
  }

  const root = svg.append("g").attr("class", "daisy-root");
  const defs = svg.append("defs");
  const sliceLayer = root.append("g").attr("class", "slices");
  const labelLayer = root.append("g").attr("class", "slice-labels");
  const centre = root.append("g").attr("class", "daisy-centre");
  centre.append("circle").attr("class", "centre-disc");
  const centreText = centre.append("text").attr("class", "centre-text");

  let size = 0;
  let radius = 0;
  let hole = 0;
  let hierarchy = null;
  /* Where each slice is drawn now, by path, so redraws animate from there. */
  const drawn = new Map();

  const keyOf = (node) => node.ancestors().reverse().slice(1).map((n) => n.data.name).join(PATH_SEPARATOR);
  const namesOf = (node) => node.ancestors().reverse().slice(1).map((n) => n.data.name);
  const colourOf = (node) => prepare(state.kind).colours.get(keyOf(node)) || "#8f9aa6";

  const arc = d3.arc()
    .startAngle((g) => g.x0)
    .endAngle((g) => g.x1)
    .padAngle((g) => Math.min((g.x1 - g.x0) / 3, 0.004))
    .padRadius(() => radius / 2)
    .innerRadius((g) => g.y0 + 1)
    .outerRadius((g) => Math.max(g.y0 + 1, g.y1 - 1))
    .cornerRadius(3);

  function measureLayout() {
    const width = chartBox.clientWidth;
    size = Math.max(280, Math.min(width, 640));
    radius = size / 2 - 4;
    hole = radius * (size < 420 ? 0.3 : 0.27);
    svg.attr("width", size).attr("height", size).attr("viewBox", `${-size / 2} ${-size / 2} ${size} ${size}`);
    centre.select("circle").attr("r", hole - 3);
  }

  /* Each node's shape when `focus` fills the circle: rings of equal width for
     however many levels sit below the focus. */
  function targetShape(node, focus) {
    const levels = Math.max(1, d3.max(focus.descendants(), (d) => d.depth) - focus.depth);
    const ring = (radius - hole) / levels;
    const span = focus.x1 - focus.x0 || 1;
    const x0 = Math.max(0, Math.min(1, (node.x0 - focus.x0) / span)) * 2 * Math.PI;
    const x1 = Math.max(0, Math.min(1, (node.x1 - focus.x0) / span)) * 2 * Math.PI;
    const rel = node.depth - focus.depth;
    if (rel <= 0) return { x0, x1, y0: hole, y1: hole };
    const y0 = hole + (rel - 1) * ring;
    return { x0, x1, y0, y1: y0 + ring };
  }

  function focusNode() {
    let node = hierarchy;
    for (const name of state.focus) {
      const next = (node.children || []).find((c) => c.data.name === name);
      if (!next) break;
      node = next;
    }
    return node;
  }

  function nodeByKey(key) {
    if (!key) return null;
    return hierarchy.descendants().find((d) => keyOf(d) === key) || null;
  }

  /* ---- Drawing ---- */

  function render(animate = true) {
    const { trees } = prepare(state.kind);
    const tree = trees.get(state.year);
    hierarchy = d3.hierarchy(tree, (d) => (d.children && d.children.length ? d.children : null))
      /* Kept in the PBO's order, which is the same every year, so changing year
         grows and shrinks slices in place instead of shuffling them round. */
      .sum((d) => (d.children && d.children.length ? 0 : Math.max(0, d.value)));
    d3.partition().size([1, 1])(hierarchy);
    const focus = focusNode();
    state.focus = namesOf(focus);
    const nodes = hierarchy.descendants().filter((d) => d.depth > 0);
    nodes.forEach((d) => {
      d.key = keyOf(d);
      d.target = targetShape(d, focus);
      d.visible = d.depth > focus.depth && d.target.x1 - d.target.x0 > 0.0008;
      const amount = formatShort(d.data.value);
      d.label = d.visible ? fitLabel(d.data.name, amount, d.target, measure) : null;
      /* New slices grow out of where they will sit. */
      d.from = drawn.get(d.key) || { ...d.target, y1: d.target.y0, x1: d.target.x0 + 0.0001 * (d.target.x1 - d.target.x0) };
    });

    const duration = animate ? DURATION : 0;
    const t = svg.transition("daisy").duration(duration).ease(d3.easeCubicInOut);

    const paths = sliceLayer.selectAll("path.slice").data(nodes, (d) => d.key);
    paths.exit().transition(t).style("opacity", 0).remove();
    const entered = paths.enter().append("path").attr("class", "slice")
      .on("pointerenter", (event, d) => hover(d, event))
      .on("pointermove", (event) => placeTooltip(event))
      .on("pointerleave", () => hover(null))
      .on("click", (event, d) => sliceClicked(event, d));
    const all = entered.merge(paths)
      .attr("fill", (d) => colourOf(d))
      .classed("is-hidden", (d) => !d.visible)
      .attr("aria-label", (d) => `${d.data.name}, ${formatMoney(d.data.value)}`);
    all.transition(t)
      .attrTween("d", (d) => {
        const i = d3.interpolate(d.from, d.target);
        return (k) => {
          const g = i(k);
          drawn.set(d.key, g);
          d.now = g;
          return arc(g);
        };
      });

    drawLabels(nodes, t, duration);
    drawCentre(focus);
    renderPanel();
    syncHighlight();
    updateUrl();
  }

  function drawLabels(nodes, t, duration) {
    const groups = labelLayer.selectAll("g.slice-label").data(nodes, (d) => d.key);
    groups.exit().remove();
    const entered = groups.enter().append("g").attr("class", "slice-label");
    entered.append("text");
    const all = entered.merge(groups);
    all.each(function(d) {
      const g = d3.select(this);
      const before = g.attr("data-label") || "";
      const after = d.label ? JSON.stringify(d.label) : "";
      const was = before ? 1 : 0;
      const will = after ? 1 : 0;
      const same = before === after;
      d.labelId = `lbl-${d.key.replace(/[^a-z0-9]+/gi, "-")}`;
      if (!same || !duration) setLabelContent(g, d);
      g.attr("data-label", after);
      const tween = () => (k) => {
        const geom = d.now || d.target;
        placeLabel(g, d, geom);
        if (same) return was;
        /* Fade the old label out, then the new one in, as the slice moves. */
        if (k < 0.35) return was * (1 - k / 0.35);
        return k < 0.6 ? 0 : will * ((k - 0.6) / 0.4);
      };
      if (!duration) {
        placeLabel(g, d, d.target);
        g.style("opacity", will);
      } else {
        if (!same && before) g.style("opacity", was);
        g.transition(t).styleTween("opacity", tween);
        if (!same) {
          /* Swap the words once the old label has faded. */
          d3.timeout(() => setLabelContent(g, d), duration * 0.45);
        }
      }
    });
  }

  function setLabelContent(g, d) {
    const text = g.select("text");
    text.selectAll("*").remove();
    text.attr("transform", null);
    const label = d.label;
    g.attr("data-mode", label ? label.mode : null);
    if (!label) return;
    const fill = textOn(colourOf(d));
    text.attr("fill", fill).style("font-size", `${label.size}px`);
    const amountLine = label.lines.length > 1 && /^−?\$/.test(label.lines[label.lines.length - 1]);
    if (label.mode === "curved") {
      label.lines.forEach((line, i) => {
        const id = `${d.labelId}-${i}`;
        let path = defs.select(`#${CSS.escape(id)}`);
        if (path.empty()) path = defs.append("path").attr("id", id);
        text.append("textPath").attr("href", `#${id}`).attr("startOffset", "50%")
          .classed("label-amount", amountLine && i === label.lines.length - 1)
          .text(line);
      });
    } else {
      const lineH = label.size * 1.15;
      label.lines.forEach((line, i) => {
        text.append("tspan").attr("x", 0).attr("y", (i - (label.lines.length - 1) / 2) * lineH)
          .classed("label-amount", amountLine && i === label.lines.length - 1)
          .text(line);
      });
    }
  }

  function placeLabel(g, d, geom) {
    const label = d.label;
    const mode = g.attr("data-mode");
    if (!label || !mode) return;
    if (mode === "curved") {
      const radii = curvedLineRadii(geom, label.lines.length, label.size);
      radii.forEach((r, i) => {
        defs.select(`#${CSS.escape(`${d.labelId}-${i}`)}`).attr("d", labelArcPath(geom.x0, geom.x1, Math.max(1, r)));
      });
    } else {
      const angle = (geom.x0 + geom.x1) / 2;
      const r = (geom.y0 + geom.y1) / 2;
      const [x, y] = polar(angle, r);
      let rotate = (angle * 180) / Math.PI - 90;
      if (angle > Math.PI) rotate += 180;
      g.select("text").attr("transform", `translate(${x.toFixed(2)},${y.toFixed(2)}) rotate(${rotate.toFixed(2)})`);
    }
  }

  function drawCentre(focus) {
    const isRoot = focus === hierarchy;
    const name = isRoot ? `${ROOT_LABEL[state.kind]}, ${state.year}` : focus.data.name;
    const total = hierarchy.data.value;
    centre.classed("can-go-back", !isRoot)
      .attr("role", isRoot ? null : "button")
      .attr("tabindex", isRoot ? null : 0)
      .attr("aria-label", isRoot ? null : `Back to ${focus.parent === hierarchy ? ROOT_LABEL[state.kind] : focus.parent.data.name}`)
      .on("click", () => (isRoot ? null : zoomTo(focus.parent)))
      .on("keydown", (event) => {
        if (!isRoot && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          zoomTo(focus.parent);
        }
      });
    centreText.selectAll("*").remove();
    const width = hole * 1.6;
    const nameSize = hole > 90 ? 14 : 12;
    const nameLines = measure(name, nameSize) <= width ? [name] : wrapTwo(name, (l) => measure(l, nameSize));
    const lines = [
      ...nameLines.slice(0, 3).map((l) => ({ text: l, cls: "centre-name", size: nameSize })),
      { text: formatMoney(focus.data.value), cls: "centre-amount", size: hole > 90 ? 22 : 18 },
      { text: isRoot ? (isEstimate(state.year) ? "Budget estimate" : "Outcome") : `${formatShare((focus.data.value / total) * 100)} of ${KIND_NOUN[state.kind]}`, cls: "centre-sub", size: 11 }
    ];
    if (!isRoot) lines.push({ text: "↑ Back", cls: "centre-back", size: 11 });
    /* Shrink any line that is wider than the hole (the amount, on a phone). */
    lines.forEach((line) => {
      const wide = measure(line.text, line.size) * (line.cls === "centre-amount" ? 1.1 : 1);
      if (wide > width) line.size = Math.max(9, Math.floor((line.size * width) / wide));
    });
    const heights = lines.map((l) => l.size * 1.3);
    let y = -heights.reduce((a, b) => a + b, 0) / 2;
    lines.forEach((line, i) => {
      y += heights[i] / 2;
      centreText.append("tspan").attr("x", 0).attr("y", y).attr("class", line.cls)
        .style("font-size", `${line.size}px`).text(line.text);
      y += heights[i] / 2;
    });
  }

  /* ---- The panel: breadcrumb, details and the ranked list ---- */

  function perPersonFor(value) {
    if (!population) return null;
    const people = populationAt(population, fiscalStart(state.year) + 1);
    if (!people) return null;
    return formatPerPerson(value, people.people);
  }

  function statsFor(node) {
    const total = hierarchy.data.value;
    const rows = [["Amount", formatMoney(node.data.value)]];
    rows.push([`Share of ${KIND_NOUN[state.kind]}`, formatShare((node.data.value / total) * 100)]);
    if (node.parent && node.parent !== hierarchy) {
      rows.push([`Share of ${node.parent.data.name}`, formatShare((node.data.value / node.parent.data.value) * 100)]);
    }
    const person = perPersonFor(node.data.value);
    if (person) rows.push(["Per person", person]);
    return rows;
  }

  function offsetsNote(node) {
    const offsets = node.data.offsets || [];
    if (!offsets.length) return null;
    const sum = offsets.reduce((s, o) => s + o.value, 0);
    return `Net of ${offsets.map((o) => o.name.toLowerCase()).join(" and ")} (${formatMoney(sum)}), which can't be drawn as slices.`;
  }

  /* A small line of the row's share of the total since the data starts. */
  function sparkline(node) {
    const { years, trees } = prepare(state.kind);
    const points = shareSeries(trees, years, namesOf(node));
    if (points.length < 2) return null;
    const w = 240;
    const h = 46;
    const x = d3.scaleLinear().domain(d3.extent(points, (p) => p[0])).range([2, w - 2]);
    const y = d3.scaleLinear().domain([0, d3.max(points, (p) => p[1]) || 1]).nice().range([h - 2, 4]);
    const line = d3.line().x((p) => x(p[0])).y((p) => y(p[1])).defined((p, i) => i === 0 || p[0] - points[i - 1][0] <= 1)(points);
    const now = points.find((p) => p[0] === fiscalStart(state.year));
    const wrap = document.createElement("div");
    wrap.className = "daisy-spark";
    wrap.innerHTML = `<div class="spark-title">Share of all ${KIND_NOUN[state.kind]}, ${years[0]} to ${years[years.length - 1]}</div>
      <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
        <line x1="0" x2="${w}" y1="${h - 2}" y2="${h - 2}" class="spark-base"></line>
        <path d="${line}" class="spark-line" style="stroke:${colourOf(node)}"></path>
        ${now ? `<circle cx="${x(now[0])}" cy="${y(now[1])}" r="3.5" class="spark-dot" style="fill:${colourOf(node)}"></circle>` : ""}
      </svg>
      <div class="spark-range"><span>${points[0][0]}</span><span>peak ${formatShare(d3.max(points, (p) => p[1]))}</span><span>${points[points.length - 1][0]}</span></div>`;
    return wrap;
  }

  function tagFor(node) {
    const top = node.ancestors().reverse()[1];
    return top && top !== node ? top.data.name : null;
  }

  function fillCard(el, node, { forTooltip = false } = {}) {
    el.innerHTML = "";
    const tag = tagFor(node);
    if (tag) {
      const t = document.createElement("span");
      t.className = "daisy-tag";
      t.textContent = tag;
      el.appendChild(t);
    }
    const head = document.createElement("strong");
    head.className = "daisy-card-name";
    const swatch = document.createElement("i");
    swatch.className = "daisy-swatch";
    swatch.style.background = colourOf(node);
    head.append(swatch, document.createTextNode(node.data.name));
    el.appendChild(head);
    const dl = document.createElement("dl");
    dl.className = "daisy-stats";
    statsFor(node).forEach(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    });
    el.appendChild(dl);
    const note = offsetsNote(node);
    if (note) {
      const p = document.createElement("p");
      p.className = "daisy-note";
      p.textContent = note;
      el.appendChild(p);
    }
    const spark = sparkline(node);
    if (spark) el.appendChild(spark);
    if (forTooltip) {
      const hint = document.createElement("div");
      hint.className = "daisy-hint";
      hint.textContent = node.children ? "Click to zoom in" : "No finer breakdown in the data";
      el.appendChild(hint);
    } else if (node.children && node !== focusNode()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "daisy-zoom";
      button.textContent = `See what's in ${node.data.name} ›`;
      button.addEventListener("click", () => zoomTo(node));
      el.appendChild(button);
    }
  }

  function renderPanel() {
    const focus = focusNode();
    /* Breadcrumb */
    crumbs.innerHTML = "";
    focus.ancestors().reverse().forEach((node, i, arr) => {
      if (i) crumbs.appendChild(Object.assign(document.createElement("span"), { className: "crumb-sep", textContent: "›" }));
      const label = node === hierarchy ? ROOT_LABEL[state.kind] : node.data.name;
      if (i === arr.length - 1) {
        crumbs.appendChild(Object.assign(document.createElement("span"), { className: "crumb-here", textContent: label }));
      } else {
        const b = Object.assign(document.createElement("button"), { type: "button", className: "crumb", textContent: label });
        b.addEventListener("click", () => zoomTo(node));
        crumbs.appendChild(b);
      }
    });
    /* Details: the selected slice, else what fills the circle. */
    const selected = nodeByKey(state.selected);
    const subject = selected || (focus === hierarchy ? null : focus);
    details.hidden = !subject;
    if (subject) fillCard(details, subject);
    /* The ranked list of what's in the focus. */
    list.innerHTML = "";
    const kids = (focus.children || []).slice().sort((a, b) => b.data.value - a.data.value);
    const max = d3.max(kids, (k) => k.data.value) || 1;
    kids.forEach((kid) => {
      const li = document.createElement("li");
      const row = document.createElement("button");
      row.type = "button";
      row.className = "daisy-row";
      row.dataset.key = keyOf(kid);
      row.setAttribute("aria-pressed", state.selected === keyOf(kid) ? "true" : "false");
      const share = (kid.data.value / hierarchy.data.value) * 100;
      row.innerHTML = `<span class="row-top"><i class="daisy-swatch"></i><span class="row-name"></span>
          <span class="row-amount">${formatShort(kid.data.value)}</span><span class="row-share">${formatShare(share)}</span>
          <span class="row-more" aria-hidden="true">${kid.children ? "›" : ""}</span></span>
        <span class="row-bar"><i></i></span>`;
      row.querySelector(".row-name").textContent = kid.data.name;
      row.querySelector(".daisy-swatch").style.background = colourOf(kid);
      const bar = row.querySelector(".row-bar i");
      bar.style.width = `${Math.max(0.5, (kid.data.value / max) * 100)}%`;
      bar.style.background = colourOf(kid);
      row.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") { state.hovered = keyOf(kid); syncHighlight(); } });
      row.addEventListener("pointerleave", () => { state.hovered = null; syncHighlight(); });
      row.addEventListener("click", () => {
        if (kid.children) zoomTo(kid);
        else select(keyOf(kid));
      });
      li.appendChild(row);
      list.appendChild(li);
    });
    const empty = document.getElementById("daisyEmpty");
    if (empty) empty.hidden = kids.length > 0;
  }

  function syncHighlight() {
    const active = state.hovered || state.selected;
    sliceLayer.selectAll("path.slice")
      .classed("is-dim", (d) => Boolean(active) && d.key !== active && !d.key.startsWith(`${active}${PATH_SEPARATOR}`))
      .classed("is-selected", (d) => d.key === state.selected);
    labelLayer.selectAll("g.slice-label")
      .classed("is-dim", (d) => Boolean(active) && d.key !== active && !d.key.startsWith(`${active}${PATH_SEPARATOR}`));
    list.querySelectorAll(".daisy-row").forEach((row) => {
      row.classList.toggle("is-active", row.dataset.key === active);
    });
  }

  /* ---- Interaction ---- */

  let lastPointer = "mouse";
  document.addEventListener("pointerdown", (e) => { lastPointer = e.pointerType || "mouse"; }, true);

  function hover(node, event) {
    if (lastPointer !== "mouse" && event) return;
    state.hovered = node ? node.key : null;
    syncHighlight();
    if (!node || !node.visible) {
      tooltip.hidden = true;
      return;
    }
    fillCard(tooltip, node, { forTooltip: true });
    tooltip.hidden = false;
    placeTooltip(event);
  }

  /* Placed against the window, flipping near the edges, as on History Chart. */
  function placeTooltip(event) {
    if (tooltip.hidden || !event) return;
    const flip = event.clientX + 16 + tooltip.offsetWidth > window.innerWidth - 8;
    tooltip.style.left = `${Math.max(8, flip ? event.clientX - tooltip.offsetWidth - 16 : event.clientX + 16)}px`;
    const below = event.clientY + 14 + tooltip.offsetHeight <= window.innerHeight - 8;
    tooltip.style.top = `${below ? event.clientY + 14 : Math.max(8, event.clientY - tooltip.offsetHeight - 14)}px`;
  }
  window.addEventListener("scroll", () => { tooltip.hidden = true; }, { passive: true });

  /* With a mouse, a click zooms in. On a touch screen the first tap picks the
     slice and shows its details (there is no hover); a second tap zooms in. */
  function sliceClicked(event, node) {
    event.stopPropagation();
    if (!node.visible) return;
    const touch = lastPointer !== "mouse";
    if (touch && state.selected !== node.key) {
      select(node.key);
      return;
    }
    if (node.children) zoomTo(node);
    else select(node.key);
  }

  function select(key) {
    state.selected = state.selected === key && lastPointer === "mouse" ? null : key;
    renderPanel();
    syncHighlight();
    if (lastPointer !== "mouse" && state.selected && window.matchMedia("(max-width: 860px)").matches) {
      details.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  function zoomTo(node) {
    tooltip.hidden = true;
    state.focus = namesOf(node);
    state.selected = null;
    state.hovered = null;
    render(true);
  }

  function setYear(year, animate = true) {
    state.year = year;
    yearSelect.value = year;
    document.getElementById("yearPrev").disabled = year === prepare(state.kind).years[0];
    const years = prepare(state.kind).years;
    document.getElementById("yearNext").disabled = year === years[years.length - 1];
    render(animate);
  }

  function fillYears() {
    const { years } = prepare(state.kind);
    yearSelect.innerHTML = "";
    years.slice().reverse().forEach((year) => {
      const option = document.createElement("option");
      option.value = year;
      option.textContent = isEstimate(year) ? `${year} (estimate)` : year;
      yearSelect.appendChild(option);
    });
  }

  function setKind(kind) {
    state.kind = kind;
    kindButtons.forEach((b) => b.setAttribute("aria-pressed", b.dataset.kind === kind ? "true" : "false"));
    fillYears();
    const { years } = prepare(kind);
    const year = years.includes(state.year) ? state.year : defaultYear(years);
    state.focus = [];
    state.selected = null;
    drawn.clear();
    setYear(year, false);
  }

  function updateUrl() {
    const next = new URLSearchParams();
    if (state.kind === "revenue") next.set("view", "revenue");
    next.set("year", state.year);
    if (state.focus.length) next.set("focus", state.focus.join(PATH_SEPARATOR));
    const url = `${window.location.pathname}?${next}${window.location.hash}`;
    if (url !== window.location.pathname + window.location.search + window.location.hash) history.replaceState(null, "", url);
  }

  yearSelect.addEventListener("change", () => setYear(yearSelect.value));
  document.getElementById("yearPrev").addEventListener("click", () => {
    const { years } = prepare(state.kind);
    const i = years.indexOf(state.year);
    if (i > 0) setYear(years[i - 1]);
  });
  document.getElementById("yearNext").addEventListener("click", () => {
    const { years } = prepare(state.kind);
    const i = years.indexOf(state.year);
    if (i < years.length - 1) setYear(years[i + 1]);
  });
  kindButtons.forEach((b) => b.addEventListener("click", () => { if (b.dataset.kind !== state.kind) setKind(b.dataset.kind); }));
  svg.on("click", () => {
    if (state.selected) { state.selected = null; renderPanel(); syncHighlight(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.focus.length) zoomTo(focusNode().parent);
  });

  let lastWidth = chartBox.clientWidth;
  window.addEventListener("resize", () => {
    if (Math.abs(chartBox.clientWidth - lastWidth) < 20) return;
    lastWidth = chartBox.clientWidth;
    measureLayout();
    drawn.clear();
    render(false);
  });

  /* ---- Start ---- */
  const startYears = prepare(state.kind).years;
  kindButtons.forEach((b) => b.setAttribute("aria-pressed", b.dataset.kind === state.kind ? "true" : "false"));
  fillYears();
  const askedYear = params.get("year");
  state.year = startYears.includes(askedYear) ? askedYear : defaultYear(startYears);
  state.focus = (params.get("focus") || "").split(PATH_SEPARATOR).filter(Boolean);
  measureLayout();
  setYear(state.year, false);

  /* Population for the per-person figures: ABS figures already gathered for
     History Chart. The page works without them. */
  fetch("/history-chart/data/metrics.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      const series = data && data.metrics.find((m) => m.id === "population");
      if (series) {
        population = series.data;
        renderPanel();
      }
    })
    .catch(() => {});
});

/* History Chart: lanes of office holders, events and statistics on one time axis.
   Pure helpers come first (tested in tests/history-chart.test.mjs), then drawing,
   then the page wiring. */

const FIRST_FLEET = 1788.07;
const NOW_YEAR = (() => {
  const now = new Date();
  return now.getFullYear() + (now.getMonth() + 0.5) / 12;
})();
const DEEP_START = -65000;
const PRESETS = {
  deep: { from: DEEP_START, label: "Deep time" },
  colonial: { from: 1780, label: "From First Fleet" },
  federal: { from: 1895, label: "From Federation" }
};
const DEFAULT_PRESET = "federal";

const NO_PARTY = "#7b8494";
const SERIES_COLOURS = ["#6a4ce2", "#f47230"];
const STATES = ["NSW", "VIC", "QLD", "SA", "WA", "TAS"];
const STATE_NAMES = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania"
};
const LANES = [
  { id: "monarch", label: "Monarch" },
  { id: "gg", label: "Governor-General" },
  { id: "pm", label: "Prime minister" },
  { id: "premier", label: "Premier" },
  { id: "elections", label: "Federal elections" },
  { id: "wars", label: "Wars and conflicts" },
  { id: "events", label: "Events" }
];
const DEFAULT_LANES = ["pm", "elections", "wars", "events"];
const DEFAULT_METRICS = ["unemployment"];

/* ------------------------------------------------------------------ Dates */

/* "1901-01-01", "1851-05", "1606" or "-63000" as a decimal year. A day sits at its
   own fraction of the year; a month or year alone sits in its middle. */
function toYear(value) {
  if (typeof value === "number") return value;
  if (value === null || value === undefined || value === "") return null;
  const text = String(value).trim();
  if (/^-\d+$/.test(text)) return Number(text);
  const match = text.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
  if (!match) throw new Error(`Unreadable date: ${text}`);
  const year = Number(match[1]);
  if (!match[2]) return year + 0.5;
  const month = Number(match[2]) - 1;
  if (!match[3]) return year + (month + 0.5) / 12;
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  return year + (Date.UTC(year, month, Number(match[3])) - start) / (end - start);
}

/* A term's span. An open term (still in office) runs to now. */
function span(term) {
  return [toYear(term.start), term.end ? toYear(term.end) : NOW_YEAR];
}

function formatYear(year) {
  if (year < 0) {
    const ago = Math.round((2000 - year) / 1000) * 1000;
    return `${ago.toLocaleString("en-AU")} years ago`;
  }
  return String(Math.floor(year));
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];

function formatDate(value) {
  if (value === null || value === undefined) return "now";
  const text = String(value);
  const match = text.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
  if (!match) return formatYear(toYear(text));
  if (match[3]) return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
  if (match[2]) return `${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
  return match[1];
}

/* ------------------------------------------------------------------ Scale */

/* The time scale. Before 1500 the axis is compressed into the first quarter of the
   width so 65,000 years of First Nations history fit beside the last 240. */
function timeScale(from, to, x0, x1) {
  const width = x1 - x0;
  if (from >= 1500) {
    return d3.scaleLinear().domain([from, to]).range([x0, x1]);
  }
  /* Stops: [year, share of the width]. Older time gets less room per year. */
  const stops = [[-40000, 0.05], [-8000, 0.1], [1500, 0.17], [FIRST_FLEET, 0.25]]
    .filter(([year]) => year > from && year < to);
  const domain = [from, ...stops.map((s) => s[0]), to];
  const shares = [0, ...stops.map((s) => s[1]), 1];
  /* d3's linear scale takes several stops: a piecewise ("polylinear") scale. */
  return d3.scaleLinear().domain(domain).range(shares.map((s) => x0 + s * width));
}

function isCompressed(from) {
  return from < 1500;
}

/* Axis ticks: years in the normal part, "years ago" labels in the compressed part. */
function axisTicks(from, to, width) {
  const ticks = [];
  let start = from;
  if (isCompressed(from)) {
    [-63000, -40000, -8000, 1500].forEach((year) => {
      if (year >= from) ticks.push(year);
    });
    start = FIRST_FLEET;
  }
  const span = to - start;
  const target = Math.max(2, Math.floor((isCompressed(from) ? width * 0.75 : width) / 90));
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
  const step = steps.find((s) => span / s <= target) || 1000;
  for (let year = Math.ceil(start / step) * step; year <= to; year += step) {
    ticks.push(year);
  }
  return ticks;
}

/* ------------------------------------------------------------------ Data helpers */

/* A term's party colour, as Wikipedia shows it (set by build_data.py). */
function partyColour(term) {
  return (term && term.colour) || NO_PARTY;
}

/* Dark or light text, whichever reads better on a fill. */
function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.25 ? "#1d2433" : "#ffffff";
}

/* How long a term lasted, in years and days. */
function duration(term) {
  const start = new Date(`${term.start}T00:00:00Z`);
  const end = term.end ? new Date(`${term.end}T00:00:00Z`) : new Date();
  let years = end.getUTCFullYear() - start.getUTCFullYear();
  const anniversary = new Date(start);
  anniversary.setUTCFullYear(start.getUTCFullYear() + years);
  if (anniversary > end) {
    years -= 1;
    anniversary.setUTCFullYear(start.getUTCFullYear() + years);
  }
  const days = Math.round((end - anniversary) / 86400000);
  const parts = [];
  if (years) parts.push(`${years} year${years === 1 ? "" : "s"}`);
  if (days || !years) parts.push(`${days} day${days === 1 ? "" : "s"}`);
  return parts.join(", ");
}

/* "1st", "2nd", "23rd", "48th". */
function ordinal(n) {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return `${n}${suffix}`;
}

/* The parties shown in a set of terms, each once, in order of first appearance. A
   name used by different parties over time (Liberal in 1909 and 1944) is told apart
   by year. */
function partiesIn(terms) {
  const seen = new Map();
  for (const term of terms) {
    if (!term.party) continue;
    const key = `${term.party}|${partyColour(term)}`;
    if (!seen.has(key)) seen.set(key, { name: term.party, colour: partyColour(term), from: term.start.slice(0, 4) });
  }
  const list = [...seen.values()];
  const counts = list.reduce((m, p) => m.set(p.name, (m.get(p.name) || 0) + 1), new Map());
  return list.map((p) => ({ ...p, label: counts.get(p.name) > 1 ? `${p.name} (from ${p.from})` : p.name }));
}

/* The term in force at a year, or null. */
function termAt(terms, year) {
  for (const term of terms) {
    const [start, end] = span(term);
    if (year >= start && year < end) return term;
  }
  return null;
}

/* The latest observation at or before a year, if it is recent enough to stand for
   it. Gaps are left as gaps rather than filled. */
function valueAt(data, year, maxGap = 1.5) {
  let found = null;
  for (const point of data) {
    if (point[0] > year) break;
    found = point;
  }
  if (!found || year - found[0] > maxGap) return null;
  return found;
}

/* Split a series wherever there is a gap much longer than its usual spacing, so the
   line is not drawn across years with no data. */
function segments(data) {
  if (data.length < 2) return [data];
  const gaps = data.slice(1).map((p, i) => p[0] - data[i][0]).sort((a, b) => a - b);
  const typical = gaps[Math.floor(gaps.length / 2)];
  const out = [[data[0]]];
  for (let i = 1; i < data.length; i += 1) {
    if (data[i][0] - data[i - 1][0] > Math.max(typical * 3, 1.1)) out.push([]);
    out[out.length - 1].push(data[i]);
  }
  return out;
}

/* The usual spacing between observations, used to decide when a reading is close
   enough to a date to stand for it. */
function spacing(data) {
  if (data.length < 2) return 1;
  const gaps = data.slice(1).map((p, i) => p[0] - data[i][0]).sort((x, y) => x - y);
  return gaps[Math.floor(gaps.length / 2)];
}

/* Greedy row packing for spans or labels: each item goes in the first row where it
   does not overlap the item before it. Returns the row index for each item. */
function packRows(items, gap = 4) {
  const ends = [];
  return items.map(([start, end]) => {
    let row = ends.findIndex((e) => start >= e + gap);
    if (row === -1) {
      row = ends.length;
      ends.push(end);
    } else {
      ends[row] = end;
    }
    return row;
  });
}

/* Group metrics into panels: series that share a `panel` share axes. */
function panelsFor(metrics, selected) {
  const panels = [];
  const byId = new Map();
  for (const metric of metrics) {
    if (!selected.includes(metric.panel || metric.id)) continue;
    const id = metric.panel || metric.id;
    if (!byId.has(id)) {
      const panel = { id, name: metric.name, unit: metric.unit, series: [] };
      byId.set(id, panel);
      panels.push(panel);
    }
    byId.get(id).series.push(metric);
  }
  return selected.map((id) => byId.get(id)).filter(Boolean);
}

function metricOptions(metrics) {
  const seen = new Map();
  for (const metric of metrics) {
    const id = metric.panel || metric.id;
    if (!seen.has(id)) {
      seen.set(id, { id, name: metric.name, category: metric.category, first: metric.data[0][0] });
    }
  }
  return [...seen.values()];
}

function formatValue(value, unit) {
  if (value === null || value === undefined || Number.isNaN(value)) return "–";
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const text = value.toLocaleString("en-AU", {
    minimumFractionDigits: 0,
    maximumFractionDigits: unit === "million people" ? 2 : digits
  });
  return text;
}

/* ------------------------------------------------------------------ Share state */

function encodeState(state) {
  const params = new URLSearchParams();
  params.set("from", String(Math.round(state.from)));
  params.set("to", String(Math.round(state.to)));
  params.set("lanes", state.lanes.join(","));
  params.set("metrics", state.metrics.join(","));
  params.set("state", state.premierState);
  if (state.hiddenCategories.length) params.set("hide", state.hiddenCategories.join(","));
  if (!state.shade) params.set("shade", "0");
  return params.toString().replace(/%2C/g, ",");
}

function decodeState(hash, defaults) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const list = (key, fallback) => (params.has(key)
    ? params.get(key).split(",").filter(Boolean)
    : fallback);
  const number = (key, fallback) => {
    const value = Number(params.get(key));
    return params.has(key) && Number.isFinite(value) ? value : fallback;
  };
  const from = Math.max(DEEP_START, number("from", defaults.from));
  const to = Math.min(Math.ceil(NOW_YEAR), number("to", defaults.to));
  return {
    from: from < to ? from : defaults.from,
    to: from < to ? to : defaults.to,
    lanes: list("lanes", defaults.lanes).filter((id) => LANES.some((l) => l.id === id)),
    metrics: list("metrics", defaults.metrics),
    premierState: STATES.includes(params.get("state")) ? params.get("state") : defaults.premierState,
    hiddenCategories: list("hide", []),
    shade: params.get("shade") !== "0"
  };
}

/* ------------------------------------------------------------------ Drawing */

const LAYOUT = {
  gutter: 150,
  right: 24,
  axis: 34,
  band: 26,
  laneGap: 10,
  eventRow: 18,
  panel: 130,
  panelGap: 28
};

/* Break a label into lines of at most `width` characters, at spaces. */
function wrapWords(text, width) {
  const lines = [];
  for (const word of String(text).split(" ")) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + " " + word).length <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

function textWidth(text, size = 11) {
  return String(text).length * size * 0.56;
}

function drawTimeline(svgNode, data, state, width, handlers = {}) {
  const svg = d3.select(svgNode);
  svg.selectAll("*").remove();
  const x0 = LAYOUT.gutter;
  const x1 = width - LAYOUT.right;
  const x = timeScale(state.from, state.to, x0, x1);
  const inView = (start, end) => end > state.from && start < state.to;
  const clampX = (year) => x(Math.max(state.from, Math.min(state.to, year)));
  const tips = [];
  /* Hover details for a mark: a heading and lines under it. */
  const tip = (item, heading, lines) => {
    item.attr("data-tip", tips.length);
    tips.push({ heading, lines: lines.filter(Boolean) });
  };
  const root = svg.append("g");
  let y = LAYOUT.axis + 8;
  const laneRows = [];

  svg.append("defs").append("clipPath").attr("id", "plot-clip")
    .append("rect").attr("x", x0).attr("y", 0).attr("width", x1 - x0).attr("height", 10000);

  function laneLabel(text, top, height, sub) {
    const g = root.append("g").attr("class", "lane-label");
    g.append("text").attr("x", 12).attr("y", top + height / 2).attr("dy", sub ? "-0.2em" : "0.35em")
      .text(text);
    if (sub) {
      g.append("text").attr("class", "lane-sub").attr("x", 12).attr("y", top + height / 2)
        .attr("dy", "1.1em").text(sub);
    }
  }

  function bandLane(id, label, terms, colour, textColour, tipFor, sub) {
    const visible = terms.filter((t) => inView(...span(t)));
    if (!visible.length) return;
    const top = y;
    laneLabel(label, top, LAYOUT.band, sub);
    const g = root.append("g").attr("class", `lane lane-${id}`).attr("clip-path", "url(#plot-clip)");
    visible.forEach((term, i) => {
      const [start, end] = span(term);
      const left = clampX(start);
      const right = clampX(end);
      const w = Math.max(1, right - left - 1);
      const item = g.append("g").attr("class", "band");
      item.append("rect").attr("x", left).attr("y", top).attr("width", w).attr("height", LAYOUT.band)
        .attr("rx", 3).attr("fill", colour(term, i));
      tip(item, term.name, tipFor(term));
      if (textWidth(term.name) + 8 < w) {
        item.append("text").attr("x", left + 5).attr("y", top + LAYOUT.band / 2).attr("dy", "0.35em")
          .attr("fill", textColour(term, i)).text(term.name);
      }
    });
    laneRows.push({ id, top, height: LAYOUT.band });
    y += LAYOUT.band + LAYOUT.laneGap;
  }

  const neutral = (_t, i) => (i % 2 ? "#d5dae2" : "#e6e9ef");
  const dark = () => "#1d2433";
  const termTip = (role) => (term) => [
    role,
    term.party && `${term.party}${term.coalition ? ", in coalition" : ""}`,
    `${formatDate(term.start)} to ${term.end ? formatDate(term.end) : "now"}`,
    duration(term)
  ];
  const partyFill = (term) => partyColour(term);
  const partyText = (term) => textOn(partyColour(term));

  for (const lane of state.lanes.length ? LANES.filter((l) => state.lanes.includes(l.id)) : []) {
    if (lane.id === "monarch") {
      bandLane("monarch", "Monarch", data.history.monarchs, neutral, dark, termTip("Monarch"));
    } else if (lane.id === "gg") {
      bandLane("gg", "Governor-General", data.offices.governors_general.terms, neutral, dark,
        termTip("Governor-General"));
    } else if (lane.id === "pm") {
      bandLane("pm", "Prime minister", data.offices.prime_ministers.terms, partyFill, partyText,
        termTip("Prime Minister"));
    } else if (lane.id === "premier") {
      const premiers = data.offices.premiers[state.premierState];
      bandLane("premier", "Premier", premiers.terms, partyFill, partyText,
        termTip(`Premier of ${STATE_NAMES[state.premierState]}`), state.premierState);
    } else if (lane.id === "elections") {
      drawElections();
    } else if (lane.id === "wars") {
      drawWars();
    } else if (lane.id === "events") {
      drawEvents();
    }
  }

  function drawElections() {
    const elections = data.elections.elections.filter((e) => {
      const year = toYear(e.date);
      return year >= state.from && year <= state.to;
    });
    if (!elections.length) return;
    const top = y;
    const height = 34;
    laneLabel("Federal elections", top, height, "and the Parliament each elected");
    const g = root.append("g").attr("class", "lane lane-elections");
    let lastLabel = -Infinity;
    elections.forEach((election) => {
      const cx = x(toYear(election.date));
      const lines = electionText(election).split("\n");
      const item = g.append("g").attr("class", "election").attr("tabindex", 0)
        .attr("role", "img").attr("aria-label", lines.join(". "));
      item.append("rect").attr("x", cx - 7).attr("y", top).attr("width", 14).attr("height", height)
        .attr("fill", "transparent");
      const colour = election.winner.colour || NO_PARTY;
      item.append("path").attr("d", `M${cx},${top + 2} l5,8 l-5,8 l-5,-8 z`)
        .attr("fill", colour).attr("stroke", "#fff").attr("stroke-width", 1);
      /* The Parliament's number under each diamond, where there is room. */
      const number = String(election.parliament);
      if (election.parliament && cx - lastLabel >= textWidth(number, 10) + 4) {
        item.append("text").attr("class", "election-number").attr("x", cx).attr("y", top + 29)
          .attr("text-anchor", "middle").text(number);
        lastLabel = cx;
      }
      tip(item, lines[0], lines.slice(1));
    });
    laneRows.push({ id: "elections", top, height });
    y += height + LAYOUT.laneGap;
  }

  function drawWars() {
    const wars = data.history.wars.filter((w) => inView(toYear(w.start), toYear(w.end)));
    if (!wars.length) return;
    const spans = wars.map((w) => [clampX(toYear(w.start)), clampX(toYear(w.end))]);
    const labelled = wars.map((w, i) => {
      const end = spans[i][1] + textWidth(w.title) + 8;
      return end > x1 ? [spans[i][0] - textWidth(w.title) - 8, spans[i][1]] : [spans[i][0], end];
    });
    const rows = packRows(labelled, 2);
    const rowCount = Math.max(...rows) + 1;
    const rowHeight = 20;
    const top = y;
    laneLabel("Wars and conflicts", top, rowCount * rowHeight);
    const g = root.append("g").attr("class", "lane lane-wars");
    wars.forEach((war, i) => {
      const [left, right] = spans[i];
      const ty = top + rows[i] * rowHeight;
      const item = g.append("g").attr("class", "war").attr("tabindex", 0).attr("role", "button")
        .attr("aria-label", `${war.title}, ${warWhen(war)}`)
        .on("click", () => handlers.onSelect && handlers.onSelect({ ...war, kind: "war" }))
        .on("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (handlers.onSelect) handlers.onSelect({ ...war, kind: "war" });
          }
        });
      item.append("rect").attr("x", left).attr("y", ty + 3).attr("width", Math.max(3, right - left))
        .attr("height", rowHeight - 8).attr("rx", 3).attr("fill", "#8a7a63");
      const flip = labelled[i][0] < spans[i][0];
      item.append("text").attr("x", flip ? left - 4 : left + Math.max(3, right - left) + 4)
        .attr("y", ty + rowHeight / 2 - 1).attr("dy", "0.35em").attr("text-anchor", flip ? "end" : "start")
        .attr("class", "war-label").text(war.title);
      tip(item, war.title, [warWhen(war), war.text, "Click for more"]);
    });
    laneRows.push({ id: "wars", top, height: rowCount * rowHeight });
    y += rowCount * rowHeight + LAYOUT.laneGap;
  }

  function drawEvents() {
    const events = data.history.events
      .filter((e) => !state.hiddenCategories.includes(e.category))
      .map((e) => ({ ...e, year: toYear(e.date) }))
      .filter((e) => e.year >= state.from && e.year <= state.to)
      .sort((a, b) => a.year - b.year);
    if (!events.length) return;
    /* Labels sit right of their dot, or left of it near the right edge. */
    const flipped = events.map((e) => x(e.year) + 12 + textWidth(e.title) > x1);
    const spans = events.map((e, i) => {
      const cx = x(e.year);
      const w = textWidth(e.title) + 10;
      return flipped[i] ? [cx - w, cx + 4] : [cx - 4, cx + w];
    });
    const order = spans.map((_, i) => i).sort((a, b) => spans[a][0] - spans[b][0]);
    const packed = packRows(order.map((i) => spans[i]), 6);
    const rows = [];
    order.forEach((i, k) => {
      rows[i] = packed[k];
    });
    const maxRows = Infinity;
    const rowCount = Math.min(maxRows, Math.max(...rows) + 1);
    const top = y;
    const height = rowCount * LAYOUT.eventRow;
    laneLabel("Events", top, height);
    const stems = root.append("g").attr("class", "event-stems");
    const g = root.append("g").attr("class", "lane lane-events");
    const categoryIndex = new Map(data.history.categories.map((c, i) => [c.id, i]));
    events.forEach((event, i) => {
      const cx = x(event.year);
      const overflow = rows[i] >= maxRows;
      const ty = top + (overflow ? maxRows - 1 : rows[i]) * LAYOUT.eventRow + LAYOUT.eventRow / 2;
      const item = g.append("g").attr("class", `event category-${categoryIndex.get(event.category)}`)
        .attr("tabindex", 0).attr("role", "button")
        .attr("aria-label", `${event.title}, ${event.when || formatDate(event.date)}`)
        .on("click", () => handlers.onSelect && handlers.onSelect({ ...event, kind: "event" }))
        .on("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (handlers.onSelect) handlers.onSelect({ ...event, kind: "event" });
          }
        });
      stems.append("line").attr("x1", cx).attr("x2", cx).attr("y1", top).attr("y2", ty)
        .attr("class", "event-stem");
      item.append("circle").attr("cx", cx).attr("cy", ty).attr("r", 4.5).attr("class", "event-dot");
      if (!overflow) {
        item.append("text").attr("x", flipped[i] ? cx - 8 : cx + 8).attr("y", ty).attr("dy", "0.35em")
          .attr("text-anchor", flipped[i] ? "end" : "start").attr("class", "event-label")
          .text(event.title);
      }
      tip(item, event.title, [event.when || formatDate(event.date), event.text, "Click for more"]);
    });
    laneRows.push({ id: "events", top, height });
    y += height + LAYOUT.laneGap;
  }

  /* Metric panels: one per chosen metric, each with its own axis. */
  const panels = panelsFor(data.metrics.metrics, state.metrics);
  const panelRows = [];
  if (panels.length) y += 8;
  panels.forEach((panel) => {
    const top = y;
    const height = LAYOUT.panel;
    const allPoints = panel.series.flatMap((s) => s.data);
    const visible = allPoints.filter((p) => p[0] >= state.from && p[0] <= state.to);
    const g = root.append("g").attr("class", "panel");
    const titleLines = wrapWords(panel.name, 18);
    titleLines.forEach((line, i) => {
      g.append("text").attr("class", "panel-title").attr("x", 12).attr("y", top + 12 + i * 14).text(line);
    });
    wrapWords(panel.unit, 22).forEach((line, i) => {
      g.append("text").attr("class", "lane-sub").attr("x", 12)
        .attr("y", top + 13 + titleLines.length * 14 + i * 13).text(line);
    });
    if (!visible.length) {
      g.append("text").attr("class", "panel-empty").attr("x", x0 + 8).attr("y", top + height / 2)
        .text(`No data in this range. The series starts in ${Math.floor(allPoints[0][0])}.`);
      panelRows.push({ panel, top, height, yScale: null });
      y += height + LAYOUT.panelGap;
      return;
    }
    let [low, high] = d3.extent(visible, (p) => p[1]);
    if (low > 0 && low < high * 0.4) low = 0;
    if (low === high) high = low + 1;
    const yScale = d3.scaleLinear().domain([low, high]).nice(4).range([top + height, top]);

    if (state.shade) {
      const shade = g.append("g").attr("clip-path", "url(#plot-clip)");
      data.offices.prime_ministers.terms.filter((t) => inView(...span(t))).forEach((term) => {
        const [start, end] = span(term);
        shade.append("rect").attr("x", clampX(start)).attr("y", top)
          .attr("width", Math.max(0, clampX(end) - clampX(start))).attr("height", height)
          .attr("fill", partyColour(term)).attr("opacity", 0.1);
      });
    }
    const grid = g.append("g").attr("class", "grid");
    yScale.ticks(4).forEach((tick) => {
      grid.append("line").attr("x1", x0).attr("x2", x1).attr("y1", yScale(tick)).attr("y2", yScale(tick));
      grid.append("text").attr("x", x0 - 6).attr("y", yScale(tick)).attr("dy", "0.32em")
        .attr("text-anchor", "end").text(tick.toLocaleString("en-AU"));
    });
    if (low < 0 && high > 0) {
      g.append("line").attr("class", "zero").attr("x1", x0).attr("x2", x1)
        .attr("y1", yScale(0)).attr("y2", yScale(0));
    }
    const lines = g.append("g").attr("clip-path", "url(#plot-clip)");
    const line = d3.line().x((p) => x(p[0])).y((p) => yScale(p[1]));
    panel.series.forEach((series, i) => {
      const colour = SERIES_COLOURS[i % SERIES_COLOURS.length];
      segments(series.data).forEach((segment) => {
        if (segment.length === 1) {
          lines.append("circle").attr("cx", x(segment[0][0])).attr("cy", yScale(segment[0][1]))
            .attr("r", 2.5).attr("fill", colour);
        } else {
          lines.append("path").attr("d", line(segment)).attr("fill", "none").attr("stroke", colour)
            .attr("stroke-width", 2).attr("stroke-linejoin", "round");
        }
      });
    });
    if (panel.series.length > 1) {
      /* Name each line at its last visible point, nudged apart so they don't collide. */
      const labels = panel.series.map((series, i) => {
        const last = [...series.data].reverse().find((p) => p[0] <= state.to && p[0] >= state.from);
        return last && { text: series.series, x: x(last[0]), y: yScale(last[1]), i };
      }).filter(Boolean).sort((a, b) => a.y - b.y);
      labels.forEach((label, k) => {
        if (k > 0 && label.y - labels[k - 1].y < 13) label.y = labels[k - 1].y + 13;
      });
      labels.forEach((label) => {
        g.append("text").attr("class", "series-label").attr("x", Math.min(label.x + 6, x1 - 4))
          .attr("text-anchor", label.x + 50 > x1 ? "end" : "start")
          .attr("y", label.y).attr("dy", "0.35em").text(label.text);
      });
    }
    panelRows.push({ panel, top, height, yScale });
    y += height + LAYOUT.panelGap;
  });

  const bottom = y;
  /* Shade the compressed part of the axis so nobody reads it as even. */
  if (isCompressed(state.from)) {
    const left = x0;
    const right = x(Math.min(FIRST_FLEET, state.to));
    root.insert("rect", ":first-child").attr("class", "compressed").attr("x", left).attr("y", LAYOUT.axis)
      .attr("width", right - left).attr("height", bottom - LAYOUT.axis);
    root.append("text").attr("class", "compressed-note").attr("x", (left + right) / 2).attr("y", bottom - 4)
      .attr("text-anchor", "middle").text("Years ago, on a compressed scale");
  }

  /* Axes, top and bottom. */
  const ticks = axisTicks(state.from, state.to, x1 - x0);
  const axis = root.append("g").attr("class", "axis");
  [LAYOUT.axis, bottom].forEach((ay, which) => {
    axis.append("line").attr("x1", x0).attr("x2", x1).attr("y1", ay).attr("y2", ay);
    ticks.forEach((tick) => {
      const tx = x(tick);
      axis.append("line").attr("x1", tx).attr("x2", tx).attr("y1", ay).attr("y2", ay + (which ? 5 : -5));
      axis.append("text").attr("x", tx).attr("y", which ? ay + 18 : ay - 9).attr("text-anchor", "middle")
        .text(tick < 1500 ? formatYear(tick).replace(" years ago", "") : tick);
    });
  });

  const height = bottom + 30;
  svg.attr("width", width).attr("height", height).attr("viewBox", `0 0 ${width} ${height}`);

  return { x, x0, x1, top: LAYOUT.axis, bottom, panelRows, laneRows, height, tips };
}

function electionText(election) {
  const heading = election.parliament
    ? `Election of the ${ordinal(election.parliament)} Parliament`
    : "Federal election";
  const lines = [heading, formatDate(election.date),
    `Won by ${election.winner.name} (${election.winner.party})`];
  if (election.seats && election.total_seats) {
    const s = election.seats;
    lines.push(`Seats: Labor ${s.Labor}, Coalition ${s.Coalition}, others ${s.Other} of ${election.total_seats}`);
  }
  if (election.two_party && election.two_party.Labor) {
    lines.push(`Two-party preferred: Labor ${election.two_party.Labor}%, Coalition ${election.two_party.Coalition}%`);
  }
  return lines.join("\n");
}

function warWhen(war) {
  return war.when || `${formatDate(war.start)} to ${formatDate(war.end)}`;
}

/* Who and what at a moment, for the hover readout. */
function snapshot(data, state, year) {
  const rows = [];
  const add = (label, value) => {
    if (value) rows.push([label, value]);
  };
  if (year >= FIRST_FLEET) {
    const monarch = termAt(data.history.monarchs, year);
    add("Monarch", monarch && monarch.name);
  }
  const gg = termAt(data.offices.governors_general.terms, year);
  add("Governor-General", gg && gg.name);
  const pm = termAt(data.offices.prime_ministers.terms, year);
  add("Prime minister", pm && `${pm.name} (${pm.party})`);
  if (state.lanes.includes("premier")) {
    const premier = termAt(data.offices.premiers[state.premierState].terms, year);
    add(`Premier of ${state.premierState}`, premier && `${premier.name} (${premier.party})`);
  }
  const wars = data.history.wars.filter((w) => year >= toYear(w.start) && year < toYear(w.end));
  add("At war", wars.map((w) => w.title).join(", "));
  for (const panel of panelsFor(data.metrics.metrics, state.metrics)) {
    for (const series of panel.series) {
      const gap = Math.max(1.5, spacing(series.data) * 1.5);
      const point = valueAt(series.data, year, gap);
      const name = panel.series.length > 1 ? `${panel.name} (${series.series.toLowerCase()})` : panel.name;
      add(name, point && `${formatValue(point[1], series.unit)} ${series.unit}`);
    }
  }
  return rows;
}

/* ------------------------------------------------------------------ Export */

/* A standalone copy of the chart: inline styles, a title and the sources, so it
   reads correctly outside the page. */
function exportableSvg(svgNode, title, sourceLine) {
  const clone = svgNode.cloneNode(true);
  const width = Number(svgNode.getAttribute("width"));
  const height = Number(svgNode.getAttribute("height"));
  const header = 44;
  const footer = 30;
  const live = svgNode.querySelectorAll("*");
  const copies = clone.querySelectorAll("*");
  const props = ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "opacity",
    "fill-opacity", "paint-order", "font-family", "font-size", "font-weight", "font-style",
    "text-anchor", "dominant-baseline", "visibility"];
  const drop = [];
  live.forEach((node, i) => {
    if (node.closest(".hover-layer")) {
      drop.push(copies[i]);
      return;
    }
    if (node.tagName === "title" || node.tagName === "clipPath") return;
    const style = getComputedStyle(node);
    const parts = props.map((p) => `${p}:${style.getPropertyValue(p)}`).filter((p) => !p.endsWith(":"));
    copies[i].setAttribute("style", parts.join(";"));
    copies[i].removeAttribute("class");
    copies[i].removeAttribute("tabindex");
  });
  drop.forEach((node) => node.remove());
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", width);
  clone.setAttribute("height", height + header + footer);
  clone.setAttribute("viewBox", `0 ${-header} ${width} ${height + header + footer}`);
  const ns = "http://www.w3.org/2000/svg";
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("x", 0);
  bg.setAttribute("y", -header);
  bg.setAttribute("width", width);
  bg.setAttribute("height", height + header + footer);
  bg.setAttribute("fill", "#ffffff");
  clone.insertBefore(bg, clone.firstChild);
  const addText = (text, y, size, weight) => {
    const node = document.createElementNS(ns, "text");
    node.setAttribute("x", 12);
    node.setAttribute("y", y);
    node.setAttribute("style", `font-family:Inter,system-ui,sans-serif;font-size:${size}px;font-weight:${weight};fill:#1d2433`);
    node.textContent = text;
    clone.appendChild(node);
  };
  addText(title, -18, 18, 700);
  addText(sourceLine, height + 20, 10, 400);
  return new XMLSerializer().serializeToString(clone);
}

/* ------------------------------------------------------------------ Page */

document.addEventListener("DOMContentLoaded", async () => {
  const chartEl = document.getElementById("timelineChart");
  if (!chartEl) return;
  const base = chartEl.dataset.base || "";
  const [offices, elections, metrics, historyData] = await Promise.all(
    ["offices", "elections", "metrics", "history"].map((name) =>
      fetch(`${base}data/${name}.json`).then((r) => {
        if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
        return r.json();
      }))
  ).catch((error) => {
    chartEl.textContent = `The timeline data didn't load (${error.message}). Try reloading the page.`;
    return [];
  });
  if (!offices) return;
  const data = { offices, elections, metrics, history: historyData };
  const defaults = {
    from: PRESETS[DEFAULT_PRESET].from,
    to: Math.ceil(NOW_YEAR),
    lanes: DEFAULT_LANES,
    metrics: DEFAULT_METRICS,
    premierState: "VIC"
  };
  let state = decodeState(window.location.hash, defaults);
  let layout = null;
  let selected = null;

  const svgNode = document.getElementById("timelineSvg");
  const tooltip = document.getElementById("timelineTooltip");
  const fromInput = document.getElementById("fromYear");
  const toInput = document.getElementById("toYear");

  /* Controls built from the data, so a new lane, metric or category needs no HTML. */
  const laneBox = document.getElementById("laneOptions");
  LANES.forEach((lane) => {
    const label = document.createElement("label");
    label.className = "chip";
    label.innerHTML = `<input type="checkbox" value="${lane.id}"> <span>${lane.label}</span>`;
    laneBox.appendChild(label);
  });
  const stateSelect = document.getElementById("premierState");
  STATES.forEach((code) => stateSelect.add(new Option(code, code)));

  const categoryBox = document.getElementById("categoryOptions");
  historyData.categories.forEach((category, i) => {
    const label = document.createElement("label");
    label.className = `chip category-chip category-${i}`;
    label.innerHTML = `<input type="checkbox" value="${category.id}"> <span>${category.name}</span>`;
    categoryBox.appendChild(label);
  });

  const metricBox = document.getElementById("metricOptions");
  const options = metricOptions(metrics.metrics);
  [...new Set(options.map((o) => o.category))].forEach((category) => {
    const group = document.createElement("fieldset");
    group.className = "metric-group";
    group.innerHTML = `<legend>${category}</legend>`;
    options.filter((o) => o.category === category).forEach((option) => {
      const label = document.createElement("label");
      label.className = "chip";
      label.innerHTML = `<input type="checkbox" value="${option.id}"> <span>${option.name}</span> <small>from ${Math.floor(option.first)}</small>`;
      group.appendChild(label);
    });
    metricBox.appendChild(group);
  });

  const legend = document.getElementById("partyLegend");
  function renderLegend() {
    const inRange = (t) => {
      const [start, end] = span(t);
      return end > state.from && start < state.to;
    };
    const terms = [];
    if (state.lanes.includes("pm")) terms.push(...offices.prime_ministers.terms.filter(inRange));
    if (state.lanes.includes("premier")) terms.push(...offices.premiers[state.premierState].terms.filter(inRange));
    legend.innerHTML = "";
    partiesIn(terms).forEach((party) => {
      const item = document.createElement("span");
      item.className = "legend-item";
      const swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.background = party.colour;
      item.append(swatch, party.label);
      legend.appendChild(item);
    });
    legend.hidden = !legend.childElementCount;
  }

  function syncControls() {
    laneBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.lanes.includes(input.value);
    });
    categoryBox.querySelectorAll("input").forEach((input) => {
      input.checked = !state.hiddenCategories.includes(input.value);
    });
    metricBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.metrics.includes(input.value);
    });
    stateSelect.value = state.premierState;
    document.getElementById("shadeInput").checked = state.shade;
    fromInput.value = state.from < 0 ? Math.round(state.from) : Math.floor(state.from);
    toInput.value = Math.round(state.to);
    document.querySelectorAll("[data-preset]").forEach((button) => {
      const preset = PRESETS[button.dataset.preset];
      button.setAttribute("aria-pressed", String(preset.from === state.from && state.to === defaults.to));
    });
    document.getElementById("categoryRow").hidden = !state.lanes.includes("events");
    document.getElementById("premierRow").hidden = !state.lanes.includes("premier");
  }

  function update(changes = {}) {
    state = { ...state, ...changes };
    window.history.replaceState(null, "", `#${encodeState(state)}`);
    syncControls();
    render();
  }

  function render() {
    const width = Math.max(720, chartEl.clientWidth);
    layout = drawTimeline(svgNode, data, state, width, { onSelect: showCard });
    attachHover();
    attachBrush();
    renderLegend();
    renderSources();
  }

  function attachHover() {
    const svg = d3.select(svgNode);
    const hover = svg.append("g").attr("class", "hover-layer");
    const crosshair = hover.append("line").attr("class", "crosshair")
      .attr("y1", layout.top).attr("y2", layout.bottom).style("display", "none");
    const invert = (px) => {
      const lo = state.from;
      const hi = state.to;
      let a = lo;
      let b = hi;
      for (let i = 0; i < 50; i += 1) {
        const mid = (a + b) / 2;
        if (layout.x(mid) < px) a = mid; else b = mid;
      }
      return Math.max(lo, Math.min(hi, (a + b) / 2));
    };
    svg.on("pointermove", (event) => {
      const [px, py] = d3.pointer(event, svgNode);
      if (px < layout.x0 || px > layout.x1 || py < layout.top || py > layout.bottom) {
        crosshair.style("display", "none");
        tooltip.hidden = true;
        return;
      }
      const year = invert(px);
      crosshair.attr("x1", px).attr("x2", px).style("display", null);
      const mark = event.target.closest && event.target.closest("[data-tip]");
      tooltip.innerHTML = "";
      const heading = document.createElement("strong");
      tooltip.appendChild(heading);
      if (mark) {
        const detail = layout.tips[Number(mark.dataset.tip)];
        heading.textContent = detail.heading;
        detail.lines.forEach((line) => {
          const row = document.createElement("div");
          row.textContent = line;
          tooltip.appendChild(row);
        });
      } else {
        heading.textContent = year < 1500 ? formatYear(year) : String(Math.floor(year));
        snapshot(data, state, year).forEach(([key, value]) => {
          const row = document.createElement("div");
          const label = document.createElement("span");
          label.textContent = key;
          row.append(label, ` ${value}`);
          tooltip.appendChild(row);
        });
      }
      tooltip.hidden = false;
      const box = chartEl.getBoundingClientRect();
      const left = event.clientX - box.left + chartEl.scrollLeft;
      const flip = left > chartEl.clientWidth - 280;
      tooltip.style.left = `${flip ? left - tooltip.offsetWidth - 14 : left + 14}px`;
      tooltip.style.top = `${event.clientY - box.top + 12}px`;
    });
    svg.on("pointerleave", () => {
      crosshair.style("display", "none");
      tooltip.hidden = true;
    });
  }

  /* Drag along the top axis to zoom into a range. */
  function attachBrush() {
    const brush = d3.brushX()
      .extent([[layout.x0, 0], [layout.x1, layout.top]])
      .on("end", (event) => {
        if (!event.selection) return;
        const [a, b] = event.selection.map((px) => {
          let lo = state.from;
          let hi = state.to;
          for (let i = 0; i < 50; i += 1) {
            const mid = (lo + hi) / 2;
            if (layout.x(mid) < px) lo = mid; else hi = mid;
          }
          return (lo + hi) / 2;
        });
        if (b - a < 2) return;
        update({ from: Math.floor(a), to: Math.ceil(b) });
      });
    d3.select(svgNode).append("g").attr("class", "brush hover-layer").call(brush);
  }

  function showCard(item) {
    selected = item;
    const card = document.getElementById("eventCard");
    const category = historyData.categories.find((c) => c.id === item.category);
    const when = item.kind === "war" ? warWhen(item) : (item.when || formatDate(item.date));
    card.innerHTML = "";
    const kicker = document.createElement("p");
    kicker.className = "card-kicker";
    kicker.textContent = item.kind === "war" ? `War or conflict · ${when}` : `${category ? category.name : "Event"} · ${when}`;
    const heading = document.createElement("h3");
    heading.textContent = item.title;
    const text = document.createElement("p");
    text.textContent = item.text;
    const source = document.createElement("a");
    source.href = `https://en.wikipedia.org/wiki/${encodeURIComponent(item.source.replace(/ /g, "_"))}`;
    source.target = "_blank";
    source.rel = "noopener";
    source.textContent = `Read more: ${item.source} (Wikipedia)`;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "button button-ghost card-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", () => {
      card.hidden = true;
      selected = null;
    });
    card.append(close, kicker, heading, text, source);
    card.hidden = false;
  }

  function renderSources() {
    const list = document.getElementById("sourceList");
    const items = [
      ["Prime ministers and party colours", offices.prime_ministers.source],
      ["Governors-General", offices.governors_general.source],
      ["Federal elections", elections.source]
    ];
    if (state.lanes.includes("premier")) {
      items.push([`Premiers of ${state.premierState}`, offices.premiers[state.premierState].source]);
    }
    panelsFor(metrics.metrics, state.metrics).forEach((panel) => {
      const series = panel.series[0];
      items.push([`${panel.name}: ${series.source}. ${panel.series.map((s) => s.note).filter((n, i, a) => a.indexOf(n) === i).join(" ")}`, series.source_url]);
    });
    list.innerHTML = "";
    items.forEach(([text, url]) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = text;
      li.appendChild(a);
      list.appendChild(li);
    });
  }

  function sourceLine() {
    const names = new Set(["Wikipedia"]);
    panelsFor(metrics.metrics, state.metrics).forEach((p) => p.series.forEach((s) => names.add(s.source.split(",")[0])));
    return `History Chart, vibeofthething.com. Sources: ${[...names].join("; ")}.`;
  }

  function exportTitle() {
    const range = `${state.from < 0 ? formatYear(state.from) : Math.floor(state.from)} to ${Math.round(state.to)}`;
    return `History Chart, ${range}`;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById("exportSvg").addEventListener("click", () => {
    const text = exportableSvg(svgNode, exportTitle(), sourceLine());
    download(new Blob([text], { type: "image/svg+xml" }), "history-chart.svg");
  });

  document.getElementById("exportPng").addEventListener("click", () => {
    const text = exportableSvg(svgNode, exportTitle(), sourceLine());
    const image = new Image();
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    image.onload = () => {
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = image.width * scale;
      canvas.height = image.height * scale;
      const context = canvas.getContext("2d");
      context.scale(scale, scale);
      context.drawImage(image, 0, 0);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => download(blob, "history-chart.png"), "image/png");
    };
    image.src = url;
  });

  document.getElementById("copyLink").addEventListener("click", async () => {
    const status = document.getElementById("copyStatus");
    try {
      await navigator.clipboard.writeText(window.location.href);
      status.textContent = "Link copied.";
    } catch {
      status.textContent = "Copy the address bar to share this view.";
    }
    setTimeout(() => {
      status.textContent = "";
    }, 3000);
  });

  document.querySelectorAll("[data-preset]").forEach((button) => {
    button.addEventListener("click", () => update({
      from: PRESETS[button.dataset.preset].from,
      to: defaults.to
    }));
  });
  function readRange() {
    const from = Number(fromInput.value);
    const to = Number(toInput.value);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
      syncControls();
      return;
    }
    update({ from: Math.max(DEEP_START, from), to: Math.min(defaults.to, to) });
  }
  fromInput.addEventListener("change", readRange);
  toInput.addEventListener("change", readRange);
  laneBox.addEventListener("change", () => update({
    lanes: [...laneBox.querySelectorAll("input:checked")].map((i) => i.value)
  }));
  categoryBox.addEventListener("change", () => update({
    hiddenCategories: [...categoryBox.querySelectorAll("input:not(:checked)")].map((i) => i.value)
  }));
  metricBox.addEventListener("change", (event) => {
    const id = event.target.value;
    const next = event.target.checked
      ? [...state.metrics.filter((m) => m !== id), id]
      : state.metrics.filter((m) => m !== id);
    update({ metrics: next });
  });
  stateSelect.addEventListener("change", () => update({ premierState: stateSelect.value }));
  document.getElementById("shadeInput").addEventListener("change", (event) => update({ shade: event.target.checked }));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && selected) {
      document.getElementById("eventCard").hidden = true;
      selected = null;
    }
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(render, 150);
  });
  window.addEventListener("hashchange", () => {
    state = decodeState(window.location.hash, defaults);
    syncControls();
    render();
  });

  syncControls();
  render();
});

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
  deep: { from: DEEP_START, label: "From deep time" },
  colonial: { from: 1788, label: "From First Fleet" },
  federal: { from: 1901, label: "From Federation" },
  modern: { from: 1945, label: "Modern Australia" }
};
const DEFAULT_PRESET = "federal";

const NO_PARTY = "#7b8494";
const SERIES_COLOURS = ["#6a4ce2", "#f47230"];
const STATES = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];
const TERRITORIES = ["NT", "ACT"];
const STATE_NAMES = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  SA: "South Australia",
  WA: "Western Australia",
  TAS: "Tasmania",
  NT: "the Northern Territory",
  ACT: "the Australian Capital Territory"
};
const LANES = [
  { id: "monarch", label: "Monarchs" },
  { id: "gg", label: "Governors-General" },
  { id: "pm", label: "Prime Ministers" },
  { id: "premier", label: "Premiers and Chief Ministers" },
  { id: "court", label: "High Court Chief Justices" },
  { id: "parties", label: "Party history" },
  { id: "elections", label: "Federal elections" },
  { id: "wars", label: "Wars and conflicts" },
  { id: "commissions", label: "Royal commissions" },
  { id: "events", label: "Events" }
];
const DEFAULT_LANES = ["monarch", "pm", "elections", "wars", "events"];
/* None until someone picks a state or territory. */
const DEFAULT_PREMIER_STATES = [];
const DEFAULT_METRICS = ["population"];
/* The event categories shown until someone picks their own: the main story of the
   country, leaving the rest a tick away. */
const DEFAULT_CATEGORIES = ["deep-time", "exploration", "colonies", "nationhood", "law", "economy", "work", "disease"];
const PARTY_FAMILIES = ["labor", "nonlabor", "country", "minor"];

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

/* ------------------------------------------------------------------ Phones */

/* Narrower than this, the chart goes compact: each row's name sits on a line above
   it and the plot takes the whole width, so the full span fits with no sideways
   scrolling. */
const COMPACT_WIDTH = 720;
/* Height of the name line above each row in the compact chart. */
const LABEL_ROW = 20;
/* Touch: how long to hold before the hover line follows the finger, how far a
   finger may drift and still count as held or tapped, and the narrowest span
   (in years) a pinch can zoom to. */
const HOLD_MS = 350;
const TOUCH_SLOP = 8;
const MIN_SPAN = 3;

function isCompact(width) {
  return width < COMPACT_WIDTH;
}

/* What one finger is doing, from how far it has moved: still "pending" (it may
   yet be a tap or a hold), or a sideways "pan" or an up-and-down "scroll". */
function classifyTouch(dx, dy, slop = TOUCH_SLOP) {
  if (Math.hypot(dx, dy) <= slop) return "pending";
  /* Clearly sideways, so a thumb's curve while scrolling stays a scroll. */
  return Math.abs(dx) > 1.5 * Math.abs(dy) ? "pan" : "scroll";
}

/* How two fingers have moved the chart's pixels since they landed: p moves to
   k * p + shift. Fingers almost one above the other only pan. */
function pinchTransform([a0, b0], [a, b]) {
  const mid0 = (a0 + b0) / 2;
  const mid = (a + b) / 2;
  const k = Math.abs(b0 - a0) < 30 ? 1 : Math.max(0.05, Math.abs(b - a) / Math.abs(b0 - a0));
  return { k, shift: mid - k * mid0 };
}

/* The span the view moves to when a pan or pinch maps pixel p to k * p + shift.
   `scale` is the time scale the gesture started on; `lo` and `hi` are the
   earliest and latest years the chart can show. The view slides back inside
   them rather than shrinking, and never gets narrower than `minSpan` years. */
function gestureRange(scale, x0, x1, k, shift, lo, hi, minSpan = MIN_SPAN) {
  let left = (x0 - shift) / k;
  let right = (x1 - shift) / k;
  const edgeL = scale(lo);
  const edgeR = scale(hi);
  if (right - left >= edgeR - edgeL) return { from: lo, to: hi };
  if (left < edgeL) {
    right += edgeL - left;
    left = edgeL;
  }
  if (right > edgeR) {
    left -= right - edgeR;
    right = edgeR;
  }
  let from = Math.max(lo, scale.invert(left));
  let to = Math.min(hi, scale.invert(right));
  if (to - from < minSpan) {
    const mid = Math.min(hi - minSpan / 2, Math.max(lo + minSpan / 2, (from + to) / 2));
    from = mid - minSpan / 2;
    to = mid + minSpan / 2;
  }
  return { from, to };
}

/* Dragging the overview strip's window. `scale` maps every year the chart can
   show onto the strip; `part` is "move", "left" or "right" (an edge); `dx` is how
   far the finger has gone. Returns the new { from, to }. */
function overviewDrag(scale, part, from, to, dx, minSpan = MIN_SPAN) {
  const [lo, hi] = scale.domain().length ? [scale.domain()[0], scale.domain()[scale.domain().length - 1]] : [from, to];
  const edgeL = scale(lo);
  const edgeR = scale(hi);
  let left = scale(from);
  let right = scale(to);
  if (part === "move") {
    const shift = Math.max(edgeL - left, Math.min(edgeR - right, dx));
    left += shift;
    right += shift;
  } else if (part === "left") {
    left = Math.max(edgeL, Math.min(right - 6, left + dx));
  } else {
    right = Math.min(edgeR, Math.max(left + 6, right + dx));
  }
  let a = Math.max(lo, scale.invert(left));
  let b = Math.min(hi, scale.invert(right));
  if (b - a < minSpan) {
    if (part === "left") a = b - minSpan;
    else b = a + minSpan;
  }
  return { from: Math.max(lo, a), to: Math.min(hi, b) };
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
  /* The smallest round step (1, 2 or 5 years, a decade, two decades, 50 years...)
     that leaves room between the labels, so the gaps are never bigger than they
     need to be. */
  const span = to - start;
  const room = isCompressed(from) ? width * 0.75 : width;
  const perYear = room / Math.max(span, 1);
  const minGap = 60;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const step = steps.find((s) => s * perYear >= minGap) || 1000;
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
/* Takes "#rrggbb" or "rgb(r, g, b)" (the war shades are the second). */
function textOn(colour) {
  const channels = String(colour).startsWith("#")
    ? [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16))
    : String(colour).match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
  const [r, g, b] = channels.map((c) => c / 255)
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

/* "Premier" for a state, "Chief Minister" for a territory. */
function leaderTitle(code) {
  return TERRITORIES.includes(code) ? "Chief Minister" : "Premier";
}

/* The states and territories whose leaders are on the chart. */
function premierStatesShown(state) {
  return state.lanes.includes("premier") ? state.premierStates : [];
}

/* A Wikipedia article's address. */
function wikiUrl(page) {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(page).replace(/ /g, "_"))}`;
}

/* A stable id for an event or war, used to remove it from the chart. */
function itemId(item) {
  return String(item.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/* The picture for a Wikipedia article (a person's portrait, or an event's or
   war's lead image), or null. `wide` marks a landscape picture. */
/* A party's logo, if its article has a free one. An article can cover several names
   over the years (Country, National Country, National), and its logo is today's, so
   only the latest of them shows it. */
function logoFor(portraits, party, parties) {
  const logo = portraits && portraits.logos && portraits.logos[party.source];
  if (!logo) return null;
  const latest = parties.filter((p) => p.source === party.source)
    .reduce((a, b) => (toYear(b.start) > toYear(a.start) ? b : a));
  if (latest.id !== party.id) return null;
  return { src: logo.src, credit: [logo.author, logo.licence].filter(Boolean).join(", "), logo: true };
}

function portraitFor(portraits, page, wide = false) {
  const picture = portraits && page && portraits.pages[page];
  if (!picture) return null;
  return { src: picture.src, credit: [picture.author, picture.licence].filter(Boolean).join(", "), wide };
}

/* An event's picture: the one chosen for it by name, else its article's. */
function eventPicture(portraits, event) {
  const chosen = portraits && portraits.events && portraits.events[event.title];
  if (chosen) {
    return { src: chosen.src, credit: [chosen.author, chosen.licence].filter(Boolean).join(", "), wide: true };
  }
  return portraitFor(portraits, event.source, true);
}

/* A royal commission's purpose (policy design, alleged wrongdoing, incident or
   systemic harm), with its colour. */
function commissionPurpose(history, commission) {
  const id = history && history.commission_purpose && history.commission_purpose[commission.name];
  return ((history && history.commission_purposes) || []).find((p) => p.id === id) || null;
}

/* What clicking a commission opens, from where its link points. */
function commissionLinkText(commission) {
  if (commission.source) return "Click to visit the commission's site";
  const url = commission.report || "";
  if (/hansard/.test(url)) return "Click to read the report's presentation in Hansard";
  if (/pressrel/.test(url)) return "Click to read the government's response";
  if (/naa\.gov\.au/.test(url)) return "Click to see the report at the National Archives";
  if (/lcatalog/.test(url)) return "Click to see the report in the Parliamentary Library";
  return "Click to read the final report";
}

/* Each event category's colour group, as an index into the groups. */
function categoryGroups(history) {
  const groups = (history.groups || []).map((g) => g.id);
  return new Map(history.categories.map((c, i) => [c.id, c.group ? groups.indexOf(c.group) : i]));
}

/* Rows for the party history lane. Parties keep to their family's block (Labor,
   non-Labor, Country, minor parties). A party that carries on under a new name, or
   is revived, keeps its row, which stays reserved for it in between; anything else
   takes the free row nearest the party it came from, so the lines stay short.
   Returns a Map of party id to row and the number of rows. */
function layoutParties(parties, links) {
  const byId = new Map(parties.map((p) => [p.id, p]));
  const start = (p) => toYear(p.start);
  const end = (p) => (p.end ? toYear(p.end) : Infinity);
  /* Each party's continuation on the same row, if it follows straight on. */
  const next = new Map();
  const continues = new Map();
  links.filter((l) => ["rename", "successor", "revival"].includes(l.type)).forEach((l) => {
    const a = byId.get(l.source);
    const b = byId.get(l.target);
    if (a && b && end(a) <= start(b) + 0.01 && !next.has(a.id)) {
      next.set(a.id, b.id);
      continues.set(b.id, a.id);
    }
  });
  const chainEnd = (p) => {
    let last = p;
    while (next.has(last.id)) last = byId.get(next.get(last.id));
    return end(last);
  };
  const parents = new Map();
  links.forEach((l) => {
    if (!parents.has(l.target) && l.type !== "rejoin") parents.set(l.target, l.source);
  });
  const row = new Map();
  let offset = 0;
  for (const family of PARTY_FAMILIES) {
    const members = parties.filter((p) => p.family === family).sort((a, b) => start(a) - start(b));
    const ends = [];
    for (const party of members) {
      let r = -1;
      if (continues.has(party.id) && row.has(continues.get(party.id))) {
        r = row.get(continues.get(party.id)) - offset;
      } else {
        const parent = parents.get(party.id);
        const want = parent !== undefined && row.has(parent) ? row.get(parent) - offset : 0;
        let best = Infinity;
        ends.forEach((e, i) => {
          const distance = Math.abs(i - want) + (i < want ? 0.5 : 0);
          if (e <= start(party) - 0.5 && distance < best) {
            best = distance;
            r = i;
          }
        });
        if (r < 0) r = ends.length;
      }
      if (r >= ends.length) ends.length = r + 1;
      ends[r] = chainEnd(party);
      row.set(party.id, offset + r);
    }
    offset += ends.length;
  }
  return { row, rows: offset };
}

/* The name each party is shown under. A party that carries on under a new name, or
   is revived, is one party; when a later, different party uses the same name, the
   older one is told apart by its founding year ("1909 Liberal"). "Labour" and
   "Labor" count as the same name. */
function partyNames(parties, links) {
  const byId = new Map(parties.map((p) => [p.id, p]));
  const back = new Map(links.filter((l) => l.type === "rename" || l.type === "revival")
    .map((l) => [l.target, l.source]));
  const root = (p) => {
    let first = p;
    while (back.has(first.id) && byId.has(back.get(first.id))) first = byId.get(back.get(first.id));
    return first;
  };
  const key = (name) => name.toLowerCase().replace(/labour/g, "labor");
  /* When a party first went by this name: a party renamed back to an old name
     dates from its first use of it. */
  const since = (p) => Math.min(...parties.filter((q) => root(q).id === root(p).id && key(q.name) === key(p.name))
    .map((q) => toYear(q.start)));
  const names = new Map();
  parties.forEach((party) => {
    const own = root(party).id;
    const first = since(party);
    const later = parties.some((other) => key(other.name) === key(party.name)
      && root(other).id !== own && since(other) > first);
    const year = parties.find((q) => root(q).id === own && key(q.name) === key(party.name) && toYear(q.start) === first);
    names.set(party.id, later ? `${String(year.start).slice(0, 4)} ${party.name}` : party.name);
  });
  return names;
}

/* What a party came from and became, in words, from the links. */
function partyStory(party, parties, links) {
  const names = partyNames(parties, links);
  const name = (id) => names.get(id) || id;
  const year = (date) => String(date).slice(0, 4);
  const lines = [];
  const into = links.filter((l) => l.target === party.id && l.type !== "rejoin");
  const mergedFrom = into.filter((l) => l.type === "merger" || (l.type === "split" && into.some((m) => m.type === "merger")));
  if (mergedFrom.length > 1) {
    lines.push(`Formed by the merger of ${mergedFrom.map((l) => name(l.source)).join(", ").replace(/, ([^,]*)$/, " and $1")}`);
  } else {
    into.forEach((l) => lines.push({
      split: `Split from ${name(l.source)}`,
      merger: `Formed from ${name(l.source)}`,
      rename: `Renamed from ${name(l.source)}`,
      successor: `Successor to ${name(l.source)}`,
      revival: `Revival of ${name(l.source)}`
    }[l.type]));
  }
  links.filter((l) => l.source === party.id).forEach((l) => lines.push({
    split: `${name(l.target)} split off in ${year(l.date)}`,
    merger: `Merged into ${name(l.target)} in ${year(l.date)}`,
    rename: `Renamed ${name(l.target)} in ${year(l.date)}`,
    successor: `Succeeded by ${name(l.target)} in ${year(l.date)}`,
    rejoin: `Rejoined ${name(l.target)} in ${year(l.date)}`,
    revival: `Revived as ${name(l.target)} in ${year(l.date)}`
  }[l.type]));
  links.filter((l) => l.target === party.id && l.type === "rejoin")
    .forEach((l) => lines.push(`${name(l.source)} rejoined in ${year(l.date)}`));
  return lines.filter(Boolean);
}

/* "1st", "2nd", "23rd", "48th". */
function ordinal(n) {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
  return `${n}${suffix}`;
}

/* The parties shown in a set of terms, each once, in order of first appearance. */
function partiesIn(terms) {
  const seen = new Map();
  for (const term of terms) {
    if (!term.party) continue;
    const key = `${term.party}|${partyColour(term)}`;
    if (!seen.has(key)) seen.set(key, { name: term.party, colour: partyColour(term), from: term.start.slice(0, 4) });
  }
  const list = [...seen.values()];
  /* Where a name was used by more than one party, the latest keeps it and the older
     ones get their first year in front: "1903 Liberal". */
  const latest = new Map();
  list.forEach((p) => {
    if (!latest.has(p.name) || p.from > latest.get(p.name).from) latest.set(p.name, p);
  });
  return list.map((p) => ({ ...p, label: latest.get(p.name) === p ? p.name : `${p.from} ${p.name}` }));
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
function segments(data, connect = false) {
  if (connect || data.length < 2) return [data];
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
/* The first of a run of back-to-back terms held by the same person (a prime
   minister who changed party mid-term is one prime ministership). */
function firstTermIndex(terms, term) {
  let i = terms.findIndex((t) => t.start === term.start && t.name === term.name);
  while (i > 0 && terms[i - 1].name === terms[i].name && terms[i - 1].end === terms[i].start) i -= 1;
  return i;
}

/* "31st Prime Minister", by the Parliamentary Handbook's numbering. */
function pmNumber(terms, term, numbers) {
  const i = firstTermIndex(terms, term);
  const n = numbers && i >= 0 ? numbers[terms[i].start] : null;
  return n ? `${ordinal(n)} Prime Minister` : null;
}

/* Governors-General in Australian green and gold if born in Australia, or the
   Union flag's blue and red if born in Britain. */
const GG_COLOURS = {
  AU: { fill: "#00843D", text: "#FFCD00", label: "Australian born" },
  UK: { fill: "#012169", text: "#C8102E", outline: "#ffffff", label: "British born" }
};
function ggStyle(history, term) {
  const profile = history.gg_profiles && history.gg_profiles[term.name];
  return profile ? GG_COLOURS[profile.born_in] : null;
}

/* "1st Governor-General", by the Parliamentary Handbook's numbering. */
function ggNumber(term, numbers) {
  const n = numbers ? numbers[term.start] : null;
  return n ? `${ordinal(n)} Governor-General` : null;
}

/* A Governor-General's birthplace and background, for the tooltip. */
function ggDetails(history, term) {
  const profile = history.gg_profiles && history.gg_profiles[term.name];
  if (!profile) return { born: null, note: null, roles: [] };
  return {
    born: `Born in ${profile.born}`,
    /* Anything a birthplace alone would mislead about, like arriving as a child. */
    note: profile.note || null,
    roles: profile.roles.map((role) => history.gg_roles[role])
  };
}

/* "14th Chief Justice", counting from Griffith. */
function cjNumber(justices, term) {
  const i = justices.findIndex((j) => j.name === term.name && j.start === term.start);
  return i < 0 ? null : `${ordinal(i + 1)} Chief Justice`;
}

/* The phases of the High Court's jurisprudence a term spent at least half a year
   in, so a few weeks either side of a boundary don't count. */
function phasesDuring(phases, term) {
  const [start, end] = span(term);
  return (phases || []).filter((p) => {
    const [from, until] = span(p);
    return Math.min(end, until) - Math.max(start, from) >= 0.5;
  });
}

/* A Chief Justice's primary judicial philosophy. */
function philosophyOf(history, justice) {
  return (history.cj_philosophies || []).find((p) => p.id === justice.philosophy) || null;
}

/* A phase's name if it fits the room, else its short name, else nothing. */
function phaseLabel(phase, room, measure) {
  if (measure(phase.name) <= room) return phase.name;
  if (phase.short && measure(phase.short) <= room) return phase.short;
  return null;
}

/* "1920 to 1952", or "2023 to now". */
function phaseYears(phase) {
  return `${Math.floor(toYear(phase.start))} to ${phase.end ? Math.floor(toYear(phase.end)) : "now"}`;
}

/* A monarch's royal house and its colours. */
function houseOf(history, monarch) {
  return (history.houses || []).find((h) => h.id === monarch.house) || null;
}

/* Where a war's name goes: right of its bar, left of it, or inside it. */
function warLabelPlace([left, right], width, x0, x1) {
  if (right + width + 8 <= x1) return "right";
  if (left - width - 8 >= x0) return "left";
  return "inside";
}

/* What kind of election it was: a double dissolution, an early ("snap") election,
   or one held near the end of the House's three years. */
function electionKind(election) {
  const called = election.called;
  if (!called) return { label: "First election", kind: "first" };
  if (called.double_dissolution) return { label: "Double dissolution", kind: "double" };
  if (called.early) return { label: "Snap election", kind: "snap" };
  return { label: "Normal election", kind: "normal" };
}

const PARTY_SHORT = [
  [/Labor/i, "Labor"], [/Liberal National/i, "LNP"], [/Country Liberal/i, "CLP"],
  [/^Liberal/i, "Liberal"], [/National|Country/i, "National"], [/Greens/i, "Greens"],
  [/One Nation/i, "One Nation"], [/Democrats/i, "Democrats"], [/^Independent$/i, "Independent"]
];
function shortParty(name) {
  const hit = PARTY_SHORT.find(([pattern]) => pattern.test(name));
  return hit ? hit[1] : name.replace(/^(The|Australian) /, "").replace(/ Party( of Australia)?$/, "");
}

/* Each chamber's seats by party after an election, from the Parliamentary Handbook. */
function seatBars(handbook, parliament) {
  if (!handbook || !parliament) return [];
  return [["House of Representatives", handbook.house], ["Senate", handbook.senate]]
    .map(([label, rows]) => {
      const parties = (rows && rows[String(parliament)]) || [];
      const merged = new Map();
      parties.forEach(([name, , count, colour]) => {
        const short = shortParty(name);
        const was = merged.get(short) || { name: short, count: 0, colour };
        was.count += count;
        was.colour = was.colour || colour;
        merged.set(short, was);
      });
      const list = [...merged.values()].sort((a, b) => b.count - a.count);
      return { label, parties: list, total: list.reduce((sum, p) => sum + p.count, 0) };
    })
    .filter((bar) => bar.total);
}

/* A war's bar: darker the more Australians died. */
function warShade(war) {
  const deaths = war.deaths ?? war.shade ?? 0;
  const t = Math.log10(deaths + 1) / Math.log10(62000);
  const light = [228, 216, 197];
  const dark = [63, 44, 23];
  const k = Math.max(0, Math.min(1, t));
  return `rgb(${light.map((c, i) => Math.round(c + (dark[i] - c) * k)).join(", ")})`;
}

/* The war's Australian dead and wounded, for its tooltip. */
function warCasualties(war) {
  const count = (n) => n.toLocaleString("en-AU");
  if (war.deaths === null || war.deaths === undefined) return [["Deaths", war.casualties || "No count"]];
  return [
    ["Australians killed", count(war.deaths)],
    ["Wounded", war.wounded === undefined || war.wounded === null ? "No official total" : count(war.wounded)]
  ];
}

/* The rows of the chart, top to bottom: lanes and graphs in the reader's order
   if they've dragged any, otherwise lanes first, then graphs. Keys are a lane's
   id, "premier-vic" for a state, or "metric-population" for a graph. */
function rowKeys(state, panels) {
  const keys = LANES.filter((l) => state.lanes.includes(l.id)).flatMap((l) => (l.id === "premier"
    ? state.premierStates.map((code) => `premier-${code.toLowerCase()}`)
    : [l.id])).concat(panels.map((p) => `metric-${p.id}`));
  const order = state.order || [];
  const rank = (key) => {
    const i = order.indexOf(key);
    return i < 0 ? order.length + keys.indexOf(key) : i;
  };
  return [...keys].sort((a, b) => rank(a) - rank(b));
}

/* Move one row to sit before another (or to the end), giving the new order. */
function moveRow(keys, key, before) {
  const rest = keys.filter((k) => k !== key);
  const i = before ? rest.indexOf(before) : -1;
  rest.splice(i < 0 ? rest.length : i, 0, key);
  return rest;
}

/* The sources for what is on the chart right now, as [label, url] pairs. */
function chartSources(data, state) {
  const wiki = (page) => `https://en.wikipedia.org/wiki/${page}`;
  const handbook = (path) => `https://handbook.aph.gov.au${path}`;
  const lanes = state.lanes;
  const items = [];
  const heads = ["monarch", "gg"].filter((l) => lanes.includes(l));
  if (heads.length) {
    const who = heads.length === 2 ? "Monarchs and Governors-General" : heads[0] === "gg" ? "Governors-General" : "Monarchs";
    items.push([`${who}: Parliamentary Handbook`, handbook("/resources/heads-of-state")]);
  }
  const ggSources = data.history.gg_sources || {};
  if (lanes.includes("monarch") && ggSources.houses) items.push(ggSources.houses);
  if (lanes.includes("gg") && ggSources.births) items.push(ggSources.births);
  if (lanes.includes("court") && data.history.court_sources) items.push(data.history.court_sources);
  if (lanes.includes("pm")) items.push(["Prime Ministers: Parliamentary Handbook", handbook("/parliamentarians/prime-ministers")]);
  premierStatesShown(state).forEach((code) => {
    items.push([`${leaderTitle(code)}s of ${STATE_NAMES[code]}: Wikipedia`, data.offices.premiers[code].source]);
  });
  if (lanes.includes("elections")) {
    items.push(["Elections and seats: Parliamentary Handbook", handbook("/voting/elections")]);
    items.push(["Parliament dates: Parliamentary Handbook", handbook("/resources/chronology")]);
  }
  if (lanes.includes("parties")) items.push(["Party history: each party's Wikipedia article", wiki("List_of_political_parties_in_Australia")]);
  if (lanes.includes("wars")) {
    const shown = data.history.wars.filter((w) => !state.removed.includes(removeId(w))
      && toYear(w.end) >= state.from && toYear(w.start) <= state.to);
    const keys = [...new Set(shown.flatMap((w) => w.casualty_sources || []))];
    if (shown.length) items.push(["Wars: Australian War Memorial", "https://www.awm.gov.au/articles/atwar"]);
    Object.entries(data.history.war_sources || {}).forEach(([key, [label, url]]) => {
      if (keys.includes(key)) items.push([label, url]);
    });
  }
  if (lanes.includes("commissions")) {
    items.push(["Royal commissions: Parliamentary Handbook", handbook("/resources/royal-commissions")]);
  }
  if (lanes.includes("events")) items.push(["Events: each event's Wikipedia article", wiki("History_of_Australia")]);
  if (lanes.includes("events") && (state.custom || []).some((e) => toYear(e.date) >= state.from && toYear(e.date) <= state.to)) {
    items.push(["Events in black were added by whoever made this chart", null]);
  }
  if (["monarch", "gg", "pm", "premier", "parties", "wars", "events"].some((l) => lanes.includes(l)) && data.portraits) {
    items.push(["Pictures and logos: Wikimedia Commons and Wikipedia", data.portraits.source]);
  }
  panelsFor(data.metrics.metrics, state.metrics).forEach((panel) => {
    const seen = new Set();
    panel.series.forEach((series) => {
      if (seen.has(series.source)) return;
      seen.add(series.source);
      items.push([`${panel.name}: ${series.source}`, series.source_url]);
    });
  });
  return items;
}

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
    /* A 0-to-1 index (Gini, HDI) moves in the third decimal place. */
    maximumFractionDigits: unit === "million people" ? 2 : unit === "index, 0 to 1" ? 3 : digits
  });
  return text;
}

/* ------------------------------------------------------------------ Your events */

/* Events people add themselves. They live in the link (mine=), so a shared link
   or a downloaded image carries them, and nothing is stored anywhere else. */
const CUSTOM_LIMITS = { title: 80, note: 280, url: 500, count: 50 };

/* A date as typed: 1975, 1975-11, 1975-11-11, 11/11/1975, 11/1975, or a negative
   year for BCE. Returns the chart's own form (YYYY, YYYY-MM, YYYY-MM-DD or -N),
   or null when it can't be read or doesn't exist. */
function parseUserDate(text) {
  const value = String(text || "").trim();
  if (/^-\d{1,5}$/.test(value)) return Number(value) >= DEEP_START ? value : null;
  const pad = (n) => String(n).padStart(2, "0");
  let y;
  let m = null;
  let d = null;
  let match;
  if ((match = value.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/))) {
    [y, m, d] = [Number(match[1]), match[2] && Number(match[2]), match[3] && Number(match[3])];
  } else if ((match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = value.match(/^(\d{1,2})\/(\d{4})$/))) {
    [m, y] = [Number(match[1]), Number(match[2])];
  } else {
    return null;
  }
  if (y > Math.ceil(NOW_YEAR)) return null;
  if (!m) return String(y);
  if (m < 1 || m > 12) return null;
  if (!d) return `${y}-${pad(m)}`;
  const real = new Date(Date.UTC(y, m - 1, d));
  if (real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/* One added event, cleaned: a title, a date, an optional note and an optional
   http(s) link. Returns null when there's no title or the date can't be read. */
function cleanCustomEvent(raw) {
  const title = String((raw && raw.title) || "").trim().slice(0, CUSTOM_LIMITS.title);
  const date = parseUserDate(raw && raw.date);
  if (!title || !date) return null;
  const note = String((raw && raw.note) || "").trim().slice(0, CUSTOM_LIMITS.note);
  let url = String((raw && raw.url) || "").trim().slice(0, CUSTOM_LIMITS.url);
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  try {
    if (url && !/^https?:$/.test(new URL(url).protocol)) url = "";
  } catch {
    url = "";
  }
  return { title, date, note, url };
}

/* The list as text for the link: JSON in URL-safe base64. */
function encodeCustomEvents(events) {
  /* Trailing empty fields are left off to keep the link short. */
  const rows = events.map((e) => {
    const row = [e.title, e.date, e.note || "", e.url || ""];
    while (row.length > 2 && !row[row.length - 1]) row.pop();
    return row;
  });
  const bytes = new TextEncoder().encode(JSON.stringify(rows));
  let binary = "";
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* Back from the link. Anything unreadable is dropped rather than breaking the chart. */
function decodeCustomEvents(text) {
  if (!text) return [];
  try {
    const binary = atob(String(text).replace(/-/g, "+").replace(/_/g, "/"));
    const rows = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, CUSTOM_LIMITS.count)
      .map((r) => Array.isArray(r) && cleanCustomEvent({ title: r[0], date: r[1], note: r[2], url: r[3] }))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ Share state */

/* Short codes for the link. Each is fixed here, never derived from a list's order,
   so adding a lane, graph or category later can't change what an old link means.
   Lanes and states are one character (written run together); graphs and event
   categories are two (written with dots, so an id missing from the table can go
   in whole, after a "_"). */
const LANE_CODES = {
  monarch: "m", gg: "g", pm: "p", premier: "r", court: "c", parties: "y", elections: "e", wars: "w",
  commissions: "k", events: "v"
};
const STATE_CODES = { NSW: "N", VIC: "V", QLD: "Q", SA: "S", WA: "W", TAS: "T", NT: "D", ACT: "A" };
const METRIC_CODES = {
  population: "po", "life-expectancy": "le", fertility: "fe", "infant-mortality": "im", "net-migration": "nm",
  hdi: "hd", inflation: "in", unemployment: "un", wages: "wa", "gdp-growth": "gg", "union-membership": "um",
  "home-ownership": "ho", "voter-turnout": "vt", emissions: "em", "women-in-parliament": "wp", gini: "gi",
  "cash-rate": "cr", "gdp-per-person": "gp", "budget-balance": "bb", payments: "pa", "net-debt": "nd", receipts: "re"
};
const CATEGORY_CODES = {
  "deep-time": "dt", "first-nations": "fn", exploration: "ex", colonies: "co", migration: "mi", nationhood: "na",
  voting: "vo", law: "la", war: "wr", economy: "ec", work: "wk", building: "bu", disasters: "ds", disease: "di",
  culture: "cu"
};
/* The view a bare link opens. */
const SHARE_DEFAULTS = {
  from: PRESETS[DEFAULT_PRESET].from, to: Math.ceil(NOW_YEAR), lanes: DEFAULT_LANES, metrics: DEFAULT_METRICS
};

const invert = (table) => Object.fromEntries(Object.entries(table).map(([k, v]) => [v, k]));
const LANE_IDS = invert(LANE_CODES);
const STATE_IDS = invert(STATE_CODES);
const METRIC_IDS = invert(METRIC_CODES);
const CATEGORY_IDS = invert(CATEGORY_CODES);

/* The code tables, for the tests (constants aren't visible outside the script). */
// eslint-disable-next-line no-unused-vars
function shareTables() {
  return { LANE_CODES, STATE_CODES, METRIC_CODES, CATEGORY_CODES, LANES, STATES };
}

/* A removed event or war in the link: four characters from a hash of its id. */
function shortId(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).padStart(7, "0").slice(-4);
}

/* The id kept in the state (and the link) when an event or war is removed. */
function removeId(item) {
  /* A renamed item keeps the id of its old title (link_title), so links that
     removed it still do. */
  return shortId(itemId({ title: item.link_title || item.title }));
}

const codeList = (ids, table) => ids.map((id) => table[id] || `_${id}`).join(".");
const idList = (text, table) => String(text).split(".").filter(Boolean)
  .map((code) => (code.startsWith("_") ? code.slice(1) : table[code])).filter(Boolean);
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/* A row of the chart in the saved order: a lane's code, a state's for a premiers
   row, a graph's for a graph. */
function rowCode(key) {
  if (key.startsWith("premier-")) return STATE_CODES[key.slice(8).toUpperCase()] || `_${key}`;
  if (key.startsWith("metric-")) return METRIC_CODES[key.slice(7)] || `_${key}`;
  return LANE_CODES[key] || `_${key}`;
}
function rowKey(code) {
  if (code.startsWith("_")) return code.slice(1);
  if (STATE_IDS[code]) return `premier-${STATE_IDS[code].toLowerCase()}`;
  if (METRIC_IDS[code]) return `metric-${METRIC_IDS[code]}`;
  return LANE_IDS[code] || null;
}

/* The state as a short link: one-letter keys, coded values, and nothing that's
   the same as the default view, so the default is the bare address. */
function encodeState(state, defaults = SHARE_DEFAULTS) {
  const parts = [];
  const put = (key, value) => parts.push(`${key}=${value}`);
  if (Math.round(state.from) !== Math.round(defaults.from)) put("f", Math.round(state.from));
  if (Math.round(state.to) !== Math.round(defaults.to)) put("t", Math.round(state.to));
  if (!sameSet(state.lanes, defaults.lanes)) {
    put("l", LANES.filter((l) => state.lanes.includes(l.id)).map((l) => LANE_CODES[l.id]).join(""));
  }
  if (!sameSet(state.metrics, defaults.metrics)) put("g", codeList(state.metrics, METRIC_CODES));
  if (state.lanes.includes("premier") && state.premierStates.length) {
    put("s", STATES.filter((c) => state.premierStates.includes(c)).map((c) => STATE_CODES[c]).join(""));
  }
  if (state.removed.length) put("r", state.removed.join("."));
  if (!sameSet(state.categories || DEFAULT_CATEGORIES, DEFAULT_CATEGORIES)) {
    put("c", codeList(state.categories, CATEGORY_CODES));
  }
  if (state.order && state.order.length) put("o", state.order.map(rowCode).join("."));
  if (state.custom && state.custom.length) put("e", encodeCustomEvents(state.custom));
  return parts.join("&");
}

/* Links made before the short form: whole ids, comma lists. */
const LEGACY_KEYS = ["from", "to", "lanes", "metrics", "states", "state", "removed", "events", "order", "mine"];

function decodeState(hash, defaults) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const legacy = LEGACY_KEYS.some((key) => params.has(key));
  const raw = (short, long) => params.get(legacy ? long : short);
  const has = (short, long) => params.has(legacy ? long : short);
  const list = (short, long, table, fallback) => {
    if (!has(short, long)) return fallback;
    if (legacy) return raw(short, long).split(",").filter(Boolean);
    return idList(raw(short, long), table);
  };
  const number = (short, long, fallback) => {
    const value = Number(raw(short, long));
    return has(short, long) && Number.isFinite(value) ? value : fallback;
  };
  const chars = (short, ids) => [...String(raw(short) || "")].map((c) => ids[c]).filter(Boolean);
  const lanes = legacy ? list("l", "lanes", null, defaults.lanes) : (params.has("l") ? chars("l", LANE_IDS) : defaults.lanes);
  /* Older links named one state as "state". */
  const states = legacy
    ? list("s", "states", null, params.has("state") ? [params.get("state")] : DEFAULT_PREMIER_STATES)
    : chars("s", STATE_IDS);
  const from = Math.max(DEEP_START, number("f", "from", defaults.from));
  const to = Math.min(Math.ceil(NOW_YEAR), number("t", "to", defaults.to));
  /* Old links named removed events by their whole id; the state keeps the short one. */
  const removed = legacy ? list("r", "removed", null, []).map(shortId)
    : String(params.get("r") || "").split(".").filter((id) => /^[a-z0-9]{4}$/.test(id));
  const order = legacy ? list("o", "order", null, [])
    : String(params.get("o") || "").split(".").filter(Boolean).map(rowKey).filter(Boolean);
  return {
    from: from < to ? from : defaults.from,
    to: from < to ? to : defaults.to,
    lanes: lanes.filter((id) => LANES.some((l) => l.id === id)),
    metrics: list("g", "metrics", METRIC_IDS, defaults.metrics),
    premierStates: [...new Set(states.filter((code) => STATES.includes(code)))]
      .sort((a, b) => STATES.indexOf(a) - STATES.indexOf(b)),
    removed,
    categories: list("c", "events", CATEGORY_IDS, DEFAULT_CATEGORIES),
    order: order.filter((key) => /^[a-z0-9-]+$/.test(key)),
    custom: decodeCustomEvents(raw("e", "mine"))
  };
}

/* ------------------------------------------------------------------ Drawing */

const LAYOUT = {
  gutter: 150,
  right: 24,
  axis: 34,
  band: 32,
  laneGap: 10,
  eventRow: 18,
  panel: 130,
  panelGap: 40
};

/* Colour keys drawn in the chart: swatch width and text size. */
const KEY_SWATCH = 16;
const KEY_TEXT = 10;

/* Text width in pixels: measured with a canvas in the browser, estimated elsewhere. */
let measureContext = null;
function textWidth(text, size = 11, weight = 400) {
  if (measureContext === null && typeof document !== "undefined" && document.createElement) {
    const canvas = document.createElement("canvas");
    measureContext = (canvas.getContext && canvas.getContext("2d")) || false;
  }
  if (measureContext) {
    measureContext.font = `${weight} ${size}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
    return measureContext.measureText(String(text)).width;
  }
  return String(text).length * size * (weight >= 600 ? 0.6 : 0.56);
}

/* Row labels down the left: titles 12px semibold, subtitles 11px. */
const TITLE_FONT = [12, 600];
const SUB_FONT = [11, 400];
/* Space between a label and a graph's axis numbers, and the numbers and the plot. */
const LABEL_GAP = 10;
const TICK_GAP = 6;

/* Break text into lines no wider than `maxWidth` pixels, at spaces. A single word
   wider than that gets a line to itself (labelGutter makes room for it). */
function wrapToWidth(text, maxWidth, [size, weight] = SUB_FONT, measure = textWidth) {
  const lines = [];
  for (const word of String(text || "").split(" ").filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && measure(`${last} ${word}`, size, weight) <= maxWidth) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

/* Width of the label column left of the plot. Each row is { title, sub, ticks }:
   a lane's title and subtitle must fit on a line each; a graph's may wrap at
   spaces, but its longest word plus its axis numbers must fit. Never narrower
   than `min`; past `max` labels wrap (and a lane's subtitle may wrap) instead. */
function labelGutter(rows, measure = textWidth, min = LAYOUT.gutter, max = 220) {
  let need = min;
  for (const row of rows) {
    const words = (text, font) => String(text || "").split(" ").map((w) => measure(w, ...font));
    const tickWidth = Math.max(0, ...(row.ticks || []).map((t) => measure(t, 10)));
    const text = row.ticks
      ? Math.max(0, ...words(row.title, TITLE_FONT), ...words(row.sub, SUB_FONT))
      : Math.max(measure(row.title || "", ...TITLE_FONT), measure(row.sub || "", ...SUB_FONT));
    const axis = row.ticks ? tickWidth + TICK_GAP : 0;
    need = Math.max(need, Math.ceil(12 + text + LABEL_GAP + axis));
  }
  return Math.min(Math.max(min, need), Math.max(min, max));
}

/* Width right of the plot: room for the graphs' axis numbers, repeated on that
   side, plus a margin to the chart's edge. Every row shares it, so the time axis
   lines up from top to bottom. */
function rightGutter(tickLists, measure = textWidth, min = LAYOUT.right) {
  const widest = Math.max(0, ...tickLists.flat().map((t) => measure(t, 10)));
  return widest ? Math.max(min, Math.ceil(TICK_GAP + widest + 12)) : min;
}

/* Which rows get a rule above them: a graph straight after another graph. Not
   the first graph after a lane, and not graphs with lanes between them. Rows
   are { panel } in the order they're drawn (readers can drag them around). */
function graphDividers(rows) {
  return rows.map((row, i) => i > 0 && Boolean(row.panel) && Boolean(rows[i - 1].panel));
}

/* The best label that fits a band `width` pixels wide: the full name, then the
   surname, each at shrinking sizes down to 7px, then the surname squeezed by up to a
   quarter, then (given the box's height) the surname set vertically. Returns
   { text, size, squeeze, width, vertical } (squeeze is the length to fit it to),
   or null when even that won't fit. */
function fitLabel(name, width, measure = textWidth, shorten = true, height = 0) {
  /* The same margin on both sides: 4px, or 2px in a sliver of a box. */
  const room = width - (width > 24 ? 8 : 4);
  /* A monarch's name can't lose its first word ("Charles III" is not "III"). */
  const words = String(name).split(" ").filter((w) => !/^(Sr|Jr|Snr|Jnr)\.?$/.test(w));
  const surname = shorten ? words[words.length - 1] : String(name);
  const tries = [[name, 11], [surname, 11], [name, 10], [surname, 10], [surname, 9], [surname, 8], [surname, 7]];
  for (const [text, size] of tries) {
    const w = measure(text, size);
    if (w <= room) return { text, size, squeeze: null, width: w };
  }
  if (room >= 9 && measure(surname, 7) * 0.75 <= room) return { text: surname, size: 7, squeeze: room, width: room };
  /* Too narrow to read across: try the surname running up the box. */
  if (height) {
    const tall = height - 4;
    for (const size of [9, 8, 7]) {
      if (width < size + 3) continue;
      const w = measure(surname, size);
      if (w <= tall) return { text: surname, size, squeeze: null, width: w, vertical: true };
      if (w * 0.8 <= tall) return { text: surname, size, squeeze: tall, width: tall, vertical: true };
    }
  }
  return null;
}

/* Corner radius of the bars in band lanes (monarchs, PMs, premiers and so on). */
const BAND_RADIUS = 5;

/* For each term, whether it joins the term before and the term after: the same
   person carrying straight on in a new colour, like Hughes changing party or
   George V renaming his house. Joined segments are drawn as one bar. */
function samePersonJoins(terms, colourOf = () => null) {
  const joined = (a, b, i) => Boolean(a && b && a.name === b.name && (a.wiki || a.name) === (b.wiki || b.name)
    && a.end && a.end === b.start && colourOf(a, i) !== colourOf(b, i + 1));
  return terms.map((term, i) => ({ before: joined(terms[i - 1], term, i - 1), after: joined(term, terms[i + 1], i) }));
}

/* Back-to-back terms of one person in the same colour (Lyons and Menzies moving
   in or out of coalition) become one term, so the bar shows the name once. The
   original terms are kept on it as `parts` for the hover details. */
function mergeSamePerson(terms, colourOf = () => null) {
  const merged = [];
  terms.forEach((term, i) => {
    const last = merged[merged.length - 1];
    if (last && last.name === term.name && (last.wiki || last.name) === (term.wiki || term.name)
      && last.end && last.end === term.start && last.colourKey === colourOf(term, i)) {
      last.end = term.end;
      last.parts.push(term);
    } else {
      merged.push({ ...term, parts: [term], colourKey: colourOf(term, i) });
    }
  });
  // eslint-disable-next-line no-unused-vars
  return merged.map(({ colourKey, ...term }) => (term.parts.length > 1 ? term : term.parts[0]));
}

/* A bar's outline with its left and right corners rounded or square. */
/* Which of a run's colours, as [left, right] pixel ranges, a name spanning
   `edges` sits over (by index). A sliver under a pixel doesn't count. */
function colourUnder(ranges, [left, right]) {
  return ranges.map(([a, b], k) => (Math.min(b, right) - Math.max(a, left) >= 1 ? k : -1)).filter((k) => k >= 0);
}

function bandPath(x, y, w, h, roundLeft, roundRight, radius = BAND_RADIUS) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const left = roundLeft ? r : 0;
  const right = roundRight ? r : 0;
  const arc = (rad, ex, ey) => (rad ? `A${rad},${rad} 0 0 1 ${ex},${ey}` : "");
  return `M${x + left},${y}H${x + w - right}${arc(right, x + w, y + right)}`
    + `V${y + h - right}${arc(right, x + w - right, y + h)}`
    + `H${x + left}${arc(left, x, y + h - left)}`
    + `V${y + left}${arc(left, x + left, y)}Z`;
}

/* `compact` lays the chart out for a phone (see COMPACT_WIDTH). */
function drawTimeline(svgNode, data, state, width, { compact = false } = {}) {
  const svg = d3.select(svgNode);
  svg.selectAll("*").remove();
  /* Each graph's scale first: its axis numbers set how wide the label column is. */
  const panels = panelsFor(data.metrics.metrics, state.metrics);
  const scales = new Map(panels.map((panel) => {
    const allPoints = panel.series.flatMap((s) => s.data);
    const visible = allPoints.filter((p) => p[0] >= state.from && p[0] <= state.to);
    if (!visible.length) return [panel.id, { allPoints, visible, ticks: [] }];
    let [low, high] = d3.extent(visible, (p) => p[1]);
    if (low > 0 && low < high * 0.4) low = 0;
    if (low === high) high = low + 1;
    const domain = d3.scaleLinear().domain([low, high]).nice(4).domain();
    const ticks = d3.scaleLinear().domain(domain).ticks(4);
    return [panel.id, { allPoints, visible, low, high, domain, ticks }];
  }));
  /* Compact: names go above the rows and graph numbers inside the plot, so the
     plot runs from edge to edge. */
  const x0 = compact ? 12 : labelGutter(panels.map((p) => ({ title: p.name, sub: p.unit,
    ticks: scales.get(p.id).ticks.map((t) => t.toLocaleString("en-AU")) })), textWidth, LAYOUT.gutter,
  Math.min(220, Math.round(width * 0.28)));
  const tickLabels = panels.map((p) => scales.get(p.id).ticks.map((t) => t.toLocaleString("en-AU")));
  const x1 = compact ? width - 12 : width - rightGutter(tickLabels);
  const x = timeScale(state.from, state.to, x0, x1);
  const inView = (start, end) => end > state.from && start < state.to;
  const clampX = (year) => x(Math.max(state.from, Math.min(state.to, year)));
  const tips = [];
  /* Hover details for a mark: a heading and lines under it. */
  /* Clicking a mark (or Enter on it) opens its Wikipedia article in a new tab. */
  const link = (item, page, label) => item.attr("data-href", wikiUrl(page)).attr("tabindex", 0)
    .attr("role", "link").attr("aria-label", label);
  /* Extras: a tag in the corner, label-and-value stats, and seat bars. */
  const tip = (item, heading, lines, image, extra = {}) => {
    item.attr("data-tip", tips.length);
    tips.push({ heading, lines: lines.filter(Boolean), image: image || null, ...extra });
  };
  const root = svg.append("g");
  let y = LAYOUT.axis + 8;
  const laneRows = [];

  const defs = svg.append("defs");
  defs.append("marker").attr("id", "party-arrow").attr("viewBox", "0 0 8 8").attr("refX", 7).attr("refY", 4)
    .attr("markerWidth", 6).attr("markerHeight", 6).attr("orient", "auto")
    .append("path").attr("d", "M0,0 L8,4 L0,8 z").attr("fill", "#4a5263");
  defs.append("clipPath").attr("id", "plot-clip")
    .append("rect").attr("x", x0).attr("y", 0).attr("width", x1 - x0).attr("height", 10000);

  /* A lane's name (and a note under it), centred on the lane, wrapped to the label
     column so it never runs into the bars. */
  function laneLabel(text, top, height, sub) {
    const g = root.append("g").attr("class", "lane-label");
    if (compact) {
      /* One line above the row: the name, then its note if there's room. */
      const ly = top - LABEL_ROW / 2 - 1;
      g.append("text").attr("x", 12).attr("y", ly).attr("dy", "0.35em").text(text);
      const after = 12 + textWidth(text, ...TITLE_FONT) + 8;
      if (sub && after + textWidth(sub, ...SUB_FONT) <= width - 12) {
        g.append("text").attr("class", "lane-sub").attr("x", after).attr("y", ly).attr("dy", "0.35em").text(sub);
      }
      return;
    }
    const room = x0 - 12 - LABEL_GAP;
    const lines = [...wrapToWidth(text, room, TITLE_FONT).map((t) => [t, false]),
      ...wrapToWidth(sub, room, SUB_FONT).map((t) => [t, true])];
    /* Line spacing: 14px between title lines, 13px between note lines, 15px from
       the title to the note (as the lanes have always had). */
    const offsets = lines.map((_, i) => (i === 0 ? 0 : lines[i][1] && !lines[i - 1][1] ? 15 : lines[i][1] ? 13 : 14))
      .map((step, i, steps) => steps.slice(0, i + 1).reduce((a, b) => a + b, 0));
    const first = top + height / 2 - offsets[offsets.length - 1] / 2;
    lines.forEach(([line, isSub], i) => {
      g.append("text").attr("class", isSub ? "lane-sub" : null).attr("x", 12)
        .attr("y", first + offsets[i]).attr("dy", "0.35em").text(line);
    });
  }

  /* One swatch: a colour block, or "Aa" in the text colour for keys about text. */
  function keySwatch(g, item, sx, sy) {
    g.append("rect").attr("x", sx).attr("y", sy).attr("width", KEY_SWATCH).attr("height", 10).attr("rx", 2)
      .attr("fill", item.fill);
    if (item.text) {
      const aa = g.append("text").attr("x", sx + KEY_SWATCH / 2).attr("y", sy + 5).attr("dy", "0.35em")
        .attr("text-anchor", "middle").attr("fill", item.text).style("font-size", "8px").style("font-weight", 700)
        .text("Aa");
      if (item.outline) {
        aa.attr("stroke", item.outline).attr("stroke-width", 2).attr("stroke-linejoin", "round")
          .attr("paint-order", "stroke");
      }
    }
  }

  /* A colour key that wraps across the plot under a lane. Returns its height. */
  function rowKey(items, top) {
    const g = root.append("g").attr("class", "lane-key");
    let kx = x0;
    let row = 0;
    items.forEach((item) => {
      const w = KEY_SWATCH + 4 + textWidth(item.label, KEY_TEXT) + 14;
      if (kx > x0 && kx + w > x1) {
        kx = x0;
        row += 1;
      }
      const ky = top + row * 15;
      keySwatch(g, item, kx, ky);
      g.append("text").attr("class", "key-text").attr("x", kx + KEY_SWATCH + 4).attr("y", ky + 5)
        .attr("dy", "0.35em").text(item.label);
      kx += w;
    });
    return items.length ? (row + 1) * 15 : 0;
  }

  /* `legend`: { row: items }, a colour key across the plot under the bars. */
  function bandLane(id, label, terms, colour, textColour, tipFor, sub, extraFor = () => ({}), outlineFor = () => null,
    header = null, legend = null) {
    /* An outline round the name, for text that would sink into its background. */
    const outline = (text, term) => {
      const colour = outlineFor(term);
      if (colour) {
        text.attr("stroke", colour).attr("stroke-width", 2.5).attr("stroke-linejoin", "round")
          .attr("paint-order", "stroke");
      }
      return text;
    };
    const visible = mergeSamePerson(terms.filter((t) => inView(...span(t))), colour);
    if (!visible.length) return;
    const laneTop = y;
    const extra = header ? header.height : 0;
    let height = LAYOUT.band + extra;
    laneLabel(label, laneTop, LAYOUT.band + extra, sub);
    if (legend && legend.row && legend.row.length) {
      height = Math.max(height, LAYOUT.band + extra + 6 + rowKey(legend.row, laneTop + LAYOUT.band + extra + 6));
    }
    if (header) header.draw(laneTop);
    const top = laneTop + extra;
    const g = root.append("g").attr("class", `lane lane-${id}`).attr("clip-path", "url(#plot-clip)");
    const joins = samePersonJoins(visible, colour);
    /* A run of joined segments (one person in several colours) is labelled
       once, measured across the whole run and starting at its left edge. */
    const runRight = visible.map(() => null);
    for (let i = visible.length - 1; i >= 0; i--) {
      runRight[i] = joins[i].after ? runRight[i + 1] : clampX(span(visible[i])[1]);
    }
    const runLabels = [];
    visible.forEach((term, i) => {
      const [start, end] = span(term);
      const left = clampX(start);
      const right = clampX(end);
      /* A 1px gap between people; none inside one person's run of colours. */
      const w = joins[i].after ? Math.max(1, right - left) : Math.max(1, right - left - 1);
      const item = g.append("g").attr("class", "band");
      item.append("path").attr("d", bandPath(left, top, w, LAYOUT.band, !joins[i].before, !joins[i].after))
        .attr("fill", colour(term, i));
      /* A merged box lists each of the terms it covers. */
      const parts = term.parts && term.parts.length > 1 ? term.parts.map((t) =>
        `${formatDate(t.start)} to ${t.end ? formatDate(t.end) : "now"}${t.coalition ? ", in coalition" : ""}`) : [];
      tip(item, term.name, [...tipFor(term), ...parts], portraitFor(data.portraits, term.wiki), extraFor(term));
      if (term.wiki) link(item, term.wiki, `${term.name}, ${tipFor(term)[0]}`);
      if (joins[i].before) return;
      if (joins[i].after) {
        runLabels.push({ term, i, left, w: Math.max(1, runRight[i] - left - 1), item });
        return;
      }
      drawLabel(term, i, left, w, item);
    });
    /* Run labels go on top, so the later segments of the run don't cover them. */
    runLabels.forEach(({ term, i, left, w, item }) => {
      const before = item.selectAll("text").size();
      drawLabel(term, i, left, w, item);
      if (item.selectAll("text").size() === before) return;
      item.raise();
      const text = item.select("text");
      /* The name's left and right edges. A vertical name's box is measured before
         its rotation, so its height is how wide it is across the band. */
      const box = text.node().getBBox();
      const edges = text.attr("transform")
        ? [Number(text.attr("x")) - box.height / 2, Number(text.attr("x")) + box.height / 2]
        : [box.x, box.x + box.width];
      /* The colours of the run, from this segment to the run's last. */
      const run = [];
      for (let j = i; j < visible.length; j++) {
        run.push(j);
        if (!joins[j].after) break;
      }
      const under = colourUnder(run.map((j) => [clampX(span(visible[j])[0]), clampX(span(visible[j])[1])]), edges);
      if (under.length === 1 && run[under[0]] !== i) {
        /* Wholly on a later colour: that colour's text colour (and outline), as if
           the name were in its own box there. */
        const j = run[under[0]];
        text.attr("fill", textColour(visible[j], j)).attr("stroke", null).attr("stroke-width", null)
          .attr("stroke-linejoin", null).attr("paint-order", null);
        outline(text, visible[j]);
        return;
      }
      /* Across colours that all take the same text colour (white on green and on
         purple, say): that colour, no halo. Not for Governors-General, whose text
         colours carry meaning of their own. */
      const inks = new Set(under.map((k) => textColour(visible[run[k]], run[k])));
      if (id !== "gg" && inks.size === 1) {
        text.attr("fill", [...inks][0]);
        return;
      }
      /* A name across two colours gets a faint halo in the opposite shade, so it
         stays readable on both. */
      if (!text.attr("stroke") && under.length > 1) {
        const light = d3.hsl(d3.color(textColour(term, i))).l > 0.5;
        text.attr("stroke", light ? "rgba(0, 0, 0, 0.45)" : "rgba(255, 255, 255, 0.7)").attr("stroke-width", 2.5)
          .attr("stroke-linejoin", "round").attr("paint-order", "stroke");
      }
    });
    function drawLabel(term, i, left, w, item) {
      const label = fitLabel(term.name, w, textWidth, id !== "monarch", LAYOUT.band);
      if (label && label.vertical) {
        const cx = left + w / 2;
        const cy = top + LAYOUT.band / 2;
        const text = item.append("text").attr("x", cx).attr("y", cy).attr("dy", "0.35em")
          .attr("text-anchor", "middle").attr("transform", `rotate(-90 ${cx} ${cy})`)
          .attr("fill", textColour(term, i)).style("font-size", `${label.size}px`).text(label.text);
        outline(text, term);
        if (label.squeeze) text.attr("textLength", label.squeeze).attr("lengthAdjust", "spacingAndGlyphs");
      } else if (label) {
        /* Every name is centred in its box, the same in every lane. */
        const tx = left + (w - label.width) / 2;
        const text = item.append("text").attr("x", tx).attr("y", top + LAYOUT.band / 2)
          .attr("dy", "0.35em").attr("fill", textColour(term, i)).style("font-size", `${label.size}px`)
          .text(label.text);
        outline(text, term);
        if (label.squeeze) text.attr("textLength", label.squeeze).attr("lengthAdjust", "spacingAndGlyphs");
      }
    }
    laneRows.push({ id, top: laneTop, height });
    y += height + LAYOUT.laneGap;
  }

  const neutral = (_t, i) => (i % 2 ? "#d5dae2" : "#e6e9ef");
  const dark = () => "#1d2433";
  const termTip = (role, more = () => null) => (term) => [
    typeof role === "function" ? role(term) : role,
    term.party && `${term.party}${term.coalition ? ", in coalition" : ""}`,
    `${formatDate(term.start)} to ${term.end ? formatDate(term.end) : "now"}`,
    duration(term),
    ...[].concat(more(term))
  ];
  const partyFill = (term) => partyColour(term);
  const partyText = (term) => textOn(partyColour(term));

  /* The colour keys, each listing only what's in view. */
  const termInView = (t) => inView(...span(t));
  const partyKey = (terms) => partiesIn(terms.filter(termInView)).map((p) => ({ label: p.label, fill: p.colour }));
  const houseKey = () => {
    const used = new Set(data.history.monarchs.filter(termInView).map((m) => m.house));
    return (data.history.houses || []).filter((h) => used.has(h.id)).map((h) => ({ label: h.name, fill: h.colour }));
  };
  const ggKey = () => {
    const born = new Set(data.offices.governors_general.terms.filter(termInView)
      .map((t) => (data.history.gg_profiles[t.name] || {}).born_in));
    return ["AU", "UK"].filter((k) => born.has(k)).map((k) => ({ label: GG_COLOURS[k].label, fill: GG_COLOURS[k].fill,
      text: GG_COLOURS[k].text, outline: GG_COLOURS[k].outline }));
  };
  const philosophyKey = () => {
    const used = new Set(data.history.chief_justices.filter(termInView).map((j) => j.philosophy));
    return (data.history.cj_philosophies || []).filter((p) => used.has(p.id)).map((p) => ({ label: p.name, fill: p.colour }));
  };

  function drawLane(key) {
    const code = key.startsWith("premier-") ? key.slice(8).toUpperCase() : null;
    if (key === "monarch") {
      const house = (term) => houseOf(data.history, term);
      bandLane("monarch", "Monarch", data.history.monarchs.map((m) => ({
        ...m, wiki: data.portraits && data.portraits.monarchs[m.name]
      })), (t, i) => (house(t) ? house(t).colour : neutral(t, i)), (t) => (house(t) ? house(t).text : dark()),
      termTip("Monarch", (term) => [house(term)
        && `${house(term).name}${term.house_note ? ` (${term.house_note})` : ""}`, term.accession]),
      null, undefined, undefined, null, { row: houseKey() });
    } else if (key === "gg") {
      const style = (term) => ggStyle(data.history, term);
      bandLane("gg", "Governor-General",
        data.offices.governors_general.terms,
        (t, i) => (style(t) ? style(t).fill : neutral(t, i)), (t) => (style(t) ? style(t).text : dark()),
        termTip((term) => ggNumber(term, data.handbook && data.handbook.gg_numbers) || "Governor-General",
          (term) => [ggDetails(data.history, term).born, ggDetails(data.history, term).note]),
        null, (term) => ({ chips: ggDetails(data.history, term).roles }),
        (term) => (style(term) ? style(term).outline || null : null), null, { row: ggKey() });
    } else if (key === "pm") {
      bandLane("pm", "Prime Minister", data.offices.prime_ministers.terms, partyFill, partyText,
        termTip((term) => pmNumber(data.offices.prime_ministers.terms, term,
          data.handbook && data.handbook.pm_numbers) || "Prime Minister",
        (term) => howBecamePM(data.offices.prime_ministers.terms, term, data.history.pm_paths)),
        null, undefined, undefined, null, { row: partyKey(data.offices.prime_ministers.terms) });
    } else if (key === "court") {
      const justices = data.history.chief_justices;
      const phases = data.history.court_phases;
      const philosophy = (term) => philosophyOf(data.history, term);
      bandLane("court", "Chief Justice", justices,
        (t, i) => (philosophy(t) ? philosophy(t).colour : neutral(t, i)),
        (t) => (philosophy(t) ? textOn(philosophy(t).colour) : dark()),
        termTip((term) => cjNumber(justices, term) || "Chief Justice of the High Court",
          (term) => {
            const names = phasesDuring(phases, term).map((p) => p.name);
            return names.length ? `Court ${names.length > 1 ? "phases" : "phase"}: ${names.join(", ")}` : null;
          }),
        "and the Court's phases", (term) => ({ tag: philosophy(term) && philosophy(term).name }), undefined,
        { height: 18, draw: (top) => drawPhases(phases, top) }, { row: philosophyKey() });
    } else if (code) {
      bandLane(key, leaderTitle(code), data.offices.premiers[code].terms, partyFill, partyText,
        termTip(`${leaderTitle(code)} of ${STATE_NAMES[code]}`), code, undefined, undefined, null,
        { row: partyKey(data.offices.premiers[code].terms) });
    } else if (key === "elections") {
      drawElections();
    } else if (key === "parties") {
      drawParties();
    } else if (key === "wars") {
      drawWars();
    } else if (key === "commissions") {
      drawCommissions();
    } else if (key === "events") {
      drawEvents();
    }
  }

  /* The phases of the High Court's jurisprudence, a thin band over its Chief
     Justices. A phase needn't start or end with a Chief Justice. */
  function drawPhases(phases, top) {
    const g = root.append("g").attr("class", "lane court-phases").attr("clip-path", "url(#plot-clip)");
    phases.filter((p) => inView(...span(p))).forEach((phase, i) => {
      const [start, end] = span(phase);
      const left = clampX(start);
      const w = Math.max(1, clampX(end) - left - 1);
      const item = g.append("g").attr("class", "phase");
      item.append("rect").attr("x", left).attr("y", top).attr("width", w).attr("height", 14).attr("rx", 2)
        .attr("fill", i % 2 ? "#e3d6bd" : "#efe6d3");
      const text = phaseLabel(phase, w - 8, (label) => textWidth(label, 10));
      if (text) {
        item.append("text").attr("x", left + w / 2).attr("y", top + 7).attr("dy", "0.35em")
          .attr("text-anchor", "middle").attr("class", "phase-label").text(text);
      }
      tip(item, phase.name, [`${ordinal(phases.indexOf(phase) + 1)} phase of the High Court`,
        phaseYears(phase), phase.text], null, { tag: "Jurisprudence" });
    });
  }

  function drawElections() {
    const elections = data.elections.elections.filter((e) => {
      const year = toYear(e.date);
      return year >= state.from && year <= state.to;
    });
    if (!elections.length) return;
    const top = y;
    const height = 34;
    laneLabel("Federal elections", top, height, "and Parliament number");
    const g = root.append("g").attr("class", "lane lane-elections");
    let lastLabel = -Infinity;
    elections.forEach((election) => {
      const cx = x(toYear(election.date));
      const lines = electionText(election).split("\n");
      const item = g.append("g").attr("class", "election");
      link(item, `${election.date.slice(0, 4)} Australian federal election`, lines.join(". "));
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
      const kind = electionKind(election);
      tip(item, lines[0], lines.slice(1), null,
        { tag: kind.label, tagKind: kind.kind, bars: seatBars(data.handbook, election.parliament) });
    });
    laneRows.push({ id: "elections", top, height });
    y += height + LAYOUT.laneGap;
  }

  /* Party history: a band per party, with lines for splits, mergers, rejoinings and
     successors, and a tick where a party was renamed. */
  function drawParties() {
    const all = data.history.parties || [];
    const visible = all.filter((p) => inView(toYear(p.start), p.end ? toYear(p.end) : NOW_YEAR));
    if (!visible.length) return;
    const links = data.history.party_links.filter((l) => {
      const when = toYear(l.date);
      return when >= state.from && when <= state.to
        && visible.some((p) => p.id === l.source) && visible.some((p) => p.id === l.target);
    });
    const { row, rows } = layoutParties(visible, links);
    const pitch = 18;
    const bar = 12;
    const top = y;
    let height = compact ? rows * pitch : Math.max(rows * pitch, 96);
    laneLabel("Party history", top, Math.min(height, 40), "splits, mergers, renames");
    /* A key in the gutter, or (compact) in rows under the bars. */
    const key = root.append("g").attr("class", "party-key");
    let kx = x0;
    let krow = 0;
    [["merger", "merged or rejoined"], ["split", "split off"], ["rename", "renamed"], ["revival", "revived"]]
      .forEach(([type, text], i) => {
        let sx = 12;
        let ky = top + 44 + i * 16;
        if (compact) {
          const w = 28 + textWidth(text) + 14;
          if (kx > x0 && kx + w > x1) {
            kx = x0;
            krow += 1;
          }
          sx = kx;
          ky = top + height + 10 + krow * 16;
          kx += w;
        }
        if (type === "rename") {
          key.append("rect").attr("x", sx).attr("y", ky - 5).attr("width", 22).attr("height", 10).attr("rx", 2)
            .attr("fill", "#9aa3b2");
          key.append("line").attr("class", "party-rename").attr("x1", sx + 11).attr("x2", sx + 11)
            .attr("y1", ky - 5).attr("y2", ky + 5);
        } else {
          key.append("line").attr("class", `party-link party-${type}`).attr("x1", sx).attr("x2", sx + 20)
            .attr("y1", ky).attr("y2", ky).attr("marker-end", "url(#party-arrow)");
        }
        key.append("text").attr("class", "lane-sub").attr("x", sx + 28).attr("y", ky).attr("dy", "0.35em").text(text);
      });
    if (compact) height += 10 + (krow + 1) * 16;
    const centre = (id) => top + row.get(id) * pitch + pitch / 2;
    const names = partyNames(all, data.history.party_links);
    const linkLayer = root.append("g").attr("class", "party-links").attr("clip-path", "url(#plot-clip)");
    const g = root.append("g").attr("class", "lane lane-parties").attr("clip-path", "url(#plot-clip)");
    visible.forEach((party) => {
      const start = toYear(party.start);
      const end = party.end ? toYear(party.end) : NOW_YEAR;
      const left = clampX(start);
      const w = Math.max(2, clampX(end) - left);
      const cy = centre(party.id);
      const item = g.append("g").attr("class", "party");
      item.append("rect").attr("x", left).attr("y", cy - bar / 2).attr("width", w).attr("height", bar)
        .attr("rx", BAND_RADIUS).attr("fill", party.colour);
      const when = `${formatDate(party.start)} to ${party.end ? formatDate(party.end) : "now"}`;
      const shown = names.get(party.id);
      tip(item, shown, [when, party.text, ...partyStory(party, data.history.parties, data.history.party_links),
        "Click to read more on Wikipedia"], logoFor(data.portraits, party, data.history.parties));
      link(item, party.source, `${shown}, ${when}`);
      /* The name inside the band, or after it if the row is clear. */
      const label = fitLabel(shown, w, textWidth, false);
      const nextStart = Math.min(...visible.filter((o) => row.get(o.id) === row.get(party.id) && toYear(o.start) >= end)
        .map((o) => clampX(toYear(o.start))), x1);
      if (label && label.size >= 8 && !label.squeeze) {
        /* Left, unlike the person lanes: links land partway along these bars, and a
           centred name ends up under their dots and arrows. */
        item.append("text").attr("class", "party-label").attr("x", left + 4).attr("y", cy).attr("dy", "0.35em")
          .attr("fill", textOn(party.colour)).style("font-size", `${Math.min(label.size, 10)}px`).text(label.text);
      } else if (left + w + 4 + textWidth(shown, 10) < nextStart - 4) {
        item.append("text").attr("class", "party-label party-label-out").attr("x", left + w + 4).attr("y", cy)
          .attr("dy", "0.35em").style("font-size", "10px").text(shown);
      }
    });
    /* Links read left to right, as a curve with an arrow. A link into a party that
       starts on that date (a split, a merger forming a new party) leaves its source a
       little before the date and arrives at the new party's start; a link into a party
       that already exists (a rejoining, a merger into a living party) leaves its source
       on the date and arrives a little after. Every link date falls inside both
       parties' lifetimes (the tests check this), so both ends sit on a band. */
    const reach = 16;
    const partyById = new Map(all.map((q) => [q.id, q]));
    links.forEach((l) => {
      const when = toYear(l.date);
      const lx = x(when);
      const y1 = centre(l.source);
      const y2 = centre(l.target);
      const source = partyById.get(l.source);
      const target = partyById.get(l.target);
      if (l.type === "revival" || (l.type === "successor" && source.end && toYear(source.end) < when - 0.05)) {
        /* A dotted line across the years the party was gone. */
        linkLayer.append("path").attr("class", "party-link party-revival").attr("marker-end", "url(#party-arrow)")
          .attr("d", `M${clampX(toYear(source.end))},${y1} L${lx},${y2}`);
        return;
      }
      if ((l.type === "rename" || l.type === "successor") && y1 === y2) {
        linkLayer.append("line").attr("class", "party-rename").attr("x1", lx).attr("x2", lx)
          .attr("y1", y1 - bar / 2).attr("y2", y1 + bar / 2);
        return;
      }
      const starts = Math.abs(toYear(target.start) - when) < 0.01;
      const from = starts ? Math.max(lx - reach, x(toYear(source.start))) : lx;
      const to = starts ? lx : Math.min(lx + reach, target.end ? x(toYear(target.end)) : lx + reach);
      const mid = (from + to) / 2;
      const type = l.type === "split" ? "split" : "merger";
      linkLayer.append("path").attr("class", `party-link party-${type}`).attr("marker-end", "url(#party-arrow)")
        .attr("d", `M${from},${y1} C${mid},${y1} ${mid},${y2} ${to},${y2}`);
      linkLayer.append("circle").attr("class", "party-joint").attr("cx", from).attr("cy", y1).attr("r", 2.5);
    });
    /* The rename ticks sit over the bands. */
    g.node().parentNode.appendChild(linkLayer.node());
    laneRows.push({ id: "parties", top, height });
    y += height + LAYOUT.laneGap;
  }

  function drawWars() {
    const wars = data.history.wars
      .filter((w) => !state.removed.includes(removeId(w)))
      .filter((w) => inView(toYear(w.start), toYear(w.end)));
    if (!wars.length) return;
    const spans = wars.map((w) => [clampX(toYear(w.start)), clampX(toYear(w.end))]);
    /* A name goes right of its bar, else left of it, else inside it when the bar
       fills the view on both sides. */
    const place = wars.map((w, i) => warLabelPlace(spans[i], textWidth(w.title), x0, x1));
    const labelled = wars.map((w, i) => {
      const width = textWidth(w.title) + 8;
      if (place[i] === "right") return [spans[i][0], spans[i][1] + width];
      if (place[i] === "left") return [spans[i][0] - width, spans[i][1]];
      return spans[i];
    });
    const rows = packRows(labelled, 2);
    const rowCount = Math.max(...rows) + 1;
    const rowHeight = 20;
    const top = y;
    laneLabel("Wars and conflicts", top, rowCount * rowHeight, "darker: more deaths");
    const g = root.append("g").attr("class", "lane lane-wars");
    wars.forEach((war, i) => {
      const [left, right] = spans[i];
      const ty = top + rows[i] * rowHeight;
      const item = g.append("g").attr("class", "war").attr("data-remove", removeId(war));
      link(item, war.source, `${war.title}, ${warWhen(war)}`);
      item.append("rect").attr("x", left).attr("y", ty + 3).attr("width", Math.max(3, right - left))
        .attr("height", rowHeight - 8).attr("rx", BAND_RADIUS).attr("fill", warShade(war));
      const where = place[i];
      const label = item.append("text")
        .attr("x", where === "left" ? left - 4 : where === "right" ? left + Math.max(3, right - left) + 4 : left + 6)
        .attr("y", ty + rowHeight / 2 - 1).attr("dy", "0.35em").attr("text-anchor", where === "left" ? "end" : "start")
        .attr("class", "war-label").text(war.title);
      if (where === "inside") {
        /* Set as styles, which beat the stylesheet's dark text. On a dark bar the
           name is white with a black outline, so it reads on the bar and off it. */
        const light = textOn(warShade(war)) === "#ffffff";
        label.classed("war-label-inside", true).style("fill", light ? "#ffffff" : "#1d2433")
          .style("stroke", light ? "#000000" : "none").style("stroke-width", light ? "2.5px" : null)
          .style("stroke-linejoin", "round");
      }
      const picture = portraitFor(data.portraits, war.source, true);
      tip(item, war.title, [warWhen(war), war.text, "Click to read more on Wikipedia"],
        picture && { ...picture, contain: true }, { stats: warCasualties(war) });
    });
    laneRows.push({ id: "wars", top, height: rowCount * rowHeight });
    y += rowCount * rowHeight + LAYOUT.laneGap;
  }

  /* Royal commissions, from letters patent to final report, packed into rows. A
     name shows where there's room for it. */
  function drawCommissions() {
    const commissions = ((data.handbook && data.handbook.royal_commissions) || [])
      .map((c) => ({ ...c, from: toYear(c.start), until: toYear(c.end || c.start) }))
      .filter((c) => inView(c.from, c.until));
    if (!commissions.length) return;
    const spans = commissions.map((c) => [clampX(c.from), Math.max(clampX(c.until), clampX(c.from) + 3)]);
    const rowsOf = packRows(spans, 2);
    const rowCount = Math.max(...rowsOf) + 1;
    const rowHeight = 16;
    const top = y;
    /* The purposes' colours, in a row under the bars. */
    const used = new Set(commissions.map((c) => (commissionPurpose(data.history, c) || {}).id));
    const purposes = (data.history.commission_purposes || []).filter((p) => used.has(p.id))
      .map((p) => ({ label: p.name, fill: p.colour }));
    laneLabel("Royal commissions", top, rowCount * rowHeight, "letters patent to final report");
    const height = rowCount * rowHeight + 6 + rowKey(purposes, top + rowCount * rowHeight + 6);
    const g = root.append("g").attr("class", "lane lane-commissions");
    commissions.forEach((commission, i) => {
      const [left, right] = spans[i];
      const ty = top + rowsOf[i] * rowHeight;
      const purpose = commissionPurpose(data.history, commission);
      const item = g.append("g").attr("class", "commission");
      const href = commission.source || commission.report;
      if (href) {
        item.attr("data-href", href).attr("tabindex", 0).attr("role", "link")
          .attr("aria-label", `${commission.name}, ${formatDate(commission.start)}`);
      }
      /* Names are too long to fit on the chart, so they live in the tooltip. */
      item.append("rect").attr("x", left).attr("y", ty + 3).attr("width", right - left)
        .attr("height", rowHeight - 6).attr("rx", 2).attr("class", "commission-bar")
        .style("fill", purpose ? purpose.colour : null);
      const years = commission.end
        ? `${formatDate(commission.start)} to ${formatDate(commission.end)}`
        : `From ${formatDate(commission.start)}`;
      tip(item, commission.name, [commission.title, years,
        commission.end && duration({ start: commission.start, end: commission.end }),
        href && commissionLinkText(commission)], null, { tag: purpose && purpose.name });
    });
    laneRows.push({ id: "commissions", top, height });
    y += height + LAYOUT.laneGap;
  }

  function drawEvents() {
    const mine = (state.custom || []).map((e, i) => ({ ...e, text: e.note, custom: i }));
    const events = data.history.events
      .filter((e) => state.categories.includes(e.category))
      .filter((e) => !state.removed.includes(removeId(e)))
      .concat(mine)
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
    const categoryIndex = categoryGroups(data.history);
    const categoryName = new Map(data.history.categories.map((c) => [c.id, c.name || c.label]));
    events.forEach((event, i) => {
      const cx = x(event.year);
      const overflow = rows[i] >= maxRows;
      const ty = top + (overflow ? maxRows - 1 : rows[i]) * LAYOUT.eventRow + LAYOUT.eventRow / 2;
      const isMine = event.custom !== undefined;
      const item = g.append("g")
        .attr("class", isMine ? "event category-custom" : `event category-${categoryIndex.get(event.category)}`)
        .attr("data-remove", isMine ? `mine-${event.custom}` : removeId(event));
      const label = `${event.title}, ${event.when || formatDate(event.date)}`;
      if (!isMine) link(item, event.source, label);
      else if (event.url) item.attr("data-href", event.url).attr("tabindex", 0).attr("role", "link").attr("aria-label", label);
      else item.attr("tabindex", 0).attr("aria-label", label);
      stems.append("line").attr("x1", cx).attr("x2", cx).attr("y1", top).attr("y2", ty)
        .attr("class", "event-stem");
      item.append("circle").attr("cx", cx).attr("cy", ty).attr("r", 4.5).attr("class", "event-dot");
      if (!overflow) {
        item.append("text").attr("x", flipped[i] ? cx - 8 : cx + 8).attr("y", ty).attr("dy", "0.35em")
          .attr("text-anchor", flipped[i] ? "end" : "start").attr("class", "event-label")
          .text(event.title);
      }
      if (isMine) {
        tip(item, event.title, [formatDate(event.date), event.note, event.url && "Click to open your link"],
          null, { tag: "Your event" });
      } else {
        tip(item, event.title, [event.when || formatDate(event.date), event.text, "Click to read more on Wikipedia"],
          eventPicture(data.portraits, event), { tag: categoryName.get(event.category) });
      }
    });
    laneRows.push({ id: "events", top, height });
    y += height + LAYOUT.laneGap;
  }

  /* Metric panels: one per chosen metric, each with its own axis. */
  const panelRows = [];
  let lastWasPanel = false;
  function drawPanel(panel) {
    const top = y;
    const height = LAYOUT.panel;
    const { allPoints, visible, low, high, domain, ticks } = scales.get(panel.id);
    const g = root.append("g").attr("class", "panel");
    /* The title and unit wrap to the room left of this graph's axis numbers. */
    const tickWidth = Math.max(0, ...ticks.map((t) => textWidth(t.toLocaleString("en-AU"), 10)));
    const room = x0 - 12 - LABEL_GAP - (ticks.length ? tickWidth + TICK_GAP : 0);
    if (compact) {
      laneLabel(panel.name, top, 0, panel.unit);
    } else {
      const titleLines = wrapToWidth(panel.name, room, TITLE_FONT);
      titleLines.forEach((line, i) => {
        g.append("text").attr("class", "panel-title").attr("x", 12).attr("y", top + 12 + i * 14).text(line);
      });
      wrapToWidth(panel.unit, room, SUB_FONT).forEach((line, i) => {
        g.append("text").attr("class", "lane-sub").attr("x", 12)
          .attr("y", top + 13 + titleLines.length * 14 + i * 13).text(line);
      });
    }
    if (!visible.length) {
      g.append("text").attr("class", "panel-empty").attr("x", x0 + 8).attr("y", top + height / 2)
        .text(`No data in this range. The series starts in ${Math.floor(allPoints[0][0])}.`);
      panelRows.push({ panel, top, height, yScale: null });
      y += height + LAYOUT.panelGap;
      return;
    }
    const yScale = d3.scaleLinear().domain(domain).range([top + height, top]);

    const grid = g.append("g").attr("class", "grid");
    ticks.forEach((tick) => {
      grid.append("line").attr("x1", x0).attr("x2", x1).attr("y1", yScale(tick)).attr("y2", yScale(tick));
      if (compact) {
        /* No room beside the plot: the number sits just under its line, at the left. */
        grid.append("text").attr("x", x0 + 2).attr("y", yScale(tick) + 11).attr("text-anchor", "start")
          .attr("class", "tick-inside").text(tick.toLocaleString("en-AU"));
        return;
      }
      /* The axis numbers on both sides, so a reading at either end is easy. */
      grid.append("text").attr("x", x1 + TICK_GAP).attr("y", yScale(tick)).attr("dy", "0.32em")
        .attr("text-anchor", "start").attr("class", "tick-right").text(tick.toLocaleString("en-AU"));
      grid.append("text").attr("x", x0 - TICK_GAP).attr("y", yScale(tick)).attr("dy", "0.32em")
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
      segments(series.data, series.connect).forEach((segment) => {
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
        /* Inside the plot, clear of the axis numbers on the right. */
        const fits = label.x + 6 + textWidth(label.text) <= x1 - 4;
        g.append("text").attr("class", "series-label").attr("x", fits ? label.x + 6 : x1 - 4)
          .attr("text-anchor", fits ? "start" : "end")
          .attr("y", label.y).attr("dy", "0.35em").text(label.text);
      });
    }
    panelRows.push({ panel, top, height, yScale });
    y += height + LAYOUT.panelGap;
  }

  /* Every row in the reader's order. Each one's place is kept so its label can be
     dragged to move it. */
  const rows = [];
  rowKeys(state, panels).forEach((key) => {
    const before = y;
    /* A little space above the first graph after the lanes. */
    if (key.startsWith("metric-") && !lastWasPanel) y += 8;
    /* Compact: a line for the row's name above it (taken back if nothing drew). */
    if (compact) y += LABEL_ROW;
    const start = y;
    if (key.startsWith("metric-")) {
      drawPanel(panels.find((p) => `metric-${p.id}` === key));
      lastWasPanel = true;
    } else {
      drawLane(key);
      if (y > start) lastWasPanel = false;
    }
    if (y === start) y = before;
    /* `nameY`: the middle of a compact row's name line, where its grip goes. */
    if (y > before) {
      rows.push({ key, top: before, bottom: y, panel: key.startsWith("metric-"), nameY: start - LABEL_ROW / 2 - 1 });
    }
  });

  /* A rule across the chart between two graphs in a row, halfway between them,
     so it's clear where one ends and the next begins. */
  const dividers = root.insert("g", ":first-child").attr("class", "row-dividers");
  const ruled = graphDividers(rows);
  rows.forEach((row, i) => {
    if (!ruled[i]) return;
    const prev = rows[i - 1];
    const dy = Math.round((prev.bottom - LAYOUT.panelGap + row.top) / 2) + 0.5;
    dividers.append("line").attr("x1", 12).attr("x2", width - 12).attr("y1", dy).attr("y2", dy)
      .attr("stroke", "#d5dae2").attr("stroke-width", 1);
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

  /* Sources for what's showing, under the chart, wrapped to its width. They're part
     of the image, so a downloaded PNG or SVG carries them too. */
  const sources = chartSources(data, state);
  const footer = svg.append("g").attr("class", "chart-sources");
  const size = 10;
  const gap = textWidth("; ", size);
  let line = 0;
  let cursor = 12;
  const lineY = (n) => bottom + 34 + n * 14;
  const lead = "History Chart, vibeofthething.com. Sources: ";
  footer.append("text").attr("x", 12).attr("y", lineY(0)).text(lead);
  cursor += textWidth(lead, size);
  sources.forEach(([label, url], i) => {
    const w = textWidth(label, size) + (i < sources.length - 1 ? gap : 0);
    if (cursor + w > width - 12 && cursor > 12) {
      line += 1;
      cursor = 12;
    }
    const a = url
      ? footer.append("a").attr("href", url).attr("target", "_blank").attr("rel", "noopener")
      : footer;
    const text = label + (i < sources.length - 1 ? ";" : ".");
    /* A source too long for a whole line (on a phone) wraps onto lines of its own. */
    const pieces = w > width - 24 ? wrapToWidth(text, width - 24, [size, 400]) : [text];
    pieces.forEach((piece, k) => {
      if (k > 0) {
        line += 1;
        cursor = 12;
      }
      a.append("text").attr("x", cursor).attr("y", lineY(line)).text(piece);
    });
    cursor += pieces.length > 1 ? textWidth(`${pieces[pieces.length - 1]} `, size) : w;
  });

  const height = lineY(line) + 12;
  svg.attr("width", width).attr("height", height).attr("viewBox", `0 0 ${width} ${height}`);

  return { x, x0, x1, top: LAYOUT.axis, bottom, panelRows, laneRows, rows, height, tips, compact };
}

/* Whether an election was called early, from how long the outgoing House had left
   of its three years. */
/* How a prime minister came to office. A term that carries straight on from the
   same person's (a new ministry, a new party) goes back to where it began. */
function howBecamePM(terms, term, paths) {
  const i = firstTermIndex(terms, term);
  const path = paths && i >= 0 && paths[terms[i].start];
  return path ? path[1] : null;
}

function electionText(election) {
  const heading = election.parliament
    ? `Election of the ${ordinal(election.parliament)} Parliament`
    : "Federal election";
  return [heading, formatDate(election.date), `Won by ${election.winner.name} (${election.winner.party})`]
    .join("\n");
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
  /* Only what's on the chart: a lane that's off stays out of the readout. */
  const on = (lane) => state.lanes.includes(lane);
  if (on("monarch") && year >= FIRST_FLEET) {
    const monarch = termAt(data.history.monarchs, year);
    add("Monarch", monarch && monarch.name);
  }
  if (on("gg")) {
    const gg = termAt(data.offices.governors_general.terms, year);
    add("Governor-General", gg && gg.name);
  }
  if (on("pm")) {
    const pm = termAt(data.offices.prime_ministers.terms, year);
    add("Prime Minister", pm && `${pm.name} (${pm.party})`);
  }
  premierStatesShown(state).forEach((code) => {
    const premier = termAt(data.offices.premiers[code].terms, year);
    add(`${leaderTitle(code)} of ${code}`, premier && `${premier.name} (${premier.party})`);
  });
  if (on("wars")) {
    const wars = data.history.wars.filter((w) => !state.removed.includes(removeId(w))
      && year >= toYear(w.start) && year < toYear(w.end));
    add("At war", wars.map((w) => w.title).join(", "));
  }
  for (const panel of panelsFor(data.metrics.metrics, state.metrics)) {
    for (const series of panel.series) {
      const gap = series.connect ? Infinity : Math.max(1.5, spacing(series.data) * 1.5);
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
function exportableSvg(svgNode, title) {
  const clone = svgNode.cloneNode(true);
  const width = Number(svgNode.getAttribute("width"));
  const height = Number(svgNode.getAttribute("height"));
  const header = 44;
  const footer = 8;
  const live = svgNode.querySelectorAll("*");
  const copies = clone.querySelectorAll("*");
  const props = ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "opacity",
    "fill-opacity", "paint-order", "font-family", "font-size", "font-weight", "font-style",
    "text-anchor", "dominant-baseline", "visibility"];
  const drop = [];
  live.forEach((node, i) => {
    if (node.closest(".hover-layer, .row-handles, .row-drop")) {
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
  return new XMLSerializer().serializeToString(clone);
}

/* ------------------------------------------------------------------ Page */

document.addEventListener("DOMContentLoaded", async () => {
  const chartEl = document.getElementById("timelineChart");
  if (!chartEl) return;
  const base = chartEl.dataset.base || "";
  const [offices, elections, metrics, historyData, portraits, handbookData] = await Promise.all(
    ["offices", "elections", "metrics", "history", "portraits", "handbook"].map((name) =>
      fetch(`${base}data/${name}.json`).then((r) => {
        if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
        return r.json();
      }))
  ).catch((error) => {
    chartEl.textContent = `The timeline data didn't load (${error.message}). Try reloading the page.`;
    return [];
  });
  if (!offices) return;
  const data = { offices, elections, metrics, history: historyData, portraits, handbook: handbookData };
  const defaults = {
    from: PRESETS[DEFAULT_PRESET].from,
    to: Math.ceil(NOW_YEAR),
    lanes: DEFAULT_LANES,
    metrics: DEFAULT_METRICS
  };
  let state = decodeState(window.location.hash, defaults);
  /* Old long links (and any other form) are rewritten in the short form at once. */
  const rewritten = encodeState(state, defaults);
  if (window.location.hash.replace(/^#/, "") !== rewritten) {
    window.history.replaceState(null, "", rewritten ? `#${rewritten}` : window.location.pathname + window.location.search);
  }
  let layout = null;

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

  const stateBox = document.getElementById("stateOptions");
  STATES.forEach((code) => {
    const label = document.createElement("label");
    label.className = "chip";
    label.innerHTML = `<input type="checkbox" value="${code}"> <span title="${STATE_NAMES[code]}">${code}</span>`;
    stateBox.appendChild(label);
  });

  const categoryBox = document.getElementById("categoryOptions");
  /* Categories sit under their colour group; a group's dot colour is its events'. */
  const groupOf = categoryGroups(historyData);
  (historyData.groups || [{ id: null, name: "" }]).forEach((group) => {
    const set = document.createElement("fieldset");
    set.className = "metric-group category-group";
    const legend = document.createElement("legend");
    legend.textContent = group.name;
    set.appendChild(legend);
    historyData.categories.filter((c) => (group.id ? c.group === group.id : true)).forEach((category) => {
      const label = document.createElement("label");
      label.className = `chip category-chip category-${groupOf.get(category.id)}`;
      label.innerHTML = `<input type="checkbox" value="${category.id}"> <span>${category.name}</span>`;
      set.appendChild(label);
    });
    categoryBox.appendChild(set);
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

  function syncControls() {
    laneBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.lanes.includes(input.value);
    });
    categoryBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.categories.includes(input.value);
    });
    metricBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.metrics.includes(input.value);
    });
    fromInput.value = state.from < 0 ? Math.round(state.from) : Math.floor(state.from);
    toInput.value = Math.round(state.to);
    document.querySelectorAll("[data-preset]").forEach((button) => {
      const preset = PRESETS[button.dataset.preset];
      button.setAttribute("aria-pressed", String(preset.from === state.from && state.to === defaults.to));
    });
    document.getElementById("categoryRow").hidden = !state.lanes.includes("events");
    stateBox.querySelectorAll("input").forEach((input) => {
      input.checked = state.premierStates.includes(input.value);
    });
    document.getElementById("premierRow").hidden = !state.lanes.includes("premier");
    renderCustomList();
    const removedRow = document.getElementById("removedRow");
    removedRow.hidden = !state.removed.length;
    /* What the folded sections hold, shown on their toggles. */
    const lanesOn = LANES.filter((l) => state.lanes.includes(l.id)).length;
    document.getElementById("laneSummary").textContent = `${lanesOn} on`;
    document.getElementById("metricSummary").textContent = state.metrics.length ? `${state.metrics.length} on` : "none";
    document.getElementById("removedCount").textContent = state.removed.length === 1
      ? "1 event or war removed from the chart."
      : `${state.removed.length} events and wars removed from the chart.`;
  }

  /* Your events: the form adds one, the list shows them with a remove button. */
  const customList = document.getElementById("customList");
  const customStatus = document.getElementById("customStatus");
  function renderCustomList() {
    customList.textContent = "";
    (state.custom || []).forEach((event, i) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = `${event.title}, ${formatDate(event.date)}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button-ghost";
      remove.dataset.mine = String(i);
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${event.title}`);
      li.append(text, remove);
      customList.appendChild(li);
    });
  }
  function removeCustom(index) {
    update({ custom: state.custom.filter((_, i) => i !== index) });
  }
  customList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-mine]");
    if (button) removeCustom(Number(button.dataset.mine));
  });
  document.getElementById("customForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const field = (id) => document.getElementById(id);
    const raw = { title: field("customTitle").value, date: field("customDate").value,
      note: field("customNote").value, url: field("customUrl").value };
    if (!raw.title.trim()) {
      customStatus.textContent = "Give it a name.";
      return field("customTitle").focus();
    }
    const added = cleanCustomEvent(raw);
    if (!added) {
      customStatus.textContent = "Couldn't read that date. Try 1975, 11/1975, 11/11/1975 or -40000.";
      return field("customDate").focus();
    }
    if ((state.custom || []).length >= CUSTOM_LIMITS.count) {
      customStatus.textContent = `That's the most a link can hold (${CUSTOM_LIMITS.count}).`;
      return null;
    }
    const year = toYear(added.date);
    const changes = { custom: [...(state.custom || []), added] };
    if (!state.lanes.includes("events")) changes.lanes = [...state.lanes, "events"];
    /* Widen the view if the new event is outside it, so it shows straight away. */
    if (year < state.from) changes.from = Math.floor(year);
    if (year > state.to) changes.to = Math.ceil(year);
    update(changes);
    customStatus.textContent = `Added ${added.title}.`;
    ["customTitle", "customDate", "customNote", "customUrl"].forEach((id) => { field(id).value = ""; });
    field("customTitle").focus();
    return null;
  });

  function update(changes = {}) {
    state = { ...state, ...changes };
    /* The default view is the bare address, with no "#" at all. */
    const hash = encodeState(state, defaults);
    window.history.replaceState(null, "", hash ? `#${hash}` : window.location.pathname + window.location.search);
    syncControls();
    render();
  }

  function render() {
    const compact = isCompact(chartEl.clientWidth);
    const width = compact ? chartEl.clientWidth : Math.max(COMPACT_WIDTH, chartEl.clientWidth);
    chartEl.classList.toggle("compact", compact);
    layout = drawTimeline(svgNode, data, state, width, { compact });
    /* Marks are numbered afresh on each draw, so a shown mark is gone. */
    if (shownMark !== null) closeReadout();
    attachHover();
    attachBrush();
    attachReorder();
    drawOverview(compact);
    /* A hover line placed by touch stays put through a pan or zoom. */
    if (pinnedYear !== null) {
      if (pinnedYear >= state.from && pinnedYear <= state.to) placeLine(pinnedYear);
      else closeReadout();
    }
  }

  /* The earliest and latest years the chart can show. */
  const LIMITS = [DEEP_START, defaults.to];

  /* While a finger pans or zooms, the chart is redrawn once a frame without
     touching the link; the link catches up when the finger lifts. */
  let pendingRange = null;
  let frame = 0;
  function preview(range) {
    pendingRange = range;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      state = { ...state, ...pendingRange };
      syncControls();
      render();
    });
  }
  function commitRange() {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
      if (pendingRange) state = { ...state, ...pendingRange };
    }
    pendingRange = null;
    /* Whole years, as the link and the year boxes have them. */
    const from = Math.round(state.from);
    update({ from, to: Math.max(from + 1, Math.round(state.to)) });
  }

  /* The strip above a compact chart: the whole of time, with a window on the part in
     view. Drag the window to move it, or its edges to zoom. */
  const overview = document.getElementById("timelineOverview");
  const touchHint = document.getElementById("touchHint");
  let overviewScale = null;
  function drawOverview(compact) {
    /* An svg has no `hidden` property, only the attribute. */
    overview.toggleAttribute("hidden", !compact);
    touchHint.hidden = !compact;
    if (!compact) return;
    const w = chartEl.clientWidth;
    const h = 40;
    overviewScale = timeScale(LIMITS[0], LIMITS[1], 12, w - 12);
    const g = d3.select(overview).attr("width", w).attr("height", h).attr("viewBox", `0 0 ${w} ${h}`);
    g.selectAll("*").remove();
    const track = 18;
    g.append("rect").attr("class", "overview-track").attr("x", 12).attr("y", track).attr("width", w - 24)
      .attr("height", 12).attr("rx", 3);
    /* Prime ministers' party colours, so the strip has landmarks. */
    data.offices.prime_ministers.terms.forEach((term) => {
      const [a, b] = span(term);
      const left = overviewScale(a);
      g.append("rect").attr("x", left).attr("y", track).attr("width", Math.max(0.5, overviewScale(b) - left))
        .attr("height", 12).attr("fill", partyColour(term));
    });
    [[-63000, "Deep time"], [1788, "1788"], [1901, "1901"], [1950, "1950"], [2000, "2000"]].forEach(([year, text]) => {
      g.append("text").attr("class", "overview-tick").attr("x", overviewScale(year)).attr("y", 11)
        .attr("text-anchor", year < 0 ? "start" : "middle").text(text);
    });
    const left = overviewScale(state.from);
    const right = Math.max(left + 8, overviewScale(state.to));
    g.append("rect").attr("class", "overview-window").attr("x", left - 2).attr("y", track - 4)
      .attr("width", right - left + 4).attr("height", 20).attr("rx", 4);
    [left - 2, right + 2].forEach((ex) => {
      g.append("line").attr("class", "overview-edge").attr("x1", ex).attr("x2", ex)
        .attr("y1", track - 1).attr("y2", track + 13);
    });
  }
  let overviewGrab = null;
  overview.addEventListener("pointerdown", (event) => {
    if (!overviewScale) return;
    event.preventDefault();
    overview.setPointerCapture(event.pointerId);
    const [px] = d3.pointer(event, overview);
    const left = overviewScale(state.from);
    const right = overviewScale(state.to);
    let part = "move";
    if (right - left >= 28 && Math.abs(px - left) <= 14) part = "left";
    else if (right - left >= 28 && Math.abs(px - right) <= 14) part = "right";
    else if (px < left - 14 || px > right + 14) {
      /* Outside the window: the window jumps there first. */
      state = { ...state, ...overviewDrag(overviewScale, "move", state.from, state.to, px - (left + right) / 2) };
      render();
    }
    overviewGrab = { part, x: px, from: state.from, to: state.to };
  });
  overview.addEventListener("pointermove", (event) => {
    if (!overviewGrab) return;
    const [px] = d3.pointer(event, overview);
    preview(overviewDrag(overviewScale, overviewGrab.part, overviewGrab.from, overviewGrab.to, px - overviewGrab.x));
  });
  const letGoOverview = () => {
    if (!overviewGrab) return;
    overviewGrab = null;
    commitRange();
  };
  overview.addEventListener("pointerup", letGoOverview);
  overview.addEventListener("pointercancel", letGoOverview);

  /* The readout. With a mouse it follows the pointer; with touch it's docked to the
     bottom of the screen, so a finger never covers it. */
  let crosshair = null;
  let pinnedYear = null;
  let shownMark = null;
  const yearAt = (px) => {
    let a = state.from;
    let b = state.to;
    for (let i = 0; i < 50; i += 1) {
      const mid = (a + b) / 2;
      if (layout.x(mid) < px) a = mid; else b = mid;
    }
    return Math.max(state.from, Math.min(state.to, (a + b) / 2));
  };
  function dock(on) {
    tooltip.classList.toggle("docked", on);
    if (on) {
      tooltip.style.left = "";
      tooltip.style.top = "";
    }
  }
  function closeReadout() {
    pinnedYear = null;
    shownMark = null;
    if (crosshair) crosshair.style("display", "none");
    tooltip.hidden = true;
    dock(false);
  }
  /* The docked readout's own controls: close, and for a mark, open or remove it. */
  function readoutActions(mark) {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "readout-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", closeReadout);
    tooltip.prepend(close);
    if (!mark) return;
    const row = document.createElement("div");
    row.className = "readout-actions";
    if (mark.dataset.href) {
      const open = document.createElement("a");
      open.className = "button button-secondary";
      open.href = mark.dataset.href;
      open.target = "_blank";
      open.rel = "noopener";
      open.textContent = /wikipedia\.org/.test(mark.dataset.href) ? "Open on Wikipedia" : "Open link";
      row.appendChild(open);
    }
    if (mark.dataset.remove) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button-ghost";
      remove.textContent = "Remove from chart";
      const id = mark.dataset.remove;
      remove.addEventListener("click", () => removeItem(id));
      row.appendChild(remove);
    }
    if (row.childNodes.length) tooltip.appendChild(row);
  }
  /* Touch: the line at `year`, and what was going on then, in the docked readout. */
  function placeLine(year) {
    pinnedYear = year;
    shownMark = null;
    const px = layout.x(year);
    crosshair.attr("x1", px).attr("x2", px).style("display", null);
    fillReadout(null, year);
    dock(true);
    readoutActions(null);
    tooltip.hidden = false;
  }
  /* Touch: a tapped mark's details in the docked readout. */
  function showMark(mark) {
    pinnedYear = null;
    shownMark = Number(mark.dataset.tip);
    crosshair.style("display", "none");
    fillReadout(mark, null, true);
    dock(true);
    readoutActions(mark);
    tooltip.hidden = false;
  }

  /* Fill the readout with a mark's details, or with what was going on in `year`.
     `touch` drops the "click to read more" line: the docked readout has a button. */
  function fillReadout(mark, year, touch = false) {
    tooltip.innerHTML = "";
    const heading = document.createElement("strong");
    tooltip.appendChild(heading);
    tooltip.classList.remove("has-portrait");
    if (mark) {
      const detail = layout.tips[Number(mark.dataset.tip)];
      heading.textContent = detail.heading;
      if (detail.tag) {
        const tag = document.createElement("em");
        tag.className = `tooltip-tag${detail.tagKind ? ` tag-${detail.tagKind}` : ""}`;
        tag.textContent = detail.tag;
        heading.prepend(tag);
      }
      const body = document.createElement("div");
      /* The "click to read more" line goes last, after any stats or seat bars. */
      const last = detail.lines.length && /^Click/.test(detail.lines[detail.lines.length - 1])
        ? detail.lines[detail.lines.length - 1] : null;
      detail.lines.filter((line) => line !== last).forEach((line) => {
        const row = document.createElement("div");
        row.textContent = line;
        body.appendChild(row);
      });
      if (detail.stats) {
        const stats = document.createElement("dl");
        stats.className = "tooltip-stats";
        detail.stats.forEach(([label, value]) => {
          const dt = document.createElement("dt");
          dt.textContent = label;
          const dd = document.createElement("dd");
          dd.textContent = value;
          stats.append(dt, dd);
        });
        body.appendChild(stats);
      }
      (detail.bars || []).forEach((bar) => body.appendChild(seatBarElement(bar)));
      if (detail.chips && detail.chips.length) {
        const chips = document.createElement("div");
        chips.className = "tooltip-chips";
        detail.chips.forEach((label) => {
          const chip = document.createElement("span");
          chip.textContent = label;
          chips.appendChild(chip);
        });
        body.appendChild(chips);
      }
      if (last && !touch) {
        const row = document.createElement("div");
        row.className = "tooltip-click";
        row.textContent = last;
        body.appendChild(row);
      }
      if (detail.image) {
        tooltip.classList.add("has-portrait");
        const img = document.createElement("img");
        img.src = `${base}${detail.image.src}`;
        img.alt = "";
        img.width = detail.image.wide ? 96 : 64;
        img.height = detail.image.wide || detail.image.logo ? 64 : 80;
        if (detail.image.wide) img.className = detail.image.contain ? "wide contain" : "wide";
        if (detail.image.logo) img.className = "logo";
        const credit = document.createElement("small");
        credit.className = "portrait-credit";
        credit.textContent = `${detail.image.logo ? "Logo" : "Picture"}: ${detail.image.credit}`;
        const wrap = document.createElement("div");
        wrap.className = "tooltip-person";
        wrap.append(img, body);
        tooltip.append(wrap, credit);
      } else {
        tooltip.append(...body.childNodes);
      }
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
  }

  function attachHover() {
    const svg = d3.select(svgNode);
    const hover = svg.append("g").attr("class", "hover-layer");
    crosshair = hover.append("line").attr("class", "crosshair")
      .attr("y1", layout.top).attr("y2", layout.bottom).style("display", "none");
    svg.on("pointermove", (event) => {
      /* Touch has its own handling (attachTouch). */
      if (event.pointerType === "touch") return;
      const [px, py] = d3.pointer(event, svgNode);
      if (px < layout.x0 || px > layout.x1 || py < layout.top || py > layout.bottom) {
        crosshair.style("display", "none");
        tooltip.hidden = true;
        return;
      }
      const year = yearAt(px);
      crosshair.attr("x1", px).attr("x2", px).style("display", null);
      const mark = event.target.closest && event.target.closest("[data-tip]");
      pinnedYear = null;
      shownMark = null;
      dock(false);
      fillReadout(mark, year);
      tooltip.hidden = false;
      /* Placed against the window, not the chart, so a short chart (one lane, say)
         can't clip it. It flips left near the right edge and above the cursor
         near the bottom. */
      const flip = event.clientX + 14 + tooltip.offsetWidth > window.innerWidth - 8;
      tooltip.style.left = `${Math.max(8, flip ? event.clientX - tooltip.offsetWidth - 14 : event.clientX + 14)}px`;
      const below = event.clientY + 12 + tooltip.offsetHeight <= window.innerHeight - 8;
      tooltip.style.top = `${below ? event.clientY + 12 : Math.max(8, event.clientY - tooltip.offsetHeight - 12)}px`;
    });
    svg.on("pointerleave", (event) => {
      if (event.pointerType === "touch" || tooltip.classList.contains("docked")) return;
      crosshair.style("display", "none");
      tooltip.hidden = true;
    });
  }
  /* A tooltip fixed to the window would float off its mark on scroll (the docked
     one stays). Added once, not on every draw. */
  window.addEventListener("scroll", () => {
    if (!tooltip.classList.contains("docked")) tooltip.hidden = true;
  }, { passive: true });

  /* Whether the last press was a finger: a tapped mark then shows before it opens. */
  let lastTouch = false;
  svgNode.addEventListener("pointerdown", (event) => {
    lastTouch = event.pointerType === "touch";
  }, true);

  /* Touch on the chart. A swipe up or down scrolls the page as usual. A sideways
     swipe moves along the timeline and two fingers pinch to zoom. Hold still for a
     moment and the hover line follows the finger without the page moving; it stays
     where it's let go. A tap on a mark shows its details, with a button to open
     it, and a tap on empty space clears the line. */
  function attachTouch() {
    const fingers = new Map();
    let gesture = null;
    const svgX = (event) => d3.pointer(event, svgNode)[0];
    const begin = (mode) => {
      gesture.mode = mode;
      clearTimeout(gesture.timer);
    };
    const scrubAt = (event) => {
      placeLine(yearAt(Math.max(layout.x0, Math.min(layout.x1, svgX(event)))));
    };
    svgNode.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch") return;
      if (event.target.closest(".row-handle, .brush")) return;
      /* A first finger starts afresh: a finger whose lift never arrived (Safari
         loses it if the chart redrew under it) mustn't turn this into a pinch. */
      if (event.isPrimary) {
        if (gesture) clearTimeout(gesture.timer);
        fingers.clear();
        gesture = null;
      }
      /* The svg itself gets the rest of this finger's events, so a redraw (a pan
         redraws every frame) can't take them away with the element it landed on. */
      try {
        svgNode.setPointerCapture(event.pointerId);
      } catch {
        /* Lifted already. */
      }
      fingers.set(event.pointerId, svgX(event));
      if (fingers.size === 2 && gesture && gesture.mode !== "scroll") {
        gesture.starts = [...fingers.values()];
        gesture.scale = layout.x.copy();
        gesture.x0 = layout.x0;
        gesture.x1 = layout.x1;
        begin("pinch");
        return;
      }
      if (fingers.size > 1) return;
      gesture = { mode: "pending", sx: event.clientX, sy: event.clientY, startX: svgX(event),
        scale: layout.x.copy(), x0: layout.x0, x1: layout.x1, last: event, target: event.target };
      gesture.timer = setTimeout(() => {
        if (!gesture || gesture.mode !== "pending") return;
        begin("scrub");
        if (navigator.vibrate) navigator.vibrate(10);
        scrubAt(gesture.last);
      }, HOLD_MS);
    });
    svgNode.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "touch" || !gesture || !fingers.has(event.pointerId)) return;
      fingers.set(event.pointerId, svgX(event));
      gesture.last = event;
      if (gesture.mode === "pending") {
        const kind = classifyTouch(event.clientX - gesture.sx, event.clientY - gesture.sy);
        if (kind === "pending") return;
        begin(kind);
      }
      if (gesture.mode === "scrub") {
        scrubAt(event);
      } else if (gesture.mode === "pan") {
        preview(gestureRange(gesture.scale, gesture.x0, gesture.x1, 1, svgX(event) - gesture.startX, ...LIMITS));
      } else if (gesture.mode === "pinch" && fingers.size >= 2) {
        const { k, shift } = pinchTransform(gesture.starts, [...fingers.values()].slice(0, 2));
        preview(gestureRange(gesture.scale, gesture.x0, gesture.x1, k, shift, ...LIMITS));
      }
    });
    const lift = (event) => {
      if (event.pointerType !== "touch" || !fingers.has(event.pointerId)) return;
      fingers.delete(event.pointerId);
      if (!gesture) return;
      if (event.type === "pointercancel" && gesture.mode !== "pan" && gesture.mode !== "pinch") {
        /* The page took the swipe as a scroll. */
        clearTimeout(gesture.timer);
        gesture.mode = "scroll";
      }
      if (fingers.size) return;
      clearTimeout(gesture.timer);
      if (gesture.mode === "pan" || gesture.mode === "pinch") commitRange();
      if (gesture.mode === "pending" && event.type === "pointerup") tap(gesture.target);
      gesture = null;
    };
    /* A tap on a mark shows it (its readout has the button that opens it), and a
       tap elsewhere clears the readout. `target` is where the finger landed: with the finger's events
       sent to the svg, the click that follows would only name the svg. */
    const tap = (target) => {
      if (!target.isConnected) return;
      const link = target.closest("a");
      if (link) {
        window.open(link.getAttribute("href"), "_blank", "noopener");
        return;
      }
      const mark = target.closest("[data-tip]");
      if (mark) showMark(mark);
      else closeReadout();
    };
    svgNode.addEventListener("pointerup", lift);
    svgNode.addEventListener("pointercancel", lift);
    /* The page mustn't scroll under a held line, a pan or a pinch, and once a swipe
       is under way only a touch event can stop it. */
    svgNode.addEventListener("touchmove", (event) => {
      if (gesture && ["scrub", "pan", "pinch"].includes(gesture.mode) && event.cancelable) event.preventDefault();
    }, { passive: false });
    /* A long press would otherwise bring up the browser's menu. */
    svgNode.addEventListener("contextmenu", (event) => {
      if (lastTouch) event.preventDefault();
    });
    /* Taps are handled on lift (above), so the click a finger makes is dropped
       before the mouse's click handler would open the mark. */
    svgNode.addEventListener("click", (event) => {
      if (!lastTouch) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  attachTouch();

  /* A chamber's seats as one bar split by party, with a mark at a majority. */
  function seatBarElement(bar) {
    const wrap = document.createElement("div");
    wrap.className = "seat-bar";
    const title = document.createElement("div");
    title.className = "seat-bar-title";
    title.textContent = `${bar.label}: ${bar.total} seats`;
    const track = document.createElement("div");
    track.className = "seat-bar-track";
    bar.parties.forEach((party) => {
      const part = document.createElement("i");
      part.style.width = `${(party.count / bar.total) * 100}%`;
      part.style.background = party.colour || NO_PARTY;
      part.title = `${party.name} ${party.count}`;
      track.appendChild(part);
    });
    const majority = document.createElement("b");
    majority.style.left = "50%";
    track.appendChild(majority);
    const key = document.createElement("div");
    key.className = "seat-bar-key";
    const named = bar.parties.filter((party, i) => i < 4 && party.count > 1);
    const others = bar.total - named.reduce((sum, party) => sum + party.count, 0);
    key.textContent = [...named.map((party) => `${party.name} ${party.count}`), others ? `others ${others}` : null]
      .filter(Boolean).join(" · ");
    wrap.append(title, track, key);
    return wrap;
  }

  /* Drag a row's label up or down to move the row. */
  function attachReorder() {
    const svg = d3.select(svgNode);
    const keys = layout.rows.map((r) => r.key);
    const handles = svg.append("g").attr("class", "row-handles");
    const marker = svg.append("line").attr("class", "row-drop").attr("x1", 4).attr("x2", layout.x1)
      .style("display", "none");
    const targetFor = (py, key) => {
      const next = layout.rows.find((r) => r.key !== key && py < (r.top + r.bottom) / 2);
      return next ? next.key : null;
    };
    layout.rows.forEach((row) => {
      const handle = handles.append("g").attr("class", "row-handle")
        .attr("aria-label", "Drag to move this row");
      if (layout.compact) {
        /* Only the grip, so a swipe on a row's name still scrolls the page. */
        handle.append("rect").attr("x", 0).attr("y", row.nameY - 12).attr("width", 12).attr("height", 24);
        handle.append("text").attr("class", "row-grip").attr("x", 1).attr("y", row.nameY).attr("dy", "0.35em")
          .text("⋮⋮");
      } else {
        handle.append("rect").attr("x", 0).attr("y", row.top).attr("width", layout.x0 - 12)
          .attr("height", Math.max(12, row.bottom - row.top - 6));
        handle.append("text").attr("class", "row-grip").attr("x", 2).attr("y", row.top + 11).text("⋮⋮");
      }
      handle.call(d3.drag()
        .on("start", () => handle.classed("dragging", true))
        .on("drag", (event) => {
          const before = targetFor(event.y, row.key);
          const at = before ? layout.rows.find((r) => r.key === before).top - 4 : layout.bottom - 4;
          marker.attr("y1", at).attr("y2", at).style("display", null);
          handle.attr("transform", `translate(0,${event.y - (row.top + row.bottom) / 2})`);
        })
        .on("end", (event) => {
          marker.style("display", "none");
          handle.classed("dragging", false).attr("transform", null);
          const order = moveRow(keys, row.key, targetFor(event.y, row.key));
          if (order.join() !== keys.join()) update({ order });
        }));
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

  /* Downloads are always the full-width chart, even from a phone: it's drawn wide
     for a moment, copied, and put back before the screen repaints. */
  function wideSvg() {
    if (!layout.compact) return exportableSvg(svgNode, exportTitle());
    drawTimeline(svgNode, data, state, 1200);
    const text = exportableSvg(svgNode, exportTitle());
    render();
    return text;
  }

  document.getElementById("exportSvg").addEventListener("click", () => {
    const text = wideSvg();
    download(new Blob([text], { type: "image/svg+xml" }), "history-chart.svg");
  });

  document.getElementById("exportPng").addEventListener("click", () => {
    const text = wideSvg();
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

  /* Phones: open and close the Lanes and Graphs settings. */
  document.querySelectorAll(".collapse-toggle").forEach((toggle) => {
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      document.getElementById(toggle.getAttribute("aria-controls")).classList.toggle("open", open);
      toggle.querySelector(".collapse-word").textContent = open ? "Hide" : "Show";
    });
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
    categories: [...categoryBox.querySelectorAll("input:checked")].map((i) => i.value)
  }));
  metricBox.addEventListener("change", (event) => {
    const id = event.target.value;
    const next = event.target.checked
      ? [...state.metrics.filter((m) => m !== id), id]
      : state.metrics.filter((m) => m !== id);
    update({ metrics: next });
  });
  stateBox.addEventListener("change", () => {
    update({ premierStates: [...stateBox.querySelectorAll("input:checked")].map((i) => i.value) });
  });
  document.getElementById("restoreRemoved").addEventListener("click", () => update({ removed: [] }));
  /* Marks open their Wikipedia article; events and wars can also be removed. */
  const removeButton = document.getElementById("removeMark");
  let removeTarget = null;
  let hideTimer = null;
  const removeItem = (id) => {
    clearTimeout(hideTimer);
    removeButton.hidden = true;
    tooltip.hidden = true;
    if (/^mine-\d+$/.test(id)) return removeCustom(Number(id.slice(5)));
    return update({ removed: [...new Set([...state.removed, id])] });
  };
  svgNode.addEventListener("click", (event) => {
    const mark = event.target.closest("[data-href]");
    if (mark) window.open(mark.dataset.href, "_blank", "noopener");
  });
  svgNode.addEventListener("keydown", (event) => {
    const mark = event.target.closest("[data-href], [data-remove]");
    if (!mark) return;
    if ((event.key === "Enter" || event.key === " ") && mark.dataset.href) {
      event.preventDefault();
      window.open(mark.dataset.href, "_blank", "noopener");
    } else if ((event.key === "Delete" || event.key === "Backspace") && mark.dataset.remove) {
      event.preventDefault();
      removeItem(mark.dataset.remove);
    }
  });
  /* The × sits just outside the mark, so hide it after a moment rather than as soon
     as the pointer leaves the mark: that leaves time to reach it. */
  const keepRemove = () => clearTimeout(hideTimer);
  const hideRemoveSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { removeButton.hidden = true; }, 600);
  };
  svgNode.addEventListener("pointerover", (event) => {
    const mark = event.target.closest("[data-remove]");
    if (!mark) return;
    keepRemove();
    removeTarget = mark.dataset.remove;
    const box = mark.getBoundingClientRect();
    const chart = chartEl.getBoundingClientRect();
    removeButton.style.left = `${box.left - chart.left + chartEl.scrollLeft - 22}px`;
    removeButton.style.top = `${box.top - chart.top + box.height / 2 - 9}px`;
    removeButton.setAttribute("aria-label", `Remove ${mark.getAttribute("aria-label")} from the chart`);
    removeButton.hidden = false;
  });
  svgNode.addEventListener("pointerout", (event) => {
    const mark = event.target.closest("[data-remove]");
    if (mark && !mark.contains(event.relatedTarget) && !removeButton.contains(event.relatedTarget)) {
      hideRemoveSoon();
    }
  });
  removeButton.addEventListener("pointerenter", keepRemove);
  removeButton.addEventListener("pointerleave", hideRemoveSoon);
  removeButton.addEventListener("click", () => removeTarget && removeItem(removeTarget));
  /* Only a change of width needs a redraw. A phone's address bar showing and hiding
     as the page scrolls changes the height alone, and a redraw then, under a finger,
     would take away the element the finger landed on. */
  let resizeTimer = null;
  let drawnWidth = chartEl.clientWidth;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (chartEl.clientWidth === drawnWidth) return;
      drawnWidth = chartEl.clientWidth;
      render();
    }, 150);
  });
  window.addEventListener("hashchange", () => {
    state = decodeState(window.location.hash, defaults);
    syncControls();
    render();
  });

  syncControls();
  render();
});

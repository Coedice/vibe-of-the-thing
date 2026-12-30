import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadScript } from "./load-script.mjs";

const at = loadScript("history-chart/script.js");
const read = (name) => JSON.parse(readFileSync(new URL(`../history-chart/data/${name}.json`, import.meta.url), "utf8"));
const offices = read("offices");
const elections = read("elections");
const metrics = read("metrics");
const history = read("history");
const portraits = read("portraits");
const handbook = read("handbook");

test("toYear reads days, months, years and years before the common era", () => {
  assert.equal(at.toYear("1901-01-01"), 1901);
  assert.ok(Math.abs(at.toYear("1901-07-02") - 1901.5) < 0.01);
  assert.ok(Math.abs(at.toYear("1851-05") - (1851 + 4.5 / 12)) < 1e-9);
  assert.equal(at.toYear("1606"), 1606.5);
  assert.equal(at.toYear("-63000"), -63000);
  assert.throws(() => at.toYear("May 1851"));
});

test("formatDate and formatYear", () => {
  assert.equal(at.formatDate("1975-11-11"), "11 November 1975");
  assert.equal(at.formatDate("1851-05"), "May 1851");
  assert.equal(at.formatDate(null), "now");
  assert.equal(at.formatYear(-63000), "65,000 years ago");
  assert.equal(at.formatYear(1901.4), "1901");
});

test("termAt finds who was in office", () => {
  const pms = offices.prime_ministers.terms;
  assert.equal(at.termAt(pms, at.toYear("1975-11-10")).name, "Gough Whitlam");
  assert.equal(at.termAt(pms, at.toYear("1975-11-12")).name, "Malcolm Fraser");
  assert.equal(at.termAt(pms, 1900), null);
  /* Hughes's party changed during his term. */
  assert.equal(at.termAt(pms, at.toYear("1916-06-01")).party, "Labor");
  assert.equal(at.termAt(pms, at.toYear("1920-06-01")).party, "Nationalist");
});

test("valueAt leaves gaps as gaps", () => {
  const data = [[2000, 1], [2001, 2], [2010, 3]];
  assert.deepEqual([...at.valueAt(data, 2001.4)], [2001, 2]);
  assert.equal(at.valueAt(data, 2005), null);
  assert.equal(at.valueAt(data, 1999), null);
});

test("segments break the line at gaps in the data", () => {
  const decades = [[1886, 47], [1896, 51], [1906, 55], [1921.5, 59], [1960, 67], [1961, 67.5], [1962, 67.8]];
  const parts = at.segments(decades);
  assert.ok(parts.length >= 2);
  assert.equal(parts.flat().length, decades.length);
});

test("duration and ordinal describe terms and parliaments", () => {
  assert.equal(at.duration({ start: "1975-11-11", end: "1983-03-11" }), "7 years, 120 days");
  assert.equal(at.duration({ start: "1921-12-20", end: "1921-12-20" }), "0 days");
  assert.equal(at.duration({ start: "2000-01-01", end: "2001-01-01" }), "1 year");
  assert.deepEqual([1, 2, 3, 11, 12, 13, 21, 22, 23, 48].map(at.ordinal),
    ["1st", "2nd", "3rd", "11th", "12th", "13th", "21st", "22nd", "23rd", "48th"]);
});

test("partiesIn lists each party once and tells reused names apart", () => {
  const parties = at.partiesIn([
    { party: "Liberal", colour: "#8CB4D2", start: "1909-06-02" },
    { party: "Labor", colour: "#E03A40", start: "1910-04-29" },
    { party: "Liberal", colour: "#8CB4D2", start: "1913-06-24" },
    { party: "Liberal", colour: "#1C4F9C", start: "1949-12-19" }
  ]);
  assert.deepEqual([...parties.map((p) => p.label)], ["1909 Liberal", "Labor", "Liberal"],
    "today's party keeps the name, an older one gets its year in front");
});

test("wrapToWidth breaks labels at spaces by measured width", () => {
  const measure = (text) => text.length * 7;
  assert.deepEqual([...at.wrapToWidth("Human Development Index", 110, [12, 600], measure)],
    ["Human", "Development", "Index"]);
  assert.deepEqual([...at.wrapToWidth("Human Development Index", 130, [12, 600], measure)],
    ["Human Development", "Index"]);
  assert.deepEqual([...at.wrapToWidth("Life expectancy at birth", 120, [12, 600], measure)],
    ["Life expectancy", "at birth"]);
  assert.deepEqual([...at.wrapToWidth("Inflation", 130, [12, 600], measure)], ["Inflation"]);
  assert.deepEqual([...at.wrapToWidth("", 130)], []);
});

test("labelGutter leaves room for every label and its axis numbers", () => {
  const measure = (text, size = 11) => String(text).length * size * 0.6;
  /* Nothing long: the usual width. */
  assert.equal(at.labelGutter([{ title: "Population", sub: "million people", ticks: ["0", "10", "20"] }], measure), 150);
  /* A long word plus wide axis numbers widens the column so neither overlaps. */
  const wide = at.labelGutter([{ title: "Greenhouse gas emissions", sub: "million tonnes CO2-e a year",
    ticks: ["400,000,000"] }], measure);
  assert.ok(wide > 150);
  const room = wide - 12 - 10 - measure("400,000,000", 10) - 6;
  assert.ok(measure("Greenhouse", 12) <= room && measure("million", 11) <= room);
  /* Lanes keep their title and note on one line each. */
  const lane = at.labelGutter([{ title: "Royal commissions", sub: "letters patent to final report and beyond" }], measure);
  assert.ok(lane >= 12 + measure("letters patent to final report and beyond", 11) + 10 || lane === 220);
  /* Capped: past the max, labels wrap instead. */
  assert.equal(at.labelGutter([{ title: "x".repeat(80) }], measure, 150, 200), 200);
});

test("packRows puts overlapping spans on separate rows", () => {
  assert.deepEqual([...at.packRows([[0, 10], [5, 15], [12, 18], [20, 30]], 1)], [0, 1, 0, 0]);
  assert.deepEqual([...at.packRows([[0, 10], [2, 4], [3, 6]], 0)], [0, 1, 2]);
});

test("share state round-trips and rejects nonsense", () => {
  const defaults = { from: 1895, to: 2027, lanes: ["pm"], metrics: ["unemployment"] };
  const state = {
    from: -65000, to: 2000, lanes: ["pm", "events", "premier"], metrics: ["inflation", "population"],
    premierStates: ["NSW", "QLD"], removed: [at.shortId("eureka-stockade")], categories: ["culture", "war"]
  };
  const back = at.decodeState(`#${at.encodeState(state)}`, defaults);
  assert.equal(back.from, -65000);
  assert.equal(back.to, 2000);
  assert.deepEqual([...back.lanes].sort(), [...state.lanes].sort());
  assert.deepEqual([...back.metrics], state.metrics);
  assert.deepEqual([...back.premierStates], ["NSW", "QLD"]);
  assert.deepEqual([...back.removed], [at.shortId("eureka-stockade")]);
  assert.deepEqual([...back.categories], ["culture", "war"]);
  assert.ok(!("shade" in back), "graph shading is gone");
  const bad = at.decodeState("#from=3000&to=1000&lanes=pm,bogus&state=XX", defaults);
  assert.equal(bad.from, 1895);
  assert.deepEqual([...bad.lanes], ["pm"]);
  assert.deepEqual([...bad.premierStates], [], "nonsense states mean none picked");
  const old = at.decodeState("#lanes=pm,premier&state=WA", defaults);
  assert.deepEqual([...old.premierStates], ["WA"], "older links named one state");
  assert.equal(at.decodeState("", defaults).from, 1895);
});

test("panelsFor groups men's and women's life expectancy on one panel", () => {
  const panels = at.panelsFor(metrics.metrics, ["life-expectancy", "inflation"]);
  assert.deepEqual([...panels.map((p) => p.id)], ["life-expectancy", "inflation"]);
  assert.deepEqual([...panels[0].series.map((s) => s.series)], ["Men", "Women"]);
});

test("party colours come from the data, with readable text on each", () => {
  assert.equal(at.partyColour({ colour: "#E03A40" }), "#E03A40");
  assert.equal(at.partyColour({}), "#7b8494");
  assert.equal(at.textOn("#FFD425"), "#1d2433", "dark text on Free Trade yellow");
  assert.equal(at.textOn("#1C4F9C"), "#ffffff", "white text on Liberal blue");
});

/* Data checks: the build script validates as it writes, and these keep hand edits honest. */

function checkTerms(terms, label) {
  for (const term of terms) {
    assert.ok(term.name, `${label}: unnamed term`);
    assert.ok(!term.end || term.end >= term.start, `${label}: ${term.name} ends before it starts`);
  }
  for (let i = 1; i < terms.length; i += 1) {
    assert.ok(terms[i].start >= terms[i - 1].end, `${label}: ${terms[i].name} overlaps ${terms[i - 1].name}`);
  }
  assert.equal(terms[terms.length - 1].end, null, `${label}: nobody in office now`);
}

test("office terms run in order without overlapping", () => {
  checkTerms(offices.prime_ministers.terms, "PMs");
  checkTerms(offices.governors_general.terms, "G-Gs");
  checkTerms(history.monarchs, "Monarchs");
  for (const [state, premiers] of Object.entries(offices.premiers)) checkTerms(premiers.terms, state);
  assert.equal(offices.prime_ministers.terms[0].name, "Edmund Barton");
  assert.deepEqual(Object.keys(offices.premiers).sort(), ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"]);
  assert.equal(offices.premiers.ACT.terms[0].name, "Rosemary Follett");
  assert.equal(offices.premiers.NT.terms[0].party, "Country Liberal");
  assert.equal(at.leaderTitle("NT"), "Chief Minister");
  assert.equal(at.leaderTitle("VIC"), "Premier");
});

test("every prime minister and premier has a party and a colour", () => {
  const terms = [offices.prime_ministers, ...Object.values(offices.premiers)].flatMap((o) => o.terms);
  for (const term of terms) {
    assert.ok(term.party, `${term.name} has no party`);
    assert.match(term.colour, /^#[0-9A-F]{6}$/, `${term.name} has no colour`);
  }
  const pm = (name) => offices.prime_ministers.terms.find((t) => t.name === name);
  assert.equal(pm("Anthony Albanese").colour, "#E03A40");
  assert.equal(pm("Edmund Barton").colour, "#3198FF", "Protectionist");
  assert.equal(pm("George Reid").colour, "#FFD425", "Free Trade");
});

test("elections are in order and their seats add up", () => {
  const list = elections.elections;
  assert.ok(list.length >= 48);
  assert.equal(list[0].date, "1901-03-30");
  for (let i = 1; i < list.length; i += 1) assert.ok(list[i].date > list[i - 1].date);
  list.forEach((e, i) => assert.equal(e.parliament, i + 1, `${e.date} is parliament ${i + 1}`));
  for (const e of list) {
    assert.ok(e.winner.name && e.winner.party);
    if (e.seats) {
      assert.equal(e.seats.Labor + e.seats.Coalition + e.seats.Other, e.total_seats, e.date);
    }
  }
});

test("events and wars are well formed", () => {
  const categories = new Set(history.categories.map((c) => c.id));
  const groups = new Set(history.groups.map((g) => g.id));
  for (const c of history.categories) assert.ok(groups.has(c.group), `${c.name}: unknown group`);
  for (const c of categories) assert.ok(history.events.some((e) => e.category === c), `${c} has no events`);
  const titles = new Set();
  for (const e of history.events) {
    assert.ok(categories.has(e.category), `${e.title}: unknown category`);
    assert.ok(Number.isFinite(at.toYear(e.date)), `${e.title}: bad date`);
    assert.ok(e.text && e.source, `${e.title}: needs text and a source`);
    assert.ok(!e.text.includes("—"), `${e.title}: no em dashes`);
    assert.ok(!titles.has(e.title), `${e.title}: duplicate`);
    titles.add(e.title);
  }
  const required = ["Federation", "Eureka Stockade", "Ned Kelly hanged", "Gold rushes begin", "First Fleet arrives"];
  for (const title of required) assert.ok(titles.has(title), `missing ${title}`);
  for (const w of history.wars) assert.ok(at.toYear(w.end) > at.toYear(w.start), w.title);
});

test("metrics are sorted, finite and sourced", () => {
  const ids = new Set();
  for (const m of metrics.metrics) {
    assert.ok(!ids.has(m.id), `${m.id}: duplicate`);
    ids.add(m.id);
    assert.ok(m.source && m.source_url.startsWith("https://") && m.unit, m.id);
    assert.ok(m.data.length >= 10, m.id);
    for (let i = 0; i < m.data.length; i += 1) {
      assert.ok(Number.isFinite(m.data[i][0]) && Number.isFinite(m.data[i][1]), `${m.id}: bad point ${i}`);
      if (i) assert.ok(m.data[i][0] > m.data[i - 1][0], `${m.id}: out of order at ${i}`);
    }
  }
  const population = metrics.metrics.find((m) => m.id === "population");
  assert.ok(population.data[0][0] < 1790, "population starts in 1788");
});

test("itemId and portraitFor", () => {
  assert.equal(at.itemId({ title: "Ned Kelly hanged" }), "ned-kelly-hanged");
  assert.equal(at.portraitFor(portraits, "No Such Person"), null);
  const pic = at.portraitFor(portraits, "Edmund Barton");
  assert.match(pic.src, /^portraits\/edmund-barton\./);
  assert.ok(pic.credit.includes("Public domain"));
});

test("every PM and monarch has a credited portrait that exists", () => {
  const pages = [...offices.prime_ministers.terms.map((t) => t.wiki), ...Object.values(portraits.monarchs)];
  for (const page of pages) {
    const person = portraits.pages[page];
    assert.ok(person, `${page} has no portrait`);
    assert.ok(person.licence && person.author, `${page} has no credit`);
    readFileSync(new URL(`../history-chart/${person.src}`, import.meta.url));
  }
  for (const m of history.monarchs) assert.ok(portraits.monarchs[m.name], `${m.name} has no page`);
  const premiers = Object.values(offices.premiers).flatMap((p) => p.terms);
  const pictured = premiers.filter((t) => portraits.pages[t.wiki]).length;
  assert.ok(pictured / premiers.length > 0.9, `only ${pictured} of ${premiers.length} premier terms pictured`);
});

test("Governors-General, wars and most events have pictures", () => {
  for (const t of offices.governors_general.terms) assert.ok(portraits.pages[t.wiki], `${t.name} has no picture`);
  for (const w of history.wars.filter((w) => !["Frontier wars", "Gulf War", "Afghanistan", "Iraq War"].includes(w.title))) {
    assert.ok(portraits.pages[w.source], `${w.title} has no picture`);
  }
  const pictured = history.events.filter((e) => portraits.pages[e.source]).length;
  assert.ok(pictured >= 40, `only ${pictured} events pictured`);
  assert.ok(!portraits.pages["Myall Creek massacre"], "no massacre picture");
});

test("event and war ids are unique, so removing one removes only it", () => {
  const ids = [...history.events, ...history.wars].map(at.itemId);
  assert.equal(new Set(ids).size, ids.length);
  const short = [...history.events, ...history.wars].map(at.removeId);
  assert.equal(new Set(short).size, short.length, "the short ids in links are unique too");
  short.forEach((id) => assert.match(id, /^[a-z0-9]{4}$/));
});

test("1909 Liberals and National Labor are named and coloured as asked", () => {
  const pm = (name) => offices.prime_ministers.terms.filter((t) => t.name === name);
  assert.equal(pm("Alfred Deakin").at(-1).party, "1909 Liberal");
  assert.equal(pm("Joseph Cook")[0].party, "1909 Liberal");
  assert.equal(pm("Billy Hughes").find((t) => t.party === "National Labor").colour, "#8B0000");
  assert.equal(pm("Robert Menzies").at(-1).party, "Liberal");
  assert.equal(pm("Joseph Lyons")[0].party, "1931 United Australia", "not Palmer's later party");
});

test("fitLabel shrinks, shortens and squeezes names to fit", () => {
  const measure = (text, size) => text.length * size * 0.5;
  const fit = (w) => ({ ...at.fitLabel("Robert Menzies", w, measure) });
  assert.deepEqual(fit(200), { text: "Robert Menzies", size: 11, squeeze: null, width: 77 });
  assert.equal(fit(50).text, "Menzies");
  assert.equal(fit(50).size, 11);
  assert.equal(fit(30).size, 7, "7px surname");
  assert.equal(fit(24).squeeze, 20, "squeezed into the room left");
  assert.equal(at.fitLabel("Robert Menzies", 12, measure), null);
  const up = at.fitLabel("Tony Abbott", 14, measure, true, 32);
  assert.equal(up.vertical, true, "narrow boxes get the surname running up");
  assert.equal(up.text, "Abbott");
  assert.equal(at.fitLabel("John Cain Sr.", 40, measure).text, "Cain", "suffixes aren't surnames");
  assert.equal(at.fitLabel("Tony Abbott", 5, measure, true, 32), null, "too thin even for vertical text");
  assert.equal(at.fitLabel("Charles III", 40, measure, false).text, "Charles III", "monarchs keep their whole name");
});

test("party history links real parties, in date order, and renames keep their row", () => {
  const ids = new Set(history.parties.map((p) => p.id));
  assert.equal(ids.size, history.parties.length, "party ids are unique");
  history.parties.forEach((p) => {
    assert.ok(["labor", "nonlabor", "country", "minor"].includes(p.family), p.id);
    assert.match(p.colour, /^#[0-9A-Fa-f]{6}$/, p.id);
    if (p.end) assert.ok(at.toYear(p.end) > at.toYear(p.start), p.id);
  });
  history.party_links.forEach((l) => {
    assert.ok(ids.has(l.source) && ids.has(l.target), `${l.source} -> ${l.target}`);
    assert.ok(["split", "merger", "rename", "successor", "rejoin", "revival"].includes(l.type));
    /* The line is drawn at the link's date, so both parties must exist then. */
    const when = at.toYear(l.date);
    const gone = history.parties.find((q) => q.id === l.source).end;
    if (l.type === "revival" || (l.type === "successor" && gone && at.toYear(gone) < when)) {
      /* A revival bridges a gap: the old party had ended, the new one starts then. */
      const before = history.parties.find((q) => q.id === l.source);
      const after = history.parties.find((q) => q.id === l.target);
      assert.ok(at.toYear(before.end) <= when, `${l.source} ended before its revival`);
      assert.equal(at.toYear(after.start), when, `${l.target} starts on its revival`);
      return;
    }
    [l.source, l.target].forEach((id) => {
      const p = history.parties.find((q) => q.id === id);
      const start = at.toYear(p.start);
      const end = p.end ? at.toYear(p.end) : Infinity;
      assert.ok(when >= start - 1e-6 && when <= end + 1e-6, `${l.source} -> ${l.target} on ${l.date} misses ${id}`);
    });
  });
  const { row, rows } = at.layoutParties(history.parties, history.party_links);
  assert.equal(row.get("free-trade"), row.get("anti-socialist"));
  assert.equal(row.get("country"), row.get("national"));
  assert.equal(row.get("ldp"), row.get("libertarian"));
  assert.ok(rows < history.parties.length, "rows are shared");
  const story = at.partyStory(history.parties.find((p) => p.id === "nationalist"), history.parties, history.party_links);
  assert.equal(story[0], "Formed by the merger of National Labor and 1909 Liberal");
  assert.ok(story.includes("Merged into 1931 United Australia in 1931"));
  const names = at.partyNames(history.parties, history.party_links);
  assert.equal(names.get("australian-party-1929"), "Australian Party", "no later party shares the name, so no year");
  assert.equal(names.get("liberal-1909"), "1909 Liberal");
  assert.equal(names.get("liberal"), "Liberal");
  assert.equal(names.get("uap-1931"), "1931 United Australia");
  assert.equal(names.get("uap-2013"), "United Australia", "a revival is the same party");
  assert.equal(names.get("dlp"), "1957 Democratic Labor", "Labor and Labour are the same name; it took the name in 1957");
  assert.equal(names.get("communist-1951"), "1920 Communist Party of Australia", "the year is the party's founding");
  assert.equal(names.get("cpa-1996"), "Communist Party of Australia");
  assert.equal(names.get("one-nation-1997"), "Pauline Hanson's One Nation", "renamed back, still one party");
  assert.equal(names.get("ldp-1943"), "1943 Liberal Democratic");
  assert.equal(names.get("ldp"), "Liberal Democratic");
  assert.equal(names.get("lang-1931"), "1931 Lang Labor");
  assert.equal(names.get("democratic-1943"), "Democratic");
  assert.equal(names.get("top-2021"), "2021 Trumpet of Patriots");
  assert.equal(names.get("top"), "Trumpet of Patriots", "the year is when a party took the name, not when it began");
  [...names.values()].forEach((n) => assert.doesNotMatch(n, /\(\d{4}\)/, `${n}: the year goes first`));
  assert.equal(row.get("palmer-united"), row.get("uap-2018"), "a revival stays on its row");
  const portraits = read("portraits");
  const party = (id) => history.parties.find((p) => p.id === id);
  assert.ok(at.logoFor(portraits, party("national"), history.parties), "today's Nationals get the logo");
  assert.equal(at.logoFor(portraits, party("country"), history.parties), null, "the 1920 Country Party doesn't");
  Object.values(portraits.logos).forEach((logo) => {
    readFileSync(new URL(`../history-chart/${logo.src}`, import.meta.url));
    assert.ok(logo.licence, logo.src);
  });
  assert.deepEqual([...at.partyStory(history.parties.find((p) => p.id === "palmer-united"), history.parties, history.party_links)],
    ["Split from Liberal National (Qld)", "Revived as United Australia in 2018", "Jacqui Lambie Network split off in 2015"]);
});

test("defaults: population graph and a short list of event categories", () => {
  const source = readFileSync(new URL("../history-chart/script.js", import.meta.url), "utf8");
  assert.match(source, /const DEFAULT_METRICS = \["population"\];/);
  assert.ok(metrics.metrics.some((m) => m.id === "population"));
  const defaults = [...at.decodeState("", { from: 1901, to: 2026, lanes: [], metrics: [] }).categories];
  const categories = history.categories.map((c) => c.id);
  defaults.forEach((id) => assert.ok(categories.includes(id), id));
  assert.ok(defaults.length < categories.length, "not every category");
  assert.ok(defaults.includes("law") && defaults.includes("work"));
  assert.deepEqual(defaults, categories.filter((id) => defaults.includes(id)),
    "defaults keep the checkbox order, so an untouched list stays out of the link");
  assert.equal(at.encodeState({ from: 1901, to: 2026, lanes: [], metrics: [], premierStates: ["VIC"], removed: [],
    categories: defaults }).includes("events="), false);
});

test("elections say what kind they were; PMs say how they came to office", () => {
  const byYear = (y) => elections.elections.find((e) => e.date.startsWith(y));
  assert.equal(at.electionKind(byYear("1975")).label, "Double dissolution");
  assert.equal(at.electionKind(byYear("1929")).label, "Snap election");
  assert.equal(at.electionKind(byYear("2022")).label, "Normal election");
  assert.equal(at.electionKind(byYear("1901")).label, "First election");
  elections.elections.slice(1).forEach((e) => assert.ok(e.called, e.date));
  const terms = offices.prime_ministers.terms;
  const term = (name, year) => terms.find((t) => t.name === name && t.start.startsWith(year));
  assert.equal(at.howBecamePM(terms, term("Paul Keating", "1991"), history.pm_paths), "Replaced Hawke in a party-room spill");
  assert.equal(at.howBecamePM(terms, term("Anthony Albanese", "2022"), history.pm_paths), "Won the 2022 election");
  assert.equal(at.howBecamePM(terms, term("Billy Hughes", "1917"), history.pm_paths),
    "Took over when Fisher retired through ill health", "a new party is the same time in office");
  terms.forEach((t) => assert.ok(at.howBecamePM(terms, t, history.pm_paths), `${t.name} ${t.start}`));
});

test("the chart's sources follow what's on it", () => {
  const portraits = read("portraits");
  const data = { offices, elections, metrics, history, portraits };
  const base = { from: 1901, to: 2026, premierStates: ["VIC"], removed: [], categories: [] };
  const labels = (lanes, chosen) => at.chartSources(data, { ...base, lanes, metrics: chosen }).map(([label]) => label);
  const pmOnly = labels(["pm"], []);
  assert.ok(pmOnly.includes("Prime Ministers: Parliamentary Handbook"));
  assert.ok(!pmOnly.some((l) => l.startsWith("Elections")), "no elections lane, no elections source");
  assert.ok(labels(["elections"], []).includes("Parliament dates: Parliamentary Handbook"));
  assert.ok(labels(["monarch", "gg"], []).includes("Monarchs and Governors-General: Parliamentary Handbook"));
  const wars = labels(["wars"], []);
  assert.ok(wars.includes("Wars: Australian War Memorial"));
  assert.ok(wars.some((l) => l.startsWith("Frontier wars: University of Newcastle")));
  assert.ok(!wars.some((l) => /Wikipedia$/.test(l) && !l.startsWith("Pictures")), "wars cite no encyclopedia");
  const removed = at.chartSources(data, { ...base, lanes: ["wars"], metrics: [],
    removed: [at.removeId(history.wars.find((w) => w.title === "Frontier wars"))] }).map(([l]) => l);
  assert.ok(!removed.some((l) => l.startsWith("Frontier wars")), "a removed war's source goes too");
  assert.ok(labels(["premier"], []).includes("Premiers of Victoria: Wikipedia"));
  assert.ok(labels([], ["population"]).some((l) => l.startsWith("Population: ABS")));
  assert.equal(labels([], []).length, 0);
  at.chartSources(data, { ...base, lanes: ["monarch", "gg", "pm", "premier", "elections", "parties", "wars", "commissions", "events"],
    metrics: ["population", "hdi"] })
    .forEach(([label, url]) => assert.match(url, /^https:\/\//, label));
});

test("the hover readout only lists what's on the chart", () => {
  const data = { offices, elections, metrics, history };
  const base = { from: 1901, to: 2026, premierStates: ["VIC"], removed: [], categories: [], metrics: [] };
  const keys = (lanes, extra = {}) => [...at.snapshot(data, { ...base, lanes, ...extra }, 1942.5).map(([k]) => k)];
  assert.deepEqual(keys(["monarch", "gg", "pm", "wars"]), ["Monarch", "Governor-General", "Prime Minister", "At war"]);
  assert.deepEqual(keys(["pm"]), ["Prime Minister"], "monarchs, GGs and wars off");
  assert.deepEqual(keys([]), []);
  const war = history.wars.find((w) => w.title === "Second World War");
  assert.ok(!at.snapshot(data, { ...base, lanes: ["wars"], removed: [at.removeId(war)] }, 1942.5)
    .some(([, v]) => v.includes("Second World War")), "a removed war stays out");
});

test("axis ticks use the smallest round step that fits", () => {
  const step = (from, to, width) => {
    const ticks = [...at.axisTicks(from, to, width)].filter((y) => y >= 1788);
    return ticks[1] - ticks[0];
  };
  assert.equal(step(1901, 2027, 1150), 10, "from Federation: every decade");
  assert.equal(step(1788, 2027, 1150), 20, "from First Fleet: two decades");
  assert.equal(step(1960, 2000, 1150), 5);
  assert.equal(step(1980, 2000, 1150), 2, "zoomed right in: every couple of years");
  assert.equal(step(1901, 2027, 400), 20, "a narrow screen steps up rather than crowding");
  [[1901, 2027, 1150], [1788, 2027, 700], [1990, 2027, 1150]].forEach(([f, t2, w]) => {
    assert.ok([1, 2, 5, 10, 20, 50, 100].includes(step(f, t2, w)), `${f}-${t2} at ${w}px`);
  });
});

test("graphs reach the present and life expectancy is one joined line", () => {
  const byId = Object.fromEntries(metrics.metrics.map((m) => [m.id, m]));
  ["net-migration", "infant-mortality", "life-expectancy-men", "life-expectancy-women"].forEach((id) => {
    assert.ok(byId[id].data.at(-1)[0] >= 2024, `${id} ends ${byId[id].data.at(-1)[0]}`);
  });
  assert.equal(at.segments(byId["life-expectancy-men"].data, true).length, 1);
});

test("Parliamentary Handbook facts: PM numbers, seats, royal commissions", () => {
  const terms = offices.prime_ministers.terms;
  const term = (name, year) => terms.find((t) => t.name === name && t.start.startsWith(year));
  assert.equal(at.pmNumber(terms, term("Edmund Barton", "1901"), handbook.pm_numbers), "1st Prime Minister");
  assert.equal(at.pmNumber(terms, term("Anthony Albanese", "2022"), handbook.pm_numbers), "31st Prime Minister");
  assert.equal(at.pmNumber(terms, term("Billy Hughes", "1917"), handbook.pm_numbers), "7th Prime Minister",
    "a party change mid-term keeps the number");
  assert.equal(at.pmNumber(terms, term("Robert Menzies", "1949"), handbook.pm_numbers), "12th Prime Minister",
    "a second time in office keeps the first number");
  terms.forEach((t) => assert.ok(at.pmNumber(terms, t, handbook.pm_numbers), `${t.name} ${t.start}`));
  const bars = [...at.seatBars(handbook, 48)];
  assert.deepEqual(bars.map((b) => b.label), ["House of Representatives", "Senate"]);
  assert.equal(bars[0].total, 150);
  assert.equal(bars[1].total, 76);
  assert.equal(bars[0].parties[0].name, "Labor");
  assert.equal(bars[0].parties[0].count, 94);
  elections.elections.forEach((e) => assert.equal(at.seatBars(handbook, e.parliament).length, 2, e.date));
  const commissions = handbook.royal_commissions;
  assert.ok(commissions.length > 100);
  assert.ok(commissions.some((c) => c.name === "Aboriginal Deaths in Custody"));
  assert.ok(commissions.some((c) => /Robodebt/.test(c.name)), "newer than the Handbook's list");
  commissions.forEach((c) => {
    assert.ok(c.start >= "1901" && (!c.end || c.end >= c.start), c.title);
    assert.ok(c.name.length && !/^Royal Commission/i.test(c.name), c.name);
  });
});

test("wars carry their Australian dead and wounded, and darker means more died", () => {
  history.wars.forEach((w) => {
    assert.ok(w.casualty_sources.length, w.title);
    w.casualty_sources.forEach((k) => assert.ok(history.war_sources[k], k));
    assert.ok(w.deaths !== undefined, w.title);
  });
  const byTitle = (t) => history.wars.find((w) => w.title === t);
  const lightness = (c) => { const m = c.match(/\d+/g).map(Number); return m[0] + m[1] + m[2]; };
  assert.ok(lightness(at.warShade(byTitle("First World War"))) < lightness(at.warShade(byTitle("Vietnam War"))));
  assert.ok(lightness(at.warShade(byTitle("Vietnam War"))) < lightness(at.warShade(byTitle("Gulf War"))));
  assert.deepEqual([...at.warCasualties(byTitle("Korean War"))].map((r) => [...r]),
    [["Australians killed", "340"], ["Wounded", "1,216"]]);
  assert.equal(at.warCasualties(byTitle("Frontier wars"))[0][0], "Deaths");
});

test("rows can be put in any order, and the order survives a link", () => {
  const panels = [{ id: "population" }, { id: "hdi" }];
  const state = { lanes: ["pm", "wars", "events"], premierStates: [], order: [] };
  assert.deepEqual([...at.rowKeys(state, panels)], ["pm", "wars", "events", "metric-population", "metric-hdi"]);
  const moved = [...at.moveRow([...at.rowKeys(state, panels)], "metric-population", "wars")];
  assert.deepEqual(moved, ["pm", "metric-population", "wars", "events", "metric-hdi"]);
  assert.deepEqual([...at.rowKeys({ ...state, order: moved }, panels)], moved);
  assert.deepEqual([...at.rowKeys({ ...state, lanes: ["pm", "events", "gg"], order: moved }, panels)],
    ["pm", "metric-population", "events", "metric-hdi", "gg"], "new rows go after the ordered ones");
  const back = at.decodeState(`#${at.encodeState({ from: 1901, to: 2026, lanes: state.lanes, metrics: [],
    premierStates: [], removed: [], categories: [], order: moved })}`, { from: 1901, to: 2026, lanes: [], metrics: [] });
  assert.deepEqual([...back.order], moved);
});

test("Governors-General are coloured by birthplace and list their background", () => {
  offices.governors_general.terms.forEach((t) => {
    const profile = history.gg_profiles[t.name];
    assert.ok(profile, `${t.name} has no profile`);
    assert.ok(["AU", "UK"].includes(profile.born_in), t.name);
    assert.ok(profile.roles.length && profile.roles.every((r) => history.gg_roles[r]), t.name);
  });
  const term = (name) => offices.governors_general.terms.find((t) => t.name === name);
  assert.equal(at.ggStyle(history, term("Paul Hasluck")).fill, "#00843D");
  assert.equal(at.ggStyle(history, term("Paul Hasluck")).text, "#FFCD00");
  assert.equal(at.ggStyle(history, term("Lord Hopetoun")).fill, "#012169");
  assert.equal(at.ggStyle(history, term("Lord Hopetoun")).text, "#C8102E");
  assert.equal(at.ggStyle(history, term("Lord Hopetoun")).outline, "#ffffff", "red on blue needs a white outline");
  assert.equal(at.ggStyle(history, term("Paul Hasluck")).outline, undefined);
  assert.equal(at.ggDetails(history, term("Ninian Stephen")).born, "Born in Nettlebed, England");
  assert.equal(at.ggDetails(history, term("Ninian Stephen")).note, "In Australia from age 16");
  assert.equal(at.ggDetails(history, term("Isaac Isaacs")).note, null, "a note only where one is needed");
  assert.ok([...at.ggDetails(history, term("Henry Duke of Gloucester")).roles].includes("Royal"));
  assert.ok([...at.ggDetails(history, term("Peter Hollingworth")).roles].includes("Clergy"));
});

test("the Boer War is the Second Boer War, and old links that removed it still work", () => {
  const war = history.wars.find((w) => w.title === "Second Boer War");
  assert.ok(war);
  assert.equal(at.removeId(war), at.removeId({ title: "Boer War" }));
});

test("every monarch says how they came to the throne", () => {
  for (const m of history.monarchs) assert.match(m.accession || "", /^Came to the throne /, m.name);
  assert.match(history.monarchs.find((m) => m.name === "George VI").accession, /abdication of his brother, Edward VIII/);
});

test("monarchs carry their royal house", () => {
  history.monarchs.forEach((m) => assert.ok(at.houseOf(history, m), m.name));
  const house = (name) => at.houseOf(history, history.monarchs.find((m) => m.name === name)).name;
  assert.equal(house("Victoria"), "House of Hanover");
  assert.equal(house("Edward VII"), "House of Saxe-Coburg and Gotha");
  assert.equal(house("Charles III"), "House of Windsor");
  /* George V renamed his house in 1917, so his reign is split like Hughes's. */
  const georgeV = history.monarchs.filter((m) => m.name === "George V");
  assert.deepEqual(georgeV.map((m) => at.houseOf(history, m).name),
    ["House of Saxe-Coburg and Gotha", "House of Windsor"]);
  assert.equal(at.termAt(history.monarchs, at.toYear("1915-01-01")).house, "Saxe-Coburg and Gotha");
  assert.equal(at.termAt(history.monarchs, at.toYear("1920-01-01")).house, "Windsor");
  assert.ok(!history.events.some((e) => e.title === "Labor parties form"));
});

test("Governor-General gaps stay gaps: Administrators aren't Governors-General", () => {
  assert.equal(history.gg_administrators, undefined);
  const terms = offices.governors_general.terms;
  const dunrossil = terms.findIndex((t) => t.name === "Lord Dunrossil");
  assert.equal(terms[dunrossil].end, "1961-02-03");
  assert.equal(terms[dunrossil + 1].start, "1961-08-03", "the gap until De L'Isle remains");
});

test("High Court Chief Justices run end to end, numbered from Griffith", () => {
  const cjs = history.chief_justices;
  assert.equal(cjs.length, 14);
  assert.equal(at.cjNumber(cjs, cjs[0]), "1st Chief Justice");
  assert.equal(at.cjNumber(cjs, cjs.find((j) => j.name === "Stephen Gageler")), "14th Chief Justice");
  assert.equal(cjs.at(-1).end, null);
  cjs.forEach((j) => {
    const picture = portraits.pages[j.wiki];
    assert.ok(picture, `${j.name} has a picture`);
    assert.ok(!/flag|symbol|logo/i.test(picture.url), `${j.name}'s picture is of them, not a graphic`);
  });
  assert.equal(portraits.pages["Harry Gibbs"].author, "High Court of Australia");
});

test("the High Court's phases are the eight eras, and overlap the right Chief Justices", () => {
  const phases = history.court_phases;
  assert.deepEqual(phases.map((p) => p.name), ["Foundational", "Engineers generation", "Dixonian legalism",
    "Mason revolution", "Post-Mason transition", "Return to legalism", "Institutional and collegial period",
    "Gageler Court"]);
  assert.equal(at.phaseYears(phases[1]), "1920 to 1952");
  assert.equal(at.phaseYears(phases.at(-1)), "2023 to now");
  const cj = (name) => history.chief_justices.find((j) => j.name === name);
  assert.deepEqual([...at.phasesDuring(phases, cj("Sir Owen Dixon"))].map((p) => p.name), ["Dixonian legalism"]);
  assert.deepEqual([...at.phasesDuring(phases, cj("Sir Adrian Knox"))].map((p) => p.name),
    ["Foundational", "Engineers generation"], "the Engineers case, not a new Chief Justice, starts a phase");
  assert.equal(phases[1].start, "1920-08-31");
  for (const name of ["Dixonian legalism", "Mason revolution", "Post-Mason transition", "Return to legalism",
    "Institutional and collegial period", "Gageler Court"]) {
    const phase = phases.find((p) => p.name === name);
    assert.ok(history.chief_justices.some((j) => j.start === phase.start), `${name} starts with a Chief Justice`);
  }
  phases.slice(1).forEach((p, i) => assert.equal(p.start, phases[i].end, `${p.name} follows on`));
  const measure = (text) => text.length * 6;
  const dixon = phases.find((p) => p.name === "Dixonian legalism");
  assert.equal(at.phaseLabel(dixon, 200, measure), "Dixonian legalism");
  assert.equal(at.phaseLabel(dixon, 60, measure), "Dixonian");
  assert.equal(at.phaseLabel(dixon, 20, measure), null);
});

test("a war's name goes inside its bar when it fills the view", () => {
  assert.equal(at.warLabelPlace([300, 500], 80, 260, 1000), "right");
  assert.equal(at.warLabelPlace([600, 990], 80, 260, 1000), "left");
  assert.equal(at.warLabelPlace([260, 1000], 80, 260, 1000), "inside");
});

test("office titles are capitalised, and Governors-General are numbered", () => {
  const source = readFileSync(new URL("../history-chart/script.js", import.meta.url), "utf8");
  const page = readFileSync(new URL("../history-chart/index.html", import.meta.url), "utf8");
  const strings = [...source.matchAll(/(["`])((?:(?!\1).)*)\1/g)].map((m) => m[2]).join("\n") + page;
  for (const lower of [/prime minister/, /Prime minister/, /chief minister/i, /governor-general/, /Governor-general/]) {
    const hits = strings.split("\n").filter((s) => lower.test(s) && !/Chief Minister|Governor-General/.test(s.match(lower)[0]));
    assert.deepEqual(hits.filter((s) => !/https?:|\/parliamentarians\/prime-ministers/.test(s)), [], String(lower));
  }
  JSON.stringify(history.events).match(/prime minister/) && assert.fail("an event says prime minister in lower case");
  const ggs = offices.governors_general.terms;
  assert.equal(at.ggNumber(ggs[0], handbook.gg_numbers), "1st Governor-General");
  assert.equal(at.ggNumber(ggs.find((t) => t.name === "Sam Mostyn"), handbook.gg_numbers), "28th Governor-General");
  ggs.forEach((t) => assert.ok(at.ggNumber(t, handbook.gg_numbers), t.name));
  assert.equal(history.gg_roles.aristocrat, "Aristocrat/noble");
  assert.equal(history.gg_roles.public, "Public service/community leader");
});

test("Chief Justices are coloured by their primary judicial philosophy", () => {
  const colours = Object.fromEntries(history.cj_philosophies.map((p) => [p.name, p.colour]));
  assert.deepEqual(Object.keys(colours), ["Traditional legalism", "Textualist/originalist", "Structuralist",
    "Purposive/values-oriented", "Pragmatic/precedent-oriented"]);
  history.chief_justices.forEach((j) => assert.ok(at.philosophyOf(history, j), j.name));
  const of = (name) => at.philosophyOf(history, history.chief_justices.find((j) => j.name === name)).name;
  assert.equal(of("Sir Owen Dixon"), "Traditional legalism");
  assert.equal(of("Sir Anthony Mason"), "Purposive/values-oriented");
});

test("text uses % and Governor-General birthplaces use state abbreviations", () => {
  assert.ok(!/per ?cent/i.test(JSON.stringify(history)), "write % not per cent");
  const term = (name) => offices.governors_general.terms.find((t) => t.name === name);
  assert.equal(at.ggDetails(history, term("Paul Hasluck")).born, "Born in Fremantle, WA");
  const states = /New South Wales|Victoria$|Queensland|South Australia|Western Australia|Tasmania|Territory/;
  Object.values(history.gg_profiles).forEach((p) => assert.ok(!states.test(p.born), p.born));
});

test("the cash rate steps at each RBA decision, after the monthly interbank rate before 1990", () => {
  const cash = metrics.metrics.find((m) => m.id === "cash-rate");
  assert.ok(cash && cash.connect, "drawn as one stepped line");
  assert.equal(cash.data[0][0] < 1977, true, "starts in 1976");
  assert.equal(at.valueAt(cash.data, 2021.5, Infinity)[1], 0.1, "0.10% through 2021");
  assert.equal(at.valueAt(cash.data, 2008.6, Infinity)[1], 7.25, "7.25% before the 2008 cuts");
  assert.ok(Math.max(...cash.data.map((p) => p[1])) > 17, "the late-1980s peak is there");
});

test("the Gini coefficient runs from 1994-95 to the latest ABS survey", () => {
  const gini = metrics.metrics.find((m) => m.id === "gini");
  assert.ok(gini);
  assert.equal(gini.data[0][0], 1995, "1994-95 sits at 1 January 1995");
  assert.equal(at.valueAt(gini.data, 2020.3, 3)[1], 0.324, "2019-20");
  assert.ok(gini.data.every(([, v]) => v > 0.25 && v < 0.4));
  assert.equal([...at.segments(gini.data)].length, 1, "one joined line across the two-yearly surveys");
  assert.equal(at.formatValue(0.336, gini.unit), "0.336", "three decimals for a 0-to-1 index");
});

test("growth, spending, debt, home ownership, unions and women in Parliament are charted", () => {
  const get = (id) => metrics.metrics.find((m) => m.id === id);
  for (const id of ["gdp-growth", "payments", "net-debt", "home-ownership", "union-membership",
    "women-in-parliament"]) assert.ok(get(id), id);
  const at2 = (id, year) => at.valueAt(get(id).data, year, Infinity)[1];
  assert.ok(at2("gdp-growth", 2020.6) < -4, "the COVID recession");
  assert.ok(at2("payments", 2021.1) > 30, "COVID spending");
  assert.equal(at2("women-in-parliament", 1940), 0, "no women before 1943");
  assert.ok(at2("women-in-parliament", 2026) > 40);
  assert.equal(at2("union-membership", 1977), 51);
  assert.equal(get("home-ownership").data[0][1], 49, "1911");
  const debt = get("net-debt").data;
  const balance = get("budget-balance").data;
  assert.ok(debt.at(-1)[0] <= balance.at(-1)[0] + 0.5, "no Budget projections in net debt");
});

test("nearly every event has a picture, chosen by event so shared articles don't clash", () => {
  const picture = (e) => at.eventPicture(portraits, e);
  const missing = history.events.filter((e) => !picture(e)).map((e) => e.title);
  assert.ok(missing.length <= 2, `events without a picture: ${missing}`);
  const byTitle = (t) => picture(history.events.find((e) => e.title === t)).src;
  assert.notEqual(byTitle("Decimal currency"), byTitle("The dollar floats"), "they share an article");
  assert.notEqual(byTitle("Medibank begins"), byTitle("Medicare begins"));
  assert.match(byTitle("Whitlam dismissal"), /whitlam-dismissal/);
});

test("voter turnout covers every election, and emissions come from the inventory", () => {
  const get = (id) => metrics.metrics.find((m) => m.id === id);
  assert.equal(get("voter-turnout").data.length, 48, "48 federal elections");
  assert.equal(get("voter-turnout").data[0][1], 56.68, "1901");
  assert.ok(at.valueAt(get("voter-turnout").data, 1930, Infinity)[1] > 90, "compulsory from 1925");
  assert.ok(get("emissions").data.length > 60);
  assert.equal(get("women-in-parliament").category, "Government");
  assert.equal(get("voter-turnout").category, "Government");
});

test("every royal commission has a purpose, and links avoid dead catalogue and session pages", () => {
  const rcs = handbook.royal_commissions;
  const missing = rcs.filter((c) => !at.commissionPurpose(history, c)).map((c) => c.name);
  assert.deepEqual(missing, []);
  assert.equal(at.commissionPurpose(history, rcs.find((c) => c.name === "Robodebt Scheme")).name, "Systemic harm");
  const link = (name) => rcs.find((c) => c.name === name).report;
  assert.match(link("Human relationships"), /hansard/);
  assert.match(link("Port Augusta to Alice Springs Railway"), /parlinfo/);
  assert.ok(rcs.every((c) => !/ItemDetail\.aspx/.test(c.report || "")), "NAA session links time out");
  assert.equal(at.commissionLinkText(rcs.find((c) => c.name === "Human relationships")),
    "Click to read the report's presentation in Hansard");
});

test("your events: dates as people type them", () => {
  assert.equal(at.parseUserDate("1975"), "1975");
  assert.equal(at.parseUserDate(" 1975-11 "), "1975-11");
  assert.equal(at.parseUserDate("1975-11-11"), "1975-11-11");
  assert.equal(at.parseUserDate("11/11/1975"), "1975-11-11");
  assert.equal(at.parseUserDate("1/7/1901"), "1901-07-01");
  assert.equal(at.parseUserDate("11/1975"), "1975-11");
  assert.equal(at.parseUserDate("-40000"), "-40000");
  for (const bad of ["", "May 1975", "31/02/2000", "13/1975", "1975-13", "-99999", "3000", "abc"]) {
    assert.equal(at.parseUserDate(bad), null, bad);
  }
});

test("your events: cleaned, links kept to http(s)", () => {
  const e = at.cleanCustomEvent({ title: "  Grandma arrives  ", date: "2/3/1958", note: " By ship ", url: "example.com/x" });
  assert.deepEqual({ ...e }, { title: "Grandma arrives", date: "1958-03-02", note: "By ship", url: "https://example.com/x" });
  assert.equal(at.cleanCustomEvent({ title: "x", date: "1958", url: "javascript:alert(1)" }).url, "");
  assert.equal(at.cleanCustomEvent({ title: "", date: "1958" }), null);
  assert.equal(at.cleanCustomEvent({ title: "x", date: "someday" }), null);
  assert.equal(at.cleanCustomEvent({ title: "x".repeat(200), date: "1958" }).title.length, 80);
});

test("your events travel in the link and survive odd input", () => {
  const custom = [
    { title: "Grandma arrives", date: "1958-03-02", note: "Café, Ελλάδα & “quotes”", url: "https://example.com/?a=1&b=2" },
    { title: "First job", date: "1999", note: "", url: "" }
  ];
  const state = { from: 1901, to: 2026, lanes: ["events"], metrics: [], premierStates: [], removed: [],
    categories: [], order: [], custom };
  const hash = at.encodeState(state);
  assert.match(hash, /(^|&)e=[A-Za-z0-9_-]+/);
  const back = at.decodeState(`#${hash}`, { from: 1901, to: 2026, lanes: [], metrics: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(back.custom)), custom);
  assert.equal(at.encodeState({ ...state, custom: [] }).includes("e="), false);
  /* Links from before the short form still carry their events. */
  const oldLink = `#lanes=events&mine=${at.encodeCustomEvents(custom)}`;
  assert.deepEqual(JSON.parse(JSON.stringify(at.decodeState(oldLink, { from: 1901, to: 2026, lanes: [], metrics: [] }).custom)), custom);
  for (const junk of ["!!!", "bm90IGpzb24", at.encodeCustomEvents([]).slice(0, 2), "W1siIiwiMTk1OCJdXQ"]) {
    assert.deepEqual([...at.decodeState(`#mine=${junk}`, { from: 1901, to: 2026, lanes: [], metrics: [] }).custom], []);
  }
});

test("your events are credited to the chart's maker in the sources", () => {
  const data = { history, offices, metrics, portraits, handbook };
  const base = { from: 1901, to: 2026, lanes: ["events"], metrics: [], premierStates: [], removed: [], categories: [], order: [] };
  const label = "Events in black were added by whoever made this chart";
  assert.ok(at.chartSources(data, { ...base, custom: [{ title: "x", date: "1958" }] }).some(([l]) => l === label));
  assert.ok(!at.chartSources(data, { ...base, custom: [{ title: "x", date: "1850" }] }).some(([l]) => l === label));
  assert.ok(!at.chartSources(data, { ...base, custom: [] }).some(([l]) => l === label));
});

test("one person's change of party or house joins into one bar", () => {
  const terms = offices.prime_ministers.terms;
  const colour = (t) => t.colour;
  const joins = at.samePersonJoins(terms, colour);
  const hughes = terms.map((t, i) => [t, joins[i]]).filter(([t]) => t.name === "Billy Hughes").map(([, j]) => j);
  assert.deepEqual(JSON.parse(JSON.stringify(hughes)), [
    { before: false, after: true }, { before: true, after: true }, { before: true, after: false }]);
  /* Lyons and Menzies kept their party when the ministry changed: not a colour join... */
  const lyons = terms.findIndex((t) => t.name === "Joseph Lyons");
  assert.equal(joins[lyons].after, false);
  /* ...but one box each, with the name once. */
  const merged = at.mergeSamePerson(terms, colour);
  const boxes = (name) => merged.filter((t) => t.name === name);
  assert.equal(boxes("Joseph Lyons").length, 1);
  assert.equal(boxes("Joseph Lyons")[0].start, "1932-01-06");
  assert.equal(boxes("Joseph Lyons")[0].end, "1939-04-07");
  assert.equal(boxes("Joseph Lyons")[0].parts.length, 2);
  assert.equal(boxes("Robert Menzies").length, 2, "1939-41 merged; 1949-66 is a separate stint");
  assert.equal(boxes("Billy Hughes").length, 3, "Hughes changed party: still three segments");
  assert.equal(merged.length, terms.length - 2, "only Lyons and Menzies merge");
  assert.equal(at.mergeSamePerson(history.monarchs, (m) => at.houseOf(history, m).colour)
    .filter((m) => m.name === "George V").length, 2, "George V's two houses stay two segments");
  /* Different people never join, even back to back. */
  const barton = terms.findIndex((t) => t.name === "Edmund Barton");
  assert.equal(joins[barton].after, false);
  const monarchs = history.monarchs;
  const houseColour = (m) => at.houseOf(history, m).colour;
  const mj = at.samePersonJoins(monarchs, houseColour);
  const gv = monarchs.findIndex((m) => m.name === "George V");
  assert.equal(mj[gv].after, true);
  assert.equal(mj[gv + 1].before, true);
  assert.equal(mj[gv - 1].after, false, "Edward VII to George V is a new reign");
});

test("bandPath rounds only the outer corners, clamped to the bar", () => {
  const both = at.bandPath(0, 0, 100, 32, true, true);
  assert.equal((both.match(/A/g) || []).length, 4);
  const leftOnly = at.bandPath(0, 0, 100, 32, true, false);
  assert.equal((leftOnly.match(/A/g) || []).length, 2);
  assert.ok(leftOnly.includes("H100V32"), "right side is square");
  assert.ok(at.bandPath(0, 0, 4, 32, true, true).startsWith("M2,0"), "radius at most half the width");
  assert.equal((at.bandPath(0, 0, 50, 32, false, false).match(/A/g) || []).length, 0);
});

test("rules go only between graphs that sit next to each other", () => {
  const rows = (...kinds) => kinds.map((k) => ({ panel: k === "g" }));
  assert.deepEqual([...at.graphDividers(rows("l", "l", "g", "g", "g"))], [false, false, false, true, true]);
  /* Dragged into graph, lane, graph: no rules at all. */
  assert.deepEqual([...at.graphDividers(rows("g", "l", "g"))], [false, false, false]);
  assert.deepEqual([...at.graphDividers(rows("g", "g", "l", "g", "g"))], [false, true, false, false, true]);
  assert.deepEqual([...at.graphDividers([])], []);
});

test("rightGutter fits the widest axis number with a margin to the edge", () => {
  const measure = (text, size = 10) => String(text).length * size * 0.6;
  assert.equal(at.rightGutter([], measure), 24, "no graphs: the usual margin");
  const g = at.rightGutter([["0", "10"], ["0", "100,000"]], measure);
  assert.ok(g >= 6 + measure("100,000") + 12);
  assert.equal(at.rightGutter([["1"]], measure), 24, "never narrower than the usual margin");
});


test("share links are short, omit defaults, and old links still open", () => {
  const D = { from: 1901, to: 2026, lanes: ["monarch", "pm", "elections", "wars", "events"], metrics: ["population"] };
  const base = { ...D, premierStates: [], removed: [], categories: [...at.decodeState("", D).categories], order: [], custom: [] };
  assert.equal(at.encodeState(base, D), "", "the default view is the bare address");
  const states = [
    { ...base, from: 1788 },
    { ...base, from: -65000, to: 1950, lanes: ["pm", "premier", "court"], premierStates: ["WA", "NSW"] },
    { ...base, metrics: [], lanes: [] },
    { ...base, metrics: ["hdi", "life-expectancy", "net-debt"], categories: ["war", "culture"] },
    { ...base, removed: [at.removeId(history.wars[0]), at.removeId(history.events[3])] },
    { ...base, lanes: ["pm", "premier"], premierStates: ["VIC"], metrics: ["inflation"],
      order: ["metric-inflation", "premier-vic", "pm"] },
    { ...base, custom: [{ title: "Me", date: "1990", note: "", url: "" }] }
  ];
  for (const state of states) {
    const hash = at.encodeState(state, D);
    assert.match(hash, /^[A-Za-z0-9=&._-]*$/, `nothing that needs escaping: ${hash}`);
    const back = JSON.parse(JSON.stringify(at.decodeState(`#${hash}`, D)));
    const want = JSON.parse(JSON.stringify({ ...state, premierStates: [...state.premierStates].sort(
      (a, b) => ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"].indexOf(a) - ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"].indexOf(b)) }));
    for (const key of Object.keys(want)) {
      const norm = (v) => (Array.isArray(v) && key !== "order" && key !== "custom" ? [...v].sort() : v);
      assert.deepEqual(norm(back[key]), norm(want[key]), `${key} via ${hash}`);
    }
  }
  /* An old long-form link opens the same view as its short form. */
  const old = "#from=1788&to=1950&lanes=pm,premier,wars&metrics=hdi,inflation&states=VIC,WA"
    + "&removed=eureka-stockade&events=war,culture&order=wars,metric-hdi,pm";
  const fromOld = at.decodeState(old, D);
  const fromNew = at.decodeState(`#${at.encodeState(fromOld, D)}`, D);
  assert.deepEqual(JSON.parse(JSON.stringify(fromNew)), JSON.parse(JSON.stringify(fromOld)));
  assert.deepEqual([...fromOld.removed], [at.shortId("eureka-stockade")]);
  assert.ok(at.encodeState(fromOld, D).length < old.length / 2);
});

test("every lane, graph, state and category has its own fixed code", () => {
  const tables = at.shareTables();
  const codes = (table) => Object.values(table);
  for (const [name, table] of [["lanes", tables.LANE_CODES], ["states", tables.STATE_CODES], ["graphs", tables.METRIC_CODES],
    ["categories", tables.CATEGORY_CODES]]) {
    assert.equal(new Set(codes(table)).size, codes(table).length, `${name} codes are unique`);
  }
  tables.LANES.forEach((l) => assert.match(tables.LANE_CODES[l.id] || "", /^[a-z]$/, l.id));
  tables.STATES.forEach((s) => assert.match(tables.STATE_CODES[s] || "", /^[A-Z]$/, s));
  new Set(metrics.metrics.map((m) => m.panel || m.id)).forEach((id) => assert.match(tables.METRIC_CODES[id] || "", /^[a-z]{2}$/, id));
  history.categories.forEach((c) => assert.match(tables.CATEGORY_CODES[c.id] || "", /^[a-z]{2}$/, c.id));
  /* Row codes in the saved order never clash: lanes 1 lowercase, states 1 uppercase, graphs 2. */
  const rowCodes = [...codes(tables.LANE_CODES), ...codes(tables.STATE_CODES), ...codes(tables.METRIC_CODES)];
  assert.equal(new Set(rowCodes).size, rowCodes.length);
});

/* A linear scale like d3's, for the gesture helpers: years `lo`..`hi` over pixels `a`..`b`. */
function linear(lo, hi, a, b) {
  const scale = (year) => a + ((year - lo) / (hi - lo)) * (b - a);
  scale.invert = (px) => lo + ((px - a) / (b - a)) * (hi - lo);
  scale.domain = () => [lo, hi];
  return scale;
}

test("the chart goes compact below 720 pixels", () => {
  assert.equal(at.isCompact(310), true);
  assert.equal(at.isCompact(719), true);
  assert.equal(at.isCompact(720), false);
});

test("classifyTouch waits out small drifts, then calls a pan or a scroll", () => {
  assert.equal(at.classifyTouch(3, 4), "pending");
  assert.equal(at.classifyTouch(20, 5), "pan");
  assert.equal(at.classifyTouch(-20, 5), "pan");
  assert.equal(at.classifyTouch(5, 20), "scroll");
  assert.equal(at.classifyTouch(4, -30), "scroll");
});

test("pinchTransform keeps both fingers' points under them", () => {
  const { k, shift } = at.pinchTransform([100, 200], [50, 250]);
  assert.equal(k, 2);
  assert.equal(k * 100 + shift, 50);
  assert.equal(k * 200 + shift, 250);
  /* Fingers nearly one above the other only pan. */
  assert.deepEqual({ ...at.pinchTransform([100, 110], [130, 140]) }, { k: 1, shift: 30 });
});

test("gestureRange pans, zooms and stays inside the years the chart has", () => {
  const scale = linear(1900, 2000, 0, 100);
  /* A finger moving 10 pixels right shows 10 years earlier. */
  assert.deepEqual({ ...at.gestureRange(scale, 0, 100, 1, 10, 1800, 2026) }, { from: 1890, to: 1990 });
  /* Spreading the fingers to twice the gap halves the span about its middle. */
  const zoomed = at.gestureRange(scale, 0, 100, 2, -50, 1800, 2026);
  assert.deepEqual({ ...zoomed }, { from: 1925, to: 1975 });
  /* Past the end, the view slides back instead of shrinking. */
  assert.deepEqual({ ...at.gestureRange(scale, 0, 100, 1, -60, 1800, 2026) }, { from: 1926, to: 2026 });
  assert.deepEqual({ ...at.gestureRange(scale, 0, 100, 1, 200, 1850, 2026) }, { from: 1850, to: 1950 });
  /* Zooming out past everything shows everything. */
  assert.deepEqual({ ...at.gestureRange(scale, 0, 100, 0.1, 45, 1800, 2026) }, { from: 1800, to: 2026 });
  /* And never narrower than the minimum span. */
  const tight = at.gestureRange(scale, 0, 100, 100, -4950, 1800, 2026);
  assert.ok(Math.abs(tight.to - tight.from - 3) < 1e-9);
});

test("overviewDrag moves the window or one edge, inside the strip", () => {
  const scale = linear(1800, 2000, 0, 200);
  assert.deepEqual({ ...at.overviewDrag(scale, "move", 1900, 1950, 20) }, { from: 1920, to: 1970 });
  /* The window stops at the strip's ends. */
  assert.deepEqual({ ...at.overviewDrag(scale, "move", 1900, 1950, 500) }, { from: 1950, to: 2000 });
  assert.deepEqual({ ...at.overviewDrag(scale, "move", 1900, 1950, -500) }, { from: 1800, to: 1850 });
  assert.deepEqual({ ...at.overviewDrag(scale, "left", 1900, 1950, -30) }, { from: 1870, to: 1950 });
  assert.deepEqual({ ...at.overviewDrag(scale, "right", 1900, 1950, 25) }, { from: 1900, to: 1975 });
  /* An edge can't cross the other. */
  const squeezed = at.overviewDrag(scale, "left", 1900, 1950, 100);
  assert.ok(squeezed.from < squeezed.to);
});

test("colourUnder finds the colours a name sits on", () => {
  const run = [[0, 40], [40, 45], [45, 120]];
  assert.deepEqual([...at.colourUnder(run, [60, 100])], [2]);
  assert.deepEqual([...at.colourUnder(run, [30, 80])], [0, 1, 2]);
  assert.deepEqual([...at.colourUnder(run, [5, 39])], [0]);
  /* Touching an edge, or less than a pixel over it, isn't sitting on it. */
  assert.deepEqual([...at.colourUnder(run, [45.5, 90])], [2]);
});

test("textOn reads rgb() colours as well as hex", () => {
  assert.equal(at.textOn("#ffffff"), "#1d2433");
  assert.equal(at.textOn("#000000"), "#ffffff");
  assert.equal(at.textOn("rgb(63, 44, 23)"), "#ffffff");
  assert.equal(at.textOn("rgb(228, 216, 197)"), "#1d2433");
});

test("classifyTouch calls a pan only when the swipe is clearly sideways", () => {
  /* A thumb scrolling up drifts sideways on its curve: still a scroll. */
  assert.equal(at.classifyTouch(9, -8), "scroll");
  assert.equal(at.classifyTouch(16, 10), "pan");
});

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
  assert.deepEqual([...parties.map((p) => p.label)], ["Liberal (from 1909)", "Labor", "Liberal (from 1949)"]);
});

test("wrapWords breaks long labels at spaces", () => {
  assert.deepEqual([...at.wrapWords("Life expectancy at birth", 18)], ["Life expectancy at", "birth"]);
  assert.deepEqual([...at.wrapWords("Inflation", 18)], ["Inflation"]);
});

test("packRows puts overlapping spans on separate rows", () => {
  assert.deepEqual([...at.packRows([[0, 10], [5, 15], [12, 18], [20, 30]], 1)], [0, 1, 0, 0]);
  assert.deepEqual([...at.packRows([[0, 10], [2, 4], [3, 6]], 0)], [0, 1, 2]);
});

test("share state round-trips and rejects nonsense", () => {
  const defaults = { from: 1895, to: 2027, lanes: ["pm"], metrics: ["unemployment"], premierState: "VIC" };
  const state = { from: -65000, to: 2000, lanes: ["pm", "events", "premier"], metrics: ["inflation", "population"], premierState: "QLD", hiddenCategories: ["culture"], shade: false };
  const back = at.decodeState(`#${at.encodeState(state)}`, defaults);
  assert.equal(back.from, -65000);
  assert.equal(back.to, 2000);
  assert.deepEqual([...back.lanes], state.lanes);
  assert.deepEqual([...back.metrics], state.metrics);
  assert.equal(back.premierState, "QLD");
  assert.deepEqual([...back.hiddenCategories], ["culture"]);
  assert.equal(back.shade, false);
  const bad = at.decodeState("#from=3000&to=1000&lanes=pm,bogus&state=XX", defaults);
  assert.equal(bad.from, 1895);
  assert.deepEqual([...bad.lanes], ["pm"]);
  assert.equal(bad.premierState, "VIC");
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
  assert.deepEqual(Object.keys(offices.premiers).sort(), ["NSW", "QLD", "SA", "TAS", "VIC", "WA"]);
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

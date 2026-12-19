import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { load as loadYaml } from "js-yaml";
import { loadScript } from "./load-script.mjs";

const bd = loadScript("budget-daisy/script.js");
bd.FUNCTION_COLOURS = vm.runInContext("FUNCTION_COLOURS", bd);
const read = (name) => loadYaml(readFileSync(new URL(`../_data/${name}.yml`, import.meta.url), "utf8"));
const budgets = read("budgets");
const revenues = read("revenues");

/* Arrays made inside the sandbox have its own Array, so compare them as JSON. */
const plain = (v) => JSON.parse(JSON.stringify(v));

/* Width of text at a size, roughly as a browser would measure it: 0.55em a character. */
const measure = (text, size) => String(text).length * size * 0.55;

/* WCAG contrast ratio between two hex colours. */
function contrast(a, b) {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const [r, g, bl] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      .map((v) => v / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("every spending function in the data has its own fixed colour", () => {
  const names = new Set(Object.values(budgets).flatMap((tree) => tree.children.map((c) => c.name)));
  const missing = [...names].filter((n) => !bd.FUNCTION_COLOURS[n]);
  assert.deepEqual(plain(missing), []);
  const spending = [...names].filter((n) => bd.FUNCTION_COLOURS[n]).map((n) => bd.FUNCTION_COLOURS[n]);
  assert.equal(new Set(spending).size, spending.length, "two functions share a colour");
});

test("colours survive OKLCH round trips", () => {
  for (const hex of ["#3566c8", "#1c9a86", "#e07b29", "#ffffff", "#000000"]) {
    const [l, c, h] = bd.hexToOklch(hex);
    assert.equal(bd.oklchToHex(l, c, h), hex);
  }
});

test("sub-slices stand apart from each other and from their parent", () => {
  for (const [name, parent] of Object.entries(bd.FUNCTION_COLOURS)) {
    for (const count of [2, 3, 5, 8]) {
      const kids = bd.childColours(parent, count);
      assert.equal(kids.length, count);
      assert.equal(new Set(kids).size, count, `${name}: repeated colour among ${count}`);
      kids.forEach((kid, i) => {
        if (i) assert.ok(contrast(kid, kids[i - 1]) > 1.25, `${name}: neighbours ${kids[i - 1]} and ${kid} too alike`);
      });
    }
  }
});

test("labels are dark or white, whichever reads better", () => {
  assert.equal(bd.textOn("#ffffff"), "#16202c");
  assert.equal(bd.textOn("#0b2545"), "#ffffff");
  for (const hex of Object.values(bd.FUNCTION_COLOURS)) {
    assert.ok(contrast(hex, bd.textOn(hex)) >= 3.5, `${hex} label contrast`);
  }
});

test("colours don't depend on the year or on zoom", () => {
  const trees = Object.values(budgets).map(bd.normalise);
  const all = bd.buildColourMap(trees);
  const fewer = bd.buildColourMap(trees.slice(-3));
  assert.equal(all.get("Health"), bd.FUNCTION_COLOURS.Health);
  assert.equal(fewer.get("Health"), all.get("Health"));
  /* Rows appear in a consistent order across years, so a subset gets the same shades. */
  const key = "Health~Medical services and benefits";
  assert.ok(all.get(key));
  assert.equal(fewer.get(key), all.get(key));
});

test("normalise turns negative rows into offsets and a parent's own amount into Other", () => {
  const tree = bd.normalise({
    name: "Root",
    children: [
      { name: "A", budget: 50, children: [{ name: "A1", budget: 30 }] },
      { name: "B", children: [{ name: "B1", budget: 40 }, { name: "Refunds", budget: -10 }] }
    ]
  });
  const [a, b] = tree.children;
  assert.equal(a.value, 50);
  assert.deepEqual(plain(a.children.map((c) => [c.name, c.value, Boolean(c.residual)])), [["A1", 30, false], ["Other", 20, true]]);
  assert.equal(b.value, 30);
  assert.deepEqual(plain(b.children.map((c) => c.name)), ["B1"]);
  assert.deepEqual(plain(b.offsets.map((o) => [o.name, o.value])), [["Refunds", -10]]);
});

test("the published data normalises with no negative slices and totals that add up", () => {
  for (const [year, raw] of [...Object.entries(budgets), ...Object.entries(revenues)]) {
    const walk = (node, path) => {
      for (const kid of node.children) {
        assert.ok(kid.value > 0, `${year} ${path}${kid.name} is ${kid.value}`);
        walk(kid, `${path}${kid.name} > `);
      }
      if (node.children.length) {
        const sum = node.children.reduce((s, k) => s + k.value, 0) + node.offsets.reduce((s, o) => s + o.value, 0);
        assert.ok(Math.abs(sum - node.value) <= Math.abs(node.value) * 0.006 + 1, `${year} ${path}${node.name}: ${sum} vs ${node.value}`);
      }
    };
    walk(bd.normalise(raw), "");
  }
});

test("labour and employment items sit under their own heading, with Immigration beside it", () => {
  const tree = bd.normalise(budgets["2026-27"]);
  const tourism = bd.findPath(tree, ["Other economic affairs", "Tourism and area promotion"]);
  assert.deepEqual(plain(tourism.children), []);
  const labour = bd.findPath(tree, ["Other economic affairs", "Labour and employment affairs"]);
  assert.ok(labour.children.some((c) => c.name === "Labour market assistance to job seekers and industry"));
  /* The PBO's labour total leaves Immigration out, so it sits beside labour. */
  assert.equal(labour.value, labour.children.reduce((sum, c) => sum + c.value, 0));
  assert.ok(bd.findPath(tree, ["Other economic affairs", "Immigration"]));
});

test("money and shares read naturally", () => {
  assert.equal(bd.formatMoney(806.6e9), "$806.6 billion");
  assert.equal(bd.formatMoney(1.25e12), "$1.25 trillion");
  assert.equal(bd.formatMoney(950e6), "$950 million");
  assert.equal(bd.formatMoney(42.5e6), "$42.5 million");
  assert.equal(bd.formatMoney(-3e9), "−$3 billion");
  assert.equal(bd.formatShort(299.4e9), "$299bn");
  assert.equal(bd.formatShort(56.2e9), "$56.2bn");
  assert.equal(bd.formatShort(821e6), "$821m");
  assert.equal(bd.formatShare(37.2), "37%");
  assert.equal(bd.formatShare(6.46), "6.5%");
  assert.equal(bd.formatShare(0.04), "under 0.1%");
});

test("estimate years are the ones not yet finished", () => {
  const dec2026 = new Date(2026, 11, 20);
  assert.equal(bd.isEstimate("2026-27", dec2026), true);
  assert.equal(bd.isEstimate("2025-26", dec2026), false);
  assert.equal(bd.isEstimate("2025-26", new Date(2026, 4, 1)), true);
  assert.equal(bd.isEstimate("2025-26", new Date(2026, 6, 1)), false);
});

test("change from the year before", () => {
  const years = Object.keys(budgets).sort();
  const trees = new Map(years.map((y) => [y, bd.normalise(budgets[y])]));
  const health = bd.changeFrom(trees, years, "2026-27", ["Health"]);
  assert.equal(health.prevYear, "2025-26");
  assert.equal(health.now, bd.findPath(trees.get("2026-27"), ["Health"]).value);
  assert.equal(health.prev, bd.findPath(trees.get("2025-26"), ["Health"]).value);
  assert.equal(bd.changeFrom(trees, years, years[0], ["Health"]), null);
  /* GST to the states first appears as its own row in 2000-01. */
  const gst = bd.changeFrom(trees, years, "2000-01", ["GST revenue provision to the states (2000-01 to 2006-07)"]);
  assert.equal(gst.prev, null);
  assert.equal(bd.formatChange(gst), "New this year");
  assert.equal(bd.formatChange({ prev: 100e9, now: 103.5e9 }), "+$3.5 billion (+3.5%)");
  assert.equal(bd.formatChange({ prev: 2.5e9, now: 2.19e9 }), "−$310 million (−12%)");
  assert.equal(bd.formatChange({ prev: 5e9, now: 5e9 }), "No change");
  assert.equal(bd.formatChange(null), null);
});

test("share series follows a row across years", () => {
  const years = Object.keys(budgets).sort();
  const trees = new Map(years.map((y) => [y, bd.normalise(budgets[y])]));
  const health = bd.shareSeries(trees, years, ["Health"]);
  assert.equal(health.length, years.length);
  assert.equal(health[0][0], 1964);
  assert.ok(health.every(([, pct]) => pct > 0 && pct < 100));
  assert.deepEqual(plain(bd.shareSeries(trees, years, ["Not a row"])), []);
});

test("fitLabel prefers a big curved label and falls back to radial or nothing", () => {
  const wide = bd.fitLabel("Health", "$126bn", { x0: 0, x1: 1.2, y0: 100, y1: 160 }, measure);
  assert.equal(wide.mode, "curved");
  assert.equal(wide.size, 13);
  assert.deepEqual(plain(wide.lines), ["Health", "$126bn"]);
  const thin = bd.fitLabel("Defence", "$52.6bn", { x0: 0, x1: 0.12, y0: 100, y1: 200 }, measure);
  assert.equal(thin.mode, "radial");
  assert.equal(bd.fitLabel("Fuel and energy", "$15bn", { x0: 0, x1: 0.01, y0: 100, y1: 200 }, measure), null);
  assert.equal(bd.fitLabel("Anything", "$1bn", { x0: 0, x1: 1, y0: 100, y1: 105 }, measure), null);
});

test("label arcs read upright on both halves of the circle", () => {
  /* Across the top the path runs clockwise (sweep 1), across the bottom anticlockwise. */
  assert.match(bd.labelArcPath(-0.3, 0.3, 100), / 0 0 1 /);
  assert.match(bd.labelArcPath(Math.PI - 0.3, Math.PI + 0.3, 100), / 0 0 0 /);
  const [outer, inner] = bd.curvedLineRadii({ x0: -0.2, x1: 0.2, y0: 100, y1: 160 }, 2, 12);
  assert.ok(outer > inner, "first line outside across the top");
  const [first, second] = bd.curvedLineRadii({ x0: 3, x1: 3.3, y0: 100, y1: 160 }, 2, 12);
  assert.ok(first < second, "first line inside across the bottom");
});

test("wrapTwo balances lines and truncateWords cuts at a word", () => {
  const chars = (t) => t.length;
  assert.deepEqual(plain(bd.wrapTwo("Social security and welfare", chars)), ["Social security", "and welfare"]);
  assert.deepEqual(plain(bd.wrapTwo("Health", chars)), ["Health"]);
  assert.equal(bd.truncateWords("Transport and communication", 16, chars), "Transport and…");
  assert.equal(bd.truncateWords("Transport and communication", 3, chars), null);
});

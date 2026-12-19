import { test } from "node:test";
import assert from "node:assert/strict";
import { loadScript } from "./load-script.mjs";

const rs = loadScript("report-search/script.js");

test("excerpts keep Pagefind's marks and escape everything else", () => {
  assert.equal(rs.cleanExcerpt("Cut <mark>stamp</mark> duty"), "Cut <mark>stamp</mark> duty");
  assert.equal(rs.cleanExcerpt("<img src=x onerror=alert(1)> <mark>tax</mark>"), "&lt;img src=x onerror=alert(1)&gt; <mark>tax</mark>");
  assert.equal(rs.cleanExcerpt("Rates &amp; <mark>levies</mark>"), "Rates &amp; <mark>levies</mark>");
  assert.equal(rs.cleanExcerpt("<mark>open"), "<mark>open</mark>");
  assert.equal(rs.cleanExcerpt("Recommendation 3, page 12. Build <mark>more</mark>"), "Build <mark>more</mark>");
});

test("recommendation anchors carry the page number", () => {
  assert.deepEqual({ ...rs.anchorInfo("/report-search/reports/x.html#r3-p12") }, { n: 3, page: 12 });
  assert.deepEqual({ ...rs.anchorInfo("/report-search/reports/x.html#r7") }, { n: 7, page: null });
  assert.equal(rs.anchorInfo("/report-search/reports/x.html"), null);
  assert.equal(rs.pageLink("https://example.org/a.pdf", 12), "https://example.org/a.pdf#page=12");
  assert.equal(rs.pageLink("javascript:alert(1)", 12), "");
});

test("dates show the month alone when the day isn't known", () => {
  assert.equal(rs.formatDate("2024-06-01"), "Jun 2024");
  assert.equal(rs.formatDate("2024-06-14"), "14 Jun 2024");
  assert.equal(rs.formatDate(undefined), "");
});

test("search state round-trips through the URL", () => {
  const state = { q: "housing supply", sort: "newest", filters: { org: ["Grattan Institute", "e61 Institute"], year: ["2024"] } };
  const search = rs.searchFromState(state);
  assert.equal(search, "?q=housing+supply&org=Grattan+Institute&org=e61+Institute&year=2024&sort=newest");
  const back = rs.stateFromSearch(search);
  assert.equal(back.q, state.q);
  assert.equal(back.sort, "newest");
  assert.deepEqual(JSON.parse(JSON.stringify(back.filters)), state.filters);
  assert.equal(rs.searchFromState({ q: "", sort: "relevance", filters: {} }), "");
  assert.equal(rs.stateFromSearch("?sort=bogus&colour=red").sort, "relevance");
});

test("a group's own selection is left out when counting that group", () => {
  const filters = { org: ["Grattan Institute"], kind: ["Report"] };
  assert.deepEqual(JSON.parse(JSON.stringify(rs.pagefindFilters(filters))), { org: { any: ["Grattan Institute"] }, kind: { any: ["Report"] } });
  assert.deepEqual(JSON.parse(JSON.stringify(rs.pagefindFilters(filters, "org"))), { kind: { any: ["Report"] } });
});

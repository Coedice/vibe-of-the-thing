/* Report Search: a Pagefind index of one small page per report (see build_pages.py).
   Pagefind loads only the index chunks a search needs, so nothing big is downloaded up front. */

const PAGEFIND_PATH = "/pagefind/pagefind.js";
const TOPICS_PATH = "/report-search/topics/topics.json"; // written by topic_pages.py
const PAGE_SIZE = 10;
const MATCHES_SHOWN = 3;
const FILTER_GROUPS = [
  { key: "topic", label: "Topic" },
  { key: "org", label: "Organisation" },
  { key: "kind", label: "Document kind" },
  { key: "year", label: "Year" }
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let pagefind = null;
let state = { q: "", sort: "relevance", filters: {} };
let results = [];
let shown = 0;
let searchToken = 0;
let debounceTimer;
let topicNames = {}; // topic id -> name, for the Topic filter
let topicsWithPages = new Set(); // topic ids whose who-wants-what page has recommendations

// ---------- Pure helpers (tested in tests/report-search.test.mjs) ----------

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&amp;", "&");
}

// Pagefind excerpts are text with <mark> around matches. Keep the marks, escape everything else.
function cleanExcerpt(excerpt) {
  const parts = String(excerpt ?? "").split(/(<mark>|<\/mark>)/);
  let open = false;
  let out = "";
  for (const part of parts) {
    if (part === "<mark>") {
      if (!open) out += "<mark>";
      open = true;
    } else if (part === "</mark>") {
      if (open) out += "</mark>";
      open = false;
    } else {
      out += escapeHtml(decodeEntities(part));
    }
  }
  if (open) out += "</mark>";
  // Each recommendation sits under a "Recommendation 3, page 12" heading, which isn't worth showing.
  return out.replace(/^Recommendation \d+(?:, page \d+)?\.\s*/, "");
}

// Only allow http(s) links from scraped data
function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

// A sub-result's anchor is "#r3" or "#r3-p12": recommendation 3, on page 12 of the PDF.
function anchorInfo(url) {
  const match = /#r(\d+)(?:-p(\d+))?$/.exec(url || "");
  if (!match) return null;
  return { n: Number(match[1]), page: match[2] ? Number(match[2]) : null };
}

function pageLink(sourceUrl, page) {
  const base = safeUrl(sourceUrl);
  if (!base) return "";
  return page ? `${base.split("#")[0]}#page=${page}` : base;
}

// "2024-06-14" -> "14 Jun 2024"; "2024-06-01" -> "Jun 2024" (most dates are only known to the month)
function formatDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  if (!match) return "";
  const [, y, m, d] = match;
  const month = MONTHS[Number(m) - 1];
  if (!month) return y;
  return d === "01" ? `${month} ${y}` : `${Number(d)} ${month} ${y}`;
}

function stateFromSearch(search) {
  const params = new URLSearchParams(search);
  const filters = {};
  for (const { key } of FILTER_GROUPS) {
    const values = params.getAll(key).filter(Boolean);
    if (values.length) filters[key] = [...new Set(values)];
  }
  return {
    q: (params.get("q") || "").trim(),
    sort: params.get("sort") === "newest" ? "newest" : "relevance",
    filters
  };
}

function searchFromState(s) {
  const params = new URLSearchParams();
  if (s.q) params.set("q", s.q);
  for (const { key } of FILTER_GROUPS) {
    for (const value of s.filters[key] || []) params.append(key, value);
  }
  if (s.sort === "newest") params.set("sort", "newest");
  const text = params.toString();
  return text ? `?${text}` : "";
}

// Pagefind filter object: any value within a group, every group together
function pagefindFilters(filters, skipKey) {
  const out = {};
  for (const [key, values] of Object.entries(filters)) {
    if (key !== skipKey && values.length) out[key] = { any: values };
  }
  return out;
}

function activeFilterCount(filters) {
  return Object.values(filters).reduce((sum, values) => sum + values.length, 0);
}

function plural(n, one, many) {
  return `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;
}

// A stable element id for a filter value, so focus survives the list being redrawn
function filterId(key, value) {
  return `f-${key}-${String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

// Years newest first, everything else A to Z by what's shown (topic names, not ids)
function sortedValues(key, counts, labels = {}) {
  const values = Object.keys(counts);
  if (key === "year") return values.sort((a, b) => b.localeCompare(a));
  const label = value => labels[value] || value;
  return values.sort((a, b) => label(a).localeCompare(label(b)));
}

// topics.json is a list of { id, name, recommendations }, busiest first
function topicNameMap(topics) {
  return Object.fromEntries((topics || []).map(t => [t.id, t.name]));
}

function topicIdsWithPages(topics) {
  return new Set((topics || []).filter(t => t.recommendations > 0).map(t => t.id));
}

// With exactly one topic picked in the filter, point to that topic's who-wants-what page
function topicLinkHtml(selected, names, withPages) {
  if (!selected || selected.length !== 1 || !withPages.has(selected[0])) return "";
  const id = selected[0];
  return `<a href="/report-search/topics/${encodeURIComponent(id)}.html">Who wants what on ${escapeHtml(names[id] || id)} &rarr;</a>`;
}

// ---------- Search ----------

async function runSearch() {
  const token = ++searchToken;
  const term = state.q || null;
  const sort = !term || state.sort === "newest" ? { date: "desc" } : undefined;
  const options = { filters: pagefindFilters(state.filters) };
  if (sort) options.sort = sort;

  const main = await pagefind.search(term, options);
  if (token !== searchToken) return;
  if (main === null) return; // superseded inside Pagefind

  // Counts for a group come from a search without that group's own selection,
  // so picking one organisation doesn't zero out every other organisation.
  const counts = {};
  for (const { key } of FILTER_GROUPS) counts[key] = main.filters?.[key] || {};
  for (const key of Object.keys(state.filters)) {
    if (!state.filters[key]?.length) continue;
    const other = await pagefind.search(term, { filters: pagefindFilters(state.filters, key) });
    if (token !== searchToken) return;
    counts[key] = other?.filters?.[key] || counts[key];
  }

  results = main.results;
  shown = 0;
  renderFilters(counts);
  document.getElementById("results").innerHTML = "";
  if (results.length) await renderMore(token); else await renderEmpty(token);
  if (token !== searchToken) return;
  if (!results.length) document.getElementById("showMore").hidden = true;
  renderStatus(results.length);
}

function scheduleSearch(delay = 200) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    writeUrl();
    runSearch().catch(showError);
  }, delay);
}

function writeUrl() {
  const url = `${window.location.pathname}${searchFromState(state)}`;
  history.replaceState(null, "", url);
}

// ---------- Rendering ----------

function renderStatus(total) {
  const status = document.getElementById("status");
  const filtering = activeFilterCount(state.filters) > 0;
  if (!state.q && !filtering) {
    status.textContent = "The newest reports. Search above or pick a filter to narrow them down.";
  } else if (total === 0) {
    status.textContent = state.q ? `No reports match "${state.q}"${filtering ? " with these filters" : ""}.` : "No reports match these filters.";
  } else {
    const order = state.q && state.sort === "relevance" ? "best match first" : "newest first";
    status.textContent = `${plural(total, "report", "reports")}, ${order}.`;
  }
  const topicLink = document.getElementById("topicLink");
  if (topicLink) {
    topicLink.innerHTML = topicLinkHtml(state.filters.topic, topicNames, topicsWithPages);
    topicLink.hidden = !topicLink.innerHTML;
  }
}

// Nothing matched: say what to try, then show the newest reports so the page isn't a dead end.
async function renderEmpty(token) {
  const filtering = activeFilterCount(state.filters) > 0;
  const list = document.getElementById("results");
  list.innerHTML = `<div class="empty-state">
    <p>Try fewer or more general words. Search matches whole words and their common endings, so "tax" finds "taxes" and "taxing".</p>
    ${filtering ? "<p><button type=\"button\" class=\"button button-secondary\" data-clear>Clear the filters</button></p>" : ""}
  </div>`;
  list.querySelector("[data-clear]")?.addEventListener("click", clearFilters);
  const newest = await pagefind.search(null, { sort: { date: "desc" } });
  const data = await Promise.all((newest?.results || []).slice(0, 5).map(r => r.data()));
  if (token !== searchToken) return;
  const q = state.q;
  state.q = ""; // render them as plain report cards
  list.insertAdjacentHTML("beforeend", `<h2 class="newest-heading">Newest reports</h2>${data.map(reportCardHtml).join("")}`);
  state.q = q;
}

async function renderMore(token) {
  const list = document.getElementById("results");
  const batch = results.slice(shown, shown + PAGE_SIZE);
  const data = await Promise.all(batch.map(r => r.data()));
  if (token !== searchToken) return;
  list.insertAdjacentHTML("beforeend", data.map(reportCardHtml).join(""));
  shown += batch.length;
  const more = document.getElementById("showMore");
  more.hidden = shown >= results.length;
  more.textContent = `Show more reports (${plural(results.length - shown, "more", "more")})`;
}

function reportCardHtml(doc) {
  const meta = doc.meta || {};
  const source = safeUrl(meta.source_url);
  const landing = safeUrl(meta.page_url);
  const total = Number(meta.recommendations) || 0;
  const matches = state.q
    ? (doc.sub_results || []).map(sub => ({ ...sub, anchor: anchorInfo(sub.url) })).filter(sub => sub.anchor)
    : [];
  const titleMatch = state.q && (doc.sub_results || []).some(sub => !anchorInfo(sub.url) && sub.excerpt?.includes("<mark>"));

  const facts = [
    `<span class="org">${escapeHtml(meta.org)}</span>`,
    meta.kind ? `<span class="kind">${escapeHtml(meta.kind)}</span>` : "",
    meta.date ? `<time datetime="${escapeHtml(meta.date)}">${escapeHtml(formatDate(meta.date))}</time>` : ""
  ].filter(Boolean).join("");

  const title = escapeHtml(meta.title || "Untitled report");
  const heading = source ? `<a href="${escapeHtml(source)}" target="_blank" rel="noopener">${title}</a>` : title;

  let summary;
  if (!state.q) {
    summary = total ? plural(total, "recommendation", "recommendations") : "No recommendations picked out yet";
  } else if (matches.length) {
    summary = `${plural(matches.length, "matching recommendation", "matching recommendations")}${total ? ` of ${total}` : ""}`;
  } else {
    summary = titleMatch ? "The title matches" : "Matches the report";
  }

  const matchItems = matches.map((sub, i) => {
    const link = sub.anchor.page && source
      ? `<a class="page-link" href="${escapeHtml(pageLink(source, sub.anchor.page))}" target="_blank" rel="noopener">Open at page ${sub.anchor.page}</a>`
      : "";
    return `<li${i >= MATCHES_SHOWN ? " hidden" : ""}><p>${cleanExcerpt(sub.excerpt)}</p>${link}</li>`;
  }).join("");
  const extra = matches.length - MATCHES_SHOWN;

  const links = [
    source ? `<a href="${escapeHtml(source)}" target="_blank" rel="noopener">Open the report</a>` : "",
    landing ? `<a href="${escapeHtml(landing)}" target="_blank" rel="noopener">Publisher's page</a>` : "",
    total ? `<a href="${escapeHtml(doc.url)}">All ${plural(total, "recommendation", "recommendations")}</a>` : ""
  ].filter(Boolean).join("");

  return `<article class="report-result">
    <div class="report-facts">${facts}</div>
    <h3>${heading}</h3>
    <p class="match-summary">${summary}</p>
    ${matchItems ? `<ul class="matches">${matchItems}</ul>` : ""}
    ${extra > 0 ? `<button type="button" class="button button-ghost more-matches" data-more>Show ${plural(extra, "more match", "more matches")}</button>` : ""}
    ${links ? `<div class="report-links">${links}</div>` : ""}
  </article>`;
}

function renderFilters(counts) {
  const container = document.getElementById("filterGroups");
  const openGroups = new Set([...container.querySelectorAll("details[open]")].map(d => d.dataset.key));
  const firstRender = !container.children.length;
  const focused = document.activeElement?.closest?.("#filterGroups") ? document.activeElement.id : null;

  const scrolls = Object.fromEntries([...container.querySelectorAll("details")].map(d => [d.dataset.key, d.querySelector("ul")?.scrollTop || 0]));
  container.innerHTML = FILTER_GROUPS.map(({ key, label }) => {
    const selected = state.filters[key] || [];
    const groupCounts = { ...(counts[key] || {}) };
    for (const value of selected) if (!(value in groupCounts)) groupCounts[value] = 0;
    const labels = key === "topic" ? topicNames : {};
    const values = sortedValues(key, groupCounts, labels);
    if (!values.length) return "";
    const open = selected.length > 0 || (firstRender ? key === "kind" || key === "topic" : openGroups.has(key));
    const options = values.map(value => {
      const id = filterId(key, value);
      const n = groupCounts[value];
      const checked = selected.includes(value);
      return `<li${n === 0 && !checked ? " class=\"empty\"" : ""}>
        <input type="checkbox" id="${id}" data-key="${key}" value="${escapeHtml(value)}"${checked ? " checked" : ""}>
        <label for="${id}"><span>${escapeHtml(labels[value] || value)}</span><span class="count">${n.toLocaleString("en-AU")}</span></label>
      </li>`;
    }).join("");
    return `<details class="filter-group" data-key="${key}"${open ? " open" : ""}>
      <summary>${label}${selected.length ? ` <span class="filter-count">${selected.length}</span>` : ""}</summary>
      <fieldset><legend class="visually-hidden">${label}</legend><ul>${options}</ul></fieldset>
    </details>`;
  }).join("");

  container.querySelectorAll("details").forEach(d => {
    const ul = d.querySelector("ul");
    if (ul) ul.scrollTop = scrolls[d.dataset.key] || 0;
  });
  if (focused) document.getElementById(focused)?.focus();
  const active = activeFilterCount(state.filters);
  document.getElementById("activeCount").textContent = active ? String(active) : "";
  document.getElementById("clearFilters").hidden = active === 0;
}

function showError(error) {
  console.error(error);
  document.getElementById("status").textContent = "The search index couldn't be loaded. Try reloading the page.";
}

// ---------- Events ----------

function clearFilters() {
  state.filters = {};
  scheduleSearch(0);
}

function bindEvents() {
  const input = document.getElementById("searchInput");
  const sort = document.getElementById("sortSelect");
  input.value = state.q;
  sort.value = state.sort;

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    if (state.q) pagefind.preload(state.q);
    scheduleSearch();
  });
  document.getElementById("searchForm").addEventListener("submit", event => {
    event.preventDefault();
    state.q = input.value.trim();
    scheduleSearch(0);
  });
  sort.addEventListener("change", () => {
    state.sort = sort.value;
    scheduleSearch(0);
  });
  document.getElementById("filterGroups").addEventListener("change", event => {
    const box = event.target;
    if (!box.matches?.("input[type=checkbox]")) return;
    const key = box.dataset.key;
    const values = new Set(state.filters[key] || []);
    if (box.checked) values.add(box.value); else values.delete(box.value);
    if (values.size) state.filters[key] = [...values]; else delete state.filters[key];
    scheduleSearch(0);
  });
  document.getElementById("clearFilters").addEventListener("click", clearFilters);
  document.getElementById("showMore").addEventListener("click", () => renderMore(searchToken).catch(showError));
  document.getElementById("results").addEventListener("click", event => {
    const button = event.target.closest?.("[data-more]");
    if (!button) return;
    button.closest(".report-result").querySelectorAll(".matches li[hidden]").forEach(li => { li.hidden = false; });
    button.remove();
  });
}

// Topic names for the filter (without them it shows topic ids) and which topics have pages
async function loadTopics() {
  try {
    const response = await fetch(TOPICS_PATH);
    if (!response.ok) return;
    const topics = await response.json();
    topicNames = topicNameMap(topics);
    topicsWithPages = topicIdsWithPages(topics);
  } catch (error) {
    console.warn("Topic names couldn't be loaded", error);
  }
}

async function init() {
  state = stateFromSearch(window.location.search);
  const topicsLoaded = loadTopics();
  const filters = document.getElementById("filters");
  if (matchMedia("(width <= 900px)").matches) filters.open = false;
  try {
    pagefind = await import(PAGEFIND_PATH);
    // Pagefind favours short pages by default, which puts reports with no recommendations
    // (title only) above ones with several matching recommendations. 0.2 evens that out.
    await pagefind.options({ excerptLength: 40, ranking: { pageLength: 0.2 } });
    await pagefind.filters(); // filter counts come back with each search once these are loaded
  } catch (error) {
    showError(error);
    return;
  }
  bindEvents();
  await topicsLoaded;
  await runSearch();
}

document.addEventListener("DOMContentLoaded", () => {
  init().catch(showError);
});

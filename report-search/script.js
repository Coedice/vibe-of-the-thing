---
---
let allReports = [];
let searchTimeout;
let uniqueThinkTanks = new Set();

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Scraped text is untrusted, so escape it before it goes anywhere near innerHTML
function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

// Only allow http(s) links from scraped data
function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "#";
  } catch {
    return "#";
  }
}

// Some reports have no extracted title, so name them after their file, e.g. ".../AU-after-covid.pdf" -> "AU after covid"
function titleFromUrl(url) {
  try {
    const path = new URL(url).pathname;
    const file = decodeURIComponent(path.split("/").filter(Boolean).pop() || "");
    const name = file.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[-_+]+/g, " ").replace(/\s+/g, " ").trim();
    return name || "Untitled report";
  } catch {
    return "Untitled report";
  }
}

function reportTitle(report) {
  const title = (report.title || "").trim();
  if (!title || /^untitled\b/i.test(title) || title === "Error") {
    return titleFromUrl(report.source_url);
  }
  return title;
}

function buildSearchPattern(query, useRegex) {
  if (useRegex) {
    return new RegExp(query, "gi");
  }
  return new RegExp(escapeRegex(query), "gi");
}


// Load reports from JSON API
async function loadReports() {
  const loadingEl = document.getElementById("loading");
  loadingEl.style.display = "block";
    
  try {
    const response = await fetch("/report-search/api.json");
    const jsonData = await response.json();
        
    const reports = jsonData.reports || [];
        
    // Track report indices per think tank
    const thinkTankIndices = new Map();
        
    // Collect unique think tanks and assign report indices
    allReports = reports.map(report => {
      uniqueThinkTanks.add(report.think_tank);
            
      // Get or initialize the index for this think tank
      const currentIndex = thinkTankIndices.get(report.slug) || 0;
      thinkTankIndices.set(report.slug, currentIndex + 1);
            
      return {
        ...report,
        reportIndex: currentIndex,
        recommendations: report.recommendations || []
      };
    });
        
    // Initialize filters
    initializeFilters();
        
    loadingEl.style.display = "none";
    updateStats();
        
  } catch (error) {
    console.error("Error loading reports:", error);
    loadingEl.innerHTML = `<div class="no-results">Error loading reports: ${escapeHtml(error.message)}</div>`;
  }
}

// Initialize filter pills
function initializeFilters() {
  const filterList = document.getElementById("filterList");
  const tanks = Array.from(uniqueThinkTanks).sort();
    
  // Add "All" pill
  const allPill = document.createElement("a");
  allPill.className = "pill active-filter";
  allPill.textContent = "All";
  allPill.onclick = (e) => {
    e.preventDefault();
    filterByThinkTanks([]);
  };
  filterList.appendChild(allPill);
    
  // Add individual think tank pills
  tanks.forEach(tank => {
    const pill = document.createElement("a");
    pill.className = "pill";
    pill.textContent = tank;
    pill.onclick = (e) => {
      e.preventDefault();
      toggleThinkTankFilter(tank, e.target);
    };
    filterList.appendChild(pill);
  });
}

// Track selected filters
let selectedThinkTanks = [];

// Toggle think tank filter
function toggleThinkTankFilter(tank, element) {
  const allPill = document.querySelector(".pill-row .pill:first-child");
    
  if (selectedThinkTanks.includes(tank)) {
    selectedThinkTanks = selectedThinkTanks.filter(t => t !== tank);
  } else {
    selectedThinkTanks.push(tank);
  }
    
  // Update UI
  const pills = document.querySelectorAll(".pill-row .pill");
  if (selectedThinkTanks.length === 0) {
    pills.forEach(p => p.classList.remove("active-filter"));
    allPill.classList.add("active-filter");
  } else {
    allPill.classList.remove("active-filter");
    pills.forEach((p, i) => {
      if (i === 0) return; // Skip "All" pill
      if (selectedThinkTanks.includes(p.textContent)) {
        p.classList.add("active-filter");
      } else {
        p.classList.remove("active-filter");
      }
    });
  }
    
  performSearch();
}

// Filter by think tanks
function filterByThinkTanks(tanks) {
  selectedThinkTanks = tanks;
    
  // Update UI
  const pills = document.querySelectorAll(".pill-row .pill");
  pills.forEach((p, i) => {
    if (i === 0) {
      p.classList.toggle("active-filter", tanks.length === 0);
    } else {
      p.classList.toggle("active-filter", tanks.includes(p.textContent));
    }
  });
    
  performSearch();
}

// Get reports to search
function getReportsToSearch() {
  if (selectedThinkTanks.length === 0) {
    return allReports;
  }
  return allReports.filter(r => selectedThinkTanks.includes(r.think_tank));
}

// Update stats display
function updateStats() {
  const statsEl = document.getElementById("stats");
  const reportsToSearch = getReportsToSearch();
  const tankCount = selectedThinkTanks.length === 0 ? uniqueThinkTanks.size : selectedThinkTanks.length;
    
  statsEl.textContent = `Searching ${reportsToSearch.length} reports from ${tankCount} think tank${tankCount > 1 ? "s" : ""}`;
}

// Perform search
// Regex searches run in a worker so a slow pattern can be stopped instead of freezing the tab
const REGEX_TIME_LIMIT_MS = 3000;
const regexWorkerSource = `
let recommendations = [];
onmessage = (event) => {
  const message = event.data;
  if (message.type === "data") {
    recommendations = message.recommendations;
    return;
  }
  const pattern = new RegExp(message.source, message.flags);
  const matches = [];
  for (const reportIndex of message.reportIndices) {
    const recs = recommendations[reportIndex] || [];
    for (let recIndex = 0; recIndex < recs.length; recIndex++) {
      const ranges = [];
      for (const match of recs[recIndex].matchAll(pattern)) {
        if (match[0] !== "") {
          ranges.push([match.index, match.index + match[0].length]);
        }
      }
      if (ranges.length > 0) {
        matches.push([reportIndex, recIndex, ranges]);
      }
    }
  }
  postMessage({ id: message.id, matches });
};`;

let regexWorker = null;
let searchCounter = 0;

function startRegexWorker() {
  if (regexWorker) {
    regexWorker.terminate();
  }
  const blob = new Blob([regexWorkerSource], { type: "text/javascript" });
  regexWorker = new Worker(URL.createObjectURL(blob));
  regexWorker.postMessage({ type: "data", recommendations: allReports.map(r => r.recommendations) });
}

function runRegexSearch(pattern, reports, searchId) {
  return new Promise((resolve) => {
    if (!regexWorker) {
      startRegexWorker();
    }
    const timer = setTimeout(() => {
      // Too slow: kill the worker (and the runaway pattern) and start a fresh one
      startRegexWorker();
      resolve(null);
    }, REGEX_TIME_LIMIT_MS);
    regexWorker.onmessage = (event) => {
      if (event.data.id !== searchId) {
        return;
      }
      clearTimeout(timer);
      resolve(event.data.matches);
    };
    regexWorker.postMessage({
      type: "search",
      id: searchId,
      source: pattern.source,
      flags: pattern.flags,
      reportIndices: reports.map(r => allReports.indexOf(r))
    });
  });
}

// Escape text and wrap the given [start, end] ranges in <mark>
function highlightRanges(text, ranges) {
  let html = "";
  let last = 0;
  for (const [start, end] of ranges) {
    html += escapeHtml(text.slice(last, start)) + "<mark>" + escapeHtml(text.slice(start, end)) + "</mark>";
    last = end;
  }
  return html + escapeHtml(text.slice(last));
}

function showMessage(resultsEl, message) {
  resultsEl.innerHTML = `<div class="no-results">${escapeHtml(message)}</div>`;
}

async function performSearch() {
  const query = document.getElementById("searchInput").value.trim();
  const regexToggle = document.getElementById("regexToggle");
  const useRegex = regexToggle ? regexToggle.checked : false;
  const resultsEl = document.getElementById("results");
  const reportsToSearch = getReportsToSearch();
  const searchId = ++searchCounter;

  updateStats();

  if (!query) {
    showMessage(resultsEl, "Enter a search term to find reports");
    return;
  }

  if (!useRegex && query.length < 2) {
    showMessage(resultsEl, "Please enter at least 2 characters");
    return;
  }

  let searchPattern;
  try {
    searchPattern = buildSearchPattern(query, useRegex);
  } catch (error) {
    showMessage(resultsEl, `Invalid regex: ${error.message}`);
    return;
  }

  // A pattern that matches empty text (like "x*") would match every recommendation
  if (useRegex && new RegExp(searchPattern.source, "i").test("")) {
    showMessage(resultsEl, "That pattern matches empty text, so it would match everything. Make it more specific.");
    return;
  }

  // Find matches as [report, recommendation index, highlight ranges]
  let matches;
  if (useRegex) {
    resultsEl.innerHTML = '<div class="no-results">Searching…</div>';
    const raw = await runRegexSearch(searchPattern, reportsToSearch, searchId);
    if (searchId !== searchCounter) {
      return; // a newer search has started
    }
    if (raw === null) {
      showMessage(resultsEl, `That pattern took longer than ${REGEX_TIME_LIMIT_MS / 1000} seconds, so it was stopped. Try a simpler one.`);
      return;
    }
    matches = raw.map(([reportIndex, recIndex, ranges]) => [allReports[reportIndex], recIndex, ranges]);
  } else {
    matches = [];
    for (const report of reportsToSearch) {
      report.recommendations.forEach((rec, recIndex) => {
        const ranges = [];
        for (const match of rec.matchAll(searchPattern)) {
          ranges.push([match.index, match.index + match[0].length]);
        }
        if (ranges.length > 0) {
          matches.push([report, recIndex, ranges]);
        }
      });
    }
  }

  const searchResults = matches.map(([report, recIndex, ranges]) => ({
    report,
    recommendationIndex: recIndex,
    recommendationId: `${report.slug}.${report.reportIndex}.${recIndex}`,
    excerpt: highlightRanges(report.recommendations[recIndex], ranges),
    title: reportTitle(report)
  }));

  // Sort by report (group similar results together)
  const sortedResults = searchResults.sort((a, b) => {
    if (a.report.think_tank !== b.report.think_tank) {
      return a.report.think_tank.localeCompare(b.report.think_tank);
    }
    if (a.report.reportIndex !== b.report.reportIndex) {
      return a.report.reportIndex - b.report.reportIndex;
    }
    return a.recommendationIndex - b.recommendationIndex;
  });

  // Display results
  if (sortedResults.length === 0) {
    showMessage(resultsEl, "No results found. Try different search terms.");
    return;
  }

  currentResults = sortedResults;
  shownCount = 0;
  resultsEl.innerHTML = `<div class="results-count" role="status">${sortedResults.length.toLocaleString("en-AU")} result${sortedResults.length === 1 ? "" : "s"}</div><div class="results-list"></div>`;
  showMoreResults();
}

// Results render a page at a time, so common words don't build thousands of cards at once
const RESULTS_PAGE_SIZE = 50;
let currentResults = [];
let shownCount = 0;

function resultCardHtml({ report, recommendationId, excerpt, title }) {
  return `
        <div class="result-card">
          <div class="result-header">
            <div>
              <div class="think-tank">${escapeHtml(report.think_tank)} <span class="rec-id">${escapeHtml(recommendationId)}</span></div>
              <div class="report-meta">${escapeHtml(title)}</div>
            </div>
          </div>
          <div class="result-excerpt">${excerpt}</div>
          <a href="${escapeHtml(safeUrl(report.source_url))}" target="_blank" rel="noopener" class="source-link">View Full Report →</a>
        </div>
      `;
}

function showMoreResults() {
  const resultsEl = document.getElementById("results");
  const list = resultsEl.querySelector(".results-list");
  if (!list) {
    return;
  }
  const next = currentResults.slice(shownCount, shownCount + RESULTS_PAGE_SIZE);
  list.insertAdjacentHTML("beforeend", next.map(resultCardHtml).join(""));
  shownCount += next.length;

  resultsEl.querySelector(".show-more")?.remove();
  const remaining = currentResults.length - shownCount;
  if (remaining > 0) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary show-more";
    button.textContent = `Show ${Math.min(RESULTS_PAGE_SIZE, remaining)} more (${remaining.toLocaleString("en-AU")} left)`;
    button.addEventListener("click", showMoreResults);
    resultsEl.appendChild(button);
  }
}

// Event listeners
document.addEventListener("DOMContentLoaded", () => {
  const searchInput = document.getElementById("searchInput");
  const regexToggle = document.getElementById("regexToggle");
    
  // Debounced search on input
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(performSearch, 300);
  });

  regexToggle.addEventListener("change", performSearch);
    
  // Load reports on page load
  loadReports();
});

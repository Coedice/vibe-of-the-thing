/* exported childClick, filterByParty, filterByDate, toggleStar, openBill, setMobileColumn */
function openBill(billId) {
  // Remove any existing active tag
  const active_tag = document.querySelector(".ticket.active");
  const previous_active_bill = active_tag?.id;
  if (active_tag != null) {
    active_tag.classList.remove("active");
    history.replaceState(null, null, "#");
  }

  // Add active tag if it was not previously active
  if (billId != previous_active_bill) {
    document.getElementById(billId).classList.add("active");
    history.replaceState(null, null, "#" + billId);
  }
}

function childClick(event) {
  event.stopPropagation();
}



function updateColumnCounts() {
  // Update column counts
  const columns = document.getElementsByClassName("column");
  for (const column of columns) {
    let total = 0;
    for (const ticket of column.getElementsByClassName("ticket")) {
      if (ticket.style.display != "none") {
        total++;
      }
    }
    column.getElementsByClassName("columnSize")[0].innerHTML = total;
    const tabCount = document.querySelector(`.mobile-tab[data-column="${column.dataset.column}"] .tab-count`);
    if (tabCount) {
      tabCount.textContent = total;
    }
  }
}

// Both filters live here and are applied together, so one never undoes the other
const activeFilters = {
  party: "clear-filter",
  start: "",
  end: ""
};

function ticketMatchesFilters(ticket) {
  if (activeFilters.party !== "clear-filter" && !ticket.classList.contains(activeFilters.party)) {
    return false;
  }

  // Dates are ISO strings (YYYY-MM-DD), so string comparison orders them correctly
  const date = ticket.dataset.date || "";
  if (activeFilters.start && date < activeFilters.start) {
    return false;
  }
  if (activeFilters.end && date > activeFilters.end) {
    return false;
  }
  return true;
}

function applyFilters() {
  for (const ticket of document.getElementsByClassName("ticket")) {
    ticket.style.display = ticketMatchesFilters(ticket) ? "block" : "none";
  }
  updateColumnCounts();
  updateFilterSummary();
}

function updateFilterSummary() {
  const summary = document.getElementById("filter-summary");
  if (!summary) {
    return;
  }
  let count = 0;
  if (activeFilters.party !== "clear-filter") {
    count++;
  }
  if (activeFilters.start || activeFilters.end) {
    count++;
  }
  summary.textContent = count === 0 ? "" : `${count} active`;
}

function filterByParty(party) {
  // Choosing the active party again clears the party filter
  if (party === activeFilters.party) {
    party = "clear-filter";
  }
  activeFilters.party = party;

  for (const pill of document.getElementById("filters").getElementsByClassName("pill")) {
    const isActive = pill.id === party + "-filter";
    pill.classList.toggle("active-filter", isActive);
    pill.setAttribute("aria-pressed", isActive ? "true" : "false");
  }

  applyFilters();
}

function filterByDate(start, end) {
  activeFilters.start = start || "";
  activeFilters.end = end || "";
  applyFilters();
}

function toggleStar(billId, editCookie = true) {
  const billElement = document.getElementById(billId);
  if (billElement == null) {
    // Starred on another parliament's board: stars are shared across boards
    return;
  }
  const billAlreadyStarred = billElement.classList.contains("starred");

  // Determine cookie expiration date
  const expiraryDays = 365;
  const expiraryDate = new Date();
  expiraryDate.setTime(expiraryDate.getTime() + (expiraryDays*24*60*60*1000));
  // One cookie for every board, so stars on the federal and state boards live together
  const expiryString = "expires=" + expiraryDate.toUTCString() + "; path=/parliament-kanban/";

  // Modify UI
  if (billAlreadyStarred) {
    billElement.classList.remove("starred");
  } else {
    billElement.classList.add("starred");
  }

  // Update cookie
  if (editCookie) {
    const starredBefore = getStarredBills();
    // Retire the old path-less cookie; its stars are in starredBefore
    document.cookie = "starred=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/parliament-kanban";
    if (billAlreadyStarred) {
      // Remove ticket from cookie
      if (starredBefore.length == 1) {
        // Delete cookie if only one ticket is starred
        document.cookie = "starred=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/parliament-kanban/";
      } else {
        // Remove ticket from list of starred tickets
        document.cookie = "starred=" + starredBefore.filter((starredBillId) => starredBillId != billId).join(",") + "; " + expiryString;
      }
    } else {
      // Append cookie to list of starred tickets
      if (starredBefore.length == 0) {
        document.cookie = "starred=" + billId + "; " + expiryString;
      } else {
        document.cookie = "starred=" + starredBefore.join(",") + "," + billId + "; " + expiryString;
      }
    }
  }

  // Prevent event from propagating
  event.stopPropagation();
}

function getStarredBills() {
  // Before the State boards, the cookie was saved without a path (so the browser
  // scoped it to /parliament-kanban); merge it with the shared one until it's rewritten.
  const starred = [];
  for (const cookie of document.cookie.split(";")) {
    if (cookie.split("=")[0].trim() == "starred") {
      for (const billId of cookie.split("=")[1].split(",")) {
        if (billId && !starred.includes(billId)) {
          starred.push(billId);
        }
      }
    }
  }
  return starred;
}

window.onload = () => {
  // Update starred tickets
  const starredBills = getStarredBills();
  for (const starredBill of starredBills) {
    toggleStar(starredBill, false);
  }

  // Update active ticket based on hash
  const hash = window.location.hash;
  if (hash) {
    const id = hash.substring(1); // Remove the '#' character
    openBill(id);
  }

  // Default mobile column
  setMobileColumn("pending");
};

function setMobileColumn(columnKey, scroll = false) {
  document.body.dataset.mobileColumn = columnKey;

  // If the switcher is stuck to the top, jump back to the start of the new column
  const tabs = document.querySelector(".mobile-tabs");
  const row = document.querySelector(".board .row");
  if (scroll && tabs && row && row.getBoundingClientRect().top < tabs.getBoundingClientRect().bottom) {
    window.scrollTo({ top: window.scrollY + row.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom - 8 });
  }
  for (const tab of document.getElementsByClassName("mobile-tab")) {
    tab.setAttribute("aria-pressed", tab.dataset.column === columnKey ? "true" : "false");
  }
}

// On phones the filters start collapsed so the bills come first; on wider screens they always show
const phoneQuery = window.matchMedia("(max-width: 768px)");

function syncFiltersDisclosure() {
  const disclosure = document.getElementById("filtersDisclosure");
  if (disclosure) {
    disclosure.open = !phoneQuery.matches;
  }
}

// The column switcher sticks just under the sticky site header
function syncHeaderHeight() {
  const header = document.querySelector(".site-header");
  if (header) {
    document.documentElement.style.setProperty("--header-height", header.offsetHeight + "px");
  }
}

// This script loads in <head>, so wait for the page before touching it
document.addEventListener("DOMContentLoaded", () => {
  syncFiltersDisclosure();
  syncHeaderHeight();
  phoneQuery.addEventListener("change", syncFiltersDisclosure);
  window.addEventListener("resize", syncHeaderHeight);
});

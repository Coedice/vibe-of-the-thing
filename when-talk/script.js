/* APH live minutes, mirrored every minute in sitting hours by mirror/fetch.py on the relay server */
const url = "https://130.162.198.184/vott/minutes.json";
const formValues = [
  "bill",
  "speaker-list",
  "chamber"
];

let billDebates = [];
let isFirstLoad = true;
let selectedChamber = "house"; // "house" or "federation"

function parseDoc(doc, chamber) {
  // Get bill debate program items
  let programItems = [];
  for (const billLink of doc.getElementsByTagName("a")) {
    const href = billLink.getAttribute("href");
    if (href == null || !href.startsWith("http://parlinfo.aph.gov.au/parlInfo/search/display/display.w3p;page=0;query=BillId%3A")) {
      continue;
    }

    // Get program item
    let programItem = billLink;
    while (programItem.parentNode != null) {
      if (programItem.className == "programItem itemRow") {
        break;
      }
      programItem = programItem.parentNode;
    }
    programItems.push(programItem);
  }

  // Get minutes date
  const minutesDate = new Date(doc.getElementById("watermark").previousElementSibling.children[0].textContent);

  // Extract debate data
  billDebates = [];
  for (const programItem of programItems) {
    let billDebate = {};

    // Get bill ID and name
    let billLink = programItem.getElementsByTagName("a")[0];
    billDebate.billId = billLink.getAttribute("href").match(/BillId%3A(.*?)%/)[1];
    billDebate.billName = billLink.textContent;
    billDebate.chamber = chamber;

    // Get start time
    let startTime = programItem.getElementsByClassName("timeStamp")[0].textContent;
    startTime = startTime.match(/\d.*/)[0];
    startTime = parseTime(minutesDate, startTime);
    billDebate.startTimeStamp = startTime;

    // Get all debate lists within the program item
    const debateLists = programItem.querySelectorAll('div[style="margin-left:21pt"]');
    if (debateLists.length === 0) {
      continue;
    }

    // Get debate turns from all debate lists
    let debateTurns = [];
    for (const debateList of debateLists) {
      const cleanDebateList = debateList.textContent.replaceAll(/Point of order,.*?\./gi, "").replaceAll(" (in continuation)", "");

      for (const debateEntry of cleanDebateList.split(".")) {
        let speakerTimePair = debateEntry.split(",");
        if (speakerTimePair.length != 2) {
          continue;
        }

        let speakerName = speakerTimePair[0].trim();
        const normalisedSpeaker = normaliseName(speakerName);

        // Skip if same speaker as last entry
        if (debateTurns.length > 0 && 
          debateTurns[debateTurns.length - 1].normalisedSpeaker === normalisedSpeaker) {
          continue;
        }

        let speakerTime = parseTime(minutesDate, speakerTimePair[1].trim());
        debateTurns.push({speaker: speakerName, normalisedSpeaker: normalisedSpeaker, time: speakerTime});
      }
    }
    billDebate.debateTurns = debateTurns;

    // If bill already in list, merge debate turns
    const existingDebate = billDebates.find(({billId}) => billId === billDebate.billId);
    if (existingDebate) {
      for (const turn of billDebate.debateTurns) {
        const lastTurn = existingDebate.debateTurns[existingDebate.debateTurns.length - 1];
        if (!lastTurn || lastTurn.normalisedSpeaker !== turn.normalisedSpeaker) {
          existingDebate.debateTurns.push(turn);
        }
      }
    }
    else {
      // Add to list
      billDebates.push(billDebate);
    }
  }

  // Return result
  return billDebates;
}

function setLiveStatus(fetchedAt) {
  const status = document.getElementById("liveStatus");
  if (!status) {
    return;
  }
  if (!fetchedAt) {
    status.textContent = "Live minutes are unavailable right now. Estimates may be out of date.";
    return;
  }
  const when = new Date(fetchedAt);
  const time = new Intl.DateTimeFormat("en-AU", { timeZone: PARLIAMENT_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).format(when);
  status.textContent = `Live minutes last changed ${time} Canberra time.`;
}

function fetchLiveMinutes() {
  fetch(url)
    .then(response => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    })
    .then(data => {
      setLiveStatus(data.fetchedAt);
      const parser = new DOMParser();
      const houseDoc = parser.parseFromString(data.house, "text/html");
      const fedChamberDoc = parser.parseFromString(data.federationChamber, "text/html");

      // Parse both chambers
      const houseDebates = parseDoc(houseDoc, "house");
      const fedChamberDebates = parseDoc(fedChamberDoc, "federation");

      // Combine debates from both chambers
      billDebates = [...houseDebates, ...fedChamberDebates];
      document.getElementById("dataDump").textContent = JSON.stringify(billDebates, null, 2);

      // Auto-populate on first load if no URL params
      if (isFirstLoad) {
        isFirstLoad = false;
        autoPopulateFromLastDebate();
      }

      estimateSpeakingTimes();
    })
    .catch(error => {
      console.error("Failed to fetch data:", error);
      setLiveStatus(null);
    });
}

// Parliament sits in Canberra, so minutes times are Canberra wall-clock times
const PARLIAMENT_TIME_ZONE = "Australia/Sydney";

// Offset of a time zone from UTC, in milliseconds, at a given instant
function timeZoneOffset(instant, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric"
    }).formatToParts(instant).map(part => [part.type, part.value])
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

// The real instant for a Canberra date and a time like "10:32 AM", whatever the viewer's time zone
function parseTime(date, timeString) {
  const match = timeString.match(/(\d{1,2})[:.](\d{2})\s*([AaPp])?/);
  if (!match || isNaN(date)) {
    return new Date(NaN);
  }
  let hours = Number(match[1]);
  const meridiem = match[3] ? match[3].toLowerCase() : "";
  if (meridiem === "p" && hours < 12) {
    hours += 12;
  } else if (meridiem === "a" && hours === 12) {
    hours = 0;
  }
  const minutes = Number(match[2]);

  // Start from the wall-clock time as if it were UTC, then correct by Canberra's offset (twice, for daylight saving edges)
  const wallClock = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes);
  let instant = new Date(wallClock - timeZoneOffset(new Date(wallClock), PARLIAMENT_TIME_ZONE));
  instant = new Date(wallClock - timeZoneOffset(instant, PARLIAMENT_TIME_ZONE));
  return instant;
}

// Show a time as Canberra time, e.g. "10:32"
function formatParliamentTime(instant) {
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: PARLIAMENT_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(instant);
}

// Speaker names can come from a shared link, so escape them before building HTML
function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function countDown(date) {
  const now = new Date().getTime();
  let distance = date - now;
  const negative = distance < 0;
  distance = Math.abs(distance) / 1000;

  const days = Math.floor(distance / (24 * 60 * 60));
  const hours = Math.floor((distance % (24 * 60 * 60)) / (60 * 60));
  const minutes = Math.floor((distance % (60 * 60)) / 60);
  const seconds = Math.floor((distance % 60));

  let result = `${days}d ${hours}h ${minutes}m ${seconds}s ${negative ? " ago" : ""}`;

  // Filter out leading values that have 0
  result = result.replace(/^(0[a-zA-Z]+ )*/g, "");

  return result;
}

function normaliseName(name) {
  name = name.toLowerCase();
  name = name.trim();
  name = name.replace(/^(mr|ms|mrs|dr) /, "");

  const parts = name.split(/\s+/).sort();
  return parts.join(" ");
}

function estimateSpeakingTimes() {
  const expectedSpeakerList = document.getElementById("speaker-list").value.split("\n").filter(line => line.trim() !== "");
  const billId = billTitleToID(document.getElementById("bill").value);

  // Filter debates by selected chamber
  const filteredDebates = billDebates.filter(d => d.chamber === selectedChamber);
  const billDebate = filteredDebates.find(billDebate => billDebate.billId === billId);
  const timelineEl = document.getElementById("speaker-timeline");

  // If no speakers, show empty state
  if (expectedSpeakerList.length === 0) {
    timelineEl.innerHTML = '<div class="timeline-empty">Enter speakers above to see estimated times</div>';
    return;
  }

  // If bill not found, show error
  if (billDebate == null) {
    timelineEl.innerHTML = '<div class="timeline-error">Bill not found in live data</div>';
    return;
  }

  // Build a map of normalised speaker names to their index in the expected list
  const speakerToIndex = new Map();
  expectedSpeakerList.forEach((speaker, index) => {
    speakerToIndex.set(normaliseName(speaker), index);
  });

  // Find the latest live speaker that appears in the expected list
  let pivotIndex = -1;
  let pivotTurn = null;
  for (let i = billDebate.debateTurns.length - 1; i >= 0; i--) {
    const debateSpeaker = billDebate.debateTurns[i].normalisedSpeaker;
    for (const [key, index] of speakerToIndex) {
      if (key === debateSpeaker) {
        pivotIndex = index;
        pivotTurn = billDebate.debateTurns[i];
        break;
      }
    }
    if (pivotIndex !== -1) break;
  }

  // If no matching speaker found
  if (pivotIndex === -1) {
    timelineEl.innerHTML = '<div class="timeline-error">No matching speakers found in live data yet</div>';
    return;
  }

  function estimateSpeakerDuration(index) {
    // First two speakers in the debate get 30 min each, rest get 15 min each
    return index < 2 ? 30 : 15;
  }

  function estimateTimeFromPivot(index) {
    const expectedTime = new Date(pivotTurn.time);

    if (index > pivotIndex) {
      for (let i = pivotIndex; i < index; i++) {
        expectedTime.setMinutes(expectedTime.getMinutes() + estimateSpeakerDuration(i));
      }
    } else if (index < pivotIndex) {
      for (let i = index; i < pivotIndex; i++) {
        expectedTime.setMinutes(expectedTime.getMinutes() - estimateSpeakerDuration(i));
      }
    }

    return expectedTime;
  }

  // Calculate times for all speakers
  let html = "";

  // Find the next speaker
  let nextSpeakerIndex = -1;
  for (let i = 0; i < expectedSpeakerList.length; i++) {
    const speaker = expectedSpeakerList[i].trim();
    const debateTurn = billDebate.debateTurns.find(t => t.normalisedSpeaker === normaliseName(speaker));
    if (!debateTurn) {
      nextSpeakerIndex = i;
      break;
    }
  }

  expectedSpeakerList.forEach((speaker, index) => {
    const speakerName = speaker.trim();

    // Check if this speaker has started speaking (appeared in debate)
    const debateTurn = billDebate.debateTurns.find(t => t.normalisedSpeaker === normaliseName(speaker));

    let expectedTime;
    if (debateTurn) {
      // Use actual time from debate
      expectedTime = debateTurn.time;
    } else {
      // Estimate from the latest matched live speaker rather than the start of debate.
      expectedTime = estimateTimeFromPivot(index);
    }

    const expectedTimeText = formatParliamentTime(expectedTime);
    const countdown = countDown(expectedTime);

    // Determine status
    let status = "";
    let statusClass = "";
    const now = new Date().getTime();
    const timeDiff = expectedTime - now;

    const hasStarted = !!debateTurn;

    if (hasStarted) {
      status = "Completed";
      statusClass = "completed";
    } else if (timeDiff < 0) {
      status = countdown;
      statusClass = "overdue";
    } else if (index === nextSpeakerIndex) {
      status = countdown;
      statusClass = "imminent";
    } else {
      status = countdown;
      statusClass = "upcoming";
    }

    html += `
            <div class="speaker-item ${statusClass}">
                <div class="speaker-info">
                    <div class="speaker-name">${escapeHtml(speakerName)}</div>
                    <div class="speaker-status">${escapeHtml(status)}</div>
                </div>
                <div class="speaker-time">${escapeHtml(expectedTimeText)}</div>
            </div>
        `;
  });

  timelineEl.innerHTML = html;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;

  // Create a 2D array
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  // Initialise base cases
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  // Fill DP table
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1]; // No cost
      } else {
        dp[i][j] = 1 + Math.min(
          dp[i - 1][j], // Deletion
          dp[i][j - 1], // Insertion
          dp[i - 1][j - 1] // Substitution
        );
      }
    }
  }

  return dp[m][n];
}

function billTitleToID(title) {
  // Filter debates by selected chamber
  const filteredDebates = billDebates.filter(d => d.chamber === selectedChamber);

  for (const billDebate of filteredDebates) {
    if (billTitleMatch(title, billDebate.billName)) {
      return billDebate.billId;
    }
  }
}

function billTitleMatch(title1, title2) {
  title1 = title1.toLowerCase().trim().replace(/ bill \d+$/, "").replaceAll(" ", "");
  title2 = title2.toLowerCase().trim().replace(/ bill \d+$/, "").replaceAll(" ", "");
  return levenshtein(title1, title2) <= 4;
}

function loadFormValuesFromURL() {
  const params = new URLSearchParams(window.location.search);
  formValues.forEach(id => {
    const value = params.get(id);
    if (value) {
      const element = document.getElementById(id);
      if (element) {
        element.value = value;
        // Update selectedChamber if loading chamber from URL
        if (id === "chamber") {
          selectedChamber = value;
        }
      }
    }
  });
}

function autoPopulateFromLastDebate() {
  // Check if URL has any parameters
  const params = new URLSearchParams(window.location.search);
  const hasParams = params.has("bill") || params.has("speaker-list");

  // Filter to only use debates from the selected chamber
  const chamberDebates = billDebates.filter(d => d.chamber === selectedChamber);

  // If params exist or no debates available, don't auto-populate
  if (hasParams || chamberDebates.length === 0) {
    return;
  }

  // Try to find the last debate with more than 1 speaker
  let selectedDebate = null;
  for (let i = chamberDebates.length - 1; i >= 0; i--) {
    if (chamberDebates[i].debateTurns && chamberDebates[i].debateTurns.length > 1) {
      selectedDebate = chamberDebates[i];
      break;
    }
  }

  // If no debate with multiple speakers, just use the last debate
  if (!selectedDebate) {
    selectedDebate = chamberDebates[chamberDebates.length - 1];
  }

  // Populate bill name
  document.getElementById("bill").value = selectedDebate.billName;

  // Populate speaker list from debate turns
  const speakers = selectedDebate.debateTurns.map(turn => turn.speaker).join("\n");
  document.getElementById("speaker-list").value = speakers;

  // Trigger estimateTime to update the timeline display
  estimateSpeakingTimes();
}

function copyShareLink() {
  // Generate URL with current form values
  const params = new URLSearchParams();
  formValues.forEach(id => {
    const value = document.getElementById(id).value;
    if (value) {
      params.set(id, value);
    }
  });
  const shareURL = `${window.location.pathname}?${params.toString()}`;

  if (!navigator.clipboard) {
    console.error("Clipboard API not available");
    alert("Unable to copy link");
    return;
  }

  navigator.clipboard.writeText(shareURL).then(() => {
    const btn = document.getElementById("share-btn");
    const originalText = btn.innerHTML;
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg> Copied!';
    btn.style.background = "rgba(125, 211, 252, 0.2)";
    setTimeout(() => {
      btn.innerHTML = originalText;
      btn.style.background = "";
    }, 2000);
  }).catch(err => {
    console.error("Failed to copy:", err);
  });
}

function cleanTextArea(textAreaId) {
  const textArea = document.getElementById(textAreaId);
  const text = textArea.value;
  const lines = text.split("\n");
  const nonBlankLines = lines.filter(line => line.trim() !== "");
  textArea.value = nonBlankLines.join("\n");

  // Send input event
  const inputEvent = new Event("input", { bubbles: true });
  textArea.dispatchEvent(inputEvent);
}

function updateIframeURL() {
  const iframe = document.getElementById("live-minutes");
  const sourceLink = document.getElementById("official-source-link");
  if (!iframe) return;

  let url;
  if (selectedChamber === "federation") {
    url = "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Federation_Chamber_Minutes?fullscreen=1#EndOfDoc";
  } else {
    // Default to House of Representatives
    url = "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Minutes?fullscreen=1#EndOfDoc";
  }

  iframe.src = url;
  if (sourceLink) {
    sourceLink.href = url;
  }
}

// Defer DOM-dependent wiring until the document is ready
document.addEventListener("DOMContentLoaded", () => {
  // Clean text areas when the user clicks away
  formValues.forEach(id => {
    const element = document.getElementById(id);
    if (element && element.tagName === "TEXTAREA") {
      element.addEventListener("blur", () => cleanTextArea(id));
    }
  });

  // Load form values from URL parameters on page load
  loadFormValuesFromURL();

  // Fetch speaker history every 20 seconds (first fetch will auto-populate if no URL params)
  fetchLiveMinutes();
  setInterval(fetchLiveMinutes, 20_000);

  // Estimate time every second
  estimateSpeakingTimes();
  setInterval(estimateSpeakingTimes, 1_000);

  // Estimate time when form values change
  formValues.forEach(id => {
    const element = document.getElementById(id);
    if (element) {
      element.addEventListener("input", estimateSpeakingTimes);
    }
  });

  // Chamber selector handler
  const chamberSelect = document.getElementById("chamber");
  if (chamberSelect) {
    chamberSelect.addEventListener("change", (e) => {
      selectedChamber = e.target.value;
      updateIframeURL();
      estimateSpeakingTimes();
    });
  }

  // Set initial iframe URL based on loaded chamber value
  updateIframeURL();

  // Share button handler
  const shareBtn = document.getElementById("share-btn");
  if (shareBtn) {
    shareBtn.addEventListener("click", copyShareLink);
  }
});

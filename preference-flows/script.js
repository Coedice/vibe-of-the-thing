const EPSILON = 1e-9;
const SHARE_HASH_KEY = "s";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function readInputs() {
  return {
    c: document.getElementById("candidatesInput").value,
    b: document.getElementById("ballotsInput").value,
    s: document.getElementById("seatsInput").value,
    a: document.getElementById("aaSeatsInput").value,
    r: document.getElementById("rulesInput").value,
    g: document.getElementById("groupInput").checked ? "1" : "0",
    p: document.getElementById("partyInput").checked ? "1" : "0"
  };
}

function encodeShareState(state) {
  const bytes = new TextEncoder().encode(JSON.stringify(state));
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeShareState(encoded) {
  try {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const state = JSON.parse(new TextDecoder().decode(bytes));
    if (!state || typeof state !== "object") return null;
    return {
      c: typeof state.c === "string" ? state.c : "",
      b: typeof state.b === "string" ? state.b : "",
      s: String(state.s ?? "1"),
      a: String(state.a ?? "0"),
      r: normaliseRules(state.r),
      g: state.g === "1" ? "1" : "0",
      p: state.p === "1" ? "1" : "0"
    };
  } catch {
    return null;
  }
}

function sharedStateFromHash() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const encoded = params.get(SHARE_HASH_KEY);
  return encoded ? decodeShareState(encoded) : null;
}

let defaultInputs = null;

/* Put the current scenario in the URL fragment (never sent to a server), or clear it for the example. */
function updateShareUrl() {
  const state = readInputs();
  const isDefault = defaultInputs
    && state.c === defaultInputs.c && state.b === defaultInputs.b
    && state.s === defaultInputs.s && state.a === defaultInputs.a && state.r === defaultInputs.r && state.g === defaultInputs.g && state.p === defaultInputs.p;
  const hash = isDefault ? "" : `#${SHARE_HASH_KEY}=${encodeShareState(state)}`;
  if (hash !== window.location.hash) {
    history.replaceState(null, "", window.location.pathname + window.location.search + hash);
  }
}

async function copyShareLink() {
  updateShareUrl();
  const status = document.getElementById("shareStatus");
  try {
    await navigator.clipboard.writeText(window.location.href);
    status.textContent = "Link copied.";
  } catch {
    status.textContent = "Copy the link from your address bar.";
  }
}

function getInitialFlowData() {
  const loaded = (window.preferenceFlowDefault && typeof window.preferenceFlowDefault === "object")
    ? window.preferenceFlowDefault
    : {};
  const hasCandidates = Array.isArray(loaded.candidates) && loaded.candidates.length > 0;
  const hasBallots = Array.isArray(loaded.ballots) && loaded.ballots.length > 0;
  const hasSeats = Number.isInteger(loaded.seats) && loaded.seats > 0;
  const loadedAaSeats = Number.isInteger(loaded.aa_seats)
    ? loaded.aa_seats
    : (Number.isInteger(loaded.aaSeats) ? loaded.aaSeats : null);
  const hasAaSeats = Number.isInteger(loadedAaSeats) && loadedAaSeats >= 0;

  if (!hasCandidates && !hasBallots && !hasSeats && !hasAaSeats) {
    return null;
  }

  return {
    candidates: hasCandidates
      ? loaded.candidates
      : null,
    ballots: hasBallots
      ? loaded.ballots
      : null,
    seats: hasSeats
      ? loaded.seats
      : null,
    aa_seats: hasAaSeats
      ? loadedAaSeats
      : null
  };
}

function applyFlowDataToInputs(data, candidatesEl, ballotsEl, seatsEl, aaSeatsEl) {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const ballots = Array.isArray(data.ballots) ? data.ballots : [];
  const aaSeats = Number.isInteger(data.aa_seats)
    ? data.aa_seats
    : (Number.isInteger(data.aaSeats) ? data.aaSeats : 0);

  candidatesEl.value = candidates.join("\n");
  ballotsEl.value = ballots.join("\n");
  if (Number.isInteger(data.seats) && data.seats > 0) {
    seatsEl.value = String(data.seats);
  }
  if (Number.isInteger(aaSeats) && aaSeats >= 0) {
    aaSeatsEl.value = String(Math.max(0, aaSeats));
  }
}

function buildPartyColorLookup() {
  const entries = Array.isArray(window.preferenceFlowParties) ? window.preferenceFlowParties : [];
  const colorMap = new Map();

  entries.forEach((party) => {
    if (!party || !party.color) {
      return;
    }

    const names = [party.name, party.long_name]
      .filter(Boolean)
      .map((value) => normalizeName(String(value)).toLowerCase());

    names.forEach((key) => {
      if (!colorMap.has(key)) {
        colorMap.set(key, String(party.color));
      }
    });
  });

  return colorMap;
}

function normalizeName(value) {
  return value.trim().replace(/\s+/g, " ");
}

const PARTY_TAG = /\s*\[([^\]]*)\]\s*/;

/* A candidate line is "Name", optionally with a party in square brackets and "(AA)" at the end,
   for example "Jane Foreman [Labor] (AA)". */
function parseCandidateLine(line) {
  let normalized = normalizeName(line);
  if (!normalized) {
    return null;
  }

  const partyMatch = PARTY_TAG.exec(normalized);
  const party = partyMatch ? normalizeName(partyMatch[1]) : "";
  normalized = normalizeName(normalized.replace(PARTY_TAG, " "));

  const isAA = /\(AA\)$/i.test(normalized);
  const name = normalizeName(normalized.replace(/\(AA\)$/i, ""));

  if (!name) {
    return null;
  }

  return {
    name,
    displayName: isAA ? `${name} (AA)` : name,
    isAA,
    party
  };
}

function parseCandidates(raw) {
  const seen = new Set();
  const candidates = [];
  const aaCandidates = new Set();
  const parties = new Map();

  raw
    .split(/\r?\n/)
    .map((line) => parseCandidateLine(line))
    .filter(Boolean)
    .forEach((candidateEntry) => {
      const key = candidateEntry.name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(candidateEntry.name);
      }

      if (candidateEntry.isAA) {
        aaCandidates.add(candidateEntry.name);
      }

      if (candidateEntry.party && !parties.has(candidateEntry.name)) {
        parties.set(candidateEntry.name, candidateEntry.party);
      }
    });

  return {
    candidates,
    aaCandidates,
    parties
  };
}

function parseBallotLine(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*[:=-]\s*(.+)$/);
  if (!match) {
    return {
      error: `Invalid ballot format: "${line}"`
    };
  }

  const count = Number.parseFloat(match[1]);
  if (!Number.isFinite(count) || count < 0) {
    return {
      error: `Invalid vote count in: "${line}"`
    };
  }

  const preferences = match[2]
    .split(/>|,|\|/)
    .map((part) => normalizeName(part.replace(PARTY_TAG, " ")))
    .filter(Boolean);

  if (preferences.length === 0) {
    return {
      error: `Missing preferences in: "${line}"`
    };
  }

  return {
    count,
    preferences
  };
}

function parseBallots(raw, candidates) {
  const canonicalNames = new Map(candidates.map((name) => [name.toLowerCase(), name]));
  candidates.forEach((name) => {
    canonicalNames.set(`${name.toLowerCase()} (aa)`, name);
  });
  const parsedBallots = [];
  const errors = [];
  // HTML compression can flatten textarea newlines, so recover ballot boundaries.
  const normalizedRaw = raw.replace(/\s+(?=\d+(?:\.\d+)?\s*[:=-]\s*)/g, "\n");

  normalizedRaw.split(/\r?\n/).forEach((line) => {
    const parsed = parseBallotLine(line);

    if (!parsed) {
      return;
    }

    if (parsed.error) {
      errors.push(parsed.error);
      return;
    }

    const deduped = [];
    const seen = new Set();

    parsed.preferences.forEach((name) => {
      const canonical = canonicalNames.get(name.toLowerCase());
      if (!canonical) {
        errors.push(`Unknown candidate "${name}" in ballot: "${line.trim()}"`);
        return;
      }

      const key = canonical.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(canonical);
      }
    });

    if (deduped.length === 0) {
      errors.push(`Ballot has no valid preferences: "${line.trim()}"`);
      return;
    }

    parsedBallots.push({
      count: parsed.count,
      ranking: deduped
    });
  });

  return {
    ballots: parsedBallots,
    errors
  };
}

function findNextPreference(ranking, continuing) {
  for (const name of ranking) {
    if (continuing.has(name)) {
      return name;
    }
  }
  return null;
}

function makeRoundNode(round, candidate) {
  return `R${round}:${candidate}`;
}

function parseRoundNode(nodeId) {
  const match = /^R(\d+):(.+)$/.exec(nodeId);
  if (!match) {
    return null;
  }

  return {
    round: Number.parseInt(match[1], 10),
    candidate: match[2]
  };
}

function toFixedVotes(value) {
  return Number(value.toFixed(3));
}

function formatNumber(value, decimals = 2) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return "0";
  }

  return parsed
    .toFixed(Math.max(0, decimals))
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1");
}

function ordinalSuffix(value) {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${value}th`;
  }

  switch (value % 10) {
  case 1:
    return `${value}st`;
  case 2:
    return `${value}nd`;
  case 3:
    return `${value}rd`;
  default:
    return `${value}th`;
  }
}

function aggregateFlow(flowMap, source, target, value) {
  if (value <= EPSILON) {
    return;
  }

  const key = `${source}->${target}`;
  flowMap.set(key, (flowMap.get(key) || 0) + value);
}

function removeRoundFlows(flowMap, removedRound) {
  const keysToDelete = [];

  flowMap.forEach((_, key) => {
    const [source, target] = key.split("->");
    const sourceRound = parseRoundNode(source);
    const targetRound = parseRoundNode(target);

    if (
      (sourceRound && sourceRound.round === removedRound)
      || (targetRound && targetRound.round === removedRound)
    ) {
      keysToDelete.push(key);
    }
  });

  keysToDelete.forEach((key) => {
    flowMap.delete(key);
  });
}

// Pick who to exclude. A tie for lowest is broken by countback: go back through earlier
// rounds and exclude whoever had fewest votes at the most recent round where they differed.
// If they were equal in every round, real counts draw lots; here the first name alphabetically
// stands in for the draw, and the round notes say so.
function chooseExclusion(talliesArray, roundTallies) {
  const lowest = talliesArray[talliesArray.length - 1].votes;
  let tied = talliesArray
    .filter((entry) => Math.abs(entry.votes - lowest) <= EPSILON)
    .map((entry) => entry.candidate);

  if (tied.length === 1) {
    return { candidate: tied[0], note: "" };
  }

  const tiedNames = tied.join(" and ");
  // roundTallies already holds the current round as its last entry, so start one before it
  for (let i = roundTallies.length - 2; i >= 0 && tied.length > 1; i--) {
    const votesIn = new Map(roundTallies[i].tallies.map((entry) => [entry.candidate, entry.votes]));
    if (!tied.every((candidate) => votesIn.has(candidate))) {
      continue;
    }
    const fewest = Math.min(...tied.map((candidate) => votesIn.get(candidate)));
    const narrowed = tied.filter((candidate) => votesIn.get(candidate) - fewest <= EPSILON);
    if (narrowed.length < tied.length) {
      tied = narrowed;
      if (tied.length === 1) {
        return { candidate: tied[0], note: ` (tie between ${tiedNames} broken by countback to round ${roundTallies[i].round})` };
      }
    }
  }

  const drawn = [...tied].sort((a, b) => a.localeCompare(b))[0];
  return { candidate: drawn, note: ` (tie between ${tiedNames} could not be broken by countback, so chosen as if by lot)` };
}

/* The counting rules of every Australian parliament elected by STV, from the Acts as at 2026.
   All of them use the quota floor(votes / (seats + 1)) + 1, elect on reaching it, count in whole
   votes (each transfer credits floor(papers x transfer value) per candidate, the fractions are lost),
   hold back a surplus that arises during an exclusion until that exclusion is finished, and give no
   further papers to anyone elected part-way through a transfer. They differ in which papers a surplus
   is taken from, how its transfer value is worked out, and how an excluded candidate's papers are split
   into separate transfers.
     surplus: "inclusive"  every paper the candidate holds, TV = surplus / papers (Inclusive Gregory)
              "weighted"   every paper, each at surplus / votes x the value it arrived at (Weighted Inclusive Gregory)
              "last"       only the parcel that took them over quota, TV = surplus / papers in it
              "lastLive"   the last parcel, TV = surplus / papers in it with a further preference,
                           no higher than the value they arrived at; exhausting papers stay with the winner
              "random"     the last parcel, papers with a further preference drawn at random and moved at
                           full value, TV = surplus / those papers, no higher than 1
     exclusion: "value"      full-value papers first, then one transfer per value, highest first
                "firstValue" first preferences, then papers received, one transfer per value, highest first
                "order"      first preferences, then each parcel in the order it was received
                "all"        everything in one transfer (every paper is at full value) */
const OFFICIAL_RULES = {
  senate: { label: "Senate (Commonwealth)", surplus: "inclusive", exclusion: "value" },
  nsw: { label: "NSW Legislative Council", surplus: "random", exclusion: "all" },
  vic: { label: "VIC Legislative Council", surplus: "inclusive", exclusion: "firstValue" },
  sa: { label: "SA Legislative Council", surplus: "inclusive", exclusion: "order" },
  wa: { label: "WA Legislative Council", surplus: "weighted", exclusion: "order" },
  tas: { label: "TAS House of Assembly", surplus: "last", exclusion: "value" },
  act: { label: "ACT Legislative Assembly", surplus: "lastLive", exclusion: "value" },
  /* Victorian Labor Rule 420: every paper is worth 1,000 points, transfer values are whole points,
     candidates on no points are defeated together, and AA is applied as part of the count. */
  alp: { label: "VIC Labor: FEA and branch elections", surplus: "points", exclusion: "order", points: 1000, zeroBulk: true, aa: true }
};

/* Rule 420(i) takes the papers of everyone not yet elected "off the table" and deals them out again
   to the AA candidates; this row holds them until they are re-sorted. */
const OFF_TABLE = "Papers off the table";

function unitLabel(simulation) {
  return simulation && simulation.unit === "points" ? "points" : "votes";
}

const COUNTING_RULES = ["exact", ...Object.keys(OFFICIAL_RULES)];

/* Share links made before the per-parliament rules said "whole" for official-style counting. */
function normaliseRules(rules) {
  if (rules === "whole") {
    return "senate";
  }
  return COUNTING_RULES.includes(rules) ? rules : "exact";
}

function rulesLabel(rules) {
  return OFFICIAL_RULES[rules] ? OFFICIAL_RULES[rules].label : "Exact fractions";
}

/* A small seeded generator, so the NSW random draw gives the same result for the same input. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VALUE_KEY_DIGITS = 9;

function runOfficialCount(candidates, ballots, seats, rules, options = {}) {
  const rule = OFFICIAL_RULES[rules];
  const scale = rule.points || 1;
  const formalPapers = ballots.reduce((sum, ballot) => sum + ballot.count, 0);
  const totalVotes = formalPapers * scale;
  const quota = Math.floor(totalVotes / (seats + 1)) + 1;
  const wholeVotes = (value) => Math.floor(value + 1e-7);
  const valueKey = (value) => value.toFixed(VALUE_KEY_DIGITS);
  const random = seededRandom(20261217);
  const maxRounds = 20000;

  const votes = new Map(candidates.map((candidate) => [candidate, 0]));
  const holdings = new Map(candidates.map((candidate) => [candidate, []]));
  const continuing = new Set(candidates);
  const shown = new Set(candidates);
  const elected = [];
  const electedAtRound = new Map();
  const eliminatedAtRound = new Map();
  const roundEvents = new Map();
  const roundSubjects = new Map();
  const roundTallies = [];
  const flowMap = new Map();
  const pendingSurpluses = [];
  const groups = [];
  let exhaustedVotes = 0;
  let lostVotes = 0;
  let parkedVotes = 0;
  let parcelOrder = 0;
  let truncated = false;
  let round = 1;
  let exclusion = null;

  /* Affirmative action (Victorian Labor only): at most seats - aaSeats candidates not marked (AA). */
  const aaSet = rule.aa && options.aaCandidates instanceof Set ? options.aaCandidates : new Set();
  const aaSeats = rule.aa ? Math.max(0, Math.min(Number(options.aaSeats) || 0, seats)) : 0;
  let aaStartRound = null;
  let aaStarted = false;
  let holdForAa = false;
  let poolBundles = [];
  let breach = null;
  const isAa = (candidate) => aaSet.has(candidate);
  const aaWatching = () => aaSeats > 0 && !aaStarted;
  const nonAaRoom = () => (seats - aaSeats) - elected.filter((candidate) => !isAa(candidate)).length;
  const nonAaContinuing = () => Array.from(continuing).filter((candidate) => !isAa(candidate));
  const listNames = (names) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

  const newGroup = (ranking, papers, value, holder, history, weights) => {
    const group = { ranking, papers, value, holder, history, weights, exhaustedAt: null, exhaustedValue: 0 };
    groups.push(group);
    return group;
  };

  /* First preferences: one parcel per candidate, every paper at full value. */
  const firstParcels = new Map();
  ballots.forEach((ballot) => {
    const first = findNextPreference(ballot.ranking, continuing);
    if (!first) {
      return;
    }
    const group = newGroup(ballot.ranking, ballot.count, scale, first, [], []);
    if (!firstParcels.has(first)) {
      firstParcels.set(first, { groups: [], order: 0, first: true });
      holdings.get(first).push(firstParcels.get(first));
    }
    firstParcels.get(first).groups.push(group);
    votes.set(first, votes.get(first) + ballot.count * scale);
  });

  /* Returns the candidates who reached quota but could not be elected without breaking AA. */
  const electQualifiers = () => {
    const blocked = [];
    const reached = Array.from(continuing)
      .filter((candidate) => votes.get(candidate) >= quota)
      .sort((a, b) => votes.get(b) - votes.get(a) || a.localeCompare(b));
    reached.forEach((candidate) => {
      if (elected.length >= seats) {
        return;
      }
      if (aaWatching() && !isAa(candidate) && nonAaRoom() <= 0) {
        blocked.push(candidate);
        return;
      }
      continuing.delete(candidate);
      elected.push(candidate);
      electedAtRound.set(candidate, round);
      const surplus = votes.get(candidate) - quota;
      if (surplus > 0) {
        pendingSurpluses.push({ candidate, round, surplus });
      }
    });
    return blocked;
  };

  const record = () => {
    const tallies = Array.from(shown)
      .map((candidate) => ({ candidate, votes: Math.max(0, votes.get(candidate)) }))
      .sort((a, b) => b.votes - a.votes || a.candidate.localeCompare(b.candidate));
    groups.forEach((group) => {
      if (group.holder && shown.has(group.holder)) {
        group.history[round] = group.holder;
        group.weights[round] = group.papers * group.value;
      }
    });
    roundTallies.push({ round, tallies, exhausted: exhaustedVotes, lost: lostVotes, parked: parkedVotes });
  };

  /* Elected candidates leave the diagram once nothing more will come from them. */
  const retireElected = () => {
    elected.forEach((candidate) => {
      if (shown.has(candidate) && !pendingSurpluses.some((entry) => entry.candidate === candidate)) {
        shown.delete(candidate);
        parkedVotes += votes.get(candidate);
      }
    });
  };

  /* Bars that carry on to the next round. The source carries only what it still holds. */
  const carryOver = (source, sourceLeft) => {
    shown.forEach((candidate) => {
      if (candidate === source) {
        if (sourceLeft !== null) {
          aggregateFlow(flowMap, makeRoundNode(round, candidate), makeRoundNode(round + 1, candidate), Math.max(0, sourceLeft));
        }
        return;
      }
      if (continuing.has(candidate) || pendingSurpluses.some((entry) => entry.candidate === candidate)) {
        aggregateFlow(flowMap, makeRoundNode(round, candidate), makeRoundNode(round + 1, candidate), Math.max(0, votes.get(candidate)));
      }
    });
  };

  /* Move papers to each paper's next continuing preference. Each (candidate, value) bundle is credited
     floor(papers x value) votes; papers with no preference left go to Exhausted the same way. */
  const movePapers = (source, moving, sourceStays) => {
    const bundles = new Map();
    moving.forEach(({ group, value }) => {
      const next = findNextPreference(group.ranking, continuing);
      const key = `${next || ""}|${valueKey(value)}`;
      if (!bundles.has(key)) {
        bundles.set(key, { next, value, papers: 0, groups: [] });
      }
      const bundle = bundles.get(key);
      bundle.papers += group.papers;
      bundle.groups.push(group);
    });

    /* Rule 420(i)(i): a transfer that would elect a candidate not marked (AA) beyond the AA limit is
       never made ("reverse the last distribution"); the caller starts the AA count instead. */
    if (aaWatching()) {
      const incoming = new Map();
      bundles.forEach((bundle) => {
        if (bundle.next) {
          incoming.set(bundle.next, (incoming.get(bundle.next) || 0) + wholeVotes(bundle.papers * bundle.value));
        }
      });
      const over = nonAaContinuing().filter((candidate) => votes.get(candidate) + (incoming.get(candidate) || 0) >= quota);
      if (over.length > nonAaRoom()) {
        breach = over;
        return null;
      }
    }

    let credited = 0;
    const received = new Map();
    const arrivals = new Map();
    let exhaustedNow = 0;
    bundles.forEach((bundle) => {
      const amount = wholeVotes(bundle.papers * bundle.value);
      credited += amount;
      bundle.groups.forEach((group) => {
        group.value = bundle.value;
        group.holder = bundle.next;
        if (!bundle.next) {
          group.exhaustedAt = round + 1;
          group.exhaustedValue = group.papers * bundle.value;
        }
      });
      if (bundle.next) {
        received.set(bundle.next, (received.get(bundle.next) || 0) + amount);
        if (!arrivals.has(bundle.next)) {
          arrivals.set(bundle.next, []);
        }
        arrivals.get(bundle.next).push(...bundle.groups);
      } else {
        exhaustedNow += amount;
      }
    });

    carryOver(source, sourceStays ? votes.get(source) - credited : null);
    received.forEach((amount, candidate) => {
      votes.set(candidate, votes.get(candidate) + amount);
      aggregateFlow(flowMap, makeRoundNode(round, source), makeRoundNode(round + 1, candidate), amount);
    });
    arrivals.forEach((arrived, candidate) => {
      parcelOrder += 1;
      holdings.get(candidate).push({ groups: arrived, order: parcelOrder, first: false });
    });
    if (exhaustedNow > 0) {
      exhaustedVotes += exhaustedNow;
      aggregateFlow(flowMap, makeRoundNode(round, source), `R${round + 1}:Exhausted`, exhaustedNow);
    }
    return credited;
  };

  const lastParcelGroups = (candidate) => {
    const parcels = holdings.get(candidate);
    if (parcels.length === 1 && parcels[0].first) {
      return parcels[0].groups;
    }
    return parcels.reduce((latest, parcel) => (parcel.order >= latest.order ? parcel : latest)).groups;
  };

  /* NSW: from each next-preference pile draw floor(pile x TV) papers at random to move at full value. */
  const drawPapers = (pile, wanted) => {
    const order = pile.map((group, index) => ({ group, key: random(), index })).sort((a, b) => a.key - b.key || a.index - b.index);
    let remainingWanted = wanted;
    let remainingPapers = pile.reduce((sum, group) => sum + group.papers, 0);
    const drawn = [];
    order.forEach(({ group }) => {
      if (remainingWanted <= 0) {
        remainingPapers -= group.papers;
        return;
      }
      const expected = (group.papers * remainingWanted) / remainingPapers;
      let take = Math.floor(expected) + (random() < expected - Math.floor(expected) ? 1 : 0);
      take = Math.min(group.papers, remainingWanted, Math.max(take, remainingWanted - (remainingPapers - group.papers)));
      remainingPapers -= group.papers;
      remainingWanted -= take;
      if (take <= 0) {
        return;
      }
      if (take >= group.papers) {
        drawn.push(group);
      } else {
        /* Split the bundle; each part keeps its share of the value it carried in earlier rounds. */
        const share = take / group.papers;
        const drawnWeights = group.weights.map((weight) => weight * share);
        group.weights = group.weights.map((weight) => weight * (1 - share));
        group.papers -= take;
        drawn.push(newGroup(group.ranking, take, group.value, group.holder, group.history.slice(), drawnWeights));
      }
    });
    return drawn;
  };

  const transferSurplus = (entry) => {
    const candidate = entry.candidate;
    const surplus = votes.get(candidate) - quota;
    const allGroups = holdings.get(candidate).flatMap((parcel) => parcel.groups);
    let moving = [];
    let transferValue = 0;
    let transferable = surplus;

    if (rule.surplus === "inclusive" || (rule.surplus === "weighted" && holdings.get(candidate).every((parcel) => parcel.first))) {
      const papers = allGroups.reduce((sum, group) => sum + group.papers, 0);
      transferValue = papers > 0 ? surplus / papers : 0;
      moving = allGroups.map((group) => ({ group, value: transferValue }));
    } else if (rule.surplus === "weighted") {
      const fraction = surplus / votes.get(candidate);
      transferValue = fraction;
      moving = allGroups.map((group) => ({ group, value: fraction * group.value }));
    } else if (rule.surplus === "points") {
      /* Rule 420(e): all papers (exhausted ones included) for a first-preference surplus, otherwise
         the last bundle; the transfer value is the whole number of points, the rest a remainder. */
      const examined = lastParcelGroups(candidate);
      const papers = examined.reduce((sum, group) => sum + group.papers, 0);
      transferValue = papers > 0 ? Math.floor(surplus / papers) : 0;
      transferable = transferValue * papers;
      moving = transferValue > 0 ? examined.map((group) => ({ group, value: transferValue })) : [];
    } else if (rule.surplus === "last") {
      const examined = lastParcelGroups(candidate);
      const papers = examined.reduce((sum, group) => sum + group.papers, 0);
      transferValue = papers > 0 ? surplus / papers : 0;
      moving = examined.map((group) => ({ group, value: transferValue }));
    } else {
      const examined = lastParcelGroups(candidate).filter((group) => findNextPreference(group.ranking, continuing));
      const papers = examined.reduce((sum, group) => sum + group.papers, 0);
      const ceiling = rule.surplus === "random" ? 1 : Math.max(...examined.map((group) => group.value), 0);
      transferValue = papers > 0 ? Math.min(surplus / papers, ceiling) : 0;
      transferable = transferValue * papers;
      if (rule.surplus === "lastLive") {
        moving = examined.map((group) => ({ group, value: transferValue }));
      } else {
        const piles = new Map();
        examined.forEach((group) => {
          const next = findNextPreference(group.ranking, continuing);
          if (!piles.has(next)) {
            piles.set(next, []);
          }
          piles.get(next).push(group);
        });
        piles.forEach((pile) => {
          const pilePapers = pile.reduce((sum, group) => sum + group.papers, 0);
          drawPapers(pile, wholeVotes(pilePapers * transferValue)).forEach((group) => moving.push({ group, value: 1 }));
        });
      }
    }

    let description = `${candidate}'s surplus transferred at value ${formatNumber(transferValue, 4)}`;
    if (rule.surplus === "random") {
      description = `${candidate}'s surplus transferred (papers drawn at random, transfer value ${formatNumber(transferValue, 4)})`;
    } else if (rule.surplus === "points") {
      description = `${candidate}'s surplus transferred at ${transferValue.toLocaleString("en-AU")} points a paper (remainder ${(surplus - transferable).toLocaleString("en-AU")})`;
    }
    roundEvents.set(round, description);
    roundSubjects.set(round, { kind: "surplus", candidate, votes: surplus });
    const credited = movePapers(candidate, moving, false);
    if (credited === null) {
      pendingSurpluses.unshift(entry);
      startAaStage(breach);
      return;
    }
    if (rule.surplus === "points") {
      lostVotes += surplus - credited;
      votes.set(candidate, quota);
    } else {
      lostVotes += transferable - credited;
      votes.set(candidate, votes.get(candidate) - transferable);
    }
    shown.delete(candidate);
    parkedVotes += votes.get(candidate);
  };

  const exclusionSegments = (candidate) => {
    const parcels = holdings.get(candidate);
    const byValue = (groupList) => {
      const segments = new Map();
      groupList.forEach((group) => {
        const key = valueKey(group.value);
        if (!segments.has(key)) {
          segments.set(key, { value: group.value, groups: [] });
        }
        segments.get(key).groups.push(group);
      });
      return Array.from(segments.values())
        .sort((a, b) => b.value - a.value)
        .map((segment) => ({ groups: segment.groups, label: `papers at value ${formatNumber(segment.value, 4)}` }));
    };
    const firstParcel = parcels.filter((parcel) => parcel.first);
    const received = parcels.filter((parcel) => !parcel.first).sort((a, b) => a.order - b.order);
    const firstSegment = firstParcel.length > 0 ? [{ groups: firstParcel[0].groups, label: "first preferences" }] : [];

    if (parcels.length === 0) {
      return [{ groups: [], label: "no papers" }];
    }
    if (rule.exclusion === "all") {
      return [{ groups: parcels.flatMap((parcel) => parcel.groups), label: "all papers" }];
    }
    if (rule.exclusion === "value") {
      return byValue(parcels.flatMap((parcel) => parcel.groups));
    }
    if (rule.exclusion === "firstValue") {
      return [...firstSegment, ...byValue(received.flatMap((parcel) => parcel.groups))];
    }
    return [...firstSegment, ...received.map((parcel, index) => ({ groups: parcel.groups, label: `parcel ${index + 1} received` }))];
  };

  const continueExclusion = () => {
    const segment = exclusion.segments.shift();
    const candidate = exclusion.candidate;
    const part = exclusion.total > 1 ? ` (part ${exclusion.total - exclusion.segments.length} of ${exclusion.total}: ${segment.label})` : "";
    roundEvents.set(round, `${candidate} excluded${exclusion.note}${part}`);
    roundSubjects.set(round, { kind: "exclusion", candidate, votes: exclusion.votes, part: exclusion.total - exclusion.segments.length });
    const finished = exclusion.segments.length === 0;
    const credited = movePapers(candidate, segment.groups.map((group) => ({ group, value: group.value })), !finished);
    if (credited === null) {
      startAaStage(breach);
      return;
    }
    votes.set(candidate, votes.get(candidate) - credited);
    if (finished) {
      lostVotes += votes.get(candidate);
      votes.set(candidate, 0);
      eliminatedAtRound.set(candidate, round);
      shown.delete(candidate);
      exclusion = null;
    }
  };

  /* Rule 420(i): exclude everyone left who is not marked (AA), take every paper not held by an elected
     candidate off the table, and bring back each unelected AA candidate on zero. Undistributed
     surpluses go first, then exhausted papers in the order they exhausted, then the papers of the AA
     candidates, then those of the others (candidates in name order, standing in for the lot), each
     bundle at the value it had. */
  const startAaStage = (blocked) => {
    aaStarted = true;
    holdForAa = false;
    roundEvents.set(round, blocked.length > 0
      ? `${listNames(blocked)} would take a seat kept for AA candidates, so that transfer is not made and the AA count begins`
      : "The AA count begins for the remaining seats");
    roundSubjects.set(round, { kind: "aa" });
    nonAaContinuing().forEach((candidate) => eliminatedAtRound.set(candidate, round));
    if (exclusion && !isAa(exclusion.candidate)) {
      eliminatedAtRound.set(exclusion.candidate, round);
    }
    exclusion = null;

    const bundles = [];
    const exhaustedBundles = new Map();
    groups.forEach((group) => {
      if (!group.holder && group.exhaustedAt !== null && group.papers > 0) {
        const key = `${group.exhaustedAt}|${valueKey(group.value)}`;
        if (!exhaustedBundles.has(key)) {
          exhaustedBundles.set(key, { at: group.exhaustedAt, value: group.value, groups: [] });
        }
        exhaustedBundles.get(key).groups.push(group);
      }
    });
    const exhaustedList = Array.from(exhaustedBundles.values()).sort((a, b) => a.at - b.at || b.value - a.value);
    exhaustedList.forEach((bundle, index) => bundles.push({ groups: bundle.groups, label: `exhausted papers, bundle ${index + 1} of ${exhaustedList.length}` }));

    const unelected = candidates.filter((candidate) => !elected.includes(candidate));
    const byName = (a, b) => a.localeCompare(b);
    const heldBy = (candidate) => holdings.get(candidate)
      .slice()
      .sort((a, b) => (b.first ? 1 : 0) - (a.first ? 1 : 0) || a.order - b.order)
      .map((parcel) => parcel.groups.filter((group) => group.holder === candidate))
      .filter((groupList) => groupList.length > 0);
    [...unelected.filter(isAa).sort(byName), ...unelected.filter((candidate) => !isAa(candidate)).sort(byName)].forEach((candidate) => {
      const parcels = heldBy(candidate);
      parcels.forEach((groupList, index) => bundles.push({ groups: groupList, label: `papers held by ${candidate}, bundle ${index + 1} of ${parcels.length}` }));
    });

    let poolTotal = 0;
    bundles.forEach((bundle) => {
      bundle.groups.forEach((group) => {
        poolTotal += wholeVotes(group.papers * group.value);
        group.holder = OFF_TABLE;
        group.exhaustedAt = null;
        group.exhaustedValue = 0;
      });
    });
    const before = exhaustedVotes + unelected.reduce((sum, candidate) => sum + Math.max(0, votes.get(candidate)), 0);
    lostVotes += before - poolTotal;
    exhaustedVotes = 0;
    unelected.forEach((candidate) => {
      votes.set(candidate, 0);
      holdings.set(candidate, []);
      shown.delete(candidate);
    });
    continuing.clear();
    unelected.filter(isAa).forEach((candidate) => {
      continuing.add(candidate);
      shown.add(candidate);
      eliminatedAtRound.delete(candidate);
    });
    votes.set(OFF_TABLE, poolTotal);
    if (poolTotal > 0) {
      shown.add(OFF_TABLE);
    }
    poolBundles = bundles;
    aaStartRound = round + 1;
  };

  const distributePool = () => {
    const bundle = poolBundles.shift();
    const finished = poolBundles.length === 0;
    roundEvents.set(round, `Re-sorted to AA candidates: ${bundle.label}`);
    roundSubjects.set(round, { kind: "resort" });
    const credited = movePapers(OFF_TABLE, bundle.groups.map((group) => ({ group, value: group.value })), !finished);
    votes.set(OFF_TABLE, votes.get(OFF_TABLE) - credited);
    if (finished) {
      lostVotes += votes.get(OFF_TABLE);
      votes.set(OFF_TABLE, 0);
      shown.delete(OFF_TABLE);
    }
  };

  /* Electing everyone still standing is fine unless it would put too many non-AA candidates in. */
  const canFill = () => !aaWatching() || nonAaContinuing().length <= nonAaRoom();

  const fillRemaining = () => {
    const remaining = Array.from(continuing).sort((a, b) => votes.get(b) - votes.get(a) || a.localeCompare(b));
    remaining.forEach((candidate) => {
      if (elected.length < seats) {
        elected.push(candidate);
        if (votes.get(candidate) >= quota) {
          electedAtRound.set(candidate, round);
        }
      }
    });
  };

  let blockedAtStart = electQualifiers();
  record();

  while (elected.length < seats) {
    /* Once the continuing candidates just fill the remaining seats they are elected, even part-way
       through an exclusion (for example Commonwealth Electoral Act s 273(18), "notwithstanding").
       Under Rule 420(h), if that would elect too many non-AA candidates, the count goes on until
       only as many non-AA candidates are left as may be elected; they are elected and the AA
       count fills the rest. */
    if (continuing.size <= seats - elected.length) {
      if (!canFill()) {
        holdForAa = true;
      } else if (!holdForAa) {
        fillRemaining();
        break;
      }
    }

    const standing = roundTallies[roundTallies.length - 1].tallies.filter((entry) => continuing.has(entry.candidate));
    const zeros = rule.zeroBulk && !exclusion && pendingSurpluses.length === 0 && poolBundles.length === 0
      ? standing.filter((entry) => entry.votes <= 0).map((entry) => entry.candidate)
      : [];

    if (blockedAtStart.length > 0) {
      startAaStage(blockedAtStart);
      blockedAtStart = [];
    } else if (holdForAa && !exclusion && nonAaContinuing().length <= nonAaRoom()) {
      const promoted = nonAaContinuing().sort((a, b) => votes.get(b) - votes.get(a) || a.localeCompare(b));
      promoted.forEach((candidate) => {
        continuing.delete(candidate);
        elected.push(candidate);
        if (votes.get(candidate) >= quota) {
          electedAtRound.set(candidate, round);
        }
      });
      startAaStage([]);
      if (promoted.length > 0) {
        roundEvents.set(round, `${listNames(promoted)} elected; the AA count fills the remaining seats`);
      }
    } else if (exclusion) {
      continueExclusion();
    } else if (pendingSurpluses.length > 0 && (poolBundles.length === 0 || pendingSurpluses.some((entry) => entry.round < aaStartRound))) {
      pendingSurpluses.sort((a, b) => a.round - b.round || b.surplus - a.surplus || a.candidate.localeCompare(b.candidate));
      transferSurplus(pendingSurpluses.shift());
    } else if (poolBundles.length > 0) {
      distributePool();
    } else if (zeros.length > 0 && continuing.size - zeros.length >= seats - elected.length) {
      /* Rule 420(f)(i): everyone on no points is defeated at once. */
      zeros.forEach((candidate) => {
        continuing.delete(candidate);
        shown.delete(candidate);
        eliminatedAtRound.set(candidate, round);
      });
      roundEvents.set(round, `${listNames(zeros)} defeated with no points`);
      roundSubjects.set(round, { kind: "exclusion", candidate: zeros[0], votes: 0, part: 1 });
      carryOver(null, null);
    } else {
      const choice = chooseExclusion(standing, roundTallies);
      const candidate = choice.candidate;
      continuing.delete(candidate);
      if (continuing.size <= seats - elected.length && canFill() && !holdForAa) {
        roundEvents.set(round, `${candidate} excluded${choice.note}`);
        eliminatedAtRound.set(candidate, round);
        fillRemaining();
        break;
      }
      const segments = exclusionSegments(candidate);
      exclusion = { candidate, segments, total: segments.length, note: choice.note, votes: votes.get(candidate) };
      continueExclusion();
    }

    round += 1;
    retireElected();
    blockedAtStart = electQualifiers();
    record();

    if (round > maxRounds) {
      truncated = true;
      break;
    }
  }

  const links = [];
  flowMap.forEach((value, key) => {
    const [source, target] = key.split("->");
    links.push({ source, target, value });
  });

  return {
    totalVotes,
    quota,
    seats,
    aaSeats,
    elected,
    electedOrder: Object.fromEntries(elected.map((candidate, index) => [candidate, index + 1])),
    electedAtRound: Object.fromEntries(electedAtRound),
    eliminatedAtRound: Object.fromEntries(eliminatedAtRound),
    roundEvents: Object.fromEntries(roundEvents),
    roundSubjects: Object.fromEntries(roundSubjects),
    roundTallies,
    links,
    aaStartRound,
    rules,
    unit: rule.points ? "points" : "votes",
    formalPapers,
    exhaustedVotes,
    lostVotes,
    truncated,
    ballotTrace: groups.map((group) => ({
      weight: group.papers * group.value,
      weights: group.weights,
      history: group.history,
      exhaustedAt: group.exhaustedAt,
      exhaustedValue: group.exhaustedValue
    }))
  };
}

/* "exact" is the idealised count: fractional votes throughout, elected above total / (seats + 1),
   every surplus spread over all of the winner's papers by value, and an excluded candidate's papers
   moved in one go. The official rules run through runOfficialCount. AA seats are not part of any
   parliament's rules, so a count with AA seats uses this engine unless the rules apply AA themselves
   (Victorian Labor). */
function runStvSimulation(candidates, ballots, seats, aaSeats, aaCandidates, options = {}) {
  const requested = normaliseRules(options.rules);
  if (OFFICIAL_RULES[requested] && (!(aaSeats > 0) || OFFICIAL_RULES[requested].aa)) {
    return runOfficialCount(candidates, ballots, seats, requested, { aaSeats, aaCandidates });
  }
  const rules = "exact";
  const totalVotes = ballots.reduce((sum, ballot) => sum + ballot.count, 0);
  const quota = totalVotes / (seats + 1);
  const meetsQuota = (votes) => votes > quota + EPSILON;
  const roundDown = (value) => value;
  /* Every round removes a candidate (elected or excluded), plus one restart for the AA stage,
     so this cap is only a guard against a bug looping forever. */
  const maxRounds = candidates.length * 2 + 5;
  let truncated = false;
  const credited = new Map();
  let exhaustedVotes = 0;
  let lostVotes = 0;
  let pendingExhausted = 0;
  const flushExhausted = () => {
    const amount = roundDown(pendingExhausted);
    exhaustedVotes += amount;
    lostVotes += pendingExhausted - amount;
    pendingExhausted = 0;
  };
  const continuing = new Set(candidates);
  const elected = [];
  const roundTallies = [];
  const roundEvents = new Map();
  const flowMap = new Map();
  const eliminatedAtRound = new Map();
  const electedAtRound = new Map();
  const aaCandidateSet = aaCandidates instanceof Set ? new Set(aaCandidates) : new Set();
  const aaSeatTarget = Math.max(0, Math.min(aaSeats, seats));
  const nonAaSeatTarget = Math.max(0, seats - aaSeatTarget);
  let aaMode = false;
  let aaStartRound = null;

  const stateBallots = ballots.map((ballot) => ({
    ranking: ballot.ranking,
    weight: ballot.count,
    current: null,
    active: true,
    /* history[round] is who held this ballot in that round; exhaustedAt is the round its
       Exhausted node appears in. Grouped diagrams follow ballots across skipped rounds with them. */
    history: [],
    exhaustedAt: null
  }));

  let round = 1;

  while (continuing.size > 0 && elected.length < seats) {
    // Allocate every active ballot to the current highest continuing preference.
    const incoming = new Map();
    for (const state of stateBallots) {
      if (!state.active || state.current) {
        continue;
      }

      const next = findNextPreference(state.ranking, continuing);
      if (!next) {
        state.active = false;
        state.exhaustedAt = round;
        pendingExhausted += state.weight;
        continue;
      }

      state.current = next;
      incoming.set(next, (incoming.get(next) || 0) + state.weight);
    }

    // Credit each candidate this round's arrivals, as whole votes under official rules.
    incoming.forEach((amount, candidate) => {
      const creditedAmount = roundDown(amount);
      credited.set(candidate, (credited.get(candidate) || 0) + creditedAmount);
      lostVotes += amount - creditedAmount;
    });
    flushExhausted();

    const tally = new Map();
    for (const candidate of continuing) {
      tally.set(candidate, credited.get(candidate) || 0);
    }

    for (const state of stateBallots) {
      if (state.active && state.current && continuing.has(state.current)) {
        state.history[round] = state.current;
      }
    }

    const talliesArray = Array.from(tally.entries())
      .map(([candidate, votes]) => ({ candidate, votes }))
      .sort((a, b) => b.votes - a.votes || a.candidate.localeCompare(b.candidate));

    roundTallies.push({
      round,
      tallies: talliesArray,
      exhausted: exhaustedVotes,
      lost: lostVotes
    });

    const qualifying = talliesArray.filter((entry) => meetsQuota(entry.votes));

    if (!aaMode && aaSeatTarget > 0 && elected.length >= nonAaSeatTarget && qualifying.length > 0) {
      aaMode = true;
      aaStartRound = round;

      // Drop the counterfactual trigger round from outputs and links.
      roundTallies.pop();
      roundEvents.delete(round);
      removeRoundFlows(flowMap, round);

      const unelectedAaCandidates = candidates.filter((candidate) => aaCandidateSet.has(candidate) && !elected.includes(candidate));
      continuing.clear();
      unelectedAaCandidates.forEach((candidate) => {
        continuing.add(candidate);
        eliminatedAtRound.delete(candidate);
      });

      // Reset ballot weights for the AA count and pre-allocate to find next AA preference.
      credited.clear();
      for (const state of stateBallots) {
        delete state.history[round];
        if (state.weight > EPSILON) {
          state.active = true;
        }
        state.current = null;
      }
      continue;
    }

    if (qualifying.length > 0) {
      const winner = qualifying[0];
      const winnerName = winner.candidate;
      const winnerVotes = winner.votes;

      elected.push(winnerName);
      electedAtRound.set(winnerName, round);

      const surplus = winnerVotes - quota;
      continuing.delete(winnerName);
      const willFinalizeAfterRound = elected.length >= seats || continuing.size + elected.length <= seats;

      if (surplus > EPSILON && !willFinalizeAfterRound) {
        const transferValue = surplus / winnerVotes;
        roundEvents.set(
          round,
          `${winnerName} elected, transfer surplus at value ${formatNumber(transferValue, 4)}`
        );
      } else {
        roundEvents.set(round, `${winnerName} elected`);
      }

      if (!willFinalizeAfterRound) {
        for (const entry of talliesArray) {
          if (entry.candidate === winnerName || !continuing.has(entry.candidate)) {
            continue;
          }

          aggregateFlow(
            flowMap,
            makeRoundNode(round, entry.candidate),
            makeRoundNode(round + 1, entry.candidate),
            entry.votes
          );
        }

        if (surplus > EPSILON) {
          /* Spread the surplus over the winner's ballot papers by their value. Under whole-vote
             rules the papers can be worth slightly more than the credited total, so dividing by
             the papers keeps exactly the surplus moving on. */
          const winnerPaperValue = stateBallots.reduce(
            (sum, state) => (state.active && state.current === winnerName ? sum + state.weight : sum),
            0
          );
          const transferFraction = winnerPaperValue > EPSILON ? surplus / winnerPaperValue : 0;

          for (const state of stateBallots) {
            if (!state.active || state.current !== winnerName) {
              continue;
            }

            const transferWeight = state.weight * transferFraction;
            const retainedWeight = state.weight - transferWeight;

            state.active = false;
            state.weight = retainedWeight;

            if (transferWeight <= EPSILON) {
              continue;
            }

            const next = findNextPreference(state.ranking, continuing);
            if (next) {
              aggregateFlow(
                flowMap,
                makeRoundNode(round, winnerName),
                makeRoundNode(round + 1, next),
                transferWeight
              );

              stateBallots.push({
                ranking: state.ranking,
                weight: transferWeight,
                current: null,
                active: true,
                history: state.history.slice(),
                exhaustedAt: null
              });
            } else {
              aggregateFlow(
                flowMap,
                makeRoundNode(round, winnerName),
                `R${round + 1}:Exhausted`,
                transferWeight
              );
              pendingExhausted += transferWeight;
              stateBallots.push({
                ranking: state.ranking,
                weight: transferWeight,
                current: null,
                active: false,
                history: state.history.slice(),
                exhaustedAt: round + 1
              });
            }
          }
        }
      }
    } else {
      const exclusion = chooseExclusion(talliesArray, roundTallies);
      const loserName = exclusion.candidate;
      continuing.delete(loserName);
      eliminatedAtRound.set(loserName, round);
      roundEvents.set(round, `${loserName} eliminated${exclusion.note}, transfer ballots`);

      const willFinalizeAfterRound = continuing.size + elected.length <= seats;

      if (!willFinalizeAfterRound) {
        for (const entry of talliesArray) {
          if (entry.candidate === loserName || !continuing.has(entry.candidate)) {
            continue;
          }

          aggregateFlow(
            flowMap,
            makeRoundNode(round, entry.candidate),
            makeRoundNode(round + 1, entry.candidate),
            entry.votes
          );
        }

        for (const state of stateBallots) {
          if (!state.active || state.current !== loserName) {
            continue;
          }

          state.current = null;
          const next = findNextPreference(state.ranking, continuing);

          if (next) {
            aggregateFlow(
              flowMap,
              makeRoundNode(round, loserName),
              makeRoundNode(round + 1, next),
              state.weight
            );
          } else {
            aggregateFlow(
              flowMap,
              makeRoundNode(round, loserName),
              `R${round + 1}:Exhausted`,
              state.weight
            );
            pendingExhausted += state.weight;
            state.exhaustedAt = round + 1;
            state.active = false;
          }
        }
      }
    }

    if (continuing.size + elected.length <= seats) {
      const remainder = Array.from(continuing);
      remainder.forEach((candidate) => {
        if (elected.length >= seats) {
          return;
        }

        const candidateVotes = (tally.get(candidate) || 0);
        elected.push(candidate);
        if (meetsQuota(candidateVotes)) {
          electedAtRound.set(candidate, round);
        }
      });
      break;
    }

    round += 1;
    if (round > maxRounds) {
      truncated = true;
      break;
    }
  }
  flushExhausted();

  const links = [];
  flowMap.forEach((value, key) => {
    const [source, target] = key.split("->");
    const sourceRoundNode = parseRoundNode(source);
    const targetRoundNode = parseRoundNode(target);

    if (sourceRoundNode) {
      const eliminatedRound = eliminatedAtRound.get(sourceRoundNode.candidate);
      const electedRound = electedAtRound.get(sourceRoundNode.candidate);

      if ((eliminatedRound && sourceRoundNode.round > eliminatedRound) || (electedRound && sourceRoundNode.round > electedRound)) {
        return;
      }
    }

    if (targetRoundNode) {
      const eliminatedRound = eliminatedAtRound.get(targetRoundNode.candidate);
      const electedRound = electedAtRound.get(targetRoundNode.candidate);

      if ((eliminatedRound && targetRoundNode.round > eliminatedRound) || (electedRound && targetRoundNode.round > electedRound)) {
        return;
      }
    }

    links.push({
      source,
      target,
      value
    });
  });

  return {
    totalVotes,
    quota,
    seats,
    aaSeats: aaSeatTarget,
    elected,
    electedOrder: Object.fromEntries(elected.map((candidate, index) => [candidate, index + 1])),
    electedAtRound: Object.fromEntries(electedAtRound),
    eliminatedAtRound: Object.fromEntries(eliminatedAtRound),
    roundEvents: Object.fromEntries(roundEvents),
    roundTallies,
    links,
    aaStartRound,
    rules,
    requestedRules: requested,
    exhaustedVotes,
    lostVotes,
    truncated,
    ballotTrace: stateBallots.map((state) => ({
      weight: state.weight,
      history: state.history,
      exhaustedAt: state.exhaustedAt
    }))
  };
}

const MINOR_EXCLUSION_SHARE = 0.05;

/* Rounds that keep their own column when minor exclusions are grouped: the first and last,
   any round that elects someone, and any exclusion of a candidate holding 5% or more of all formal votes. */
function keptRounds(simulation) {
  const rounds = simulation.roundTallies.map((roundData) => roundData.round);
  if (rounds.length <= 2) {
    return rounds;
  }

  const electedRounds = new Set(Object.values(simulation.electedAtRound || {}).map(Number));
  if (simulation.roundSubjects) {
    const firstRound = rounds[0];
    const lastRound = rounds[rounds.length - 1];
    return rounds.filter((round) => {
      const subject = simulation.roundSubjects[round];
      /* An official exclusion can take many transfers; a big one keeps only the column where it starts. */
      if (round === firstRound || round === lastRound || electedRounds.has(round) || !subject) {
        return true;
      }
      if (subject.kind === "resort") {
        return false;
      }
      return subject.kind !== "exclusion" || (subject.part === 1 && subject.votes / simulation.totalVotes >= MINOR_EXCLUSION_SHARE);
    });
  }
  const excludedIn = new Map(Object.entries(simulation.eliminatedAtRound || {}).map(([name, r]) => [Number(r), name]));
  const first = rounds[0];
  const last = rounds[rounds.length - 1];

  return simulation.roundTallies
    .filter((roundData) => {
      const round = roundData.round;
      if (round === first || round === last || electedRounds.has(round) || !excludedIn.has(round)) {
        return true;
      }
      const total = simulation.totalVotes;
      const excluded = roundData.tallies.find((entry) => entry.candidate === excludedIn.get(round));
      return total <= EPSILON || (excluded ? excluded.votes : 0) / total >= MINOR_EXCLUSION_SHARE;
    })
    .map((roundData) => roundData.round);
}

/* Collapse runs of minor exclusions into one step. Flows between the kept rounds follow each
   ballot from its holder in one kept round to its holder in the next, so they are exact. */
/* The AA count re-sorts papers off the table one bundle at a time; the chart shows that as one step
   (between elections) even when minor exclusions are not grouped. The table keeps every bundle. */
function resortRounds(simulation) {
  const rounds = simulation.roundTallies.map((roundData) => roundData.round);
  const electedRounds = new Set(Object.values(simulation.electedAtRound || {}).map(Number));
  const subjects = simulation.roundSubjects || {};
  return rounds.filter((round, index) => index === 0 || index === rounds.length - 1 || electedRounds.has(round)
    || !subjects[round] || subjects[round].kind !== "resort");
}

function groupMinorExclusions(simulation, keep = keptRounds) {
  const kept = keep(simulation);
  if (kept.length === simulation.roundTallies.length || !Array.isArray(simulation.ballotTrace)) {
    return simulation;
  }

  const flowMap = new Map();
  for (let i = 0; i < kept.length - 1; i++) {
    const from = kept[i];
    const to = kept[i + 1];
    simulation.ballotTrace.forEach((entry) => {
      const source = entry.history[from];
      if (!source) {
        return;
      }
      let target = entry.history[to];
      /* Official counts change a paper's value as it moves, so use what it is worth on arrival. */
      let value = entry.weights && entry.weights[to] !== undefined ? entry.weights[to] : entry.weight;
      if (!target) {
        if (!(entry.exhaustedAt > from && entry.exhaustedAt <= to)) {
          return;
        }
        target = "Exhausted";
        value = entry.exhaustedValue || entry.weight;
      }
      aggregateFlow(flowMap, makeRoundNode(from, source), makeRoundNode(to, target), value);
    });
  }

  const keptSet = new Set(kept);
  const links = [];
  flowMap.forEach((value, key) => {
    const [source, target] = key.split("->");
    links.push({ source, target, value });
  });

  return {
    ...simulation,
    roundTallies: simulation.roundTallies.filter((roundData) => keptSet.has(roundData.round)),
    links,
    groupedRounds: true
  };
}

function partyOf(candidate, parties) {
  if (candidate === "Exhausted") {
    return candidate;
  }
  return (parties && parties.get(candidate)) || candidate;
}

/* The same count with each round's bars and flows added up by party. A candidate with no party
   tag stands alone under their own name. */
function partyView(simulation, parties) {
  const roundTallies = simulation.roundTallies.map((roundData) => {
    const byParty = new Map();
    roundData.tallies.forEach((entry) => {
      const party = partyOf(entry.candidate, parties);
      byParty.set(party, (byParty.get(party) || 0) + entry.votes);
    });
    return {
      ...roundData,
      tallies: Array.from(byParty, ([candidate, votes]) => ({ candidate, votes }))
        .sort((a, b) => b.votes - a.votes || a.candidate.localeCompare(b.candidate))
    };
  });

  const flowMap = new Map();
  simulation.links.forEach((link) => {
    const source = parseRoundNode(link.source);
    const target = parseRoundNode(link.target);
    aggregateFlow(
      flowMap,
      makeRoundNode(source.round, partyOf(source.candidate, parties)),
      makeRoundNode(target.round, partyOf(target.candidate, parties)),
      link.value
    );
  });
  const links = Array.from(flowMap, ([key, value]) => {
    const [source, target] = key.split("->");
    return { source, target, value };
  });

  return {
    ...simulation,
    roundTallies,
    links,
    electedAtRound: {},
    eliminatedAtRound: {},
    electedOrder: {},
    partyMode: true
  };
}

/* For each party, where the votes went when its candidates were excluded or passed on a surplus:
   kept by a running mate, sent to another party, or exhausted. */
function preferenceLeakage(simulation, parties) {
  const rows = new Map();
  simulation.links.forEach((link) => {
    const sourceCandidate = candidateFromNodeId(link.source);
    const targetCandidate = candidateFromNodeId(link.target);
    if (sourceCandidate === targetCandidate) {
      return;
    }
    const party = partyOf(sourceCandidate, parties);
    const destination = partyOf(targetCandidate, parties);
    const row = rows.get(party) || { party, transferred: 0, kept: 0, exhausted: 0, others: new Map() };
    row.transferred += link.value;
    if (targetCandidate === "Exhausted") {
      row.exhausted += link.value;
    } else if (destination === party) {
      row.kept += link.value;
    } else {
      row.others.set(destination, (row.others.get(destination) || 0) + link.value);
    }
    rows.set(party, row);
  });

  return Array.from(rows.values())
    .map((row) => {
      const [topParty, topVotes] = Array.from(row.others).sort((a, b) => b[1] - a[1])[0] || ["", 0];
      return { party: row.party, transferred: row.transferred, kept: row.kept, exhausted: row.exhausted, topParty, topVotes };
    })
    .sort((a, b) => b.transferred - a.transferred);
}

/* The headline facts: who took the last seat from whom and by how much, how many votes exhausted,
   and who won from outside the top places on first preferences. */
function keyResults(simulation) {
  const rounds = simulation.roundTallies;
  if (rounds.length === 0) {
    return null;
  }

  const finalRound = rounds[rounds.length - 1];
  const electedSet = new Set(simulation.elected);
  const electedInFinal = finalRound.tallies.filter((entry) => electedSet.has(entry.candidate));
  const unelectedInFinal = finalRound.tallies.filter((entry) => !electedSet.has(entry.candidate) && entry.candidate !== OFF_TABLE);
  let lastSeat = null;
  if (electedInFinal.length > 0 && unelectedInFinal.length > 0) {
    const winner = electedInFinal.reduce((low, entry) => (entry.votes < low.votes ? entry : low));
    const runnerUp = unelectedInFinal[0];
    lastSeat = {
      winner: winner.candidate,
      runnerUp: runnerUp.candidate,
      margin: winner.votes - runnerUp.votes,
      round: finalRound.round
    };
  }

  const firstPreferences = rounds[0].tallies;
  const firstPreferenceRank = new Map(firstPreferences.map((entry, index) => [entry.candidate, index + 1]));
  const comebacks = simulation.elected
    .map((candidate) => ({ candidate, rank: firstPreferenceRank.get(candidate) }))
    .filter((entry) => entry.rank > simulation.seats);

  return {
    lastSeat,
    exhaustedShare: simulation.totalVotes > EPSILON ? simulation.exhaustedVotes / simulation.totalVotes : 0,
    comebacks
  };
}

function candidateFromNodeId(nodeId) {
  const parts = nodeId.split(":");
  return parts[1] || nodeId;
}

function nodeLabel(nodeId) {
  const parts = nodeId.split(":");
  const roundText = (parts[0] || "").replace("R", "Round ");
  return `${parts[1]} (${roundText})`;
}

function buildSankeyData(simulation) {
  const nodeMap = new Map();

  simulation.roundTallies.forEach((roundData) => {
    roundData.tallies.forEach((entry) => {
      if (entry.votes <= EPSILON) {
        return;
      }

      const id = makeRoundNode(roundData.round, entry.candidate);
      nodeMap.set(id, {
        id,
        name: nodeLabel(id),
        candidate: candidateFromNodeId(id),
        fixedValue: toFixedVotes(entry.votes)
      });
    });
  });

  simulation.links.forEach((link) => {
    if (!nodeMap.has(link.source)) {
      nodeMap.set(link.source, {
        id: link.source,
        name: nodeLabel(link.source),
        candidate: candidateFromNodeId(link.source)
      });
    }

    if (!nodeMap.has(link.target)) {
      nodeMap.set(link.target, {
        id: link.target,
        name: nodeLabel(link.target),
        candidate: candidateFromNodeId(link.target)
      });
    }
  });

  const nodes = Array.from(nodeMap.values());

  const links = simulation.links
    .filter((link) => link.value > EPSILON)
    .map((link) => ({
      source: link.source,
      target: link.target,
      value: toFixedVotes(link.value)
    }));

  return { nodes, links };
}

function buildSimulationSlice(simulation, options = {}) {
  const minRound = Number.isInteger(options.minRound) ? options.minRound : Number.NEGATIVE_INFINITY;
  const maxRound = Number.isInteger(options.maxRound) ? options.maxRound : Number.POSITIVE_INFINITY;
  const roundInRange = (round) => round >= minRound && round <= maxRound;

  const roundTallies = simulation.roundTallies
    .filter((roundData) => roundInRange(roundData.round))
    .map((roundData) => ({
      round: roundData.round,
      tallies: roundData.tallies.map((entry) => ({ ...entry }))
    }));

  const links = simulation.links.filter((link) => {
    const sourceRound = parseRoundNode(link.source);
    const targetRound = parseRoundNode(link.target);
    return sourceRound && targetRound && roundInRange(sourceRound.round) && roundInRange(targetRound.round);
  });

  const electedAtRoundEntries = Object.entries(simulation.electedAtRound || {}).filter(([, round]) => {
    const parsedRound = Number(round);
    return Number.isFinite(parsedRound) && roundInRange(parsedRound);
  });
  const eliminatedAtRoundEntries = Object.entries(simulation.eliminatedAtRound || {}).filter(([, round]) => {
    const parsedRound = Number(round);
    return Number.isFinite(parsedRound) && roundInRange(parsedRound);
  });
  const electedAtRound = Object.fromEntries(electedAtRoundEntries);
  const eliminatedAtRound = Object.fromEntries(eliminatedAtRoundEntries);

  const roundEvents = Object.fromEntries(
    Object.entries(simulation.roundEvents || {}).filter(([round]) => roundInRange(Number(round)))
  );

  const elected = simulation.elected.filter((candidate) => Object.prototype.hasOwnProperty.call(electedAtRound, candidate));

  return {
    totalVotes: simulation.totalVotes,
    quota: simulation.quota,
    seats: Number.isInteger(options.seats) ? options.seats : simulation.seats,
    aaSeats: Number.isInteger(options.aaSeats) ? options.aaSeats : simulation.aaSeats,
    elected,
    electedOrder: Object.fromEntries(elected.map((candidate, index) => [candidate, index + 1])),
    electedAtRound,
    eliminatedAtRound,
    roundEvents,
    roundTallies,
    links,
    aaStartRound: null,
    ballotTrace: simulation.ballotTrace,
    rules: simulation.rules,
    unit: simulation.unit,
    roundSubjects: simulation.roundSubjects
      ? Object.fromEntries(Object.entries(simulation.roundSubjects).filter(([round]) => roundInRange(Number(round))))
      : undefined
  };
}

function ensureAaChartPanel() {
  const existingPanel = document.getElementById("aaChartPanel");
  if (existingPanel) {
    return existingPanel;
  }

  const chartPanel = document.getElementById("chartContainer")?.closest(".panel");
  if (!chartPanel || !chartPanel.parentElement) {
    return null;
  }

  const panel = document.createElement("section");
  panel.id = "aaChartPanel";
  panel.className = "panel";
  panel.hidden = true;
  panel.innerHTML = `
    <div class="panel-header">
      <h2>AA Alluvial Diagram</h2>
    </div>
    <div id="aaChartContainer" class="chart-container">
      <svg id="aaFlowChart" aria-label="AA preference flow alluvial diagram"></svg>
    </div>
  `;

  chartPanel.insertAdjacentElement("afterend", panel);
  return panel;
}

const CHART_TOP = 52;
const LABEL_FULL_HEIGHT = 28;
const LABEL_NAME_HEIGHT = 14;
let focusedCandidate = "";

/* Fade everything except the focused candidate's own bars and the flows into and out of them. */
function applyFocus() {
  ["#flowChart", "#aaFlowChart"].forEach((selector) => {
    const svg = d3.select(selector);
    if (svg.empty()) {
      return;
    }
    svg.classed("has-focus", Boolean(focusedCandidate));
    svg.selectAll(".flow-link").classed("is-focus", function isFocusLink() {
      return Boolean(focusedCandidate)
        && (this.dataset.source === focusedCandidate || this.dataset.target === focusedCandidate);
    });
    svg.selectAll(".flow-node-group")
      .classed("is-focus", function isFocusNode() { return this.dataset.candidate === focusedCandidate; })
      .attr("aria-pressed", function pressed() { return String(this.dataset.candidate === focusedCandidate); });
  });

  const select = document.getElementById("focusInput");
  if (select && select.value !== focusedCandidate) {
    select.value = focusedCandidate;
  }
}

function setFocus(candidate) {
  focusedCandidate = candidate || "";
  applyFocus();
}

function updateFocusOptions(candidates) {
  const select = document.getElementById("focusInput");
  if (!select) {
    return;
  }
  if (focusedCandidate && !candidates.includes(focusedCandidate)) {
    focusedCandidate = "";
  }
  const names = [...candidates].sort((a, b) => a.localeCompare(b));
  select.innerHTML = `<option value="">Nobody</option>${names
    .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
    .join("")}`;
  select.value = focusedCandidate;
}

/* Stack each column from the top, biggest first, with a fixed gap. d3-sankey otherwise spreads
   spare height between the nodes of shorter columns, leaving big uneven gaps. */
function stackColumns(sankey, graph, padding) {
  const columns = new Map();
  graph.nodes.forEach((nodeData) => {
    if (!columns.has(nodeData.x0)) {
      columns.set(nodeData.x0, []);
    }
    columns.get(nodeData.x0).push(nodeData);
  });
  columns.forEach((column) => {
    let y = CHART_TOP;
    column
      .sort((a, b) => a.y0 - b.y0)
      .forEach((nodeData) => {
        const nodeHeight = nodeData.y1 - nodeData.y0;
        nodeData.y0 = y;
        nodeData.y1 = y + nodeHeight;
        y = nodeData.y1 + padding;
      });
  });
  sankey.update(graph);
}

/* A flow as a filled ribbon. A wide stroked curve folds over itself where it turns steeply, so the
   band is drawn as the area between its top and bottom edges instead. */
function ribbonPath(link) {
  const half = Math.max(0.5, link.width / 2);
  const x0 = link.source.x1;
  const x1 = link.target.x0;
  const xm = (x0 + x1) / 2;
  const top0 = link.y0 - half;
  const top1 = link.y1 - half;
  const bottom0 = link.y0 + half;
  const bottom1 = link.y1 + half;
  return `M${x0},${top0}C${xm},${top0} ${xm},${top1} ${x1},${top1}`
    + `L${x1},${bottom1}C${xm},${bottom1} ${xm},${bottom0} ${x0},${bottom0}Z`;
}

function drawAlluvial(simulation, candidates, options = {}) {
  const chartSvgId = options.chartSvgId || "flowChart";
  const chartContainerId = options.chartContainerId || "chartContainer";
  const svg = d3.select(`#${chartSvgId}`);
  const chartContainer = document.getElementById(chartContainerId);
  svg.selectAll("*").remove();

  if (!chartContainer || !simulation || simulation.roundTallies.length === 0) {
    return;
  }

  const roundTotals = new Map(
    simulation.roundTallies.map((roundData) => [
      roundData.round,
      roundData.tallies.reduce((sum, entry) => sum + entry.votes, 0)
    ])
  );

  // Give each round enough room for readable labels; on narrow screens the chart scrolls sideways instead of squashing
  const containerPadding = 20;
  const available = chartContainer.clientWidth - containerPadding;
  const minWidth = Math.max(560, simulation.roundTallies.length * 220);
  const width = Math.max(available, minWidth);
  /* Tall enough for the busiest column (its candidates plus Exhausted), however many rounds there are. */
  const busiest = simulation.roundTallies.reduce((most, roundData) => Math.max(most, roundData.tallies.length + 1), 0);
  const height = Math.max(460, busiest * 80 + 260);

  if (!Number.isFinite(available) || available <= 40) {
    return;
  }

  svg.attr("viewBox", `0 0 ${width} ${height}`).attr("width", width).attr("height", height);

  const scrollHint = document.getElementById(options.scrollHintId || "chartScrollHint");
  if (scrollHint) {
    scrollHint.hidden = width <= available + 1;
  }

  const sankeyData = buildSankeyData(simulation);
  const linkedNodeIds = new Set();
  sankeyData.links.forEach((link) => {
    linkedNodeIds.add(link.source);
    linkedNodeIds.add(link.target);
  });

  const connectedNodes = sankeyData.nodes.filter((node) => linkedNodeIds.has(node.id));
  const isolatedNodes = sankeyData.nodes.filter((node) => !linkedNodeIds.has(node.id));

  const fallbackColorScale = d3.scaleOrdinal()
    .domain(candidates)
    .range([
      "#e76f51",
      "#264653",
      "#2a9d8f",
      "#e9c46a",
      "#7d8597",
      "#4f772d",
      "#bc4749",
      "#8f5cf7",
      "#adb5bd",
      "#7c3aed"
    ]);
  const partyColorLookup = buildPartyColorLookup();
  const colorForCandidate = (candidate) => {
    if (candidate === "Exhausted") {
      return "#adb5bd";
    }
    if (candidate === OFF_TABLE) {
      return "#dee2e6";
    }

    const key = normalizeName(String(candidate)).toLowerCase();
    return partyColorLookup.get(key) || fallbackColorScale(candidate);
  };

  const sankey = d3.sankey()
    .nodeId((d) => d.id)
    .nodeAlign(d3.sankeyLeft)
    .nodeSort((a, b) => b.value - a.value || a.candidate.localeCompare(b.candidate))
    .nodeWidth(18)
    .nodePadding(14)
    .iterations(0)
    .extent([[20, CHART_TOP], [width - 20, height - 20]]);

  const graph = connectedNodes.length > 0
    ? sankey({
      nodes: connectedNodes.map((node) => ({ ...node })),
      links: sankeyData.links.map((link) => ({ ...link }))
    })
    : { nodes: [], links: [] };
  stackColumns(sankey, graph, 14);

  const roundNumbers = Array.from(new Set(simulation.roundTallies.map((roundData) => roundData.round))).sort((a, b) => a - b);
  const roundSpacing = roundNumbers.length > 1 ? (width - 40 - 18) / (roundNumbers.length - 1) : 0;
  const fallbackRoundX = new Map(roundNumbers.map((roundNumber, index) => [roundNumber, 20 + roundSpacing * index]));
  const laidOutIsolatedNodes = [];

  if (isolatedNodes.length > 0) {
    const roundX = new Map();
    graph.nodes.forEach((nodeData) => {
      const parsed = parseRoundNode(nodeData.id);
      if (parsed && !roundX.has(parsed.round)) {
        roundX.set(parsed.round, { x0: nodeData.x0, x1: nodeData.x1 });
      }
    });

    const isolatedByRound = new Map();
    isolatedNodes.forEach((nodeData) => {
      const parsed = parseRoundNode(nodeData.id);
      if (!parsed) {
        return;
      }

      const existing = isolatedByRound.get(parsed.round) || [];
      existing.push({ ...nodeData, round: parsed.round, value: nodeData.fixedValue || 0 });
      isolatedByRound.set(parsed.round, existing);
    });

    isolatedByRound.forEach((nodesInRound, roundNumber) => {
      const xPosition = roundX.get(roundNumber) || {
        x0: fallbackRoundX.get(roundNumber) || 20,
        x1: (fallbackRoundX.get(roundNumber) || 20) + 18
      };
      const totalVotes = nodesInRound.reduce((sum, nodeData) => sum + (nodeData.value || 0), 0);
      const padding = 14;
      const availableHeight = Math.max(40, height - CHART_TOP - 20 - Math.max(0, nodesInRound.length - 1) * padding);
      const scale = totalVotes > EPSILON ? availableHeight / totalVotes : 0;
      let currentY = CHART_TOP;

      nodesInRound
        .sort((a, b) => b.value - a.value || a.candidate.localeCompare(b.candidate))
        .forEach((nodeData, index) => {
          const nodeHeight = Math.max(2, scale > 0 ? nodeData.value * scale : 18);
          laidOutIsolatedNodes.push({
            ...nodeData,
            x0: xPosition.x0,
            x1: xPosition.x1,
            y0: currentY,
            y1: currentY + nodeHeight
          });

          currentY += nodeHeight;
          if (index < nodesInRound.length - 1) {
            currentY += padding;
          }
        });
    });
  }

  const renderedNodes = [...graph.nodes, ...laidOutIsolatedNodes];

  svg
    .append("g")
    .attr("fill", "none")
    .selectAll("path")
    .data(graph.links)
    .join("path")
    .attr("class", "flow-link")
    .attr("data-source", (d) => candidateFromNodeId(d.source.id))
    .attr("data-target", (d) => candidateFromNodeId(d.target.id))
    .attr("data-self-link", (d) => (candidateFromNodeId(d.source.id) === candidateFromNodeId(d.target.id) ? "true" : "false"))
    .attr("d", ribbonPath)
    .attr("fill", (d) => colorForCandidate(candidateFromNodeId(d.source.id)))
    .attr("fill-opacity", (d) => (candidateFromNodeId(d.source.id) === candidateFromNodeId(d.target.id) ? 0 : 0.45))
    .attr("pointer-events", (d) => (candidateFromNodeId(d.source.id) === candidateFromNodeId(d.target.id) ? "none" : "auto"))
    .append("title")
    .text((d) => `${d.source.name} -> ${d.target.name}: ${toFixedVotes(d.value)} ${unitLabel(simulation)}`);

  const node = svg
    .append("g")
    .selectAll("g")
    .data(renderedNodes)
    .join("g")
    .attr("class", (d) => {
      const nodeHeight = d.y1 - d.y0;
      const labelSize = nodeHeight >= LABEL_FULL_HEIGHT ? "label-full" : (nodeHeight >= LABEL_NAME_HEIGHT ? "label-name" : "label-hidden");
      return `flow-node-group ${labelSize}`;
    })
    .attr("data-candidate", (d) => d.candidate);

  node
    .filter((d) => d.candidate !== "Exhausted")
    .attr("tabindex", 0)
    .attr("role", "button")
    .attr("aria-label", (d) => `Follow ${d.candidate}'s votes`)
    .on("click", (event, d) => {
      event.stopPropagation();
      setFocus(focusedCandidate === d.candidate ? "" : d.candidate);
    })
    .on("keydown", (event, d) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setFocus(focusedCandidate === d.candidate ? "" : d.candidate);
      }
    });

  svg.on("click", () => setFocus(""));

  node
    .append("rect")
    .attr("class", "flow-node")
    .attr("x", (d) => d.x0)
    .attr("y", (d) => d.y0)
    .attr("height", (d) => Math.max(2, d.y1 - d.y0))
    .attr("width", (d) => d.x1 - d.x0)
    .attr("fill", (d) => colorForCandidate(d.candidate))
    .attr("rx", 4)
    .attr("ry", 4)
    .append("title")
    .text((d) => `${d.name}\n${toFixedVotes(d.value)} ${unitLabel(simulation)}`);

  const labels = node
    .append("text")
    .attr("x", (d) => (d.x0 < width / 2 ? d.x1 + 8 : d.x0 - 8))
    .attr("y", (d) => ((d.y1 - d.y0) >= LABEL_FULL_HEIGHT ? (d.y1 + d.y0) / 2 - 8 : (d.y1 + d.y0) / 2 + 4))
    .attr("text-anchor", (d) => (d.x0 < width / 2 ? "start" : "end"))
    .attr("class", "node-label");

  labels.each(function appendNodeLabel(d) {
    const text = d3.select(this);
    const x = d.x0 < width / 2 ? d.x1 + 8 : d.x0 - 8;

    text.append("tspan")
      .attr("x", x)
      .text(d.candidate);

    const parsed = parseRoundNode(d.id);
    const electedRound = simulation.electedAtRound[d.candidate];
    const electedOrder = simulation.electedOrder[d.candidate];
    const isElectionRoundNode = parsed && electedRound === parsed.round;

    if (isElectionRoundNode) {
      const rankSuffix = simulation.seats > 1 && electedOrder ? ` ${ordinalSuffix(electedOrder)}` : "";
      text.append("tspan")
        .attr("class", "node-tick")
        .text(` ✓${rankSuffix}`);
    }

    text.append("tspan")
      .attr("x", x)
      .attr("dy", "1.2em")
      .attr("class", "node-votes")
      .text(() => {
        const roundNumber = parsed ? parsed.round : null;
        const roundTotal = roundNumber ? roundTotals.get(roundNumber) : null;

        if (!roundTotal || roundTotal <= EPSILON) {
          return formatVotes(d.value);
        }

        const share = ((d.value / roundTotal) * 100).toFixed(1);
        return `${formatVotes(d.value)} (${share}%)`;
      });
  });

  drawRoundHeaders(svg, simulation, renderedNodes, width);
  applyFocus();
}

function formatVotes(value) {
  return Math.round(Number(value) || 0).toLocaleString("en-AU");
}

/* "Round N" above each column; a grouped column also says how many minor exclusions it skips. */
function drawRoundHeaders(svg, simulation, renderedNodes, width) {
  const columnX = new Map();
  renderedNodes.forEach((nodeData) => {
    const parsed = parseRoundNode(nodeData.id);
    if (parsed && (!columnX.has(parsed.round) || nodeData.x0 < columnX.get(parsed.round).x0)) {
      columnX.set(parsed.round, { x0: nodeData.x0, x1: nodeData.x1 });
    }
  });

  const rounds = simulation.roundTallies.map((roundData) => roundData.round);
  const headers = svg.append("g").attr("class", "round-headers");
  rounds.forEach((round, index) => {
    const position = columnX.get(round);
    if (!position) {
      return;
    }
    const atRightEdge = position.x1 > width - 120;
    const x = atRightEdge ? position.x1 : position.x0;
    const text = headers.append("text")
      .attr("class", "round-header")
      .attr("x", x)
      .attr("y", 18)
      .attr("text-anchor", atRightEdge ? "end" : "start");
    text.append("tspan").text(`Round ${round}`);

    const skipped = index > 0 ? round - rounds[index - 1] - 1 : 0;
    if (skipped > 0) {
      text.append("tspan")
        .attr("class", "round-header-note")
        .attr("x", x)
        .attr("dy", "1.3em")
        .text(`${skipped} ${skipped === 1 ? "round" : "rounds"} grouped`);
    }
  });
}

function formatQuota(simulation) {
  const share = ((simulation.quota / simulation.totalVotes) * 100).toFixed(1);
  if (simulation.unit === "points") {
    return `${simulation.quota.toLocaleString("en-AU")} points (${share}%)`;
  }
  const value = simulation.rules === "exact" ? simulation.quota.toFixed(2) : String(simulation.quota);
  return `${value} (${share}%)`;
}

function percent(value, total) {
  return total > EPSILON ? `${((value / total) * 100).toFixed(1)}%` : "0%";
}

function renderKeyResults(simulation) {
  const results = keyResults(simulation);
  if (!results) {
    return "";
  }
  const items = [];
  if (results.lastSeat) {
    const { winner, runnerUp, margin, round } = results.lastSeat;
    items.push(`<li><strong>Closest contest:</strong> ${escapeHtml(winner)} beat ${escapeHtml(runnerUp)} for the last seat by ${formatVotes(margin)} ${unitLabel(simulation) === "points" ? "points" : (Math.round(margin) === 1 ? "vote" : "votes")} (${percent(margin, simulation.totalVotes)} of formal votes) at the final count, round ${round}.</li>`);
  }
  results.comebacks.forEach(({ candidate, rank }) => {
    items.push(`<li><strong>Won from behind:</strong> ${escapeHtml(candidate)} was ${ordinalSuffix(rank)} on first preferences and won on preferences.</li>`);
  });
  items.push(`<li><strong>Exhausted:</strong> ${formatVotes(simulation.exhaustedVotes)} ${unitLabel(simulation)} (${percent(simulation.exhaustedVotes, simulation.totalVotes)}) ran out of preferences before the count ended.</li>`);
  return `<div class="key-results"><h3>Key results</h3><ul>${items.join("")}</ul></div>`;
}

/* Elected candidates first in the order they won, then the rest by how long they lasted. */
function candidateRowOrder(simulation, names) {
  const electedOrder = new Map(simulation.elected.map((name, index) => [name, index]));
  const lastRound = (name) => Number(simulation.eliminatedAtRound[name]) || Number.POSITIVE_INFINITY;
  return [...names].sort((a, b) => {
    const ea = electedOrder.has(a) ? electedOrder.get(a) : Number.POSITIVE_INFINITY;
    const eb = electedOrder.has(b) ? electedOrder.get(b) : Number.POSITIVE_INFINITY;
    return ea - eb || lastRound(b) - lastRound(a) || a.localeCompare(b);
  });
}

function renderRoundsTable(simulation) {
  const rounds = simulation.roundTallies;
  const votesByRound = rounds.map((round) => new Map(round.tallies.map((entry) => [entry.candidate, entry.votes])));
  const names = candidateRowOrder(simulation, Array.from(new Set(rounds.flatMap((round) => round.tallies.map((entry) => entry.candidate)))));

  const headerHtml = rounds.map((round) => `<th scope="col">Round ${round.round}</th>`).join("");
  const eventHtml = rounds
    .map((round) => `<td><span class="event-text">${escapeHtml(simulation.roundEvents[String(round.round)] || "Final count")}</span></td>`)
    .join("");

  const cell = (value, previous, classes, title) => {
    const change = previous === undefined ? 0 : value - previous;
    const changeHtml = Math.abs(change) >= 0.5
      ? `<span class="vote-change">${change > 0 ? "+" : "\u2212"}${formatVotes(Math.abs(change))}</span>`
      : "";
    return `<td class="${classes}" title="${escapeHtml(title)}">${formatVotes(value)}${changeHtml}</td>`;
  };

  const rowsHtml = names.map((name) => {
    const electedRound = Number(simulation.electedAtRound[name]);
    const excludedRound = Number(simulation.eliminatedAtRound[name]);
    const cells = rounds.map((round, index) => {
      const votes = votesByRound[index].get(name);
      if (votes === undefined) {
        return "<td></td>";
      }
      const classes = [];
      let status = "";
      if (electedRound === round.round) {
        classes.push("cell-elected");
        status = ", elected";
      } else if (excludedRound === round.round) {
        classes.push("cell-excluded");
        status = ", excluded";
      }
      const previous = index > 0 ? votesByRound[index - 1].get(name) : undefined;
      return cell(votes, previous, classes.join(" "), `${name}, round ${round.round}: ${toFixedVotes(votes)} votes${status}`);
    }).join("");
    const tick = simulation.elected.includes(name) ? ' <span class="node-tick">\u2713</span>' : "";
    return `<tr><th scope="row">${escapeHtml(name)}${tick}</th>${cells}</tr>`;
  }).join("");

  const totalsRow = (label, key) => `<tr class="totals-row"><th scope="row">${label}</th>${rounds
    .map((round, index) => cell(round[key] || 0, index > 0 ? rounds[index - 1][key] || 0 : undefined, "", `${label}, round ${round.round}: ${toFixedVotes(round[key] || 0)}`))
    .join("")}</tr>`;

  return `
    <div class="rounds-table-wrap" tabindex="0" role="region" aria-label="Round-by-round tallies">
      <table class="rounds-table">
        <thead>
          <tr><th scope="col">Candidate</th>${headerHtml}</tr>
        </thead>
        <tbody>
          ${rowsHtml}
          ${totalsRow("Exhausted", "exhausted")}
          ${simulation.rules === "exact" ? "" : totalsRow(simulation.unit === "points" ? "Remainders" : "Lost by fraction", "lost")}
        </tbody>
        <tfoot>
          <tr class="round-event-row"><th scope="row">What happened</th>${eventHtml}</tr>
        </tfoot>
      </table>
    </div>`;
}

function renderLeakage(simulation, parties) {
  if (!parties || parties.size === 0) {
    return "";
  }
  const rows = preferenceLeakage(simulation, parties);
  if (rows.length === 0) {
    return "";
  }
  const partyNames = new Set(parties.values());
  const body = rows.map((row) => `<tr>
      <th scope="row">${escapeHtml(row.party)}</th>
      <td>${formatVotes(row.transferred)}</td>
      <td>${partyNames.has(row.party) ? percent(row.kept, row.transferred) : "n/a"}</td>
      <td>${row.topParty ? `${escapeHtml(row.topParty)} (${percent(row.topVotes, row.transferred)})` : "None"}</td>
      <td>${percent(row.exhausted, row.transferred)}</td>
    </tr>`).join("");
  return `
    <div class="summary-bottom">
      <h3>Preference leakage by party</h3>
      <p class="hint">When a party&rsquo;s candidates were excluded or passed on a surplus, where their votes went.</p>
      <div class="rounds-table-wrap" tabindex="0" role="region" aria-label="Preference leakage by party">
        <table class="rounds-table leakage-table">
          <thead><tr><th scope="col">Party</th><th scope="col">Votes passed on</th><th scope="col">Kept in party</th><th scope="col">Biggest other destination</th><th scope="col">Exhausted</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`;
}

function renderSummary(simulation, seats, parties) {
  const summary = document.getElementById("summary");
  const electedList = simulation.elected.length > 0
    ? simulation.elected.map((name, index) => {
      const round = simulation.electedAtRound[name];
      const how = round ? `reached quota in round ${round}` : "filled a remaining seat at the end";
      return `<li>Seat ${index + 1}: ${escapeHtml(name)} <span class="hint">(${how})</span></li>`;
    }).join("")
    : "<li>No candidate elected</li>";

  const totalLine = simulation.unit === "points"
    ? `<p>Formal votes: <strong>${formatVotes(simulation.formalPapers)}</strong> (${formatVotes(simulation.totalVotes)} points)</p>`
    : `<p>Total votes: <strong>${formatVotes(simulation.totalVotes)}</strong></p>`;

  summary.innerHTML = `
    ${renderKeyResults(simulation)}
    <div class="summary-top">
      <h3>Outcome</h3>
      ${totalLine}
      <p>Seats: <strong>${seats}</strong></p>
      <p>AA seats: <strong>${simulation.aaSeats}</strong></p>
      <p>Droop quota: <strong>${formatQuota(simulation)}</strong></p>
      <p>Counting rules: <strong>${escapeHtml(rulesLabel(simulation.rules))}</strong></p>
      <p>Exhausted ${unitLabel(simulation)}: <strong>${formatVotes(simulation.exhaustedVotes)}</strong></p>
      ${simulation.rules !== "exact" ? `<p>${simulation.unit === "points" ? "Remainders" : "Lost by fraction"}: <strong>${simulation.unit === "points" ? formatVotes(simulation.lostVotes) : formatNumber(simulation.lostVotes, 2)}</strong></p>` : ""}
      <ul>${electedList}</ul>
    </div>
    <div class="summary-bottom">
      <h3>Round-by-Round Tallies</h3>
      ${renderRoundsTable(simulation)}
    </div>
    ${renderLeakage(simulation, parties)}
  `;
}

function showValidationMessage(message, isError) {
  const element = document.getElementById("validationMessage");
  element.textContent = message;
  element.classList.toggle("error", Boolean(isError));
}

function runSimulationFromUi() {
  const candidatesInput = document.getElementById("candidatesInput").value;
  const ballotsInput = document.getElementById("ballotsInput").value;
  const seatsInput = Number.parseInt(document.getElementById("seatsInput").value, 10);
  const aaSeatsInput = Number.parseInt(document.getElementById("aaSeatsInput").value, 10);

  const parsedCandidates = parseCandidates(candidatesInput);
  const candidates = parsedCandidates.candidates;
  const aaCandidates = parsedCandidates.aaCandidates;
  const parties = parsedCandidates.parties;
  if (candidates.length < 2) {
    showValidationMessage("Add at least two candidates.", true);
    return;
  }

  if (!Number.isInteger(seatsInput) || seatsInput < 1 || seatsInput > candidates.length) {
    showValidationMessage("Seats must be a whole number between 1 and the number of candidates.", true);
    return;
  }

  if (!Number.isInteger(aaSeatsInput) || aaSeatsInput < 0 || aaSeatsInput > seatsInput) {
    showValidationMessage("AA seats must be a whole number between 0 and total seats.", true);
    return;
  }

  if (aaSeatsInput > aaCandidates.size) {
    showValidationMessage("AA seats cannot exceed the number of candidates marked (AA).", true);
    return;
  }

  const { ballots, errors } = parseBallots(ballotsInput, candidates);
  if (errors.length > 0) {
    showValidationMessage(errors[0], true);
    return;
  }

  if (ballots.length === 0) {
    showValidationMessage("Add at least one ballot line.", true);
    return;
  }

  const rules = document.getElementById("rulesInput").value;
  const simulation = runStvSimulation(candidates, ballots, seatsInput, aaSeatsInput, aaCandidates, { rules });
  const aaChartPanel = ensureAaChartPanel();
  const hasAaStage = Number.isInteger(simulation.aaStartRound)
    && simulation.roundTallies.some((roundData) => roundData.round >= simulation.aaStartRound);

  const mainSimulation = hasAaStage
    ? buildSimulationSlice(simulation, { maxRound: simulation.aaStartRound - 1 })
    : simulation;

  const quotaBadge = document.getElementById("quotaBadge");
  quotaBadge.textContent = `Quota: ${formatQuota(simulation)}`;
  const grouped = document.getElementById("groupInput").checked;
  const partyToggle = document.getElementById("partyOption");
  partyToggle.hidden = parties.size === 0;
  const byParty = parties.size > 0 && document.getElementById("partyInput").checked;
  const chartView = (slice) => {
    const view = groupMinorExclusions(slice, grouped ? keptRounds : resortRounds);
    return byParty ? partyView(view, parties) : view;
  };
  const chartNames = (names) => (byParty ? Array.from(new Set(names.map((name) => partyOf(name, parties)))) : names);
  updateFocusOptions(chartNames(candidates));

  drawAlluvial(chartView(mainSimulation), chartNames(candidates), {
    chartSvgId: "flowChart",
    chartContainerId: "chartContainer"
  });

  if (aaChartPanel) {
    if (hasAaStage) {
      aaChartPanel.hidden = false;

      const aaSimulation = buildSimulationSlice(simulation, {
        minRound: simulation.aaStartRound,
        seats: simulation.aaSeats,
        aaSeats: simulation.aaSeats
      });
      const aaCandidateList = candidates.filter((candidate) => aaCandidates.has(candidate));

      drawAlluvial(chartView(aaSimulation), chartNames(aaCandidateList.length > 0 ? aaCandidateList : candidates), {
        chartSvgId: "aaFlowChart",
        chartContainerId: "aaChartContainer",
        scrollHintId: "aaChartScrollHint"
      });
    } else {
      aaChartPanel.hidden = true;
      d3.select("#aaFlowChart").selectAll("*").remove();
    }
  }

  renderSummary(simulation, seatsInput, parties);
  const aaNote = simulation.requestedRules && simulation.requestedRules !== simulation.rules
    ? `AA seats are not part of ${rulesLabel(simulation.requestedRules)} rules, so this count uses exact fractions.`
    : "";
  showValidationMessage(
    simulation.truncated
      ? `The count stopped after ${simulation.roundTallies.length} rounds without filling every seat, so this result is incomplete.`
      : aaNote,
    simulation.truncated
  );
  updateShareUrl();
}

document.addEventListener("DOMContentLoaded", () => {
  const candidatesEl = document.getElementById("candidatesInput");
  const ballotsEl = document.getElementById("ballotsInput");
  const seatsEl = document.getElementById("seatsInput");
  const aaSeatsEl = document.getElementById("aaSeatsInput");
  const initialFlowData = getInitialFlowData();

  if (initialFlowData) {
    applyFlowDataToInputs(initialFlowData, candidatesEl, ballotsEl, seatsEl, aaSeatsEl);
  }
  defaultInputs = readInputs();

  const sharedState = sharedStateFromHash();
  if (sharedState) {
    candidatesEl.value = sharedState.c;
    ballotsEl.value = sharedState.b;
    seatsEl.value = sharedState.s;
    aaSeatsEl.value = sharedState.a;
    document.getElementById("rulesInput").value = sharedState.r;
    document.getElementById("groupInput").checked = sharedState.g === "1";
    document.getElementById("partyInput").checked = sharedState.p === "1";
  }

  document.getElementById("copyShareLink").addEventListener("click", copyShareLink);

  document.getElementById("runSimulation").addEventListener("click", runSimulationFromUi);
  runSimulationFromUi();

  window.addEventListener("resize", () => {
    runSimulationFromUi();
  });

  document.getElementById("candidatesInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("ballotsInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("seatsInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("aaSeatsInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("rulesInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("groupInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("partyInput").addEventListener("change", runSimulationFromUi);
  document.getElementById("focusInput").addEventListener("change", (event) => setFocus(event.target.value));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && focusedCandidate) {
      setFocus("");
    }
  });
});

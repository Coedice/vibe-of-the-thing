import { test } from "node:test";
import assert from "node:assert/strict";
import { loadScript } from "./load-script.mjs";

const pf = loadScript("preference-flows/script.js");
const OFFICIAL = ["senate", "nsw", "vic", "sa", "wa", "tas", "act", "alp"];
const ALL_RULES = ["exact", ...OFFICIAL];

function count(candidateLines, ballotLines, seats, options = {}) {
  const { candidates, aaCandidates } = pf.parseCandidates(candidateLines.join("\n"));
  const { ballots, errors } = pf.parseBallots(ballotLines.join("\n"), candidates);
  assert.equal(errors.length, 0, errors.join("; "));
  return pf.runStvSimulation(candidates, ballots, seats, options.aaSeats || 0, aaCandidates, options);
}

/* The worked example from Wikipedia's "Single transferable vote" article: 20 voters, 3 seats. */
const FOOD = {
  candidates: ["Oranges", "Pears", "Chocolate", "Strawberries", "Hamburgers"],
  ballots: [
    "4: Oranges",
    "2: Pears > Oranges",
    "8: Chocolate > Strawberries",
    "4: Chocolate > Hamburgers",
    "1: Strawberries",
    "1: Hamburgers"
  ]
};

test("single seat: the default example elects Labor", () => {
  const result = count(
    ["Labor", "Liberal", "Greens", "Independent"],
    [
      "4200: Labor > Greens > Independent > Liberal",
      "3600: Liberal > Independent > Labor > Greens",
      "1200: Greens > Labor > Independent > Liberal",
      "600: Greens > Independent > Labor > Liberal",
      "420: Independent > Greens > Labor > Liberal",
      "280: Independent > Labor > Greens > Liberal"
    ],
    1
  );
  assert.deepEqual([...result.elected], ["Labor"]);
  assert.equal(result.truncated, false);
});

for (const rules of ALL_RULES) {
  test(`three seats (${rules}): the Wikipedia food election`, () => {
    const result = count(FOOD.candidates, FOOD.ballots, 3, { rules });
    assert.deepEqual([...result.elected].sort(), ["Chocolate", "Oranges", "Strawberries"]);
  });
}

/* Parliaments count whole votes; Victorian Labor counts points and has its own tests below. */
for (const rules of OFFICIAL.filter((name) => name !== "alp")) {
  test(`${rules}: the quota is rounded down plus one, and tallies stay whole`, () => {
    const result = count(FOOD.candidates, FOOD.ballots, 3, { rules });
    assert.equal(result.quota, 6);
    for (const round of result.roundTallies) {
      for (const entry of round.tallies) {
        assert.ok(Number.isInteger(entry.votes), `${entry.candidate} has ${entry.votes} in round ${round.round}`);
      }
    }
  });

  test(`${rules}: the fractions of a surplus transfer are dropped`, () => {
    /* 15 votes, 2 seats, quota 6. A's surplus of 4 is worth 0.4 a paper (NSW draws that share of papers):
       B gets 7 x 0.4 = 2.8, credited 2, and C gets 3 x 0.4 = 1.2, credited 1, so 1 vote is lost. */
    const result = count(["A", "B", "C", "D"], ["7: A > B", "3: A > C", "2: B", "2: C", "1: D"], 2, { rules });
    const round2 = Object.fromEntries(result.roundTallies[1].tallies.map((e) => [e.candidate, e.votes]));
    assert.equal(round2.B, 4);
    assert.equal(round2.C, 3);
    assert.ok(Math.abs(result.lostVotes - 1) < 1e-9, String(result.lostVotes));
  });
}

test("exact rules keep the plain Droop figure and lose nothing", () => {
  const result = count(FOOD.candidates, FOOD.ballots, 3, { rules: "exact" });
  assert.equal(result.quota, 5);
  assert.equal(result.lostVotes, 0);
});

for (const rules of ALL_RULES) {
  test(`every vote is accounted for in every round (${rules})`, () => {
    const result = count(FOOD.candidates, FOOD.ballots, 3, { rules });
    const electedBefore = (round) => Object.values(result.electedAtRound).filter((r) => r < round).length;
    for (const round of result.roundTallies) {
      const held = round.tallies.reduce((sum, entry) => sum + entry.votes, 0);
      const parked = round.parked !== undefined ? round.parked : electedBefore(round.round) * result.quota;
      const total = held + parked + round.exhausted + round.lost;
      assert.ok(Math.abs(total - result.totalVotes) < 1e-6, `round ${round.round}: ${total}`);
    }
  });
}

test("exhausted votes are counted", () => {
  const result = count(["A", "B", "C"], ["5: A", "4: B", "3: C"], 1);
  assert.deepEqual([...result.elected], ["A"]);
  assert.equal(result.exhaustedVotes, 3);
});

test("a large field is counted to the end, with no round cap", () => {
  const names = Array.from({ length: 60 }, (_, i) => `Candidate ${i + 1}`);
  const ballots = names.map((name, i) => `${100 + i}: ${name}`);
  const result = count(names, ballots, 1);
  assert.equal(result.truncated, false);
  assert.equal(result.elected.length, 1);
  assert.equal(result.elected[0], "Candidate 60");
  assert.ok(result.roundTallies.length > 40);
});

test("share links carry the counting rules, and old links default to exact", () => {
  const encoded = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0", r: "tas" });
  assert.equal(pf.decodeShareState(encoded).r, "tas");
  const whole = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0", r: "whole" });
  assert.equal(pf.decodeShareState(whole).r, "senate");
  const old = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0" });
  assert.equal(pf.decodeShareState(old).r, "exact");
});

/* 100 votes, 1 seat. D (1%) and C (3%) are excluded in rounds 1 and 2, E (22%) in round 3; B wins in round 4.
   D's ballot goes D > C > B, so when C is excluded it moves on to B, not with C's own votes to A. */
const MINOR = {
  candidates: ["A", "B", "C", "D", "E"],
  ballots: ["40: A", "35: B", "2: C > A", "1: D > C > B", "22: E > B"]
};

function linkMap(links) {
  return Object.fromEntries(links.map((link) => [`${link.source}->${link.target}`, link.value]));
}

test("grouping keeps the first and last rounds, elections, and big exclusions", () => {
  const result = count(MINOR.candidates, MINOR.ballots, 1);
  assert.deepEqual([...result.elected], ["B"]);
  assert.deepEqual([...pf.keptRounds(result)], [1, 3, 4]);
});

test("grouped flows follow each ballot across the skipped rounds", () => {
  const grouped = pf.groupMinorExclusions(count(MINOR.candidates, MINOR.ballots, 1));
  assert.deepEqual([...grouped.roundTallies.map((r) => r.round)], [1, 3, 4]);
  const links = linkMap(grouped.links);
  assert.equal(links["R1:C->R3:A"], 2);
  assert.equal(links["R1:D->R3:B"], 1);
  assert.equal(links["R1:D->R3:A"], undefined);
  assert.equal(links["R3:E->R4:B"], 22);
});

test("grouping changes nothing when no round is minor", () => {
  const result = count(FOOD.candidates, FOOD.ballots, 3);
  const kept = pf.keptRounds(result);
  if (kept.length === result.roundTallies.length) {
    assert.equal(pf.groupMinorExclusions(result), result);
  }
});

for (const rules of ALL_RULES) {
  test(`grouped flows into each column add up to its tallies (${rules})`, () => {
    const names = Array.from({ length: 12 }, (_, i) => `C${i}`);
    const ballots = [];
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j < 12; j++) {
        if (i !== j) {
          ballots.push(`${(i * 7 + j * 3) % 11 + 1}${i < 2 ? "0" : ""}: C${i} > C${j} > C${(i + j) % 12}`);
        }
      }
    }
    const result = count(names, ballots, 3, { rules });
    const grouped = pf.groupMinorExclusions(result);
    assert.ok(grouped.roundTallies.length < result.roundTallies.length, "some rounds are grouped");
    grouped.roundTallies.slice(1).forEach((roundData) => {
      roundData.tallies.forEach((entry) => {
        const inflow = grouped.links
          .filter((link) => link.target === `R${roundData.round}:${entry.candidate}`)
          .reduce((sum, link) => sum + link.value, 0);
        /* Whole-vote tallies drop fractions that the ballot papers still carry. */
        const tolerance = rules === "exact" ? 1e-6 : Math.abs(result.lostVotes) + 1e-6;
        assert.ok(Math.abs(inflow - entry.votes) <= tolerance, `${entry.candidate} in round ${roundData.round}: ${inflow} vs ${entry.votes}`);
      });
    });
  });
}

test("share links carry the grouping option", () => {
  const encoded = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0", r: "exact", g: "1" });
  assert.equal(pf.decodeShareState(encoded).g, "1");
});

/* Red runs two candidates and Blue one; Eve has no party tag. Eve goes first (5 to Cat, 3 exhaust),
   then Bob (8 to his running mate Ann, 6 to Cat), leaving Ann 48, Cat 46. */
const PARTY = {
  candidates: ["Ann [Red]", "Bob [Red]", "Cat [Blue]", "Eve"],
  ballots: ["40: Ann", "8: Bob [Red] > Ann", "6: Bob > Cat", "35: Cat", "5: Eve > Cat", "3: Eve"]
};

function partyCount() {
  const { candidates, aaCandidates, parties } = pf.parseCandidates(PARTY.candidates.join("\n"));
  const { ballots, errors } = pf.parseBallots(PARTY.ballots.join("\n"), candidates);
  assert.equal(errors.length, 0, errors.join("; "));
  return { parties, result: pf.runStvSimulation(candidates, ballots, 1, 0, aaCandidates, {}) };
}

test("party tags are read from candidate lines and ignored in ballots", () => {
  const parsed = pf.parseCandidates("Ann [Red]\nBob [Red] (AA)\nEve");
  assert.deepEqual([...parsed.candidates], ["Ann", "Bob", "Eve"]);
  assert.equal(parsed.parties.get("Ann"), "Red");
  assert.equal(parsed.parties.get("Bob"), "Red");
  assert.equal(parsed.parties.has("Eve"), false);
  assert.ok(parsed.aaCandidates.has("Bob"));
});

test("the party view adds up bars and flows by party", () => {
  const { parties, result } = partyCount();
  assert.deepEqual([...result.elected], ["Ann"]);
  const view = pf.partyView(result, parties);
  const round1 = Object.fromEntries(view.roundTallies[0].tallies.map((entry) => [entry.candidate, entry.votes]));
  assert.deepEqual({ ...round1 }, { Red: 54, Blue: 35, Eve: 8 });
  const links = linkMap(view.links);
  assert.equal(links["R2:Red->R3:Red"], 48);
  assert.equal(links["R2:Red->R3:Blue"], 6);
  assert.equal(links["R1:Eve->R2:Blue"], 5);
});

test("preference leakage splits each party's transfers into kept, other parties and exhausted", () => {
  const { parties, result } = partyCount();
  const rows = Object.fromEntries(pf.preferenceLeakage(result, parties).map((row) => [row.party, row]));
  assert.equal(rows.Red.transferred, 14);
  assert.equal(rows.Red.kept, 8);
  assert.equal(rows.Red.topParty, "Blue");
  assert.equal(rows.Red.topVotes, 6);
  assert.equal(rows.Eve.transferred, 8);
  assert.equal(rows.Eve.kept, 0);
  assert.equal(rows.Eve.exhausted, 3);
});

test("key results name the closest contest and the exhausted share", () => {
  const { result } = partyCount();
  const key = pf.keyResults(result);
  assert.equal(key.lastSeat.winner, "Ann");
  assert.equal(key.lastSeat.runnerUp, "Cat");
  assert.equal(key.lastSeat.margin, 2);
  assert.ok(Math.abs(key.exhaustedShare - 3 / 97) < 1e-9);
  assert.equal(key.comebacks.length, 0);
});

test("key results flag a winner who came from behind on first preferences", () => {
  const result = count(["A", "B", "C"], ["40: A", "35: B > C", "30: C > B"], 1);
  assert.deepEqual([...result.elected], ["B"]);
  const key = pf.keyResults(result);
  assert.equal(key.comebacks.length, 1);
  assert.equal(key.comebacks[0].candidate, "B");
  assert.equal(key.comebacks[0].rank, 2);
});

test("share links carry the party view option", () => {
  const encoded = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0", r: "exact", g: "0", p: "1" });
  assert.equal(pf.decodeShareState(encoded).p, "1");
});

/* Antony Green's worked example (submission to the NSW Legislative Council, 2017): quota 100,000,
   party A has 2.3 quotas and its 30,000 surplus puts party B (90,000) over quota with 20,000 to spare.
   B's surplus is made up very differently depending on the method:
     inclusive Gregory: TV 20,000 / 320,000 papers = 0.0625, so 5,625 from B voters and 14,375 from A voters
     weighted inclusive Gregory: 15,000 from B voters and 5,000 from A voters
     last bundle: only the 230,000 papers from A, so all 20,000 from A voters
   Here B voters go on to D and A voters to C. Four seats; G and H keep the count going. */
const GREEN = {
  candidates: ["A1", "A2", "B", "C", "D", "G", "H"],
  ballots: ["230000: A1 > A2 > B > C", "90000: B > D", "40000: C", "39996: D", "50000: G", "50000: H"]
};

function surplusFlows(result, candidate) {
  const round = Number(Object.keys(result.roundSubjects).find((r) => {
    const subject = result.roundSubjects[r];
    return subject.kind === "surplus" && subject.candidate === candidate;
  }));
  const flows = {};
  result.links
    .filter((link) => link.source === `R${round}:${candidate}` && link.target !== `R${round + 1}:${candidate}`)
    .forEach((link) => { flows[link.target.split(":")[1]] = link.value; });
  return flows;
}

const GREEN_SPLITS = {
  senate: { C: 14375, D: 5625 },
  vic: { C: 14375, D: 5625 },
  sa: { C: 14375, D: 5625 },
  wa: { C: 5000, D: 15000 },
  tas: { C: 20000 },
  act: { C: 20000 },
  nsw: { C: 20000 }
};

for (const [rules, expected] of Object.entries(GREEN_SPLITS)) {
  test(`${rules}: B's surplus in Antony Green's example`, () => {
    const result = count(GREEN.candidates, GREEN.ballots, 4, { rules });
    assert.equal(result.quota, 100000);
    assert.deepEqual([...result.elected].slice(0, 3), ["A1", "A2", "B"]);
    assert.deepEqual({ ...surplusFlows(result, "B") }, expected);
  });
}

test("exclusions are split into transfers the way each parliament does it", () => {
  /* D is excluded next, holding 39,996 first preferences and 90,000 papers from B's surplus at 0.0625. */
  const parts = (rules) => {
    const result = count(GREEN.candidates, GREEN.ballots, 4, { rules });
    return Object.values(result.roundEvents).filter((event) => event.startsWith("D excluded"));
  };
  assert.deepEqual([...parts("senate")], ["D excluded (part 1 of 2: papers at value 1)", "D excluded (part 2 of 2: papers at value 0.0625)"]);
  assert.deepEqual([...parts("vic")], ["D excluded (part 1 of 2: first preferences)", "D excluded (part 2 of 2: papers at value 0.0625)"]);
  assert.deepEqual([...parts("sa")], ["D excluded (part 1 of 2: first preferences)", "D excluded (part 2 of 2: parcel 1 received)"]);
});

test("the NSW random draw gives the same result every time", () => {
  const first = count(FOOD.candidates, FOOD.ballots, 3, { rules: "nsw" });
  const second = count(FOOD.candidates, FOOD.ballots, 3, { rules: "nsw" });
  assert.deepEqual(JSON.parse(JSON.stringify(first.roundTallies)), JSON.parse(JSON.stringify(second.roundTallies)));
});

test("AA seats fall back to the exact count, and say so", () => {
  const { candidates, aaCandidates } = pf.parseCandidates("A (AA)\nB\nC (AA)");
  const { ballots } = pf.parseBallots("5: A\n4: B\n3: C", candidates);
  const result = pf.runStvSimulation(candidates, ballots, 2, 1, aaCandidates, { rules: "senate" });
  assert.equal(result.rules, "exact");
  assert.equal(result.requestedRules, "senate");
});

/* Victorian Labor Rule 420. */
test("alp: Rule 420(b)'s own example, 150 votes for six positions, gives a quota of 21,429 points", () => {
  const names = ["A", "B", "C", "D", "E", "F", "G"];
  const result = count(names, names.map((name) => `${name === "A" ? 144 : 1}: ${name}`), 6, { rules: "alp" });
  assert.equal(result.quota, 21429);
  assert.equal(result.totalVotes, 150000);
  assert.equal(result.unit, "points");
});

test("alp: whole-point transfer values, last bundle only, remainders kept aside", () => {
  /* 20 votes, 3 positions: quota 20,000 / 4 + 1 = 5,001 points. A's 9 papers carry a surplus of
     3,999: 444 points a paper (remainder 3). B reaches 4,000 + 3,996 = 7,996, and B's surplus of 2,995
     comes only from the 9 papers received from A: 332 points a paper (remainder 7), all exhausted. */
  const result = count(["A", "B", "C", "D"], ["9: A > B", "4: B", "4: C", "3: D > C"], 3, { rules: "alp" });
  assert.equal(result.quota, 5001);
  const round2 = Object.fromEntries(result.roundTallies[1].tallies.map((e) => [e.candidate, e.votes]));
  assert.equal(round2.B, 7996);
  assert.ok(String(result.roundEvents[1]).includes("444 points a paper (remainder 3)"), result.roundEvents[1]);
  assert.ok(String(result.roundEvents[2]).includes("332 points a paper (remainder 7)"), result.roundEvents[2]);
  assert.equal(result.exhaustedVotes, 9 * 332);
  assert.deepEqual([...result.elected], ["A", "B", "C"]);
});

test("alp: candidates on no points are defeated together", () => {
  const result = count(["A", "B", "C", "D", "E"], ["5: A > B", "3: B", "2: C"], 1, { rules: "alp" });
  const events = Object.values(result.roundEvents);
  assert.ok(events.some((event) => event === "D and E defeated with no points"), events.join(" | "));
});

test("alp: AA stops a non-AA candidate taking a seat kept for women and re-sorts the papers", () => {
  /* 21 votes, 2 positions, 1 for AA: quota 7,001. A is elected (10,000). A's surplus of 2,999 at 299
     a paper would elect B, a second non-AA candidate, so it is not made. The AA count brings back
     W1 and W2 on zero: A's surplus goes to W2 (A > B > W2, 2,990), then W1's papers (3,000), W2's
     (2,000 to W2), then B's six papers to W1, who reaches 9,000. */
  const result = count(
    ["A", "B", "W1 (AA)", "W2 (AA)"],
    ["10: A > B > W2", "6: B > W1", "3: W1", "2: W2 > W1"],
    2,
    { rules: "alp", aaSeats: 1 }
  );
  assert.deepEqual([...result.elected], ["A", "W1"]);
  assert.ok(Number.isInteger(result.aaStartRound));
  const final = Object.fromEntries(result.roundTallies[result.roundTallies.length - 1].tallies.map((e) => [e.candidate, e.votes]));
  assert.equal(final.W1, 9000);
  assert.equal(final.W2, 4990);
  assert.ok(Object.values(result.roundEvents).some((event) => event.startsWith("B would take a seat kept for AA candidates")));
});

test("alp: without AA seats the same ballots elect A and B", () => {
  const result = count(["A", "B", "W1", "W2"], ["10: A > B > W2", "6: B > W1", "3: W1", "2: W2 > W1"], 2, { rules: "alp" });
  assert.deepEqual([...result.elected], ["A", "B"]);
});

test("alp: Rule 420(h), filling the last seats cannot elect too many non-AA candidates", () => {
  /* 3 positions, 1 for AA, quota 6,001. A is elected; W1 and W2 (AA) are excluded, leaving B and C
     for the last two seats, but only one more non-AA candidate may be elected. The count goes on:
     B is excluded, C is elected, and the AA count brings W1 and W2 back. W2 gets her own 3 papers
     and B's 5 (B > W2) and takes the third seat. */
  const result = count(
    ["A", "B", "C", "W1 (AA)", "W2 (AA)"],
    ["10: A", "5: B > W2", "4: C", "2: W1 > C", "3: W2"],
    3,
    { rules: "alp", aaSeats: 1 }
  );
  assert.deepEqual([...result.elected], ["A", "C", "W2"]);
  const final = Object.fromEntries(result.roundTallies[result.roundTallies.length - 1].tallies.map((e) => [e.candidate, e.votes]));
  assert.equal(final.W2, 8000);
});

test("alp: AA seats no longer fall back to exact fractions", () => {
  const result = count(["A", "B (AA)"], ["3: A", "2: B"], 1, { rules: "alp", aaSeats: 1 });
  assert.equal(result.rules, "alp");
  assert.deepEqual([...result.elected], ["B"]);
});

test("alp: the chart shows the AA re-sort as one step, the table keeps every bundle", () => {
  const result = count(
    ["A", "B", "W1 (AA)", "W2 (AA)"],
    ["10: A > B > W2", "6: B > W1", "3: W1", "2: W2 > W1"],
    2,
    { rules: "alp", aaSeats: 1 }
  );
  const resorts = Object.values(result.roundSubjects).filter((subject) => subject.kind === "resort").length;
  assert.equal(resorts, 3);
  const view = pf.groupMinorExclusions(result, pf.resortRounds);
  assert.equal(view.roundTallies.length, result.roundTallies.length - resorts);
});

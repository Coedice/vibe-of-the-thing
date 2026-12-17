import { test } from "node:test";
import assert from "node:assert/strict";
import { loadScript } from "./load-script.mjs";

const pf = loadScript("preference-flows/script.js");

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

for (const rules of ["exact", "whole"]) {
  test(`three seats (${rules}): the Wikipedia food election`, () => {
    const result = count(FOOD.candidates, FOOD.ballots, 3, { rules });
    assert.deepEqual([...result.elected].sort(), ["Chocolate", "Oranges", "Strawberries"]);
  });
}

test("whole-vote rules round the quota down and add one, and tallies stay whole", () => {
  const result = count(FOOD.candidates, FOOD.ballots, 3, { rules: "whole" });
  assert.equal(result.quota, 6);
  for (const round of result.roundTallies) {
    for (const entry of round.tallies) {
      assert.ok(Number.isInteger(entry.votes), `${entry.candidate} has ${entry.votes} in round ${round.round}`);
    }
  }
});

test("whole-vote rules drop the fractions of a surplus transfer", () => {
  /* 15 votes, 2 seats, quota 6. A's surplus of 4 moves at 0.4 per paper:
     B gets 7 x 0.4 = 2.8, credited 2, and C gets 3 x 0.4 = 1.2, credited 1, so 1 vote is lost. */
  const result = count(["A", "B", "C", "D"], ["7: A > B", "3: A > C", "2: B", "2: C", "1: D"], 2, { rules: "whole" });
  const round2 = Object.fromEntries(result.roundTallies[1].tallies.map((e) => [e.candidate, e.votes]));
  assert.equal(round2.B, 4);
  assert.equal(round2.C, 3);
  assert.ok(Math.abs(result.lostVotes - 1) < 1e-9, String(result.lostVotes));
});

test("exact rules keep the plain Droop figure and lose nothing", () => {
  const result = count(FOOD.candidates, FOOD.ballots, 3, { rules: "exact" });
  assert.equal(result.quota, 5);
  assert.equal(result.lostVotes, 0);
});

for (const rules of ["exact", "whole"]) {
  test(`every vote is accounted for in every round (${rules})`, () => {
    const result = count(FOOD.candidates, FOOD.ballots, 3, { rules });
    const electedBefore = (round) => Object.values(result.electedAtRound).filter((r) => r < round).length;
    for (const round of result.roundTallies) {
      const held = round.tallies.reduce((sum, entry) => sum + entry.votes, 0);
      const total = held + electedBefore(round.round) * result.quota + round.exhausted + round.lost;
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
  const encoded = pf.encodeShareState({ c: "A\nB", b: "1: A", s: "1", a: "0", r: "whole" });
  assert.equal(pf.decodeShareState(encoded).r, "whole");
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

for (const rules of ["exact", "whole"]) {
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
        const tolerance = rules === "whole" ? result.lostVotes + 1e-6 : 1e-6;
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

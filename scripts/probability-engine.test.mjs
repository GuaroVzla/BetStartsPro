import assert from "node:assert/strict";
import test from "node:test";

import { favoriteProbability } from "../src/services/favoriteProbability.ts";

const MARKET = { home: 0.49, draw: 0.27, away: 0.24 };

function stats(overrides = {}) {
  return {
    teamId: "t",
    form: ["W", "W", "D", "W", "L"],
    avgScored: 1.6,
    avgConceded: 1.2,
    home: { played: 6, wins: 3, draws: 2, losses: 1, scored: 10, conceded: 6 },
    away: { played: 6, wins: 2, draws: 1, losses: 3, scored: 7, conceded: 9 },
    streak: "",
    ...overrides,
  };
}

function match(overrides = {}) {
  return {
    id: "test-1",
    sport: "soccer",
    commenceTime: "2026-12-12T15:00:00Z",
    status: "scheduled",
    home: { id: "h", name: "Local FC", shortName: "LOC" },
    away: { id: "a", name: "Visitante FC", shortName: "VIS" },
    odds: {
      best: { home: 2.0, draw: 3.4, away: 3.8 },
      average: { home: 1.98, draw: 3.35, away: 3.7 },
      consensus: { ...MARKET },
      bookmakers: [],
    },
    intel: {
      stats: { home: null, away: null },
      standings: { home: null, away: null, table: [] },
      injuries: { home: [], away: [] },
    },
    ...overrides,
  };
}

function assertSumsToOne(probabilities) {
  const total = probabilities.home + probabilities.draw + probabilities.away;
  assert.ok(Math.abs(total - 1) < 1e-9, `suma ${total}`);
  for (const value of Object.values(probabilities)) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
  }
}

test("sin datos del modelo la probabilidad coincide con el mercado", () => {
  const result = favoriteProbability(match());
  assertSumsToOne(result.probabilities);
  assert.ok(Math.abs(result.probabilities.home - MARKET.home) < 1e-6);
  assert.equal(result.estimated, true);
});

test("sin mercado se usa un prior de localía en vez de 50/50", () => {
  const result = favoriteProbability(
    match({
      odds: {
        best: { home: 0, draw: null, away: 0 },
        average: { home: 0, draw: null, away: 0 },
        consensus: { home: 0, draw: 0, away: 0 },
        bookmakers: [],
      },
    }),
  );
  assertSumsToOne(result.probabilities);
  assert.ok(result.probabilities.home > result.probabilities.away);
});

test("forma y sede fuertes inclinan la probabilidad hacia el local", () => {
  const base = favoriteProbability(match());
  const strong = favoriteProbability(
    match({
      intel: {
        stats: {
          home: stats({ form: ["W", "W", "W", "W", "W"], avgScored: 2.6, avgConceded: 0.5 }),
          away: stats({ form: ["L", "L", "L", "L", "L"], avgScored: 0.6, avgConceded: 2.4 }),
        },
        standings: { home: null, away: null, table: [] },
        injuries: { home: [], away: [] },
      },
    }),
  );
  assertSumsToOne(strong.probabilities);
  assert.ok(strong.probabilities.home > base.probabilities.home);
  assert.ok(strong.probabilities.home > strong.probabilities.away);
});

test("el xG del partido se usa aunque falten estadísticas avanzadas", () => {
  const base = favoriteProbability(match());
  const withXg = favoriteProbability(
    match({
      analyst: {
        source: "the-analyst",
        xgHome: 2.4,
        xgAway: 0.7,
        winProbabilities: null,
        streakHome: null,
        streakAway: null,
        headline: null,
        url: null,
        updatedAt: null,
        confidence: 0.5,
        provenance: "editorial",
      },
    }),
  );
  assertSumsToOne(withXg.probabilities);
  assert.ok(withXg.probabilities.home > base.probabilities.home);
});

test("un equipo sin estadísticas no produce NaN", () => {
  const result = favoriteProbability(
    match({
      intel: {
        stats: { home: stats(), away: null },
        standings: { home: null, away: null, table: [] },
        injuries: { home: [], away: [] },
      },
    }),
  );
  assertSumsToOne(result.probabilities);
  assert.ok(Number.isFinite(result.probability));
});

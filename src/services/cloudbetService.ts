import type { BookmakerQuote, SportKey, SportsMatch } from "@/types/sports";
import { summarizeMarket, canonicalFavoriteFromSummary } from "@/lib/marketSummary";
import { isWithinMatchWindow, resolveMatchStatus } from "@/lib/format";

const CLOUDBET_BASE = "https://sports-api.cloudbet.com/pub/v2/odds";

const SPORT_MAP: Array<{ cloudbetKey: string; sport: SportKey }> = [
  { cloudbetKey: "soccer", sport: "soccer" },
  { cloudbetKey: "basketball", sport: "basketball" },
  { cloudbetKey: "baseball", sport: "baseball" },
  { cloudbetKey: "ice-hockey", sport: "hockey" },
];

interface CloudbetSelection {
  outcome?: string;
  price?: number;
  status?: string;
}

interface CloudbetMarket {
  submarkets?: Record<
    string,
    {
      selections?: CloudbetSelection[];
    }
  >;
}

interface CloudbetEvent {
  id?: number | string;
  name?: string;
  cutoffTime?: string;
  home?: { name?: string; abbreviation?: string };
  away?: { name?: string; abbreviation?: string };
  competition?: { name?: string; key?: string };
  markets?: Record<string, CloudbetMarket>;
}

function extract1x2Odds(
  event: CloudbetEvent,
  sport: SportKey,
): { home: number | null; draw: number | null; away: number | null } {
  const markets = event.markets ?? {};
  const marketKey =
    sport === "soccer"
      ? Object.keys(markets).find((k) => k.includes("1x2") || k.includes("match_odds"))
      : Object.keys(markets).find((k) => k.includes("moneyline") || k.includes("winner"));
  if (!marketKey) return { home: null, draw: null, away: null };

  const submarkets = Object.values(markets[marketKey]?.submarkets ?? {});
  const selections = submarkets[0]?.selections ?? [];

  let home: number | null = null;
  let draw: number | null = null;
  let away: number | null = null;

  for (const sel of selections) {
    if (sel.status && sel.status !== "SELECTION_ENABLED") continue;
    const price = Number(sel.price);
    if (!Number.isFinite(price) || price <= 1) continue;
    const out = String(sel.outcome || "").toLowerCase();
    if (out === "home" || out === "1") home = price;
    else if (out === "draw" || out === "x") draw = price;
    else if (out === "away" || out === "2") away = price;
  }
  return { home, draw, away };
}

export async function fetchCloudbetMatches(): Promise<SportsMatch[]> {
  const apiKey = process.env.CLOUDBET_API_KEY?.trim();
  if (!apiKey) return [];

  const now = new Date();
  const fromIso = now.toISOString();
  const toIso = new Date(now.getTime() + 48 * 3600_000).toISOString();
  const results: SportsMatch[] = [];

  for (const { cloudbetKey, sport } of SPORT_MAP) {
    try {
      const url = `${CLOUDBET_BASE}/sports/${cloudbetKey}/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&limit=40`;
      const res = await fetch(url, {
        headers: {
          "X-API-Key": apiKey,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;

      const data = (await res.json()) as { events?: CloudbetEvent[] };
      const events = Array.isArray(data?.events) ? data.events : [];

      for (const ev of events) {
        const homeName = ev.home?.name?.trim();
        const awayName = ev.away?.name?.trim();
        const commenceTime = ev.cutoffTime;
        if (!homeName || !awayName || !commenceTime) continue;
        if (!isWithinMatchWindow(commenceTime, now)) continue;

        const odds = extract1x2Odds(ev, sport);
        const quotes: BookmakerQuote[] =
          odds.home && odds.away
            ? [
                {
                  id: "cloudbet",
                  name: "Cloudbet",
                  canonicalName: "Cloudbet",
                  source: "api-sports",
                  outcomes: {
                    home: odds.home,
                    draw: odds.draw,
                    away: odds.away,
                  },
                  updatedAt: now.toISOString(),
                },
              ]
            : [];

        const marketSummary = summarizeMarket(quotes);
        const favorite = canonicalFavoriteFromSummary(marketSummary);

        results.push({
          id: `cloudbet:${cloudbetKey}:${ev.id ?? `${homeName}-${awayName}`}`,
          sport,
          league: {
            id: `cloudbet:${ev.competition?.key ?? cloudbetKey}`,
            name: ev.competition?.name ?? cloudbetKey,
            shortName: (ev.competition?.name ?? cloudbetKey).slice(0, 12),
            country: "Internacional",
            sport,
            apiSportsId: 0,
            season: String(now.getUTCFullYear()),
          },
          commenceTime,
          status: resolveMatchStatus({ commenceTime, status: "scheduled" }, now),
          home: {
            id: `cb-h-${homeName.toLowerCase().replace(/\W+/g, "-")}`,
            name: homeName,
            shortName: ev.home?.abbreviation ?? homeName.slice(0, 3).toUpperCase(),
            color: "#0ea5e9",
            secondaryColor: "#bae6fd",
          },
          away: {
            id: `cb-a-${awayName.toLowerCase().replace(/\W+/g, "-")}`,
            name: awayName,
            shortName: ev.away?.abbreviation ?? awayName.slice(0, 3).toUpperCase(),
            color: "#f59e0b",
            secondaryColor: "#fde68a",
          },
          venue: "",
          odds: marketSummary,
          intel: {
            stats: { home: {} as never, away: {} as never },
            injuries: { home: [], away: [] },
            standings: { home: {} as never, away: {} as never, table: [] },
          },
          sourceTags: ["therundown"],
        });
      }
    } catch {
      // Continúa con el siguiente deporte si uno falla
    }
  }

  return results;
}

import type { BookmakerQuote, SportKey, SportsMatch } from "@/types/sports";
import { summarizeMarket } from "@/lib/marketSummary";
import { isWithinMatchWindow, resolveMatchStatus } from "@/lib/format";

const CLOUDBET_BASE = "https://sports-api.cloudbet.com/pub/v2/odds";

const SPORT_MAP: Array<{
  cloudbetKey: string;
  sport: SportKey;
  marketKey: string;
  marketCandidates: string[];
}> = [
  {
    cloudbetKey: "soccer",
    sport: "soccer",
    marketKey: "soccer.match_odds",
    marketCandidates: ["soccer.match_odds"],
  },
  {
    cloudbetKey: "basketball",
    sport: "basketball",
    marketKey: "basketball.1x2",
    marketCandidates: ["basketball.1x2", "basketball.moneyline", "basketball.match_odds", "basketball.winner"],
  },
  {
    cloudbetKey: "baseball",
    sport: "baseball",
    marketKey: "baseball.moneyline",
    marketCandidates: ["baseball.moneyline", "baseball.1x2", "baseball.match_odds"],
  },
  {
    cloudbetKey: "ice-hockey",
    sport: "hockey",
    marketKey: "ice_hockey.1x2",
    marketCandidates: ["ice_hockey.1x2", "ice_hockey.match_odds", "ice_hockey.winner"],
  },
];

interface CloudbetSelection {
  outcome?: string;
  price?: number;
  status?: string;
  marketUrl?: string;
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

function pickMarket(event: CloudbetEvent, candidates: string[]): CloudbetMarket | null {
  const markets = event.markets ?? {};
  for (const key of candidates) {
    const market = markets[key];
    if (market) return market;
  }
  // Fallback: aceptar cualquier mercado cuyo nombre contenga un candidato.
  const available = Object.keys(markets);
  for (const candidate of candidates) {
    const key = available.find((k) => k.includes(candidate.split(".")[1] ?? candidate));
    if (key) return markets[key];
  }
  return null;
}

function extract1x2Odds(
  event: CloudbetEvent,
  candidates: string[],
): {
  home: number | null;
  draw: number | null;
  away: number | null;
  marketUrls: Partial<Record<"home" | "draw" | "away", string>>;
} {
  const empty = {
    home: null,
    draw: null,
    away: null,
    marketUrls: {},
  };
  const market = pickMarket(event, candidates);
  if (!market) return empty;

  const submarkets = market.submarkets ?? {};
  const selections =
    submarkets["period=ft"]?.selections ??
    Object.values(submarkets)[0]?.selections ??
    [];

  let home: number | null = null;
  let draw: number | null = null;
  let away: number | null = null;
  const marketUrls: Partial<Record<"home" | "draw" | "away", string>> = {};

  for (const sel of selections) {
    if (sel.status && sel.status !== "SELECTION_ENABLED") continue;
    const price = Number(sel.price);
    if (!Number.isFinite(price) || price <= 1) continue;
    const out = String(sel.outcome || "").toLowerCase();
    const marketUrl = typeof sel.marketUrl === "string" ? sel.marketUrl.trim() : "";
    if (out === "home" || out === "1") {
      home = price;
      if (marketUrl) marketUrls.home = marketUrl;
    } else if (out === "draw" || out === "x") {
      draw = price;
      if (marketUrl) marketUrls.draw = marketUrl;
    } else if (out === "away" || out === "2") {
      away = price;
      if (marketUrl) marketUrls.away = marketUrl;
    }
  }
  return { home, draw, away, marketUrls };
}

interface CloudbetEventListResponse {
  competitions?: Array<{
    key?: string;
    name?: string;
    events?: CloudbetEvent[];
  }>;
}

export async function fetchCloudbetMatches(): Promise<SportsMatch[]> {
  const apiKey = process.env.CLOUDBET_API_KEY?.trim();
  if (!apiKey) return [];

  const now = new Date();
  const from = Math.floor(now.getTime() / 1000);
  const to = from + 48 * 3600;
  const results: SportsMatch[] = [];

  for (const { cloudbetKey, sport, marketKey, marketCandidates } of SPORT_MAP) {
    try {
      const url =
        `${CLOUDBET_BASE}/events?sport=${encodeURIComponent(cloudbetKey)}` +
        `&from=${from}&to=${to}&markets=${encodeURIComponent(marketKey)}`;
      const res = await fetch(url, {
        headers: { "X-API-Key": apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;

      const data = (await res.json()) as CloudbetEventListResponse;
      const competitions = Array.isArray(data?.competitions) ? data.competitions : [];

      for (const comp of competitions) {
        const compKey = comp.key ?? `cloudbet-${cloudbetKey}`;
        const compName = comp.name ?? cloudbetKey;
        const events = Array.isArray(comp.events) ? comp.events : [];

        for (const ev of events) {
          const homeName = ev.home?.name?.trim();
          const awayName = ev.away?.name?.trim();
          const commenceTime = ev.cutoffTime;
          if (!homeName || !awayName || !commenceTime) continue;
          if (!isWithinMatchWindow(commenceTime, now)) continue;

          const odds = extract1x2Odds(ev, marketCandidates);
          // Solo publicamos partidos con cuota real 1X2; un evento sin precio
          // no sirve para el panel de auto-apuestas.
          if (!odds.home || !odds.away) continue;

          const quotes: BookmakerQuote[] = [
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
              marketUrls: odds.marketUrls,
            },
          ];

          const marketSummary = summarizeMarket(quotes);

          const homeId = `cb-h-${homeName.toLowerCase().replace(/\W+/g, "-")}`;
          const awayId = `cb-a-${awayName.toLowerCase().replace(/\W+/g, "-")}`;
          const homeShort = ev.home?.abbreviation ?? homeName.slice(0, 3).toUpperCase();
          const awayShort = ev.away?.abbreviation ?? awayName.slice(0, 3).toUpperCase();
          const emptySplit = { played: 0, wins: 0, draws: 0, losses: 0, scored: 0, conceded: 0 };
          const emptyStats = (teamId: string) => ({
            teamId,
            form: [] as ("W" | "D" | "L")[],
            avgScored: 0,
            avgConceded: 0,
            home: { ...emptySplit },
            away: { ...emptySplit },
            streak: "",
          });
          const emptyStanding = (teamId: string, teamName: string, teamShortName: string) => ({
            position: 0,
            teamId,
            teamName,
            teamShortName,
            played: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            points: 0,
            winPercentage: 0,
            scored: 0,
            conceded: 0,
            difference: 0,
            form: [] as ("W" | "D" | "L")[],
          });

          results.push({
            id: `cloudbet:${cloudbetKey}:${ev.id ?? `${homeName}-${awayName}`}`,
            cloudbetEventId: ev.id != null ? String(ev.id) : undefined,
            sport,
            league: {
              id: `cloudbet:${compKey}`,
              name: compName,
              shortName: compName.slice(0, 12),
              country: "Internacional",
              sport,
              apiSportsId: 0,
              season: String(now.getUTCFullYear()),
            },
            commenceTime,
            status: resolveMatchStatus({ commenceTime, status: "scheduled" }, now),
            home: {
              id: homeId,
              name: homeName,
              shortName: homeShort,
              color: "#0ea5e9",
              secondaryColor: "#bae6fd",
            },
            away: {
              id: awayId,
              name: awayName,
              shortName: awayShort,
              color: "#f59e0b",
              secondaryColor: "#fde68a",
            },
            venue: "",
            odds: marketSummary,
            intel: {
              stats: { home: emptyStats(homeId), away: emptyStats(awayId) },
              injuries: { home: [], away: [] },
              standings: {
                home: emptyStanding(homeId, homeName, homeShort),
                away: emptyStanding(awayId, awayName, awayShort),
                table: [],
              },
            },
            sourceTags: ["therundown"],
          });
        }
      }
    } catch {
      // Continúa con el siguiente deporte si uno falla
    }
  }

  return results;
}

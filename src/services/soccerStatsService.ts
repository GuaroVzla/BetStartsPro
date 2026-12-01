/**
 * Enriquecimiento gratuito desde SoccerStats.com (HTML server-rendered).
 * Extrae tabla de liga, forma reciente, PPG local/visitante y goles para
 * mejorar intel.standings / intel.stats cuando faltan fuentes premium.
 */
import { dateInVET } from "@/lib/format";
import { namesLikelyMatch, normalizeName } from "@/lib/utils";
import type { FormResult, LeagueInfo, SportsMatch, StandingRow, TeamAdvancedStats } from "@/types/sports";

interface SoccerStatsTeamRow {
  name: string;
  played: number;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDiff: number;
  ppg: number;
  form: FormResult[];
  homePpg: number | null;
  awayPpg: number | null;
}

interface SoccerStatsLeagueData {
  rows: SoccerStatsTeamRow[];
  fetchedAt: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, SoccerStatsLeagueData>();

const LEAGUE_SLUG: Partial<Record<string, string>> = {
  epl: "england",
  laliga: "spain",
  "serie-a": "italy",
  bundesliga: "germany",
};

function decodeHtml(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, " "));
}

function parseNumber(value: string | undefined): number | null {
  if (!value) return null;
  const cleaned = value.replace(/,/g, ".").replace(/[^\d.+-]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseForm(text: string): FormResult[] {
  const results: FormResult[] = [];
  const tokens = text.toUpperCase().match(/\b[WDL]\b/g) ?? [];
  for (const token of tokens) {
    if (token === "W" || token === "D" || token === "L") results.push(token);
    if (results.length >= 5) break;
  }
  return results;
}

function extractTeamName(cellHtml: string): string | null {
  // Team links look like /en-gb/leagues/.../teams/<slug>/<id> or /teams/...
  const linkMatch = cellHtml.match(/<a[^>]*href="[^"]*\/teams\/[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
  if (linkMatch) return stripTags(linkMatch[1]);
  // Fallback: any link text that isn't a stat image
  const anyLink = cellHtml.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
  if (anyLink) {
    const name = stripTags(anyLink[1]);
    if (name.length >= 2 && !/^[-:]?\d/.test(name)) return name;
  }
  return null;
}

function parseMainTable(html: string): SoccerStatsTeamRow[] {
  // Grab the main league table block. SoccerStats has "## Table" and rows with team links.
  const tableMatch = html.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  let bestRows: SoccerStatsTeamRow[] = [];

  for (const tableHtml of tableMatch) {
    const rows = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    const parsed: SoccerStatsTeamRow[] = [];
    for (const rowHtml of rows) {
      const cells = rowHtml.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) ?? [];
      if (cells.length < 8) continue;
      const cellTexts = cells.map((c) => stripTags(c));
      const cellHtmls = cells;

      // Find team name cell
      let teamName: string | null = null;
      let teamIdx = -1;
      for (let i = 0; i < cellHtmls.length; i += 1) {
        const name = extractTeamName(cellHtmls[i]);
        if (name && !/^\d+$/.test(name)) {
          teamName = name;
          teamIdx = i;
          break;
        }
      }
      if (!teamName || teamIdx < 0) continue;

      // Extract numbers from remaining cells
      const nums = cellTexts
        .map((t, i) => ({ i, n: parseNumber(t), raw: t }))
        .filter((x) => x.n !== null && x.i !== teamIdx);

      // Heuristic: expect GP, Pts, W, D, L, GF, GA, GD, Pts, PPG somewhere.
      // We'll look for common SoccerStats layout: #, Team, GP, Pts, W, D, L, GF, GA, GD, Pts, Form, PPG, ...
      const byVal = nums.map((x) => x.n as number);
      if (byVal.length < 6) continue;

      // Try to identify by position relative to team cell
      const after = nums.filter((x) => x.i > teamIdx).map((x) => ({ ...x, n: x.n as number }));
      if (after.length < 6) continue;

      // Common layout: GP, Pts, W, D, L, GF, GA, GD, Pts, ...
      const gp = after[0]?.n;
      const pts = after[1]?.n;
      const w = after[2]?.n;
      const d = after[3]?.n;
      const l = after[4]?.n;
      const gf = after[5]?.n;
      const ga = after[6]?.n;
      const gd = after[7]?.n;
      const ppg = after.find((x, idx) => idx >= 8 && x.n <= 3 && x.n >= 0 && x.raw.includes("."))?.n
        ?? (gp && gp > 0 ? pts! / gp : null);

      if (
        gp === undefined || pts === undefined || w === undefined || d === undefined || l === undefined ||
        gf === undefined || ga === undefined
      ) continue;
      if (gp < 0 || gp > 60 || w < 0 || d < 0 || l < 0) continue;

      // Form: look for W/D/L tokens in row text
      const rowText = cellTexts.join(" ");
      const form = parseForm(rowText);

      parsed.push({
        name: teamName,
        played: gp,
        points: pts,
        wins: w,
        draws: d,
        losses: l,
        goalsFor: gf,
        goalsAgainst: ga,
        goalDiff: gd ?? gf - ga,
        ppg: ppg ?? (gp > 0 ? pts / gp : 0),
        form,
        homePpg: null,
        awayPpg: null,
      });
    }
    if (parsed.length > bestRows.length) bestRows = parsed;
  }
  return bestRows;
}

function parseHomeAwayPpg(html: string, rows: SoccerStatsTeamRow[]): void {
  // Look for "Home table" and "Away table" sections and extract PPG.
  const sections: Array<{ type: "home" | "away"; regex: RegExp }> = [
    { type: "home", regex: /### Home table([\s\S]*?)(?:### Away table|### Relative|$)/i },
    { type: "away", regex: /### Away table([\s\S]*?)(?:### Relative|$)/i },
  ];
  for (const section of sections) {
    const block = html.match(section.regex)?.[1];
    if (!block) continue;
    const tableMatch = block.match(/<table[\s\S]*?<\/table>/gi) ?? [];
    for (const tableHtml of tableMatch) {
      const trs = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
      for (const tr of trs) {
        const cells = tr.match(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi) ?? [];
        if (cells.length < 5) continue;
        let teamName: string | null = null;
        let teamIdx = -1;
        for (let i = 0; i < cells.length; i += 1) {
          const name = extractTeamName(cells[i]);
          if (name && !/^\d+$/.test(name)) { teamName = name; teamIdx = i; break; }
        }
        if (!teamName) continue;
        const nums = cells
          .map((c, i) => ({ i, n: parseNumber(stripTags(c)), raw: stripTags(c) }))
          .filter((x) => x.n !== null && x.i > teamIdx);
        // Last numeric with decimal is often PPG
        const ppg = [...nums].reverse().find((x) => (x.n as number) <= 3 && x.raw.includes("."))?.n ?? null;
        if (ppg === null) continue;
        const row = rows.find((r) => namesLikelyMatch(r.name, teamName!));
        if (!row) continue;
        if (section.type === "home") row.homePpg = ppg;
        else row.awayPpg = ppg;
      }
    }
  }
}

async function fetchLeagueData(league: LeagueInfo): Promise<SoccerStatsLeagueData | null> {
  const slug = LEAGUE_SLUG[league.id];
  if (!slug) return null;
  const cached = cache.get(league.id);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;

  const url = `https://www.soccerstats.com/latest.asp?league=${encodeURIComponent(slug)}`;
  const response = await fetch(url, {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      "User-Agent": "BetStatsPro/1.0 (+https://betstats.pro; stats enrichment)",
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`SoccerStats HTTP ${response.status} para ${league.name}`);
  const html = await response.text();
  const rows = parseMainTable(html);
  parseHomeAwayPpg(html, rows);
  const data: SoccerStatsLeagueData = { rows, fetchedAt: Date.now() };
  cache.set(league.id, data);
  return data;
}

function toStandingRow(row: SoccerStatsTeamRow, index: number): StandingRow {
  const played = Math.max(0, row.played);
  return {
    teamId: `soccerstats-${normalizeName(row.name)}`,
    teamName: row.name,
    teamShortName: row.name,
    position: index + 1,
    played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    points: row.points,
    winPercentage: played > 0 ? row.wins / played : 0,
    scored: row.goalsFor,
    conceded: row.goalsAgainst,
    difference: row.goalDiff,
    form: row.form.slice(0, 5),
  };
}

function toTeamStats(row: SoccerStatsTeamRow, teamId: string): TeamAdvancedStats {
  const played = Math.max(1, row.played);
  const emptySplit = { played: 0, wins: 0, draws: 0, losses: 0, scored: 0, conceded: 0 };
  return {
    teamId,
    form: row.form.slice(0, 5),
    avgScored: row.goalsFor / played,
    avgConceded: row.goalsAgainst / played,
    home: { ...emptySplit },
    away: { ...emptySplit },
    streak: row.form.length > 0 ? row.form.slice(0, 5).join("") : "Sin datos",
    provenance: "table-derived",
  };
}

export async function enrichWithSoccerStats(
  matches: SportsMatch[],
  _now: Date = new Date(),
): Promise<{ matches: SportsMatch[]; applied: number; warnings: string[]; connected: boolean }> {
  const soccerLeagues = Array.from(
    new Map(
      matches
        .filter((m) => m.sport === "soccer" && LEAGUE_SLUG[m.league.id])
        .map((m) => [m.league.id, m.league]),
    ).values(),
  );
  if (soccerLeagues.length === 0) return { matches, applied: 0, warnings: [], connected: false };

  const results = await Promise.all(
    soccerLeagues.map(async (league) => {
      try {
        const data = await fetchLeagueData(league);
        return { league, data, error: null as string | null };
      } catch (error) {
        return { league, data: null, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );

  const warnings: string[] = [];
  const byLeague = new Map<string, SoccerStatsLeagueData>();
  let connected = false;
  for (const r of results) {
    if (r.error) warnings.push(`SoccerStats ${r.league.name}: ${r.error}`);
    if (r.data && r.data.rows.length > 0) {
      byLeague.set(r.league.id, r.data);
      connected = true;
    }
  }

  let applied = 0;
  const enriched = matches.map((match) => {
    const data = byLeague.get(match.league.id);
    if (!data) return match;
    const homeRow = data.rows.find((r) => namesLikelyMatch(r.name, match.home.name));
    const awayRow = data.rows.find((r) => namesLikelyMatch(r.name, match.away.name));
    if (!homeRow && !awayRow) return match;

    const next: SportsMatch = {
      ...match,
      intel: {
        ...match.intel,
        standings: { ...match.intel.standings },
        stats: { ...match.intel.stats },
      },
    };
    let changed = false;

    if (homeRow) {
      const current = next.intel.standings.home;
      if (!current || current.played === 0 || current.position === 0) {
        next.intel.standings.home = toStandingRow(homeRow, data.rows.indexOf(homeRow));
        changed = true;
      }
    }
    if (awayRow) {
      const current = next.intel.standings.away;
      if (!current || current.played === 0 || current.position === 0) {
        next.intel.standings.away = toStandingRow(awayRow, data.rows.indexOf(awayRow));
        changed = true;
      }
    }

    const enrichStats = (side: "home" | "away", row: SoccerStatsTeamRow | undefined, teamId: string) => {
      if (!row) return;
      const current = next.intel.stats[side];
      const looksEmpty = !current || (current.avgScored === 0 && current.avgConceded === 0 && current.form.length === 0);
      if (looksEmpty) {
        next.intel.stats[side] = toTeamStats(row, teamId);
        changed = true;
        return;
      }
      const filled: TeamAdvancedStats = { ...current };
      if (filled.form.length === 0 && row.form.length > 0) { filled.form = row.form.slice(0, 5); changed = true; }
      if (filled.avgScored === 0 && row.played > 0) { filled.avgScored = row.goalsFor / row.played; changed = true; }
      if (filled.avgConceded === 0 && row.played > 0) { filled.avgConceded = row.goalsAgainst / row.played; changed = true; }
      if (filled.streak === "Sin datos" && row.form.length > 0) { filled.streak = row.form.slice(0, 5).join(""); changed = true; }
      next.intel.stats[side] = filled;
    };
    enrichStats("home", homeRow, match.home.id);
    enrichStats("away", awayRow, match.away.id);

    if (!changed) return match;
    applied += 1;
    return {
      ...next,
      sourceTags: Array.from(new Set([...(next.sourceTags ?? []), "soccerstats" as const])),
    };
  });

  return { matches: enriched, applied, warnings, connected };
}

export function resetSoccerStatsCacheForTests(): void {
  cache.clear();
}

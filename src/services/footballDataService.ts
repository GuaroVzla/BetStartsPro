/**
 * Enriquecimiento desde Football-Data.co.uk (CSV públicos, sin API key).
 * Descarga CSV de la temporada actual y calcula forma/goles promedio por equipo
 * para mejorar intel.stats cuando faltan fuentes premium.
 */
import { namesLikelyMatch, normalizeName } from "@/lib/utils";
import type { FormResult, LeagueInfo, SportsMatch, TeamAdvancedStats } from "@/types/sports";

interface FdMatch {
  date: string; // dd/mm/yyyy or dd/mm/yy
  home: string;
  away: string;
  fthg: number | null;
  ftag: number | null;
}

interface FdTeamStats {
  form: FormResult[];
  goalsForAvg: number;
  goalsAgainstAvg: number;
  homeGoalsForAvg: number;
  homeGoalsAgainstAvg: number;
  awayGoalsForAvg: number;
  awayGoalsAgainstAvg: number;
  played: number;
}

interface FdLeagueData {
  teams: Map<string, FdTeamStats>;
  fetchedAt: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, FdLeagueData>();

const LEAGUE_CODE: Partial<Record<string, string>> = {
  epl: "E0",
  laliga: "SP1",
  "serie-a": "I1",
  bundesliga: "D1",
};

function seasonCode(now: Date): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1; // 1-12
  const startYear = month >= 7 ? year : year - 1;
  const endYear = startYear + 1;
  return `${String(startYear).slice(-2)}${String(endYear).slice(-2)}`;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((v) => v.trim().replace(/^"|"$/g, ""));
}

function parseDateDdMmYy(value: string): number {
  const m = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return 0;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  let yy = Number(m[3]);
  if (yy < 100) yy += 2000;
  const t = Date.UTC(yy, mm - 1, dd);
  return Number.isFinite(t) ? t : 0;
}

function parseFootballDataCsv(text: string): FdMatch[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]);
  const idxDate = header.indexOf("Date");
  const idxHome = header.indexOf("HomeTeam");
  const idxAway = header.indexOf("AwayTeam");
  const idxFthg = header.indexOf("FTHG");
  const idxFtag = header.indexOf("FTAG");
  if (idxHome < 0 || idxAway < 0) return [];

  const matches: FdMatch[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const home = cols[idxHome] ?? "";
    const away = cols[idxAway] ?? "";
    if (!home || !away) continue;
    const fthg = idxFthg >= 0 ? Number(cols[idxFthg]) : NaN;
    const ftag = idxFtag >= 0 ? Number(cols[idxFtag]) : NaN;
    matches.push({
      date: idxDate >= 0 ? (cols[idxDate] ?? "") : "",
      home,
      away,
      fthg: Number.isFinite(fthg) ? fthg : null,
      ftag: Number.isFinite(ftag) ? ftag : null,
    });
  }
  return matches;
}

function computeTeamStats(matches: FdMatch[]): Map<string, FdTeamStats> {
  const sorted = [...matches].sort((a, b) => parseDateDdMmYy(a.date) - parseDateDdMmYy(b.date));
  const byTeam = new Map<string, { name: string; played: FdMatch[]; home: FdMatch[]; away: FdMatch[] }>();

  const ensure = (name: string) => {
    const key = normalizeName(name);
    let entry = byTeam.get(key);
    if (!entry) { entry = { name, played: [], home: [], away: [] }; byTeam.set(key, entry); }
    return entry;
  };

  for (const m of sorted) {
    if (m.fthg === null || m.ftag === null) continue;
    const h = ensure(m.home);
    const a = ensure(m.away);
    h.played.push(m); h.home.push(m);
    a.played.push(m); a.away.push(m);
  }

  const result = new Map<string, FdTeamStats>();
  for (const [key, entry] of byTeam) {
    const last = entry.played.slice(-5);
    const form: FormResult[] = last.map((m) => {
      const isHome = normalizeName(m.home) === key;
      const gf = isHome ? m.fthg! : m.ftag!;
      const ga = isHome ? m.ftag! : m.fthg!;
      if (gf > ga) return "W";
      if (gf < ga) return "L";
      return "D";
    });
    const avg = (arr: FdMatch[], gfKey: "fthg" | "ftag", gaKey: "fthg" | "ftag") => {
      if (arr.length === 0) return 0;
      let gf = 0; let ga = 0;
      for (const m of arr) { gf += m[gfKey] ?? 0; ga += m[gaKey] ?? 0; }
      return { gf: gf / arr.length, ga: ga / arr.length };
    };
    const overallGf = entry.played.reduce((s, m) => s + (normalizeName(m.home) === key ? m.fthg! : m.ftag!), 0);
    const overallGa = entry.played.reduce((s, m) => s + (normalizeName(m.home) === key ? m.ftag! : m.fthg!), 0);
    const home = avg(entry.home, "fthg", "ftag");
    const away = avg(entry.away, "ftag", "fthg");
    const played = entry.played.length || 1;
    result.set(key, {
      form,
      goalsForAvg: overallGf / played,
      goalsAgainstAvg: overallGa / played,
      homeGoalsForAvg: typeof home === "object" ? home.gf : 0,
      homeGoalsAgainstAvg: typeof home === "object" ? home.ga : 0,
      awayGoalsForAvg: typeof away === "object" ? away.gf : 0,
      awayGoalsAgainstAvg: typeof away === "object" ? away.ga : 0,
      played: entry.played.length,
    });
  }
  // Also index by team display name for easier matching? We keep normalized key; matching uses namesLikelyMatch against stored names.
  // We'll wrap with name in a separate map - easier to rebuild.
  const byName = new Map<string, FdTeamStats>();
  for (const entry of byTeam.values()) {
    const key = normalizeName(entry.name);
    const stats = result.get(key);
    if (stats) byName.set(entry.name, stats);
  }
  return byName;
}

async function fetchLeagueData(league: LeagueInfo, now: Date): Promise<FdLeagueData | null> {
  const code = LEAGUE_CODE[league.id];
  if (!code) return null;
  const cached = cache.get(league.id);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;

  const season = seasonCode(now);
  const url = `https://www.football-data.co.uk/mmz4281/${season}/${code}.csv`;
  const response = await fetch(url, {
    headers: { Accept: "text/csv, */*" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`Football-Data HTTP ${response.status} para ${league.name}`);
  const text = await response.text();
  const matches = parseFootballDataCsv(text);
  const teams = computeTeamStats(matches);
  const data: FdLeagueData = { teams, fetchedAt: Date.now() };
  cache.set(league.id, data);
  return data;
}

function findTeamStats(data: FdLeagueData, teamName: string): FdTeamStats | null {
  for (const [name, stats] of data.teams) {
    if (namesLikelyMatch(name, teamName)) return stats;
  }
  return null;
}

export async function enrichWithFootballData(
  matches: SportsMatch[],
  now: Date = new Date(),
): Promise<{ matches: SportsMatch[]; applied: number; warnings: string[]; connected: boolean }> {
  const leagues = Array.from(
    new Map(
      matches
        .filter((m) => m.sport === "soccer" && LEAGUE_CODE[m.league.id])
        .map((m) => [m.league.id, m.league]),
    ).values(),
  );
  if (leagues.length === 0) return { matches, applied: 0, warnings: [], connected: false };

  const results = await Promise.all(
    leagues.map(async (league) => {
      try {
        const data = await fetchLeagueData(league, now);
        return { league, data, error: null as string | null };
      } catch (error) {
        return { league, data: null, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );

  const warnings: string[] = [];
  const byLeague = new Map<string, FdLeagueData>();
  let connected = false;
  for (const r of results) {
    if (r.error) warnings.push(`Football-Data ${r.league.name}: ${r.error}`);
    if (r.data && r.data.teams.size > 0) { byLeague.set(r.league.id, r.data); connected = true; }
  }

  let applied = 0;
  const enriched = matches.map((match) => {
    const data = byLeague.get(match.league.id);
    if (!data) return match;
    const home = findTeamStats(data, match.home.name);
    const away = findTeamStats(data, match.away.name);
    if (!home && !away) return match;

    const next: SportsMatch = {
      ...match,
      intel: {
        ...match.intel,
        stats: { ...match.intel.stats },
      },
    };
    let changed = false;

    const toStats = (stats: FdTeamStats, teamId: string): TeamAdvancedStats => ({
      teamId,
      form: stats.form.slice(0, 5),
      avgScored: stats.goalsForAvg,
      avgConceded: stats.goalsAgainstAvg,
      home: {
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        scored: Math.round(stats.homeGoalsForAvg * 100) / 100,
        conceded: Math.round(stats.homeGoalsAgainstAvg * 100) / 100,
      },
      away: {
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        scored: Math.round(stats.awayGoalsForAvg * 100) / 100,
        conceded: Math.round(stats.awayGoalsAgainstAvg * 100) / 100,
      },
      streak: stats.form.length > 0 ? stats.form.slice(0, 5).join("") : "Sin datos",
      provenance: "table-derived",
    });

    const fill = (side: "home" | "away", stats: FdTeamStats | null, teamId: string) => {
      if (!stats) return;
      const current = next.intel.stats[side];
      const looksEmpty = !current || (current.avgScored === 0 && current.avgConceded === 0 && current.form.length === 0);
      if (looksEmpty) {
        next.intel.stats[side] = toStats(stats, teamId);
        changed = true;
        return;
      }
      const filled: TeamAdvancedStats = { ...current };
      if (filled.form.length === 0 && stats.form.length > 0) { filled.form = stats.form.slice(0, 5); changed = true; }
      if (filled.avgScored === 0) { filled.avgScored = stats.goalsForAvg; changed = true; }
      if (filled.avgConceded === 0) { filled.avgConceded = stats.goalsAgainstAvg; changed = true; }
      if (filled.streak === "Sin datos" && stats.form.length > 0) { filled.streak = stats.form.slice(0, 5).join(""); changed = true; }
      next.intel.stats[side] = filled;
    };

    fill("home", home, match.home.id);
    fill("away", away, match.away.id);

    if (!changed) return match;
    applied += 1;
    return {
      ...next,
      sourceTags: Array.from(new Set([...(next.sourceTags ?? []), "footballdata" as const])),
    };
  });

  return { matches: enriched, applied, warnings, connected };
}

export function resetFootballDataCacheForTests(): void {
  cache.clear();
}

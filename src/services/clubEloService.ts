/**
 * Enriquecimiento de fuerza de equipos con ClubElo (http://clubelo.com/).
 * Usa el CSV público por fecha (sin API key). Sirve como prior Elo para el
 * modelo cuando no hay rating propio/calibrado.
 */
import { namesLikelyMatch, normalizeName } from "@/lib/utils";
import type { SportsMatch } from "@/types/sports";

interface EloRow {
  club: string;
  country: string;
  level: number;
  elo: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
let cache: { at: number; rows: EloRow[] } = { at: 0, rows: [] };

function parseCsv(text: string): EloRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return [];
  const header = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  const idxClub = header.indexOf("Club");
  const idxCountry = header.indexOf("Country");
  const idxLevel = header.indexOf("Level");
  const idxElo = header.indexOf("Elo");
  if (idxClub < 0 || idxElo < 0) return [];

  const rows: EloRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    // CSV simple; los nombres de ClubElo no suelen llevar comas, pero soportamos comillas.
    const cols = splitCsvLine(lines[i]);
    const club = (cols[idxClub] ?? "").trim();
    const elo = Number(cols[idxElo]);
    if (!club || !Number.isFinite(elo)) continue;
    rows.push({
      club,
      country: idxCountry >= 0 ? (cols[idxCountry] ?? "").trim() : "",
      level: idxLevel >= 0 ? Number(cols[idxLevel] ?? "0") || 0 : 0,
      elo,
    });
  }
  return rows;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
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

async function fetchClubEloRows(now: Date = new Date()): Promise<EloRow[]> {
  if (cache.rows.length > 0 && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.rows;
  }
  const date = now.toISOString().slice(0, 10);
  const url = `http://api.clubelo.com/${date}`;
  const response = await fetch(url, {
    headers: { Accept: "text/csv, text/plain, */*" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error(`ClubElo HTTP ${response.status}`);
  }
  const text = await response.text();
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error("ClubElo CSV vacío o inválido");
  cache = { at: Date.now(), rows };
  return rows;
}

function findElo(rows: EloRow[], teamName: string): number | null {
  const normalized = normalizeName(teamName);
  if (!normalized) return null;

  let best: { score: number; elo: number } | null = null;
  for (const row of rows) {
    if (namesLikelyMatch(row.club, teamName)) {
      const exact = normalizeName(row.club) === normalized ? 2 : 1;
      const score = exact * 10000 + row.elo;
      if (!best || score > best.score) best = { score, elo: row.elo };
    }
  }
  return best?.elo ?? null;
}

export async function enrichWithClubElo(
  matches: SportsMatch[],
  now: Date = new Date(),
): Promise<{ matches: SportsMatch[]; applied: number; warnings: string[]; connected: boolean }> {
  const soccerMatches = matches.filter((m) => m.sport === "soccer");
  if (soccerMatches.length === 0) {
    return { matches, applied: 0, warnings: [], connected: false };
  }

  let rows: EloRow[];
  try {
    rows = await fetchClubEloRows(now);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      matches,
      applied: 0,
      warnings: [`ClubElo: ${message}`],
      connected: false,
    };
  }

  let applied = 0;
  const enriched = matches.map((match) => {
    if (match.sport !== "soccer") return match;
    const homeElo = findElo(rows, match.home.name);
    const awayElo = findElo(rows, match.away.name);
    if (homeElo === null && awayElo === null) return match;
    applied += 1;
    const existing = match.elo ?? null;
    const mergedElo = {
      home: homeElo ?? existing?.home ?? 1500,
      away: awayElo ?? existing?.away ?? 1500,
    };
    return {
      ...match,
      elo: mergedElo,
      sourceTags: Array.from(new Set([...(match.sourceTags ?? []), "clubelo" as const])),
    };
  });

  return { matches: enriched, applied, warnings: [], connected: true };
}

export function resetClubEloCacheForTests(): void {
  cache = { at: 0, rows: [] };
}

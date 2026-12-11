"use client";

import { useEffect, useMemo, useState } from "react";
import { Bot, CheckCircle2, DollarSign, Play, AlertTriangle } from "lucide-react";
import type { CrossSourcePick } from "@/services/valueEngine";
import type { AnalyticsSource, BookmakerQuote, DataSourceId, OutcomeKey, SportKey, SportsMatch } from "@/types/sports";
import { favoriteProbability } from "@/services/favoriteProbability";
import { formatAmericanOdd, formatMatchTime, formatOdd, formatPercent, dateInVET, isWithinMatchWindow } from "@/lib/format";
import { namesLikelyMatch } from "@/lib/utils";

interface Props {
  picks: CrossSourcePick[];
  matches?: SportsMatch[];
}

function findCloudbetQuote(match: SportsMatch): BookmakerQuote | undefined {
  return match.odds?.bookmakers?.find(
    (bookmaker) =>
      bookmaker.id === "cloudbet" ||
      bookmaker.canonicalName?.toLowerCase() === "cloudbet",
  );
}

const SOURCE_LABEL: Record<DataSourceId, string> = {
  "api-sports": "API-Sports",
  sportmonks: "SportMonks",
  espn: "ESPN",
  sportsdb: "TheSportsDB",
  openligadb: "OpenLigaDB",
  allsportsapi: "AllSportsAPI",
  therundown: "TheRundown",
  flashscore: "Flashscore",
  curated: "Curado",
  "apuestas-royal": "Apuestas Royal",
  "the-analyst": "The Analyst",
  clubelo: "ClubElo",
  soccerstats: "SoccerStats",
  footballdata: "Football-Data",
  modelo: "Modelo",
};

const ANALYST_LABEL: Record<AnalyticsSource, string> = {
  "the-analyst": "The Analyst",
  sportmonks: "SportMonks",
  "api-sports": "API-Sports",
  scoutingstats: "ScoutingStats",
  modelo: "Modelo",
};

/**
 * Fuentes que alimentaron las métricas del partido: procedencia de la fusión,
 * casas con cuotas válidas, insights editoriales y fuentes extra del pick.
 * Se deduplica y se recorta en la tabla para mantener la columna compacta.
 */
function sourcesFor(match: SportsMatch, extra: string[] = []): string[] {
  const labels = new Set<string>();
  for (const tag of match.sourceTags ?? []) {
    labels.add(SOURCE_LABEL[tag] ?? tag);
  }
  for (const bookmaker of match.odds?.bookmakers ?? []) {
    if (Object.values(bookmaker.outcomes).some((price) => (price ?? 0) > 1)) {
      labels.add(bookmaker.canonicalName ?? bookmaker.name);
    }
  }
  if (match.analyst?.source) {
    labels.add(ANALYST_LABEL[match.analyst.source] ?? match.analyst.source);
  }
  for (const item of extra) {
    if (item) labels.add(item);
  }
  return Array.from(labels);
}

/** Un partido sirve para apostar si tiene cuota de Cloudbet o vino de esa fuente. */
function isCloudbetMatch(match: SportsMatch): boolean {
  return (
    Boolean(match.cloudbetEventId) ||
    match.id.startsWith("cloudbet:") ||
    Boolean(findCloudbetQuote(match))
  );
}

function cloudbetEventIdFor(match: SportsMatch): string {
  return match.cloudbetEventId ?? match.id;
}

/** Mercado 1X2 que usa Cloudbet para cada deporte en la API de apuestas. */
function cloudbetMarketFor(sport: SportKey): string {
  switch (sport) {
    case "basketball":
      return "basketball.1x2";
    case "hockey":
      return "ice_hockey.1x2";
    case "baseball":
      return "baseball.moneyline";
    default:
      return "soccer.match_odds";
  }
}

function cloudbetMarketUrl(
  marketKey: string,
  outcome: OutcomeKey,
  quote?: BookmakerQuote,
): string {
  const exact = quote?.marketUrls?.[outcome];
  if (exact) return exact;
  return `${marketKey}/${outcome}`;
}

interface AutoBetCandidate {
  id: string;
  eventId: string;
  homeName: string;
  awayName: string;
  homeShort: string;
  awayShort: string;
  selection: string;
  outcome: OutcomeKey;
  marketKey: string;
  /** URL exacta publicada por Cloudbet para este resultado. */
  marketUrl: string;
  bestOdds: number;
  probability: number;
  /** Fuentes/APIs que aportaron datos a este partido. */
  sources: string[];
  commenceTime: string;
}

export function CloudbetAutoBetPanel({ picks, matches = [] }: Props) {
  const [mounted, setMounted] = useState(false);
  const [stake, setStake] = useState<number>(10);
  const [maxMatches, setMaxMatches] = useState<number>(5);
  const [betMode, setBetMode] = useState<"single" | "parlay">("single");
  const [sortBy, setSortBy] = useState<"time" | "best_day" | "positive_odds">("time");
  const [dryRun, setDryRun] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [results, setResults] = useState<Record<string, { ok: boolean; msg: string }>>({});

  useEffect(() => {
    setMounted(true);
  }, []);

  const candidates = useMemo<AutoBetCandidate[]>(() => {
    if (!mounted) return [];
    const requirePositive = sortBy === "positive_odds";

    const fromPicks: AutoBetCandidate[] = picks
      .filter(
        (p) =>
          isCloudbetMatch(p.match) &&
          isWithinMatchWindow(p.match.commenceTime),
      )
      .map((p) => {
        const quote = findCloudbetQuote(p.match);
        const cloudbetOdd = quote?.outcomes?.[p.outcome];
        const marketKey = cloudbetMarketFor(p.match.sport);
        return {
          id: p.id,
          eventId: cloudbetEventIdFor(p.match),
          homeName: p.match.home.name,
          awayName: p.match.away.name,
          homeShort: p.match.home.shortName,
          awayShort: p.match.away.shortName,
          selection: p.selection,
          outcome: p.outcome,
          marketKey,
          marketUrl: cloudbetMarketUrl(marketKey, p.outcome, quote),
          bestOdds: Number(cloudbetOdd) || p.bestOdds,
          probability: p.statisticalProbability,
          sources: sourcesFor(p.match, p.supportingSources),
          commenceTime: p.match.commenceTime,
        };
      })
      .filter((c) => (requirePositive ? c.bestOdds >= 2.0 : c.bestOdds > 1));

    const fromMatches: AutoBetCandidate[] = matches
      .filter((m) => isCloudbetMatch(m) && isWithinMatchWindow(m.commenceTime) && m.odds?.best)
      .map((m) => {
        const fav = favoriteProbability(m);
        const side = fav.side === "home" ? m.home.shortName : fav.side === "away" ? m.away.shortName : "Empate";
        const quote = findCloudbetQuote(m);
        const marketKey = cloudbetMarketFor(m.sport);
        const odd =
          quote?.outcomes?.[fav.side] ??
          (fav.side === "home"
            ? m.odds.best.home
            : fav.side === "away"
              ? m.odds.best.away
              : m.odds.best.draw);
        return {
          id: `match-${m.id}`,
          eventId: cloudbetEventIdFor(m),
          homeName: m.home.name,
          awayName: m.away.name,
          homeShort: m.home.shortName,
          awayShort: m.away.shortName,
          selection: side,
          outcome: fav.side,
          marketKey,
          marketUrl: cloudbetMarketUrl(marketKey, fav.side, quote),
          bestOdds: Number(odd) || 0,
          probability: fav.probability,
          sources: sourcesFor(m),
          commenceTime: m.commenceTime,
        };
      })
      .filter((c) => (requirePositive ? c.bestOdds >= 2.0 : c.bestOdds > 1));

    const deduped: AutoBetCandidate[] = [];
    for (const c of [...fromPicks, ...fromMatches]) {
      const cDay = dateInVET(c.commenceTime);
      const idx = deduped.findIndex(
        (d) =>
          d.eventId === c.eventId ||
          (dateInVET(d.commenceTime) === cDay &&
            namesLikelyMatch(d.homeName, c.homeName) &&
            namesLikelyMatch(d.awayName, c.awayName)),
      );
      if (idx === -1) {
        deduped.push(c);
      } else if (c.probability > deduped[idx].probability) {
        deduped[idx] = c;
      }
    }

    return deduped
      .sort((a, b) => {
        if (sortBy === "time") {
          const timeDiff = new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime();
          if (timeDiff !== 0) return timeDiff;
          return b.probability - a.probability;
        }
        if (b.probability !== a.probability) return b.probability - a.probability;
        return new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime();
      })
      .slice(0, maxMatches);
  }, [mounted, picks, matches, maxMatches, sortBy]);

  const combinedOdds = useMemo(
    () => candidates.reduce((acc, p) => acc * p.bestOdds, 1),
    [candidates],
  );
  const totalStake = betMode === "parlay" ? (candidates.length > 0 ? stake : 0) : candidates.length * stake;
  const totalProfit =
    betMode === "parlay"
      ? candidates.length > 0
        ? stake * (combinedOdds - 1)
        : 0
      : candidates.reduce((sum, p) => sum + stake * (p.bestOdds - 1), 0);

  const handleExecuteAll = async () => {
    if (candidates.length === 0 || stake <= 0) return;
    setRunning(true);
    const nextResults: Record<string, { ok: boolean; msg: string }> = {};

    if (betMode === "parlay") {
      try {
        const res = await fetch("/api/cloudbet/bet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventId: candidates.map((c) => c.eventId).join("|"),
            selection: `PARLAY (${candidates.map((c) => c.selection).join(" + ")})`,
            odds: Number(combinedOdds.toFixed(2)),
            stake,
            currency: "USDT",
            dryRun,
            legs: candidates.map((c) => ({
              eventId: c.eventId,
              selection: c.selection,
              odds: c.bestOdds,
              marketUrl: c.marketUrl,
            })),
          }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          mode?: string;
          status?: string;
          referenceId?: string;
          potentialProfit?: number;
          error?: string;
        };
        const msg = data?.success
          ? `${data.mode === "simulation" ? "Parlay Simulado" : "Parlay Enviado"} • Ref: ${data.referenceId?.slice(0, 8) ?? "—"} • Ganancia: +$${(data.potentialProfit ?? 0).toFixed(2)}`
          : data?.error || "Error al apostar";
        for (const c of candidates) {
          nextResults[c.id] = { ok: Boolean(data?.success), msg };
        }
      } catch {
        for (const c of candidates) {
          nextResults[c.id] = { ok: false, msg: "Error de red" };
        }
      }
      setResults(nextResults);
      setRunning(false);
      return;
    }

    for (const pick of candidates) {
      try {
        const res = await fetch("/api/cloudbet/bet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventId: pick.eventId,
            selection: pick.selection,
            odds: pick.bestOdds,
            marketUrl: pick.marketUrl,
            stake,
            currency: "USDT",
            dryRun,
          }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          mode?: string;
          status?: string;
          referenceId?: string;
          potentialProfit?: number;
          error?: string;
        };
        nextResults[pick.id] = data?.success
          ? {
            ok: true,
            msg: `${data.mode === "simulation" ? "Simulada" : "Enviada"} • Ref: ${data.referenceId?.slice(0, 8) ?? "—"} • Ganancia: +$${(data.potentialProfit ?? 0).toFixed(2)}`,
          }
          : { ok: false, msg: data?.error || "Error al apostar" };
      } catch {
        nextResults[pick.id] = { ok: false, msg: "Error de red" };
      }
    }

    setResults(nextResults);
    setRunning(false);
  };

  return (
    <section className="rounded-2xl border border-sky-500/25 bg-slate-900/70 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="p-2 rounded-lg bg-sky-500/15 text-sky-400">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              Auto-Apuestas Cloudbet
            </h3>
            <p className="text-xs text-slate-400">
              {candidates.length} partido(s) •{" "}
              {betMode === "parlay" && candidates.length > 0 && (
                <>
                  Cuota combinada: <span className="text-sky-400 font-bold">{combinedOdds.toFixed(2)}</span> •{" "}
                </>
              )}
              Ganancia neta:{" "}
              <span className="text-emerald-400 font-bold">+${totalProfit.toFixed(2)}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
            <button
              type="button"
              disabled
              title="La API pública de Cloudbet solo admite apuestas simples. Para múltiples, hazlo en cloudbet.com."
              className="cursor-not-allowed px-2 py-1 rounded-md font-semibold text-slate-600"
            >
              Múltiple (no disponible)
            </button>
            <button
              type="button"
              onClick={() => setBetMode("single")}
              className={`px-2 py-1 rounded-md font-semibold ${betMode === "single" ? "bg-sky-600 text-white" : "text-slate-400"
                }`}
            >
              Simples
            </button>
          </div>

          <a
            href="https://www.cloudbet.com/"
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-sky-400 underline-offset-2 hover:underline"
          >
            Múltiples en Cloudbet ↗
          </a>

          <label className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
            <span className="text-slate-400">Orden:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "time" | "best_day" | "positive_odds")}
              className="bg-transparent font-bold text-slate-100 outline-none"
            >
              <option value="time" className="bg-slate-900">Por hora de inicio</option>
              <option value="best_day" className="bg-slate-900">Mejores del día</option>
              <option value="positive_odds" className="bg-slate-900">Cuotas positivas + Prob.</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
            <span className="text-slate-400">Partidos:</span>
            <select
              value={maxMatches}
              onChange={(e) => setMaxMatches(Number(e.target.value))}
              className="bg-transparent font-bold text-slate-100 outline-none"
            >
              {[1, 2, 3, 5, 8, 10].map((n) => (
                <option key={n} value={n} className="bg-slate-900">
                  {n}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
            <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-slate-400">Monto:</span>
            <input
              type="number"
              min={1}
              step={1}
              value={stake}
              onChange={(e) => setStake(Math.max(1, Number(e.target.value) || 1))}
              className="w-16 bg-transparent font-bold text-slate-100 outline-none"
            />
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer rounded-lg border border-slate-700 px-2.5 py-1.5">
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              className="accent-sky-500"
            />
            <span className="text-slate-300 font-semibold">Modo Simulación</span>
          </label>

          <button
            type="button"
            disabled={running || candidates.length === 0}
            onClick={handleExecuteAll}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-3.5 py-1.5 font-bold text-white"
          >
            <Play className="w-3.5 h-3.5" />
            {running ? "Ejecutando..." : `Apostar ($${totalStake.toFixed(0)})`}
          </button>
        </div>
      </div>

      {candidates.length === 0 ? (
        <p className="text-xs text-slate-500 py-2">
          No hay partidos de Cloudbet disponibles para hoy/mañana con la cuota solicitada. Prueba cambiando el orden a “Por hora de inicio” o “Mejores del día”.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="py-2 px-2">Fecha / Hora</th>
                <th className="py-2 px-2">Equipos</th>
                <th className="py-2 px-2">Apuesta</th>
                <th className="py-2 px-2">Fuentes / APIs</th>
                <th className="py-2 px-2 text-right">Cuota</th>
                <th className="py-2 px-2 text-right">Prob. Modelo</th>
                {betMode === "single" && (
                  <>
                    <th className="py-2 px-2 text-right">Monto</th>
                    <th className="py-2 px-2 text-right">Ganancia Neta</th>
                  </>
                )}
                <th className="py-2 px-2 text-right">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {candidates.map((p) => {
                const netProfit = stake * (p.bestOdds - 1);
                const status = results[p.id];
                return (
                  <tr key={p.id} className="hover:bg-slate-800/30">
                    <td className="py-2 px-2 font-mono text-slate-400 whitespace-nowrap">
                      {formatMatchTime(p.commenceTime)}
                    </td>
                    <td className="py-2 px-2 font-medium text-slate-200">
                      <span className="block">
                        {p.homeName} vs {p.awayName}
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        {p.homeShort} vs {p.awayShort}
                      </span>
                    </td>
                    <td className="py-2 px-2 font-bold text-sky-400">{p.selection}</td>
                    <td className="py-2 px-2">
                      {p.sources.length === 0 ? (
                        <span className="text-slate-600">—</span>
                      ) : (
                        <div className="flex max-w-[220px] flex-wrap gap-1">
                          {p.sources.slice(0, 3).map((source) => (
                            <span
                              key={source}
                              title={source}
                              className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300"
                            >
                              {source}
                            </span>
                          ))}
                          {p.sources.length > 3 && (
                            <span
                              title={p.sources.slice(3).join(", ")}
                              className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400"
                            >
                              +{p.sources.length - 3}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-2 text-right font-mono">
                      {formatOdd(p.bestOdds)} ({formatAmericanOdd(p.bestOdds)})
                    </td>
                    <td className="py-2 px-2 text-right tabular-nums">{formatPercent(p.probability)}</td>
                    {betMode === "single" && (
                      <>
                        <td className="py-2 px-2 text-right tabular-nums">${stake.toFixed(2)}</td>
                        <td className="py-2 px-2 text-right tabular-nums font-bold text-emerald-400">
                          +${netProfit.toFixed(2)}
                        </td>
                      </>
                    )}
                    <td className="py-2 px-2 text-right">
                      {!status ? (
                        <span className="text-slate-500">Listo</span>
                      ) : status.ok ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" /> {status.msg}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                          <AlertTriangle className="w-3.5 h-3.5" /> {status.msg}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {betMode === "parlay" && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  <span className="text-slate-400">Monto único:</span>{" "}
                  <strong className="text-slate-100">${stake.toFixed(2)}</strong>
                </span>
                <span>
                  <span className="text-slate-400">Cuota combinada ({candidates.length} partidos):</span>{" "}
                  <strong className="text-sky-400">{combinedOdds.toFixed(2)}</strong>
                </span>
              </div>
              <div className="flex items-center gap-4">
                <span>
                  <span className="text-slate-400">Ganancia Neta Total:</span>{" "}
                  <strong className="text-sm text-emerald-400">+${totalProfit.toFixed(2)}</strong>
                </span>
                <span>
                  <span className="text-slate-400">Retorno Total:</span>{" "}
                  <strong className="text-sm text-white">${(stake + totalProfit).toFixed(2)}</strong>
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

import type { DashboardData, SportFilter } from "@/types/sports";

/**
 * Recorta un snapshot del dashboard a un deporte, renumera el ranking de
 * favoritos y conserva la forma exacta que espera el cliente.
 *
 * Vive fuera de la ruta para poder reutilizarse al publicar los snapshots
 * desde CI (scripts/build-dashboard-snapshot.ts) sin importar `next/server`.
 */
export function filterDashboardForSport(
  data: DashboardData,
  sport: SportFilter,
): DashboardData {
  if (sport === "all") return data;

  return {
    ...data,
    matches: data.matches.filter((match) => match.sport === sport),
    leagues: data.leagues.filter((league) => league.sport === sport),
    rankedFavorites: data.rankedFavorites
      ? {
          ...data.rankedFavorites,
          entries: data.rankedFavorites.entries
            .filter((entry) => entry.sport === sport)
            .map((entry, index) => ({ ...entry, rank: index + 1 })),
        }
      : undefined,
  };
}

/**
 * Respuesta mínima cuando el Worker tiene KV pero todavía no hay snapshot
 * publicado. Es deliberadamente diminuta: en el plan Free no se puede
 * construir el dashboard completo dentro del Worker sin agotar la CPU.
 */
export function emptyDashboardSnapshot(now: Date = new Date()): DashboardData {
  return {
    matches: [],
    leagues: [],
    meta: {
      mode: "live",
      generatedAt: now.toISOString(),
      cacheTtlSeconds: 300,
      oddsCreditsRemaining: null,
      sportmonksRemaining: null,
      apiSportsRemaining: null,
      warnings: [
        "El snapshot del dashboard aún no está publicado. El job de CI lo actualiza cada pocos minutos.",
      ],
      sources: { sportmonks: false, apiSports: false },
    },
    sportCounts: { soccer: 0, basketball: 0, baseball: 0, hockey: 0 },
    dayCounts: { today: 0, tomorrow: 0 },
  };
}

import { NextRequest, NextResponse } from "next/server";
import type { SportFilter } from "@/types/sports";
import {
  dashboardApiKey,
  getDashboardKv,
  readDashboardKvRaw,
} from "@/services/dashboardKv";
import { emptyDashboardSnapshot } from "@/services/dashboardPayload";

export const dynamic = "force-dynamic";
export const revalidate = 3600;
export const runtime = "nodejs";

const VALID_SPORTS = new Set<SportFilter>([
  "all",
  "soccer",
  "basketball",
  "baseball",
  "hockey",
]);

/**
 * Respuesta ya serializada en KV: se devuelve tal cual, sin parsear ni volver a
 * serializar. En el plan Free del Worker (~10 ms de CPU) ese trabajo sería
 * suficiente para provocar el error 1102.
 */
const SNAPSHOT_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
  "X-Data-Mode": "snapshot",
};

export async function GET(request: NextRequest) {
  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";

  const sportParam = request.nextUrl.searchParams.get("sport") ?? "all";
  if (!VALID_SPORTS.has(sportParam as SportFilter)) {
    return NextResponse.json(
      {
        error:
          "Deporte no permitido. Usa soccer, basketball, baseball, hockey o all.",
      },
      { status: 400 },
    );
  }

  // Camino de producción: un job de CI publica el JSON por deporte en KV.
  const snapshot = await readDashboardKvRaw(dashboardApiKey(sportParam));
  if (snapshot) {
    return new Response(snapshot, {
      headers: forceRefresh
        ? { ...SNAPSHOT_HEADERS, "Cache-Control": "no-store, max-age=0" }
        : SNAPSHOT_HEADERS,
    });
  }

  // Hay KV (estamos en el Worker) pero no hay snapshot: responder vacío rápido
  // en lugar de intentar construir el dashboard y agotar la CPU.
  if (await getDashboardKv()) {
    return NextResponse.json(emptyDashboardSnapshot(), {
      headers: { "Cache-Control": "no-store, max-age=0", "X-Data-Mode": "empty" },
    });
  }

  // Sin KV (next dev): construir en memoria como siempre.
  try {
    const { getDashboardData } = await import("@/services/matchAggregator");
    const { filterDashboardForSport } = await import(
      "@/services/dashboardPayload"
    );
    const data = await getDashboardData(forceRefresh);
    const filtered = filterDashboardForSport(data, sportParam as SportFilter);

    const nowMs = Date.now();
    const nearestMs = filtered.matches
      .map((match) => Date.parse(match.commenceTime))
      .filter((ts) => Number.isFinite(ts) && ts >= nowMs)
      .sort((a, b) => a - b)[0];
    const minutesToKickoff =
      nearestMs == null ? Number.POSITIVE_INFINITY : (nearestMs - nowMs) / 60_000;
    const ttlSeconds = forceRefresh
      ? 0
      : minutesToKickoff <= 120
        ? 120
        : minutesToKickoff <= 24 * 60
          ? 600
          : 3600;
    const swrSeconds =
      ttlSeconds === 0
        ? 0
        : Math.min(600, Math.max(60, Math.floor(ttlSeconds / 2)));

    return NextResponse.json(filtered, {
      headers: {
        "Cache-Control": forceRefresh
          ? "no-store, max-age=0"
          : `public, s-maxage=${ttlSeconds}, stale-while-revalidate=${swrSeconds}`,
        "X-Data-Mode": data.meta.mode,
        "X-Cache-TTL": String(ttlSeconds),
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "No se pudo cargar la información deportiva.",
      },
      { status: 502 },
    );
  }
}

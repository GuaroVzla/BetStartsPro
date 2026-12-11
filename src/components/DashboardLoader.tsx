"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import type { DashboardData } from "@/types/sports";
import { Dashboard } from "@/components/Dashboard";

/**
 * Pinta el tablero en el navegador a partir de /api/matches.
 *
 * La página es estática a propósito: en el plan Free del Worker no hay CPU para
 * hacer SSR del tablero completo (cientos de partidos), y ese SSR terminaba en
 * error 1102. El API solo devuelve el snapshot ya serializado desde KV.
 */
export function DashboardLoader() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);

    fetch("/api/matches", { headers: { Accept: "application/json" } })
      .then(async (response) => {
        const text = await response.text();
        let payload: (DashboardData & { error?: string }) | null = null;
        try {
          payload = JSON.parse(text) as DashboardData & { error?: string };
        } catch {
          // Respuesta no JSON (por ejemplo, una página de error del Worker).
        }
        if (!response.ok) {
          throw new Error(
            payload?.error ?? `El servidor respondió ${response.status}`,
          );
        }
        if (!payload) throw new Error("Respuesta inválida del servidor");
        return payload;
      })
      .then((payload) => {
        if (!cancelled) setData(payload);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Error de red");
      });

    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (error) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="flex max-w-md flex-col items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-6 py-8 text-center">
          <AlertTriangle className="h-6 w-6 text-amber-400" />
          <p className="text-sm font-semibold text-slate-200">
            No se pudieron cargar los datos deportivos
          </p>
          <p className="text-xs text-slate-400">{error}</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-sky-500"
          >
            <RotateCw className="h-3.5 w-3.5" />
            Reintentar
          </button>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="flex flex-col items-center gap-3 text-slate-400">
          <Loader2 className="h-7 w-7 animate-spin text-sky-500" />
          <p className="text-sm font-semibold">Cargando datos deportivos…</p>
          <p className="text-xs text-slate-500">
            Mercados, cuotas y estadísticas de los próximos partidos
          </p>
        </div>
      </main>
    );
  }

  return <Dashboard initialData={data} renderedAt={data.meta.generatedAt} />;
}

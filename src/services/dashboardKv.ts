/**
 * Acceso al namespace KV compartido del Worker.
 *
 * En producción el dashboard se sirve únicamente desde KV: lo construye un job
 * de CI (Node, sin límites de CPU) y el Worker solo lee y devuelve el JSON ya
 * serializado. El plan Free de Workers da ~10 ms de CPU por request, así que
 * cualquier trabajo pesado (fanout de fuentes, cruces O(n·m), SSR del tablero)
 * dentro del Worker termina en error 1102.
 *
 * En `next dev` (Node) el módulo `cloudflare:workers` no existe, por lo que
 * `getDashboardKv()` devuelve null y la app construye los datos en memoria.
 */

/** Namespace declarado en cloudflare.config.ts (binding VINEXT_KV_CACHE). */
export const DASHBOARD_KV_NAMESPACE_ID = "cd19dc747e4d434bab385fd6a01942b7";

/** Snapshot completo del dashboard (uso interno del agregador). */
export const DASHBOARD_SNAPSHOT_KEY = "dashboard:snapshot:v1";

/** Prefijo de las respuestas de /api/matches ya serializadas por deporte. */
export const DASHBOARD_API_KEY_PREFIX = "dashboard:api:v2";

/** TTL de las respuestas publicadas: si el cron falla, se sirve lo último bueno. */
export const DASHBOARD_API_EXPIRATION_SECONDS = 24 * 60 * 60;

export function dashboardApiKey(sport: string): string {
  return `${DASHBOARD_API_KEY_PREFIX}:${sport}`;
}

export interface DashboardKv {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

/**
 * Obtiene el binding KV del Worker sin romper `next dev` (donde
 * `cloudflare:workers` no existe).
 */
export async function getDashboardKv(): Promise<DashboardKv | null> {
  try {
    // Nombre en variable + @vite-ignore: el módulo nativo solo existe en workerd.
    const moduleName = "cloudflare:workers";
    const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ moduleName)) as {
      env?: { VINEXT_KV_CACHE?: DashboardKv };
    };
    return mod?.env?.VINEXT_KV_CACHE ?? null;
  } catch {
    return null;
  }
}

/** Lee un valor crudo del KV. Devuelve null si no hay binding o si falla. */
export async function readDashboardKvRaw(key: string): Promise<string | null> {
  const kv = await getDashboardKv();
  if (!kv) return null;
  try {
    return await kv.get(key);
  } catch {
    return null;
  }
}

/** Escribe un valor crudo en el KV. Devuelve false si no hay binding o si falla. */
export async function writeDashboardKvRaw(
  key: string,
  value: string,
  expirationTtl: number = DASHBOARD_API_EXPIRATION_SECONDS,
): Promise<boolean> {
  const kv = await getDashboardKv();
  if (!kv) return false;
  try {
    await kv.put(key, value, { expirationTtl });
    return true;
  } catch {
    return false;
  }
}

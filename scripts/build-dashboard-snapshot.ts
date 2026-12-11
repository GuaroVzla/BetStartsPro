/**
 * Construye las respuestas de /api/matches y, opcionalmente, las publica en el
 * KV del Worker.
 *
 * El Worker del plan Free solo tiene ~10 ms de CPU: no puede construir el
 * dashboard. Este script corre en Node (CI o local) sin ese límite y deja en KV
 * el JSON ya serializado, que el Worker devuelve tal cual.
 *
 * Uso local:
 *   npx tsx --env-file=.env.local scripts/build-dashboard-snapshot.ts --out .snapshot
 *   npx tsx --env-file=.env.local scripts/build-dashboard-snapshot.ts --publish
 *
 * Publicar requiere CLOUDFLARE_API_TOKEN y CLOUDFLARE_ACCOUNT_ID.
 */
import fs from "node:fs";
import path from "node:path";

import { getDashboardData } from "../src/services/matchAggregator";
import { filterDashboardForSport } from "../src/services/dashboardPayload";
import {
  DASHBOARD_KV_NAMESPACE_ID,
  dashboardApiKey,
} from "../src/services/dashboardKv";
import type { SportFilter } from "../src/types/sports";

const SPORTS: SportFilter[] = [
  "all",
  "soccer",
  "basketball",
  "baseball",
  "hockey",
];

const argv = process.argv.slice(2);
const publish = argv.includes("--publish");
const outIndex = argv.indexOf("--out");
const outDir = outIndex >= 0 ? argv[outIndex + 1] : undefined;

async function publishToKv(key: string, value: string): Promise<void> {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!token || !accountId) {
    throw new Error(
      "Faltan CLOUDFLARE_API_TOKEN y/o CLOUDFLARE_ACCOUNT_ID para publicar en KV.",
    );
  }

  const url =
    `https://api.cloudflare.com/client/v4/accounts/${accountId}` +
    `/storage/kv/namespaces/${DASHBOARD_KV_NAMESPACE_ID}` +
    `/values/${encodeURIComponent(key)}`;
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
    },
    body: value,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `KV ${key}: HTTP ${response.status} ${detail.slice(0, 300)}`,
    );
  }
  console.log(`KV ${key}: publicado (${(value.length / 1024).toFixed(0)} KB)`);
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  console.log("Construyendo dashboard…");
  const data = await getDashboardData(true);
  console.log(
    `Dashboard listo: ${data.matches.length} partidos en ` +
      `${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
  );

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  for (const sport of SPORTS) {
    const payload = JSON.stringify(filterDashboardForSport(data, sport));
    const key = dashboardApiKey(sport);

    if (outDir) {
      const file = path.join(outDir, `${sport}.json`);
      fs.writeFileSync(file, payload);
      console.log(`${file}: ${(payload.length / 1024).toFixed(0)} KB`);
    }
    if (publish) {
      await publishToKv(key, payload);
    }
  }

  if (!outDir && !publish) {
    console.log("Nada que hacer: usa --out <dir> y/o --publish.");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

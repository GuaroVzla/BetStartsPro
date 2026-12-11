#!/usr/bin/env node
/**
 * Exporta la sesión de Cloudbet desde un Chrome ya iniciado con
 * --remote-debugging-port=9222. No pide credenciales: reutiliza el login que
 * hiciste en ese Chrome (mismo patrón que royal-export-cdp.mjs).
 *
 * El archivo resultante contiene cookies y localStorage de tu cuenta: trátalo
 * como un secreto y no lo subas al repositorio (ya está en .gitignore).
 */
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const STATE = process.env.CLOUDBET_STATE_FILE || ".cloudbet-storage-state.json";
const CDP = process.env.CLOUDBET_CDP_URL || "http://127.0.0.1:9222";
const HOST = /(^|\.)cloudbet\.com$/i;

const browser = await chromium.connectOverCDP(CDP).catch((error) => {
  console.error(
    `No pude conectar a Chrome en ${CDP}. Ábrelo con --remote-debugging-port=9222.`,
  );
  console.error(String(error).slice(0, 300));
  process.exit(1);
});
const contexts = browser.contexts();
if (contexts.length === 0) throw new Error("No hay contextos de navegador en CDP");

let context = contexts[0];
let pagina = null;
for (const ctx of contexts) {
  for (const page of ctx.pages()) {
    if (HOST.test(new URL(page.url()).hostname)) {
      context = ctx;
      pagina = page;
      break;
    }
  }
  if (pagina) break;
}

const stateCompleto = await context.storageState();

// connectOverCDP no siempre incluye localStorage en storageState(): se agrega
// explícitamente porque la sesión de Cloudbet puede vivir ahí.
const origins = [];
for (const ctx of contexts) {
  for (const page of ctx.pages()) {
    try {
      const origin = new URL(page.url()).origin;
      if (!HOST.test(new URL(page.url()).hostname)) continue;
      const localStorage = await page.evaluate(() =>
        Object.entries(localStorage).map(([name, value]) => ({ name, value })),
      );
      if (localStorage.length === 0) continue;
      const existente = origins.find((entry) => entry.origin === origin);
      if (existente) existente.localStorage = localStorage;
      else origins.push({ origin, localStorage });
    } catch {
      // Páginas internas (about:blank, devtools) no tienen origin navegable.
    }
  }
}

const state = {
  cookies: stateCompleto.cookies.filter((cookie) => HOST.test(cookie.domain.replace(/^\./, ""))),
  origins,
};

const conSesion = state.cookies.some(
  (cookie) => String(cookie.value).length > 10 && /cloudbet/i.test(cookie.domain),
);
const conLocal = origins.some((entry) => entry.localStorage.length > 0);
if (!conSesion && !conLocal) {
  console.log("SIN_SESION: no se encontró sesión de Cloudbet en el Chrome conectado.");
  console.log("COOKIES=" + JSON.stringify(state.cookies.map((cookie) => cookie.name)));
  await browser.close();
  process.exit(1);
}

await writeFile(STATE, `${JSON.stringify(state, null, 2)}\n`, "utf8");
console.log(
  `EXPORT_OK STATE=${STATE} URL=${pagina?.url() ?? "n/d"} ` +
    `COOKIES=${state.cookies.length} ORIGINS=${origins.length}`,
);
console.log("No compartas este archivo: equivale a tu sesión iniciada.");
await browser.close();

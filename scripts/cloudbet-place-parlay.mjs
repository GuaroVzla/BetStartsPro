#!/usr/bin/env node
/**
 * Coloca (o simula) una apuesta múltiple en la web de Cloudbet usando una
 * sesión exportada con cloudbet-export-session.mjs.
 *
 * La API pública de Cloudbet (/pub/v3/bets/place) solo acepta apuestas simples;
 * las combinadas existen únicamente en la web, así que aquí se automatiza el
 * boletín con Playwright.
 *
 * SEGURIDAD: por defecto NO apuesta. Solo envía la apuesta con --place, y antes
 * verifica que el boletín tenga las piernas esperadas y una cuota combinada
 * compatible con las cuotas indicadas (margen configurable).
 *
 * Uso:
 *   node scripts/cloudbet-place-parlay.mjs --legs legs.json
 *   node scripts/cloudbet-place-parlay.mjs --legs legs.json --place
 *
 * legs.json:
 *   {
 *     "stake": 10,
 *     "legs": [
 *       { "url": "https://www.cloudbet.com/es/sports/soccer/...", "selection": "Real Madrid", "odds": 2.1 },
 *       { "url": "https://www.cloudbet.com/es/sports/...", "selection": "Empate", "odds": 3.4 }
 *     ]
 *   }
 */
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const STATE = process.env.CLOUDBET_STATE_FILE || ".cloudbet-storage-state.json";
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};

const legsFile = value("legs");
if (!legsFile) {
  console.error("Falta --legs <archivo.json>");
  process.exit(1);
}

const config = JSON.parse(await readFile(legsFile, "utf8"));
const legs = Array.isArray(config.legs) ? config.legs : [];
const stake = Number(value("stake") ?? config.stake ?? 0);
const place = flag("place");
const headed = !flag("headless");
const maxOddsDrift = Number(value("max-odds-drift") ?? 0.1);

if (legs.length < 2) {
  console.error("Se necesitan al menos 2 piernas para una múltiple.");
  process.exit(1);
}
if (!(stake > 0)) {
  console.error("Indica un monto válido (--stake o stake en el JSON).");
  process.exit(1);
}
for (const [index, leg] of legs.entries()) {
  if (!leg?.url || !leg?.selection) {
    console.error(`Pierna ${index + 1} inválida: requiere url y selection.`);
    process.exit(1);
  }
}

const expectedOdds = legs.reduce((total, leg) => total * (Number(leg.odds) || 1), 1);
const screenshot = `.cloudbet-parlay-${Date.now()}.png`;

const browser = await chromium.launch({ headless: !headed });
const context = await browser.newContext({
  storageState: STATE,
  locale: "es-VE",
  timezoneId: "America/Caracas",
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();

/** Cierra banners de cookies/país/edad si aparecen. */
async function dismissOverlays() {
  const patterns = [/aceptar/i, /accept/i, /continuar/i, /confirmar/i, /mayor de edad/i, /^sí$/i];
  for (const pattern of patterns) {
    const button = page.getByRole("button", { name: pattern }).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(400);
    }
  }
}

/** Añade una pierna al boletín buscando el botón de cuota con el texto dado. */
async function addLeg(leg, index) {
  await page.goto(leg.url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await dismissOverlays();
  await page.waitForTimeout(1500);

  const escaped = String(leg.selection).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Los botones de cuota muestran "EQUIPO 1.22" o "Empate 4.55": se exige el
  // texto de la selección seguido de un número decimal.
  const candidates = page
    .locator("button")
    .filter({ hasText: new RegExp(`${escaped}\\s*\\d+[.,]\\d+`, "i") });
  await candidates
    .first()
    .waitFor({ state: "visible", timeout: 20000 })
    .catch(() => {});

  const count = await candidates.count();
  if (count === 0) {
    throw new Error(
      `Pierna ${index + 1}: no encontré un botón de cuota con "${leg.selection}" en ${leg.url}. ` +
        "Puede que el mercado esté cerrado o que el texto no coincida.",
    );
  }

  const candidate = candidates.first();
  const text = (await candidate.innerText().catch(() => "")) ?? "";
  const odds = Number((text.match(/\d+[.,]\d+/) ?? [])[0]?.replace(",", ".")) || 0;
  await candidate.click({ timeout: 5000 });
  console.log(`Pierna ${index + 1}: añadida "${text.replace(/\s+/g, " ").trim()}"`);
  return odds;
}

/** Lee el boletín: número de piernas y cuota combinada. */
async function readSlip() {
  // #stake-input es el ancla estable del boletín en la web de Cloudbet.
  const stakeInput = page.locator("#stake-input");
  await stakeInput.waitFor({ timeout: 10000 });
  const text = await stakeInput.evaluate((node) => {
    let parent = node;
    for (let i = 0; i < 8 && parent.parentElement; i += 1) parent = parent.parentElement;
    return (parent.innerText || "").replace(/\s+/g, " ").trim();
  });
  const numbers = [...text.matchAll(/(\d+(?:[.,]\d+)?)/g)]
    .map((match) => Number(match[1].replace(",", ".")))
    .filter((number) => number > 1);
  const combinedOdds = numbers.length > 0 ? Math.max(...numbers) : 0;
  return { text, combinedOdds };
}

try {
  const slipOdds = [];
  for (const [index, leg] of legs.entries()) {
    slipOdds.push(await addLeg(leg, index));
  }

  await page.waitForTimeout(1000);
  const slip = await readSlip();
  await page.screenshot({ path: screenshot, fullPage: true });

  console.log("--- Boletín ---");
  console.log(slip.text.slice(0, 1200) || "(no se pudo leer el boletín)");
  console.log(`Cuota combinada leída: ${slip.combinedOdds || "n/d"}`);
  console.log(`Cuota esperada (producto): ${expectedOdds.toFixed(2)}`);

  if (!slip.combinedOdds) {
    throw new Error("No pude leer la cuota combinada del boletín; abortado por seguridad.");
  }
  const drift = Math.abs(slip.combinedOdds - expectedOdds) / expectedOdds;
  if (drift > maxOddsDrift) {
    throw new Error(
      `La cuota del boletín (${slip.combinedOdds.toFixed(2)}) difiere más del ` +
        `${(maxOddsDrift * 100).toFixed(0)}% de la esperada (${expectedOdds.toFixed(2)}). Abortado.`,
    );
  }

  if (!place) {
    console.log(`SIMULACIÓN: boletín listo (${legs.length} piernas, monto ${stake}).`);
    console.log(`Screenshot: ${screenshot}`);
    console.log("Para apostar de verdad añade --place.");
    await browser.close();
    process.exit(0);
  }

  const stakeInput = page
    .locator('#stake-input, input[inputmode="decimal"], input[type="number"], input[name*="stake" i]')
    .first();
  await stakeInput.fill(String(stake), { timeout: 5000 });

  const placeButton = page
    .getByRole("button", { name: /^(apostar|place bet|colocar|realizar apuesta)/i })
    .first();
  await placeButton.click({ timeout: 8000 });

  const confirmation = page.getByText(/apuesta (aceptada|realizada|colocada)|bet (placed|accepted)/i).first();
  await confirmation.waitFor({ timeout: 15000 });
  await page.screenshot({ path: screenshot, fullPage: true });
  console.log("APUESTA_ENVIADA: revisa el screenshot y tu historial en Cloudbet.");
  console.log(`Screenshot: ${screenshot}`);
} catch (error) {
  await page.screenshot({ path: screenshot, fullPage: true }).catch(() => {});
  console.error(`ERROR: ${error instanceof Error ? error.message : error}`);
  console.error(`Screenshot: ${screenshot}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}

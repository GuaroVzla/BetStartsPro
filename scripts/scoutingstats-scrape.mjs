import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const TARGET_URL = "https://scoutingstats.ai/es/predictions/match-predictions";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = path.resolve(__dirname, "..", "data", "scoutingstats-predictions.json");

function parsePercentages(text) {
  const matches = [...text.matchAll(/(\d{1,3})\s*%/g)].map((m) => Number(m[1]));
  if (matches.length < 3) return null;
  const [home, draw, away] = matches;
  const sum = home + draw + away;
  if (sum < 95 || sum > 105 || sum === 0) return null;
  return {
    homeWinProb: Number((home / sum).toFixed(4)),
    drawProb: Number((draw / sum).toFixed(4)),
    awayWinProb: Number((away / sum).toFixed(4)),
  };
}

async function main() {
  const outPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    });
    await page.goto(TARGET_URL, { waitUntil: "networkidle", timeout: 45000 });
    await page.waitForTimeout(2000);

    const rawCards = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll(".mp-seo-fixture, [class*='fixture-card'], [class*='match-card']"));
      return cards.map((el) => {
        const text = (el.innerText || "").trim();
        const links = Array.from(el.querySelectorAll("a")).map((a) => a.getAttribute("href") || "");
        const teamEls = Array.from(el.querySelectorAll("[class*='team'], [class*='name']")).map((t) =>
          (t.textContent || "").trim(),
        );
        return { text, links, teamEls };
      });
    });

    const predictions = [];
    const seen = new Set();
    const todayIso = new Date().toISOString().slice(0, 10);

    for (const card of rawCards) {
      const probs = parsePercentages(card.text);
      if (!probs) continue;

      const lines = card.text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 1 && !/^\d+(\.\d+)?%?$/.test(l) && !/^(HOY|MAÑANA|AYER|VENTAJA|Ocultar|[WDL])$/i.test(l) && !/^\d{1,2}:\d{2}/.test(l));

      const home = card.teamEls[0] || lines[0];
      const away = card.teamEls[1] || lines[1];
      if (!home || !away || home === away) continue;

      const key = `${todayIso}|${home.toLowerCase()}|${away.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      predictions.push({
        date: todayIso,
        home,
        away,
        ...probs,
        source: "scoutingstats.ai",
        scrapedAt: new Date().toISOString(),
      });
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(predictions, null, 2), "utf8");
    console.log(`Saved ${predictions.length} ScoutingStats predictions to ${outPath}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("ScoutingStats scrape failed:", err);
  process.exit(1);
});

import fs from "node:fs";
import path from "node:path";

export interface ScoutingStatsPrediction {
  date: string;
  home: string;
  away: string;
  homeWinProb: number;
  drawProb: number;
  awayWinProb: number;
  source: string;
  scrapedAt: string;
}

const PREDICTIONS_PATH = path.resolve(process.cwd(), "data", "scoutingstats-predictions.json");

export function listScoutingStatsPredictions(): ScoutingStatsPrediction[] {
  try {
    if (!fs.existsSync(PREDICTIONS_PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(PREDICTIONS_PATH, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is ScoutingStatsPrediction =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as ScoutingStatsPrediction).home === "string" &&
        typeof (item as ScoutingStatsPrediction).away === "string" &&
        typeof (item as ScoutingStatsPrediction).homeWinProb === "number" &&
        typeof (item as ScoutingStatsPrediction).drawProb === "number" &&
        typeof (item as ScoutingStatsPrediction).awayWinProb === "number",
    );
  } catch {
    return [];
  }
}

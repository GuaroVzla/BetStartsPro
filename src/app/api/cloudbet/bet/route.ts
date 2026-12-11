import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface BetLeg {
  eventId: string;
  selection: string;
  odds: number;
  marketUrl?: string;
}

interface BetRequest {
  eventId: string;
  selection: string;
  odds: number;
  stake: number;
  currency?: string;
  dryRun?: boolean;
  legs?: BetLeg[];
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<BetRequest>;
    const stake = Number(body.stake);
    const odds = Number(body.odds);
    const eventId = String(body.eventId || "");
    const selection = String(body.selection || "");
    const currency = String(body.currency || "USDT");
    const dryRun = body.dryRun !== false;

    if (!eventId || !selection || !Number.isFinite(stake) || stake <= 0 || !Number.isFinite(odds) || odds <= 1) {
      return NextResponse.json(
        { success: false, error: "Parámetros de apuesta inválidos (eventId, selection, stake > 0, odds > 1)." },
        { status: 400 },
      );
    }

    const potentialProfit = Number((stake * (odds - 1)).toFixed(2));
    const potentialReturn = Number((stake * odds).toFixed(2));

    if (dryRun) {
      return NextResponse.json({
        success: true,
        mode: "simulation",
        referenceId: `sim-${Date.now()}`,
        stake,
        odds,
        potentialProfit,
        potentialReturn,
        currency,
      });
    }

    const apiKey = process.env.CLOUDBET_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        { success: false, error: "CLOUDBET_API_KEY no configurada en .env.local para apuestas en vivo." },
        { status: 400 },
      );
    }

    const payload =
      Array.isArray(body.legs) && body.legs.length > 1
        ? {
            referenceId: `bs-${Date.now()}`,
            stake: String(stake),
            currency,
            legs: body.legs.map((l) => ({
              eventId: l.eventId.replace(/^cloudbet:[^:]+:/, ""),
              marketUrl: l.marketUrl || "soccer.match_odds",
              price: String(l.odds),
              side: "BACK",
            })),
          }
        : {
            referenceId: `bs-${Date.now()}`,
            stake: String(stake),
            currency,
            eventId: eventId.replace(/^cloudbet:[^:]+:/, ""),
            price: String(odds),
            side: "BACK",
          };

    const res = await fetch("https://sports-api.cloudbet.com/pub/v3/bets/place", {
      method: "POST",
      headers: {
        "X-API-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    const data = (await res.json().catch(() => ({}))) as { message?: string; referenceId?: string };
    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: data?.message || `Cloudbet respondió HTTP ${res.status}` },
        { status: res.status },
      );
    }

    return NextResponse.json({
      success: true,
      mode: "live",
      referenceId: data?.referenceId || `cb-${Date.now()}`,
      stake,
      odds,
      potentialProfit,
      potentialReturn,
      currency,
      raw: data,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Error al procesar apuesta en Cloudbet" },
      { status: 500 },
    );
  }
}

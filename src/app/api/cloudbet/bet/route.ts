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
  marketUrl?: string;
  legs?: BetLeg[];
}

interface CloudbetBetResponse {
  referenceId?: string;
  price?: string;
  eventId?: string;
  status?: string;
  returnAmount?: string;
  error?: string;
  message?: string;
}

function cleanEventId(value: string): string {
  return value.replace(/^cloudbet:[^:]+:/, "").trim();
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Partial<BetRequest>;
    const stake = Number(body.stake);
    const odds = Number(body.odds);
    const eventId = String(body.eventId || "");
    const selection = String(body.selection || "");
    const marketUrl = String(body.marketUrl || "").trim();
    const currency = String(body.currency || "USDT");
    const dryRun = body.dryRun !== false;

    const legs = Array.isArray(body.legs) ? body.legs : [];
    const isParlay = legs.length > 1;

    if (!eventId || !selection || !Number.isFinite(stake) || stake <= 0 || !Number.isFinite(odds) || odds <= 1) {
      return NextResponse.json(
        { success: false, error: "Parámetros de apuesta inválidos (eventId, selection, stake > 0, odds > 1)." },
        { status: 400 },
      );
    }

    // Cloudbet v3 /bets/place (usado aquí) acepta apuestas simples con marketUrl por resultado.
    // El formato de parlay no está soportado por este endpoint; evitamos enviar un payload
    // inválido y pedimos apostar en modo Individuales.
    if (isParlay) {
      return NextResponse.json(
        {
          success: false,
          error:
            "El parlay no está disponible por API en Cloudbet con este endpoint. Cambia a modo Individuales para apostar cada partido.",
        },
        { status: 400 },
      );
    }

    if (!isParlay && !marketUrl.includes("/")) {
      return NextResponse.json(
        { success: false, error: "marketUrl inválido. Formato esperado: deporte.mercado/resultado (p. ej. soccer.match_odds/home)." },
        { status: 400 },
      );
    }

    if (isParlay && legs.some((leg) => !leg.marketUrl || !leg.marketUrl.includes("/"))) {
      return NextResponse.json(
        { success: false, error: "Cada pierna del parlay requiere un marketUrl válido (deporte.mercado/resultado)." },
        { status: 400 },
      );
    }

    const potentialProfit = Number((stake * (odds - 1)).toFixed(2));
    const potentialReturn = Number((stake * odds).toFixed(2));

    if (dryRun) {
      return NextResponse.json({
        success: true,
        mode: "simulation",
        status: "SIMULATED",
        referenceId: crypto.randomUUID(),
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

    // Cloudbet exige un referenceId en formato UUID; los timestamps no son válidos.
    const payload = isParlay
      ? {
          referenceId: crypto.randomUUID(),
          stake: String(stake),
          currency,
          legs: legs.map((l) => ({
            eventId: cleanEventId(l.eventId),
            marketUrl: l.marketUrl,
            price: String(l.odds),
            side: "BACK",
          })),
        }
      : {
          referenceId: crypto.randomUUID(),
          stake: String(stake),
          currency,
          eventId: cleanEventId(eventId),
          marketUrl,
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

    const data = (await res.json().catch(() => ({}))) as CloudbetBetResponse;
    const accepted = res.ok && data?.status === "ACCEPTED";

    if (!accepted) {
      const reason =
        data?.error ||
        data?.message ||
        data?.status ||
        `Cloudbet respondió HTTP ${res.status}`;
      return NextResponse.json(
        {
          success: false,
          mode: "live",
          status: data?.status,
          error: `Cloudbet rechazó la apuesta: ${reason}`,
          raw: data,
        },
        { status: 200 },
      );
    }

    const acceptedPrice = Number(data.price) || odds;
    return NextResponse.json({
      success: true,
      mode: "live",
      status: data.status,
      referenceId: data.referenceId || crypto.randomUUID(),
      stake,
      odds: acceptedPrice,
      potentialProfit: Number((stake * (acceptedPrice - 1)).toFixed(2)),
      potentialReturn: Number((stake * acceptedPrice).toFixed(2)),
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

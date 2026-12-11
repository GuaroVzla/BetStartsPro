import { DashboardLoader } from "@/components/DashboardLoader";

// Página estática: el tablero se hidrata en el navegador desde /api/matches.
// En el plan Free del Worker no hay CPU para hacer SSR del tablero completo.
export default function HomePage() {
  return <DashboardLoader />;
}

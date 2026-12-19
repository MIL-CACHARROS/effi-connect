import { headers } from "next/headers";
import { ipDe } from "@/lib/ip";

export const dynamic = "force-dynamic";

// IP desde donde está conectado ahora quien abre el panel (para el botón «Usar la IP de donde estoy ahora»).
export async function GET() {
  return Response.json({ ip: ipDe(await headers()) }, { headers: { "Cache-Control": "no-store" } });
}

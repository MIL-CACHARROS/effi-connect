"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { diaCorto, dinero, entero, pct } from "@/lib/formato";
import { Panel, TablaScroll, Vacio } from "@/components/ui";

type Nota = "subir" | "dejar" | "mejorar" | "apagar" | "faltan_datos";
type Red = "meta" | "tiktok" | "google";
export type Calificacion = {
  desde: string; hasta: string;
  anuncios: { anuncio_id: string; anuncio: string | null; campana: string | null; red: Red; activo: boolean; nota: Nota; motivo: string; gasto: number | null; pedidos: number;
    entregados: number; devueltos: number; pct_devolucion: number | null; pauta_pedido: number | null; tope: number | null; gana_pedido: number | null }[];
  redes: { red: Red; conectada: boolean; gasto: number | null; pedidos: number; entregados: number; devueltos: number; venta: number }[];
};

const NOTAS: Record<Nota, [string, string]> = {
  subir: ["🟢 Subir", "text-green"], dejar: ["🔵 Dejar", ""], mejorar: ["🟠 Mejorar", "text-amber"], apagar: ["🔴 Apagar", "text-red"], faltan_datos: ["⚪ Faltan datos", "text-muted"],
};
const MOTIVOS: Record<string, string> = {
  gana_bien: "Gana bien. Súbele de a poco y mira si sigue igual.",
  gana_poco: "Gana, pero con poco margen. Déjalo como está.",
  devoluciones: "Pierde y le devuelven mucho. Confirma mejor los pedidos antes de despachar.",
  pauta_cara: "Cada pedido te sale muy caro en pauta. Prueba otro video o foto.",
  pierde_antes: "Pierde aun sin contar la pauta. Revisa el precio y las devoluciones.",
  sin_pedidos: "Gastó y no trajo pedidos.",
  pocos: "Tiene muy pocos pedidos terminados para saber.",
  en_camino: "Muchos pedidos siguen en camino.",
  sin_costo: "Pon el costo del producto en la pestaña Productos.",
  sin_gasto: "Falta saber cuánto gastó. Conecta la red en Configuración.",
  llenando: "Todavía estamos trayendo los pedidos de Lucid Bot.",
};
const REDES: Record<Red, string> = { meta: "Facebook e Instagram", tiktok: "TikTok", google: "Google" };

export function CalificarAnuncios({ cuenta }: { cuenta: string }) {
  const [c, setC] = useState<Calificacion | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    createClient().rpc("app_calificar_anuncios").then(({ data, error }) => { if (vivo) { setC(data as Calificacion | null); setError(error?.message ?? null); } });
    return () => { vivo = false; };
  }, []);
  if (error) return <p className="text-sm text-red mb-3">{error}</p>;
  return c ? <Tablas c={c} cuenta={cuenta} /> : <p className="text-sm text-muted mb-3">Calificando tus anuncios…</p>;
}

export function Tablas({ c, cuenta }: { c: Calificacion; cuenta: string }) {
  const plata = (v: unknown) => dinero(v, cuenta);
  return (
    <div className="space-y-3 mb-3">
      <Panel titulo="Qué hacer con cada anuncio"
        detalle={`Pedidos del ${diaCorto(c.desde)} al ${diaCorto(c.hasta)}. Los últimos 10 días no cuentan porque siguen en camino. Son consejos: aquí no se cambia nada de tus campañas.`}>
        {c.anuncios.length ? (
          <TablaScroll>
            <thead><tr><th>Anuncio</th><th>Qué hacer</th><th className="text-right">Pauta por pedido</th><th className="text-right">Máximo sin perder</th><th className="text-right">Te queda por pedido</th><th className="text-right">Pedidos</th><th className="text-right">Devolución</th></tr></thead>
            <tbody>
              {c.anuncios.map((a) => (
                <tr key={a.anuncio_id}>
                  <td className="max-w-[9.5rem] sm:max-w-[16rem]"><span className="block truncate font-medium" title={a.anuncio ?? a.anuncio_id}>{a.anuncio ?? `Anuncio ${a.anuncio_id}`}</span>
                    <span className="block truncate text-xs text-muted">{REDES[a.red]}{a.gasto != null && !a.activo ? " · apagado" : ""}</span></td>
                  <td><span className={`font-semibold ${NOTAS[a.nota][1]}`}>{NOTAS[a.nota][0]}</span><span className="block w-44 sm:w-60 text-xs text-muted" style={{ whiteSpace: "normal" }}>{MOTIVOS[a.motivo]}</span></td>
                  <td className="text-right num">{plata(a.pauta_pedido)}</td><td className="text-right num">{plata(a.tope)}</td>
                  <td className={`text-right num font-semibold ${Number(a.gana_pedido) < 0 ? "text-red" : ""}`}>{plata(a.gana_pedido)}</td>
                  <td className="text-right num">{entero(a.pedidos)}</td><td className="text-right num">{pct(a.pct_devolucion, 0)}</td>
                </tr>
              ))}
            </tbody>
          </TablaScroll>
        ) : <Vacio>Todavía no hay anuncios para calificar.</Vacio>}
      </Panel>
      <Panel titulo="Tus redes juntas" detalle="Las mismas fechas de la calificación.">
        <TablaScroll>
          <thead><tr><th>Red</th><th className="text-right">Gasto</th><th className="text-right">Pedidos</th><th className="text-right">Entregados</th><th className="text-right">Devueltos</th><th className="text-right">Venta neta</th></tr></thead>
          <tbody>
            {c.redes.map((r) => (
              <tr key={r.red}><td className="font-medium">{REDES[r.red]}{!r.conectada && <span className="block text-xs text-muted font-normal">Sin conectar</span>}</td>
                <td className="text-right num">{plata(r.gasto)}</td><td className="text-right num">{entero(r.pedidos)}</td><td className="text-right num">{entero(r.entregados)}</td>
                <td className="text-right num">{entero(r.devueltos)}</td><td className="text-right num">{plata(r.venta)}</td></tr>
            ))}
          </tbody>
        </TablaScroll>
      </Panel>
    </div>
  );
}

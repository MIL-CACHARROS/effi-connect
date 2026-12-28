"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { dinero, entero } from "@/lib/formato";
import { Panel } from "@/components/ui";

// 🎯 La meta del mes por internet: venta entregada menos fletes (ya sin devoluciones) y cuánta pauta se puede gastar.
// Es siempre la del mes actual, sin importar las fechas de la pantalla. La misma cuenta va en el informe de Telegram.
export type DatosMeta = { meta: number | null; meta_pauta: number | null; dia: number; dias: number; neto: number; pauta: number | null; entregados: number; en_camino: number };

const CAMPO = "w-full min-w-0 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60";
const soloNumeros = (t: string) => t.replace(/\D/g, "");
const conPuntos = (t: string) => (t ? entero(Number(t)) : "");

function Barra({ pct, malo }: { pct: number; malo?: boolean }) {
  return <div className="my-2 h-2 rounded-full bg-panel-2"><div className={`h-2 rounded-full ${malo ? "bg-red" : "bg-green"}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></div>;
}

export function MetaInternet({ datos: d, cuenta }: { datos: DatosMeta; cuenta: string }) {
  const router = useRouter();
  const lista = !!d.meta && !!d.meta_pauta;
  const [editar, setEditar] = useState(!lista);
  const [venta, setVenta] = useState(String(d.meta ?? "")), [pauta, setPauta] = useState(String(d.meta_pauta ?? ""));
  const [ocupado, setOcupado] = useState(false), [error, setError] = useState<string | null>(null);
  const plata = (v: number) => dinero(Math.round(v), cuenta);

  async function guardar() {
    setOcupado(true); setError(null);
    const { error } = await createClient().rpc("app_guardar_internet_meta", { p_venta_neta: Number(venta), p_pauta: Number(pauta) });
    setOcupado(false);
    if (error) return setError(error.message);
    setEditar(false); router.refresh();
  }

  const meta = d.meta ?? 0, tope = d.meta_pauta ?? 0, falta = meta - d.neto, quedan = d.dias - d.dia, cierre = (d.neto / d.dia) * d.dias;
  return (
    <div className="mb-4">
      <Panel titulo="🎯 Tu meta de este mes" detalle="Venta entregada menos fletes, ya sin devoluciones. El costo del producto se resta aparte, en «Te queda».">
        {lista && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <p className="text-sm">Llevas <b className="num">{plata(d.neto)}</b> de <span className="num">{plata(meta)}</span></p>
              <Barra pct={(d.neto / meta) * 100} />
              {falta <= 0 ? <p className="text-sm text-green">¡Meta cumplida!</p> : (
                <ul className="space-y-0.5 text-sm text-muted">
                  <li>{quedan ? <>Faltan <span className="num">{plata(falta)}</span>: <span className="num">{plata(falta / quedan)}</span> por día</> : <>Faltaron <span className="num">{plata(falta)}</span></>}</li>
                  {quedan > 0 && <li className={cierre >= meta ? "text-green" : "text-amber"}>A este ritmo cierras el mes en <span className="num">{plata(cierre)}</span></li>}
                  {d.entregados > 0 && d.neto > 0 && <li>Son unos {entero(Math.ceil(meta / (d.neto / d.entregados)))} pedidos entregados. Llevas {entero(d.entregados)}{d.en_camino ? ` y ${entero(d.en_camino)} sin terminar` : ""}</li>}
                </ul>
              )}
            </div>
            <div>
              <p className="text-sm">Pauta: <b className="num">{d.pauta == null ? "sin datos" : plata(d.pauta)}</b> de <span className="num">{plata(tope)}</span></p>
              <Barra pct={((d.pauta ?? 0) / tope) * 100} malo={(d.pauta ?? 0) > tope} />
              <ul className="space-y-0.5 text-sm text-muted">
                {d.pauta != null && d.pauta > tope && <li className="text-red">Vas <span className="num">{plata(d.pauta - tope)}</span> por encima</li>}
                {!!d.pauta && <li>Por cada $1.000 de pauta te entran <span className="num">{plata((d.neto / d.pauta) * 1000)}</span>. La meta pide <span className="num">{plata((meta / tope) * 1000)}</span></li>}
              </ul>
            </div>
          </div>
        )}
        {editar ? (
          <form onSubmit={(e) => { e.preventDefault(); guardar(); }} className={`grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end ${lista ? "mt-4" : ""}`}>
            <label className="text-sm">Venta neta del mes<input inputMode="numeric" value={conPuntos(venta)} onChange={(e) => setVenta(soloNumeros(e.target.value))} className={`${CAMPO} mt-1`} /></label>
            <label className="text-sm">Pauta del mes<input inputMode="numeric" value={conPuntos(pauta)} onChange={(e) => setPauta(soloNumeros(e.target.value))} className={`${CAMPO} mt-1`} /></label>
            <button type="submit" disabled={ocupado || !Number(venta) || !Number(pauta)} className="btn-primary rounded-full px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{ocupado ? "Guardando…" : "Guardar meta"}</button>
          </form>
        ) : <button type="button" onClick={() => setEditar(true)} className="mt-3 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text">Cambiar meta</button>}
        {error && <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
      </Panel>
    </div>
  );
}

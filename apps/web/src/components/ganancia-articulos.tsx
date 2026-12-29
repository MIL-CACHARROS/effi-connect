"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { entero, haceCuanto, pct } from "@/lib/formato";
import { Kpi, Panel, TablaScroll, Vacio } from "@/components/ui";

// Ganancia de las sucursales físicas (RPC app_ganancia_articulos): resumen por sucursal y los artículos que hay que revisar.
type Estado = "pierde" | "sin_costo" | "dudoso";
type Sucursal = { sucursal: number; nombre: string; internet: boolean; venta: number; venta_con_costo: number; costo: number | null; ganancia: number | null; venta_sin_costo: number; venta_dudosa: number; perdida: number };
type Articulo = { estado: Estado; id: number; nombre: string; referencia: string | null; sucursal: string; unidades: number; venta: number; precio: number; costo_unidad: number | null; ganancia: number | null };
export type DatosGanancia = { calculado_en?: string; mes: string; dias: number; devoluciones: number | null; sucursales: Sucursal[]; conteos: Record<Estado | "gana", number>; articulos: Articulo[] };

const plata = (v: number | null) => (v == null ? "—" : `${v < 0 ? "-" : ""}$${entero(Math.abs(Math.round(v)))}`);
const CAMPO = "rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm outline-none focus:border-blue min-w-0";
const NOMBRE: Record<Estado, string> = { pierde: "Se venden sin ganar", sin_costo: "Sin costo en Effi", dudoso: "Costo para revisar" };
const DETALLE: Record<Estado, string> = {
  pierde: "Se vendieron por igual o menos de lo que cuestan con IVA. Primero los que más plata pierden.",
  sin_costo: "Effi no tiene su costo, así que no se sabe si dejan ganancia. Primero los que más venden.",
  dudoso: "Su costo es más de 3 veces el precio, o menos del 3 %. Puede estar mal escrito o ser el de la caja completa. No se suman a la ganancia.",
};
const nombreMes = (m: string) => new Date(`${m}T12:00:00Z`).toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "UTC" });

export function GananciaArticulos({ datos: d, cuentas, cuenta, mes, meses }: { datos: DatosGanancia; cuentas: { slug: string; nombre: string }[]; cuenta: string; mes: string; meses: string[] }) {
  const router = useRouter();
  const [estado, setEstado] = useState<Estado>("pierde"), [q, setQ] = useState(""), [suc, setSuc] = useState("");
  const ir = (c: string, m: string) => router.push(`/ganancia?cuenta=${c}&mes=${m}`);
  const fisicas = d.sucursales.filter((s) => !s.internet);
  const suma = (k: "venta" | "venta_con_costo" | "ganancia" | "venta_sin_costo" | "venta_dudosa" | "perdida") => fisicas.reduce((t, s) => t + Number(s[k] ?? 0), 0);
  const venta = suma("venta"), conCosto = suma("venta_con_costo"), sinCosto = suma("venta_sin_costo");
  const f = q.trim().toLowerCase();
  const filas = d.articulos.filter((a) => a.estado === estado && (!suc || a.sucursal === suc) && (!f || a.nombre.toLowerCase().includes(f) || (a.referencia ?? "").toLowerCase().includes(f) || String(a.id) === f));
  return (
    <>
      <section className="card mb-4 flex flex-wrap items-end gap-3 p-4">
        <label className="grid gap-1 text-xs text-muted">Empresa<select value={cuenta} onChange={(e) => ir(e.target.value, mes)} className={CAMPO}>{cuentas.map((c) => <option key={c.slug} value={c.slug}>{c.nombre}</option>)}</select></label>
        <label className="grid gap-1 text-xs text-muted">Mes<select value={mes} onChange={(e) => ir(cuenta, e.target.value)} className={CAMPO}>{meses.map((m) => <option key={m} value={m}>{nombreMes(m)}</option>)}</select></label>
        <p className="text-xs text-muted">{entero(d.dias)} días contados{d.calculado_en && <span suppressHydrationWarning> · calculado {haceCuanto(d.calculado_en)}</span>}</p>
      </section>
      {!d.sucursales.length ? <Vacio>El panel no tiene guardadas las ventas por artículo de este mes.</Vacio> : (
        <>
          <section className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi etiqueta="Ganancia comprobada" valor={conCosto ? plata(suma("ganancia")) : "—"} nota={conCosto ? `${pct(suma("ganancia") / conCosto)} sobre ${plata(conCosto)} de venta con costo` : "Ningún artículo tiene costo en Effi"} acento />
            <Kpi etiqueta="Venta sin costo" valor={plata(sinCosto)} nota={`${pct(venta ? sinCosto / venta : 0)} de lo vendido: no se sabe si gana`} />
            <Kpi etiqueta="Vendido sin ganar" valor={plata(suma("perdida"))} nota={`${entero(d.conteos.pierde)} artículos por debajo de su costo`} />
            <Kpi etiqueta="Devoluciones del mes" valor={plata(d.devoluciones)} nota="De toda la empresa. No están restadas: Effi no dice de qué artículo son" />
          </section>
          <Panel titulo="Por sucursal" className="mb-4">
            <TablaScroll>
              <thead><tr><th>Sucursal</th><th>Venta con IVA</th><th>Costo con IVA</th><th>Ganancia</th><th>%</th><th>Venta sin costo</th><th>Costo para revisar</th></tr></thead>
              <tbody>
                {d.sucursales.map((s) => (
                  <tr key={s.sucursal}>
                    <td>{s.nombre}</td><td className="num">{plata(s.venta)}</td>
                    {s.internet ? <td colSpan={5} className="text-muted">Se calcula aparte, con fletes, devoluciones y pauta</td> : (
                      <><td className="num">{plata(s.costo)}</td><td className="num font-semibold">{plata(s.ganancia)}</td><td className="num">{s.venta_con_costo ? pct(Number(s.ganancia) / s.venta_con_costo) : "—"}</td><td className="num">{plata(s.venta_sin_costo)}</td><td className="num">{plata(s.venta_dudosa)}</td></>
                    )}
                  </tr>
                ))}
              </tbody>
            </TablaScroll>
            <p className="mt-3 text-xs text-muted">La ganancia y su porcentaje salen solo de lo que tiene costo. El porcentaje es sobre el precio de venta, como en Effi.</p>
          </Panel>
          <Panel titulo="Artículos para revisar" detalle={DETALLE[estado]}>
            <div className="mb-3 flex flex-wrap gap-2">
              {(Object.keys(NOMBRE) as Estado[]).map((e) => (
                <button key={e} onClick={() => setEstado(e)} aria-pressed={estado === e} className={`whitespace-nowrap rounded-full border px-3.5 py-1.5 text-sm ${estado === e ? "border-blue bg-blue/15 text-text font-medium" : "border-line text-muted hover:text-text"}`}>
                  {NOMBRE[e]} <span className="num">{entero(d.conteos[e])}</span>
                </button>
              ))}
            </div>
            <div className="mb-3 flex flex-wrap gap-2">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Artículo, referencia o ID" aria-label="Buscar artículo" className={CAMPO} />
              <select value={suc} onChange={(e) => setSuc(e.target.value)} aria-label="Sucursal" className={CAMPO}><option value="">Todas las sucursales</option>{fisicas.map((s) => <option key={s.sucursal}>{s.nombre}</option>)}</select>
            </div>
            {!filas.length ? <Vacio>Ningún artículo aquí.</Vacio> : (
              <TablaScroll>
                <thead><tr><th>Artículo</th><th>Sucursal</th><th>Unidades</th><th>Precio con IVA</th><th>Costo con IVA</th>{estado === "pierde" ? <th>Perdió</th> : <th>Vendido</th>}</tr></thead>
                <tbody>
                  {filas.map((a) => (
                    <tr key={`${a.id}-${a.sucursal}`}>
                      <td className="min-w-[12rem] max-w-[20rem] whitespace-normal!">{a.nombre}<span className="block text-xs text-muted">ID {a.id}</span></td><td>{a.sucursal}</td>
                      <td className="num">{entero(a.unidades)}</td><td className="num">{plata(a.precio)}</td><td className="num">{plata(a.costo_unidad)}</td>
                      <td className="num font-semibold">{estado === "pierde" ? plata(a.ganancia == null ? null : -a.ganancia) : plata(a.venta)}</td>
                    </tr>
                  ))}
                </tbody>
              </TablaScroll>
            )}
            {d.conteos[estado] > 100 && <p className="mt-3 text-xs text-muted">Se muestran los 100 más importantes de {entero(d.conteos[estado])}.</p>}
          </Panel>
        </>
      )}
    </>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Camera, RefreshCw } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

// 📦 Inventario: agotados por bodega, reposición sugerida y ventas y rotación por categoría (RPC inv_tablero).
// El catálogo y las ventas los copia de Effi el servidor cada pocos minutos; aquí se puede pedir una actualización.

type Bodega = { bodega: number | null; nombre_bodega: string; nombre_sucursal?: string; stock: number };
type Agotado = { id: number; referencia: string | null; descripcion: string; categoria: string | null; stock: number; minimo: number | null; en_compras: number | null; u30: number; bodegas: Bodega[] };
type Repo = { id: number; referencia: string | null; descripcion: string; categoria: string | null; stock: number; minimo: number | null; en_compras: number | null; u30: number; sugerido: number; costo: number | null };
type Categoria = { categoria: string; articulos: number; u30: number; t30: number; u90: number; t90: number; stock: number; valor_stock: number; dias_inventario: number | null; quietos: number; agotados: number };
type Tablero = {
  actualizado: { articulos: string | null; ventas: string | null };
  sucursales?: number[] | null;
  resumen: { articulos: number; agotados: number; bajo_minimo: number; valor_stock: number | null; quietos: number };
  agotados: Agotado[]; por_bodega: { bodega: string; agotados: number }[]; reposicion: Repo[]; categorias: Categoria[];
  rapidos: { id: number; descripcion: string; categoria: string | null; u30: number; t30: number; stock: number; dias: number | null }[];
  quietos: { id: number; descripcion: string; categoria: string | null; stock: number; valor: number }[];
};
type Pestana = "agotados" | "reposicion" | "categorias" | "rapidos" | "quietos";

const BOTON = "inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm font-semibold hover:border-blue disabled:opacity-50";
const CAMPO = "rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm outline-none focus:border-blue min-w-0";
const n = (x: number | null | undefined) => (x == null ? "—" : Number(x).toLocaleString("es-CO", { maximumFractionDigits: 0 }));
const fecha = (s: string | null) => (s ? new Date(s).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }) : "todavía no");

async function llamar(cuerpo: Record<string, unknown>): Promise<{ ok: boolean; mensaje?: string; listo?: boolean; pagina?: number; total_paginas?: number }> {
  const { data } = await createClient().auth.getSession();
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/compras`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify(cuerpo),
    });
    return await res.json().catch(() => ({ ok: false, mensaje: `El servidor respondió ${res.status}` }));
  } catch {
    return { ok: false, mensaje: "No hubo conexión con el servidor." };
  }
}

function Tabla({ cabeza, children }: { cabeza: string[]; children: React.ReactNode }) {
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full min-w-[44rem] text-sm">
        <thead className="text-left text-xs text-muted"><tr>{cabeza.map((c, i) => <th key={c} className={`p-2 ${i > 1 ? "text-right" : ""}`}>{c}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Inventario({ cuentas, conCompras }: { cuentas: { slug: string; nombre: string }[]; conCompras: boolean }) {
  const [cuenta, setCuenta] = useState(cuentas[0]?.slug ?? "");
  const [cobertura, setCobertura] = useState(30);
  const [t, setT] = useState<Tablero | null>(null);
  const [pestana, setPestana] = useState<Pestana>("agotados");
  const [cargando, setCargando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filtro, setFiltro] = useState("");

  const cargar = useCallback(async () => {
    if (!cuenta) return;
    const { data, error } = await createClient().rpc("inv_tablero", { p_cuenta: cuenta, p_cobertura: cobertura });
    if (error) setError(error.message); else { setError(null); setT(data as Tablero); }
  }, [cuenta, cobertura]);
  useEffect(() => { cargar(); }, [cargar]);

  async function actualizar() {
    setError(null);
    if (!t?.resumen.articulos) {
      for (let i = 0; i < 100; i++) {
        const r = await llamar({ accion: "sincronizar", cuenta });
        if (!r.ok) { setError(r.mensaje ?? "No se pudieron copiar los artículos."); setCargando(null); return; }
        setCargando(`Copiando los artículos de Effi… ${Math.min(100, Math.round(((r.pagina ?? 0) / Math.max(r.total_paginas ?? 1, 1)) * 100))}%`);
        if (r.listo) break;
      }
    }
    setCargando("Trayendo las ventas de los últimos 30 y 90 días…");
    const v = await llamar({ accion: "ventas", cuenta });
    setCargando(null);
    if (!v.ok) setError(v.mensaje ?? "No se pudieron traer las ventas.");
    await cargar();
  }

  const cabecera = (
    <div className="pt-8 mb-5">
      <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">📦 Inventario</h1>
      <p className="text-sm text-muted mt-1.5 max-w-[80ch]">Qué está agotado y en qué bodega, cuánto pedir según lo que vendes, y qué categorías y productos se mueven rápido o se quedan quietos. Los datos se traen de Effi solos cada pocas horas.</p>
    </div>
  );
  if (!cuentas.length) return (<>{cabecera}<p className="card p-4 text-sm">No tienes ninguna cuenta de Effi con el permiso de Inventario.</p></>);

  const f = filtro.trim().toLowerCase();
  const pasa = (x: { descripcion: string; referencia?: string | null; categoria?: string | null }) =>
    !f || x.descripcion.toLowerCase().includes(f) || (x.referencia ?? "").toLowerCase().includes(f) || (x.categoria ?? "").toLowerCase().includes(f);
  const pestanas: [Pestana, string, number | undefined][] = [
    ["agotados", "Agotados", t?.agotados.length], ["reposicion", "Reposición", t?.reposicion.length], ["categorias", "Por categoría", t?.categorias.length],
    ["rapidos", "Se venden rápido", t?.rapidos.length], ["quietos", "Quietos (90 días sin venta)", t?.resumen.quietos],
  ];

  return (
    <>
      {cabecera}
      <section className="card mb-4 flex flex-wrap items-end gap-3 p-4">
        {cuentas.length > 1 && (
          <label className="grid gap-1 text-xs text-muted">Cuenta de Effi
            <select value={cuenta} onChange={(e) => setCuenta(e.target.value)} className={CAMPO}>{cuentas.map((c) => <option key={c.slug} value={c.slug}>{c.nombre}</option>)}</select>
          </label>
        )}
        <label className="grid gap-1 text-xs text-muted">Buscar<input value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Producto, referencia o categoría" className={CAMPO} /></label>
        <button onClick={actualizar} disabled={!!cargando} className={BOTON}><RefreshCw size={14} /> Actualizar desde Effi</button>
        {t && <p className="text-xs text-muted">Artículos: {fecha(t.actualizado.articulos)} · Ventas: {fecha(t.actualizado.ventas)}</p>}
        {t?.sucursales && <p className="text-xs text-muted">El stock es solo el de tus sucursales (las ventas son de toda la empresa).</p>}
      </section>
      {cargando && <p className="card mb-4 p-3 text-sm text-muted">{cargando}</p>}
      {error && <p className="card mb-4 border-l-4 border-l-red p-3 text-sm">{error}</p>}
      {t && !t.actualizado.ventas && !cargando && <p className="card mb-4 border-l-4 border-l-amber p-3 text-sm">Todavía no hay ventas copiadas. Pulsa «Actualizar desde Effi» o espera unos minutos.</p>}

      {t && (
        <>
          <section className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {([["Artículos", t.resumen.articulos], ["Agotados", t.resumen.agotados], ["Bajo el mínimo", t.resumen.bajo_minimo], ["Quietos 90 días", t.resumen.quietos], ["Valor del stock con IVA", t.resumen.valor_stock]] as const).map(([k, v]) => (
              <div key={k} className="card p-3"><p className="text-xs text-muted">{k}</p><p className="num text-xl font-semibold">{k === "Valor del stock con IVA" ? `$${n(v)}` : n(v)}</p></div>
            ))}
          </section>
          <div className="mb-3 flex flex-wrap gap-2">
            {pestanas.map(([id, nombre, cuantos]) => (
              <button key={id} onClick={() => setPestana(id)} aria-pressed={pestana === id}
                className={`whitespace-nowrap rounded-full border px-3.5 py-1.5 text-sm ${pestana === id ? "border-blue bg-blue/15 text-text font-medium" : "border-line text-muted hover:text-text"}`}>
                {nombre}{cuantos != null && <span className="num"> {n(cuantos)}</span>}
              </button>
            ))}
          </div>

          {pestana === "agotados" && (
            <>
              {t.por_bodega.length > 0 && (
                <p className="mb-3 text-sm">Productos en 0 por bodega: {t.por_bodega.map((b) => <span key={b.bodega} className="mr-2 inline-block rounded-full bg-red/10 px-2 py-0.5 text-xs">{b.bodega}: <b className="num">{n(b.agotados)}</b></span>)}</p>
              )}
              <Tabla cabeza={["Producto", "Categoría", "Stock", "Mínimo", "Ya pedido", "Vendió 30 d", "Bodegas"]}>
                {t.agotados.filter(pasa).map((a) => (
                  <tr key={a.id} className="border-t border-line align-top">
                    <td className="p-2">{a.descripcion}{a.referencia && <span className="text-xs text-muted"> · {a.referencia}</span>}</td>
                    <td className="p-2 text-xs text-muted">{a.categoria ?? "—"}</td>
                    <td className={`p-2 text-right num ${a.stock <= 0 ? "text-red font-semibold" : "text-amber"}`}>{n(a.stock)}</td>
                    <td className="p-2 text-right num">{n(a.minimo)}</td>
                    <td className="p-2 text-right num">{n(a.en_compras)}</td>
                    <td className="p-2 text-right num">{n(a.u30)}</td>
                    <td className="p-2 text-right text-xs">{a.bodegas.map((b) => <span key={`${b.bodega}`} className={`block ${b.stock <= 0 ? "text-red" : ""}`}>{b.nombre_bodega || `Bodega ${b.bodega}`}: {n(b.stock)}</span>)}</td>
                  </tr>
                ))}
              </Tabla>
            </>
          )}

          {pestana === "reposicion" && (
            <>
              <div className="card mb-3 flex flex-wrap items-center gap-3 p-3 text-sm">
                <label className="flex items-center gap-1">Pedir para
                  <select value={cobertura} onChange={(e) => setCobertura(Number(e.target.value))} className={CAMPO}>{[15, 30, 45, 60, 90].map((d) => <option key={d} value={d}>{d} días</option>)}</select>
                  de venta</label>
                {conCompras && (
                  <>
                    <Link href="/compras" className={BOTON}><Camera size={14} /> Pedir con foto del proveedor</Link>
                    <Link href="/compras?modo=estante" className={BOTON}><Camera size={14} /> Pedir con foto del estante</Link>
                  </>
                )}
              </div>
              <Tabla cabeza={["Producto", "Categoría", "Stock", "Ya pedido", "Vendió 30 d", "Sugerido", "Costo con IVA"]}>
                {t.reposicion.filter(pasa).map((a) => (
                  <tr key={a.id} className="border-t border-line">
                    <td className="p-2">{a.descripcion}{a.referencia && <span className="text-xs text-muted"> · {a.referencia}</span>}</td>
                    <td className="p-2 text-xs text-muted">{a.categoria ?? "—"}</td>
                    <td className="p-2 text-right num">{n(a.stock)}</td>
                    <td className="p-2 text-right num">{n(a.en_compras)}</td>
                    <td className="p-2 text-right num">{n(a.u30)}</td>
                    <td className="p-2 text-right num font-semibold">{n(a.sugerido)}</td>
                    <td className="p-2 text-right num">{a.costo != null ? `$${n(a.costo * a.sugerido)}` : "—"}</td>
                  </tr>
                ))}
              </Tabla>
            </>
          )}

          {pestana === "categorias" && (
            <Tabla cabeza={["Categoría", "Artículos", "Unidades 30 d", "Ventas 30 d con IVA", "Ventas 90 d con IVA", "Stock", "Días de inventario", "Agotados", "Quietos"]}>
              {t.categorias.filter((c) => !f || c.categoria.toLowerCase().includes(f)).map((c) => (
                <tr key={c.categoria} className="border-t border-line">
                  <td className="p-2">{c.categoria}</td>
                  <td className="p-2 num">{n(c.articulos)}</td>
                  <td className="p-2 text-right num">{n(c.u30)}</td>
                  <td className="p-2 text-right num">${n(c.t30)}</td>
                  <td className="p-2 text-right num">${n(c.t90)}</td>
                  <td className="p-2 text-right num">{n(c.stock)}</td>
                  <td className={`p-2 text-right num ${c.dias_inventario != null && c.dias_inventario > 120 ? "text-amber" : ""}`}>{c.dias_inventario == null ? "sin ventas" : n(c.dias_inventario)}</td>
                  <td className="p-2 text-right num">{n(c.agotados)}</td>
                  <td className="p-2 text-right num">{n(c.quietos)}</td>
                </tr>
              ))}
            </Tabla>
          )}

          {pestana === "rapidos" && (
            <Tabla cabeza={["Producto", "Categoría", "Unidades 30 d", "Ventas 30 d con IVA", "Stock", "Le alcanza (días)"]}>
              {t.rapidos.filter(pasa).map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td className="p-2">{a.descripcion}</td><td className="p-2 text-xs text-muted">{a.categoria ?? "—"}</td>
                  <td className="p-2 text-right num">{n(a.u30)}</td><td className="p-2 text-right num">${n(a.t30)}</td>
                  <td className="p-2 text-right num">{n(a.stock)}</td>
                  <td className={`p-2 text-right num ${a.dias != null && a.dias < 15 ? "text-red font-semibold" : ""}`}>{n(a.dias)}</td>
                </tr>
              ))}
            </Tabla>
          )}

          {pestana === "quietos" && (
            <Tabla cabeza={["Producto", "Categoría", "Stock", "Valor con IVA"]}>
              {t.quietos.filter(pasa).map((a) => (
                <tr key={a.id} className="border-t border-line">
                  <td className="p-2">{a.descripcion}</td><td className="p-2 text-xs text-muted">{a.categoria ?? "—"}</td>
                  <td className="p-2 text-right num">{n(a.stock)}</td><td className="p-2 text-right num">${n(a.valor)}</td>
                </tr>
              ))}
            </Tabla>
          )}
        </>
      )}
    </>
  );
}

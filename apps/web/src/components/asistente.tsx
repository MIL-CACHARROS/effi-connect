"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { dinero, entero, haceCuanto, pct } from "@/lib/formato";
import { Mascota } from "./mascota";
import { GananciaCorta, type GananciaLista } from "./pedidos-ganancia";

// 🤖 Asistente del negocio (dentro de la pestaña flotante): metas del mes (empresa, sucursal, categoría, marca), lo que se debe a proveedores y avisos
// del día. Las cifras son los indicadores que Effi ya calcula (función asistente, cada 30 min).

type Serie = { categorias: string[]; series: { id: number; nombre: string; datos: number[] }[] };
type Bloques = {
  ventas?: { kpis?: { ventas?: number }; kpis_anterior?: { ventas?: number }; _actualizado: string };
  cartera?: {
    permisos?: { cxp?: boolean } | null; kpis?: { cxp_total?: number; cxp_vencida?: number; pct_cxp_vencida?: number; cxp_documentos?: number };
    acreedores?: { categorias: string[]; valores: number[] } | null; flujo_esperado?: Serie | null; _actualizado: string;
  };
  inventario?: { kpis?: { bajo_minimo?: number }; bajo_stock_minimo?: { total: number | null; filas: { nombre: string; stock_actual: number; stock_minimo: number; faltante: number }[] }; _actualizado: string };
  alertas?: { alertas?: { clave: string; titulo: string; cantidad: number; valor: number | null; nivel: string }[]; _actualizado: string };
};
export type ResumenAsistente = {
  cuenta: string; hoy: string; mes: string; puede_meta: boolean; limitado: boolean; dias_contados: number; bloques: Bloques;
  metas: MetaFila[]; opciones: { sucursales: Opcion[]; categorias: Opcion[]; marcas: Opcion[] } | null;
};
type Cuenta = { cuenta: string; nombre: string };

const NIVEL: Record<string, string> = { critico: "var(--red)", alerta: "var(--amber)" };

// Cuenta de avisos para el número de la pestaña: alertas críticas de Effi.
export const avisosCriticos = (r: ResumenAsistente | null) => (r?.bloques.alertas?.alertas ?? []).filter((a) => a.nivel === "critico").length;

export function useAsistente(activo: boolean, abierto: boolean) {
  const [cuentas, setCuentas] = useState<Cuenta[] | null>(null);
  const [cuenta, setCuenta] = useState<string | null>(null);
  const [resumen, setResumen] = useState<ResumenAsistente | null>(null);
  const [ganancia, setGanancia] = useState<GananciaLista>(null);
  const cargar = useCallback(async () => {
    if (!activo || document.visibilityState === "hidden") return;
    const sb = createClient();
    let lista = cuentas;
    if (!lista) {
      const { data } = await sb.rpc("asis_cuentas");
      lista = (data as Cuenta[] | null) ?? [];
      setCuentas(lista);
    }
    const c = cuenta ?? lista[0]?.cuenta;
    if (!c) return;
    if (!cuenta) setCuenta(c);
    const [{ data }, g] = await Promise.all([sb.rpc("asis_resumen", { p_cuenta: c }), sb.rpc("app_ganancia_lista")]);
    setResumen((data as ResumenAsistente | null) ?? null);
    if (!g.error) setGanancia(g.data as GananciaLista); // solo el dueño; a los demás les llega vacío
  }, [activo, cuentas, cuenta]);
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, abierto ? 60_000 : 300_000);
    return () => clearInterval(t);
  }, [abierto, cargar]);
  return { cuentas, cuenta, setCuenta: (c: string) => { setResumen(null); setCuenta(c); }, resumen, ganancia, recargar: cargar };
}

export function Asistente({ cuentas, cuenta, setCuenta, resumen, ganancia, recargar, cerrar }: ReturnType<typeof useAsistente> & { cerrar: () => void }) {
  if (!cuentas) return <Cargando />;
  if (!cuentas.length) return <p className="py-6 text-center text-sm text-muted">No tienes tiendas con el asistente.</p>;
  return (
    <div className="space-y-3">
      {cuentas.length > 1 && (
        <select value={cuenta ?? ""} onChange={(e) => setCuenta(e.target.value)} className="w-full rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm">
          {cuentas.map((c) => <option key={c.cuenta} value={c.cuenta}>{c.nombre}</option>)}
        </select>
      )}
      {ganancia && <GananciaCorta lista={ganancia} cerrar={cerrar} />}
      {!resumen ? <Cargando /> : !Object.keys(resumen.bloques).length ? (
        <div className="card flex items-center gap-3 p-3 text-sm text-muted"><Mascota estado="esperando" alto={56} /><p>Estoy trayendo las cifras de Effi por primera vez. Vuelve en unos minutos.</p></div>
      ) : (
        <>
          <Metas r={resumen} recargar={recargar} />
          <Proveedores r={resumen} />
          <Avisos r={resumen} cerrar={cerrar} />
          <p className="text-center text-[11px] text-muted">Cifras de Effi · actualizadas {haceCuanto(resumen.bloques.ventas?._actualizado ?? resumen.bloques.cartera?._actualizado)}</p>
        </>
      )}
    </div>
  );
}

function Cargando() {
  return <div className="py-8 text-center text-sm text-muted"><Mascota estado="corriendo" alto={56} /><p className="mt-2">Cargando…</p></div>;
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="card p-3">
      <div className="mb-2 text-sm font-semibold">{titulo}</div>
      {children}
    </div>
  );
}

type MetaFila = {
  id: number; meta: number; vendido: number; con_iva: boolean;
  sucursal: number | null; nombre_sucursal: string | null; categoria: number | null; nombre_categoria: string | null; marca: number | null; nombre_marca: string | null;
};
type Opcion = { id: number; nombre: string };

const nombreMeta = (m: MetaFila) =>
  [m.sucursal != null ? m.nombre_sucursal ?? `Sucursal ${m.sucursal}` : null, m.categoria != null ? m.nombre_categoria ?? "Categoría" : null,
    m.marca != null ? `Marca ${m.nombre_marca ?? ""}`.trim() : null].filter(Boolean).join(" · ") || "Toda la empresa";

function Metas({ r, recargar }: { r: ResumenAsistente; recargar: () => void }) {
  const [nueva, setNueva] = useState(false);
  const hoy = new Date(`${r.hoy}T12:00:00Z`);
  const dia = hoy.getUTCDate();
  const diasMes = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() + 1, 0)).getUTCDate();
  const quedan = diasMes - dia + 1; // hoy cuenta como día para vender
  const ritmo = (v: number) => (v / dia) * diasMes;
  const d = (v: number) => dinero(v, r.cuenta);
  const vendido = Number(r.bloques.ventas?.kpis?.ventas ?? 0);
  const anterior = Number(r.bloques.ventas?.kpis_anterior?.ventas ?? 0);
  const metas = r.metas ?? [];
  const hayEmpresa = metas.some((m) => m.sucursal == null && m.categoria == null && m.marca == null);
  const porArticulo = metas.some((m) => !m.con_iva);
  const nombreMes = new Intl.DateTimeFormat("es-CO", { month: "long", timeZone: "UTC" }).format(hoy);
  return (
    <Seccion titulo={`🎯 Metas de ${nombreMes}`}>
      {!r.limitado && (
        <div className="mb-2.5">
          <div className="text-xs text-muted">Toda la empresa lleva vendido</div>
          <div className="num text-xl font-semibold">{d(vendido)}</div>
          {anterior > 0 && (
            <div className={`text-[11px] ${vendido >= anterior ? "text-green" : "text-red"}`}>
              {vendido >= anterior ? "▲" : "▼"} {pct(Math.abs(vendido / anterior - 1))} frente a los {dia} días anteriores
            </div>
          )}
          {!hayEmpresa && <p className="mt-1 text-xs">A este ritmo cierra el mes en <b className="num">{d(ritmo(vendido))}</b>.</p>}
        </div>
      )}
      {porArticulo && r.dias_contados < dia && (
        <p className="mb-2 rounded-lg bg-amber/10 px-2.5 py-1.5 text-[11px] text-amber">
          Estoy contando las ventas de todos los artículos: van {r.dias_contados} de {dia} días. Las metas por categoría o marca suben mientras termino.
        </p>
      )}
      <div className="space-y-2">
        {metas.map((m) => {
          const meta = Number(m.meta), v = Number(m.vendido), falta = Math.max(meta - v, 0), proy = ritmo(v), atrasada = proy < meta;
          return (
            <div key={m.id} className={`rounded-lg border p-2.5 ${atrasada ? "border-red/40" : "border-green/40"}`}>
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-semibold">{nombreMeta(m)}</span>
                <span className="shrink-0 rounded-full bg-tint/[0.06] px-1.5 py-0.5 text-[10px] text-muted">{m.con_iva ? "con IVA" : "sin IVA"}</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-tint/10">
                <div className={`h-full rounded-full ${atrasada ? "bg-red" : "bg-green"}`} style={{ width: `${Math.min(v / meta, 1) * 100}%` }} />
              </div>
              <div className="mt-1 flex justify-between text-[11px] text-muted"><span>Llevas {d(v)} ({pct(v / meta, 0)})</span><span>Meta {d(meta)}</span></div>
              {falta > 0
                ? <p className="mt-1 text-[11px]">Te falta <b className="num text-red">{d(falta)}</b> · por día <b className="num">{d(falta / quedan)}</b></p>
                : <p className="mt-1 flex items-center gap-1.5 text-[11px] text-green"><Mascota estado="saltando" alto={28} /> ¡Meta cumplida!</p>}
              <p className="text-[11px] text-muted">A este ritmo cierras en {d(proy)} ({pct(proy / meta, 0)}){atrasada ? " · hay que vender más" : " · vas bien"}</p>
              {r.puede_meta && (
                <button onClick={async () => { await createClient().rpc("asis_borrar_meta", { p_id: m.id }); recargar(); }}
                  className="mt-1 text-[11px] text-muted hover:text-red">Quitar esta meta</button>
              )}
            </div>
          );
        })}
        {!metas.length && <p className="text-xs text-muted">{r.puede_meta ? "Todavía no hay metas este mes. Agrega la primera." : "El dueño todavía no puso metas para ti este mes."}</p>}
      </div>
      {r.puede_meta && (nueva
        ? <NuevaMeta r={r} listo={() => { setNueva(false); recargar(); }} cancelar={() => setNueva(false)} />
        : <button onClick={() => setNueva(true)} className="btn-primary mt-2.5 w-full py-1.5 text-xs">+ Agregar meta</button>)}
    </Seccion>
  );
}

function NuevaMeta({ r, listo, cancelar }: { r: ResumenAsistente; listo: () => void; cancelar: () => void }) {
  const [suc, setSuc] = useState(""), [cat, setCat] = useState(""), [mar, setMar] = useState(""), [valor, setValor] = useState("");
  const [error, setError] = useState<string | null>(null);
  const o = r.opciones ?? { sucursales: [], categorias: [], marcas: [] };
  async function guardar() {
    const n = Number(valor.replace(/\D/g, ""));
    if (!n) return setError("Escribe la meta en pesos, por ejemplo 50.000.000");
    const { error } = await createClient().rpc("asis_guardar_meta", {
      p_cuenta: r.cuenta, p_meta: n, p_sucursal: suc ? Number(suc) : null, p_categoria: cat ? Number(cat) : null, p_marca: mar ? Number(mar) : null,
    });
    if (error) return setError(error.message);
    listo();
  }
  const sel = "w-full rounded-lg border border-line bg-panel-2 px-2 py-1.5 text-xs";
  return (
    <div className="mt-2.5 space-y-1.5 rounded-lg border border-line p-2.5">
      <select value={suc} onChange={(e) => setSuc(e.target.value)} className={sel}>
        <option value="">Todas las sucursales</option>
        {o.sucursales.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
      </select>
      <select value={cat} onChange={(e) => setCat(e.target.value)} className={sel}>
        <option value="">Todas las categorías</option>
        {o.categorias.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
      </select>
      <select value={mar} onChange={(e) => setMar(e.target.value)} className={sel}>
        <option value="">Todas las marcas</option>
        {o.marcas.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
      </select>
      <input inputMode="numeric" value={valor} placeholder="Meta del mes en pesos"
        onChange={(e) => { const n = e.target.value.replace(/\D/g, ""); setValor(n ? Number(n).toLocaleString("es-CO") : ""); }} className={sel} />
      <p className="text-[10px] text-muted">{cat || mar ? "Con categoría o marca se mide sin IVA (todos los artículos)." : "Empresa o sucursal se mide con IVA, como en Effi."} Si la meta ya existe, se cambia.</p>
      {error && <p className="text-xs text-red">{error}</p>}
      <div className="flex gap-2">
        <button onClick={guardar} className="btn-primary flex-1 py-1.5 text-xs">Guardar meta</button>
        <button onClick={cancelar} className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted">Cancelar</button>
      </div>
    </div>
  );
}

function Proveedores({ r }: { r: ResumenAsistente }) {
  const c = r.bloques.cartera;
  if (!c) return null;
  if (c.permisos && c.permisos.cxp === false) {
    return <Seccion titulo="💸 Lo que debes a proveedores"><p className="text-xs text-muted">El usuario de Effi conectado no tiene permiso de ver las cuentas por pagar.</p></Seccion>;
  }
  const d = (v: unknown) => dinero(v, r.cuenta);
  const porPagar = c.flujo_esperado?.series.find((s) => /pagar/i.test(s.nombre))?.datos ?? [];
  const top = (c.acreedores?.categorias ?? []).map((n, i) => ({ n, v: c.acreedores!.valores[i] })).slice(0, 5);
  return (
    <Seccion titulo="💸 Lo que debes a proveedores">
      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-lg bg-tint/[0.04] p-1.5"><div className="num text-sm font-semibold">{dinero(c.kpis?.cxp_total, r.cuenta, true)}</div><div className="text-[10px] text-muted">Debes en total</div></div>
        <div className="rounded-lg bg-red/10 p-1.5"><div className="num text-sm font-semibold text-red">{dinero(c.kpis?.cxp_vencida, r.cuenta, true)}</div><div className="text-[10px] text-muted">Ya vencido</div></div>
        <div className="rounded-lg bg-amber/10 p-1.5"><div className="num text-sm font-semibold text-amber">{dinero(porPagar[0] ?? 0, r.cuenta, true)}</div><div className="text-[10px] text-muted">Vence esta semana</div></div>
      </div>
      {porPagar.length > 1 && <p className="mt-1.5 text-[11px] text-muted">La otra semana vencen {d(porPagar[1])}.</p>}
      {top.length > 0 && (
        <div className="mt-2.5">
          <div className="text-[11px] text-muted">A quién le debes más</div>
          <ul className="mt-1 space-y-1 text-xs">
            {top.map((t) => (
              <li key={t.n} className="flex justify-between gap-2"><span className="truncate">{t.n}</span><span className="num shrink-0 font-semibold">{d(t.v)}</span></li>
            ))}
          </ul>
        </div>
      )}
    </Seccion>
  );
}

function Avisos({ r, cerrar }: { r: ResumenAsistente; cerrar: () => void }) {
  const alertas = r.bloques.alertas?.alertas ?? [];
  const inv = r.bloques.inventario;
  const bajo = inv?.bajo_stock_minimo;
  const totalBajo = bajo?.total ?? inv?.kpis?.bajo_minimo ?? 0;
  if (!alertas.length && !totalBajo) return <Seccion titulo="🔔 Avisos del día"><p className="flex items-center gap-2 text-xs text-green"><Mascota estado="saludando" alto={32} /> Todo en orden: no hay avisos hoy.</p></Seccion>;
  return (
    <Seccion titulo="🔔 Avisos del día">
      {alertas.some((a) => a.nivel === "critico") && (
        <p className="mb-2 flex items-center gap-2 rounded-lg bg-red/10 px-2.5 py-1.5 text-xs text-red"><Mascota estado="triste" alto={32} /> Hay algo grave que revisar hoy.</p>
      )}
      <ul className="space-y-1.5 text-xs">
        {alertas.map((a) => (
          <li key={a.clave} className="flex items-start gap-2">
            <span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: NIVEL[a.nivel] ?? "var(--muted)" }} />
            <span className="flex-1">{a.titulo}: <b>{entero(a.cantidad)}</b>{a.valor ? <> · {dinero(a.valor, r.cuenta)}</> : null}</span>
          </li>
        ))}
        {totalBajo > 0 && (
          <li className="flex items-start gap-2">
            <span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: "var(--amber)" }} />
            <span className="flex-1">
              <b>{entero(totalBajo)}</b> productos por debajo del mínimo
              {bajo?.filas.length ? <span className="text-muted">, por ejemplo: {bajo.filas.slice(0, 3).map((f) => `${f.nombre} (faltan ${entero(f.faltante)})`).join(", ")}</span> : null}
              . <Link href="/inventario" onClick={cerrar} className="text-blue-2 hover:underline">Ver inventario →</Link>
            </span>
          </li>
        )}
      </ul>
    </Seccion>
  );
}

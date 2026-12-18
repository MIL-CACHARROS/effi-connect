"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { dinero, entero, haceCuanto, pct } from "@/lib/formato";

// 🤖 Asistente del negocio (dentro de la pestaña flotante): meta de ventas del mes, lo que se debe a proveedores y avisos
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
export type ResumenAsistente = { cuenta: string; hoy: string; mes: string; meta: number | null; puede_meta: boolean; bloques: Bloques };
type Cuenta = { cuenta: string; nombre: string };

const NIVEL: Record<string, string> = { critico: "var(--red)", alerta: "var(--amber)" };

// Cuenta de avisos para el número de la pestaña: alertas críticas de Effi.
export const avisosCriticos = (r: ResumenAsistente | null) => (r?.bloques.alertas?.alertas ?? []).filter((a) => a.nivel === "critico").length;

export function useAsistente(activo: boolean, abierto: boolean) {
  const [cuentas, setCuentas] = useState<Cuenta[] | null>(null);
  const [cuenta, setCuenta] = useState<string | null>(null);
  const [resumen, setResumen] = useState<ResumenAsistente | null>(null);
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
    const { data } = await sb.rpc("asis_resumen", { p_cuenta: c });
    setResumen((data as ResumenAsistente | null) ?? null);
  }, [activo, cuentas, cuenta]);
  useEffect(() => {
    cargar();
    const t = setInterval(cargar, abierto ? 60_000 : 300_000);
    return () => clearInterval(t);
  }, [abierto, cargar]);
  return { cuentas, cuenta, setCuenta: (c: string) => { setResumen(null); setCuenta(c); }, resumen, recargar: cargar };
}

export function Asistente({ cuentas, cuenta, setCuenta, resumen, recargar, cerrar }: ReturnType<typeof useAsistente> & { cerrar: () => void }) {
  if (!cuentas) return <p className="py-8 text-center text-sm text-muted">Cargando…</p>;
  if (!cuentas.length) return <p className="py-6 text-center text-sm text-muted">No tienes tiendas con el asistente.</p>;
  return (
    <div className="space-y-3">
      {cuentas.length > 1 && (
        <select value={cuenta ?? ""} onChange={(e) => setCuenta(e.target.value)} className="w-full rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm">
          {cuentas.map((c) => <option key={c.cuenta} value={c.cuenta}>{c.nombre}</option>)}
        </select>
      )}
      {!resumen ? <p className="py-6 text-center text-sm text-muted">Cargando…</p> : !Object.keys(resumen.bloques).length ? (
        <p className="card p-3 text-sm text-muted">Estoy trayendo las cifras de Effi por primera vez. Vuelve en unos minutos (se actualizan cada 30 min).</p>
      ) : (
        <>
          <Meta r={resumen} recargar={recargar} />
          <Proveedores r={resumen} />
          <Avisos r={resumen} cerrar={cerrar} />
          <p className="text-center text-[11px] text-muted">Cifras de Effi · actualizadas {haceCuanto(resumen.bloques.ventas?._actualizado ?? resumen.bloques.cartera?._actualizado)}</p>
        </>
      )}
    </div>
  );
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="card p-3">
      <div className="mb-2 text-sm font-semibold">{titulo}</div>
      {children}
    </div>
  );
}

function Meta({ r, recargar }: { r: ResumenAsistente; recargar: () => void }) {
  const [editar, setEditar] = useState(false);
  const [valor, setValor] = useState("");
  const [error, setError] = useState<string | null>(null);
  const vendido = Number(r.bloques.ventas?.kpis?.ventas ?? 0);
  const anterior = Number(r.bloques.ventas?.kpis_anterior?.ventas ?? 0);
  const hoy = new Date(`${r.hoy}T12:00:00Z`);
  const dia = hoy.getUTCDate();
  const diasMes = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() + 1, 0)).getUTCDate();
  const quedan = diasMes - dia + 1; // hoy cuenta como día para vender
  const proyeccion = dia > 0 ? (vendido / dia) * diasMes : 0;
  const meta = r.meta ? Number(r.meta) : null;
  const falta = meta ? Math.max(meta - vendido, 0) : 0;
  const avance = meta ? Math.min(vendido / meta, 1) : 0;
  const d = (v: number) => dinero(v, r.cuenta);

  async function guardar() {
    const n = Number(valor.replace(/\D/g, ""));
    if (!n) return setError("Escribe la meta en pesos, por ejemplo 2.000.000.000");
    const { error } = await createClient().rpc("asis_guardar_meta", { p_cuenta: r.cuenta, p_meta: n });
    if (error) return setError(error.message);
    setEditar(false); setError(null); recargar();
  }

  const nombreMes = new Intl.DateTimeFormat("es-CO", { month: "long", timeZone: "UTC" }).format(hoy);
  return (
    <Seccion titulo={`🎯 Meta de ventas de ${nombreMes}`}>
      <div className="text-xs text-muted">Llevas vendido</div>
      <div className="num text-xl font-semibold">{d(vendido)}</div>
      {anterior > 0 && (
        <div className={`text-[11px] ${vendido >= anterior ? "text-green" : "text-red"}`}>
          {vendido >= anterior ? "▲" : "▼"} {pct(Math.abs(vendido / anterior - 1) * 100)} frente a los mismos días del periodo anterior
        </div>
      )}
      {meta && !editar && (
        <>
          <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-tint/10">
            <div className="h-full rounded-full bg-blue" style={{ width: `${avance * 100}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{pct(avance * 100, 0)} de la meta</span><span>Meta {d(meta)}</span></div>
          {falta > 0 ? (
            <div className="mt-2.5 grid grid-cols-2 gap-2 text-center">
              <div className="rounded-lg bg-red/10 p-2"><div className="num text-sm font-semibold text-red">{d(falta)}</div><div className="text-[10px] text-muted">Te falta</div></div>
              <div className="rounded-lg bg-tint/[0.04] p-2"><div className="num text-sm font-semibold">{d(falta / quedan)}</div><div className="text-[10px] text-muted">Por día ({quedan} {quedan === 1 ? "día" : "días"})</div></div>
            </div>
          ) : <p className="mt-2 rounded-lg bg-green/10 px-2.5 py-1.5 text-xs text-green">🎉 ¡Ya cumpliste la meta del mes!</p>}
        </>
      )}
      <p className="mt-2.5 text-xs">
        A este ritmo cierras el mes en <b className="num">{d(proyeccion)}</b>
        {meta ? <> ({pct((proyeccion / meta) * 100, 0)} de la meta){proyeccion < meta ? " · tienes que vender más" : " · vas bien"}.</> : "."}
      </p>
      {r.puede_meta && (editar || !meta ? (
        <div className="mt-2.5">
          <label className="text-[11px] text-muted">{meta ? "Nueva meta del mes" : "Escribe tu meta de ventas del mes"}</label>
          <div className="mt-1 flex gap-2">
            <input inputMode="numeric" value={valor} placeholder="$ 0"
              onChange={(e) => { const n = e.target.value.replace(/\D/g, ""); setValor(n ? Number(n).toLocaleString("es-CO") : ""); }}
              className="min-w-0 flex-1 rounded-lg border border-line bg-panel-2 px-2.5 py-1.5 text-sm" />
            <button onClick={guardar} className="btn-primary px-3 py-1.5 text-xs">Guardar</button>
          </div>
          {error && <p className="mt-1 text-xs text-red">{error}</p>}
        </div>
      ) : (
        <button onClick={() => { setValor(meta ? meta.toLocaleString("es-CO") : ""); setEditar(true); }} className="mt-2 text-xs text-blue-2 hover:underline">Cambiar la meta</button>
      ))}
      {!meta && !r.puede_meta && <p className="mt-2 text-[11px] text-muted">El dueño todavía no puso la meta de este mes.</p>}
    </Seccion>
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
  if (!alertas.length && !totalBajo) return <Seccion titulo="🔔 Avisos del día"><p className="text-xs text-green">Todo en orden: no hay avisos hoy.</p></Seccion>;
  return (
    <Seccion titulo="🔔 Avisos del día">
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

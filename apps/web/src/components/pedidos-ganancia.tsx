"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { diaCorto, dinero, entero, haceCuanto } from "@/lib/formato";
import { Kpi, Panel, TablaScroll, Vacio } from "@/components/ui";

// 🧾 Un renglón por pedido con las cuatro fuentes juntas (Effi, Lucid Bot, Lucid Sales y la pauta) y un solo resultado: lo que queda.
// Effi es la verdad. La cuenta la hace la base (pedidos_ganancia); aquí solo se muestra.

type Aviso = "sin_dinero" | "dinero_distinto" | "sin_factura" | "factura_anulada" | "valor_distinto" | "sin_nota" | "nota_en_entregado" | "sin_comprobante";
type Fila = {
  guia: string; fecha: string; estado: string; cliente: string | null; ciudad: string | null; transportadora: string | null; productos: string | null;
  factura: string | null; nota: string | null; ingreso: string | null; pagada: boolean | null; lucid_sales_id: string | null; en_lucid: boolean;
  anuncio_id: string | null; anuncio: string | null; red: string | null; valor: number | null;
  entro: number; flete: number; x4: number; otros: number; costo: number | null; falta_costo: boolean; pauta: number | null; cerrado: boolean; queda: number | null; avisos: Aviso[];
};
type Resumen = {
  pedidos: number; entregados: number; devueltos: number; en_camino: number; no_cuadran: number; contados: number; entro: number; cobros: number; costo: number;
  costo_devueltos: number; pauta: number | null; queda: number; sin_costo: number; por_entrar: number;
  pauta_tienda?: { campana: string; gasto: number }[];
  sin_pedido?: number; sueltos?: { tipo: string; valor: number; n: number; cuenta_en_total: boolean }[]; // wallet que no es de un pedido de la lista (la web puede publicarse antes que el SQL)
};
export type Fuente = { fuente: "effi" | "documentos" | "lucid_bot" | "lucid_sales" | "pauta"; en: string | null };
export type DatosPedidos = {
  cuenta: string; resumen: Resumen; total_filas: number; filas: Fila[]; fuentes: Fuente[];
  solo_lucid: { total: number; filas: { guia: string; lucid_sales_id: string | null; fecha: string }[] };
  documentos: { recurso: string; negado: boolean; desde: string | null; revisado_en: string }[];
};

const VER = [["todos", "Todos"], ["entregados", "Entregados"], ["devueltos", "Devueltos"], ["camino", "En camino"], ["no_cuadran", "No cuadran"]] as const;
const AVISO: Record<Aviso, string> = {
  sin_dinero: "Entregado hace más de 5 días y el dinero no ha entrado a la wallet",
  dinero_distinto: "Entró a la wallet un valor distinto al de la guía",
  sin_factura: "La guía no tiene factura en Effi",
  factura_anulada: "La factura está anulada",
  valor_distinto: "La guía y la factura tienen valores distintos",
  sin_nota: "Devuelto y todavía sin nota crédito",
  nota_en_entregado: "Tiene nota crédito, pero aparece entregado",
  sin_comprobante: "Entregado y la factura sigue sin comprobante de ingreso",
};
const ESTADO: Record<string, string> = { ENTREGADO: "Entregado", DEVOLUCION: "Devuelto", EN_TRANSITO: "En camino", EN_OFICINA: "En oficina", NOVEDAD: "Con novedad", PENDIENTE: "Por despachar", INDEMNIZACION: "Indemnizado" };
const RED: Record<string, string> = { meta: "Facebook", tiktok: "TikTok", google: "Google" };
const DOC: Record<string, string> = { factura_v: "facturas de venta", remision_v: "remisiones", nota_credito_v: "notas crédito de venta", devolucion_v: "devoluciones de venta", ingreso: "comprobantes de ingreso" };
const FUENTE: Record<Fuente["fuente"], string> = { effi: "Effi", documentos: "Facturas de Effi", lucid_bot: "Lucid Bot", lucid_sales: "Lucid Sales", pauta: "Facebook" };

/** De cuándo es cada fuente. Se marca la que lleva más de un día sin llegar. */
export function Fuentes({ fuentes, className = "" }: { fuentes: Fuente[]; className?: string }) {
  const [ahora] = useState(() => Date.now());
  return (
    <ul className={`flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted ${className}`}>
      {fuentes.map((f) => (
        <li key={f.fuente} className={!f.en || ahora - Date.parse(f.en) > 86_400_000 ? "text-amber" : ""}>
          {FUENTE[f.fuente]}: {f.en ? haceCuanto(f.en) : f.fuente === "pauta" ? "sin conectar" : "aún sin datos"}
        </li>
      ))}
    </ul>
  );
}

const Menos = ({ children }: { children: ReactNode }) => <span className="block text-xs text-muted">{children}</span>;

export function PedidosGanancia({ inicial, desde, hasta }: { inicial: DatosPedidos; desde: string; hasta: string }) {
  const [d, setD] = useState(inicial);
  const [ver, setVer] = useState<(typeof VER)[number][0]>("todos");
  const [buscar, setBuscar] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const plata = (v: unknown) => dinero(v, d.cuenta);
  const r = d.resumen;
  const cuantos = { todos: r.pedidos, entregados: r.entregados, devueltos: r.devueltos, camino: r.en_camino, no_cuadran: r.no_cuadran };

  async function traer(v: typeof ver, b: string) {
    setVer(v); setOcupado(true); setError(null);
    const { data, error } = await createClient().rpc("app_pedidos_ganancia", { p_desde: desde, p_hasta: hasta, p_ver: v, p_buscar: b || null });
    setOcupado(false);
    if (error) setError(error.message); else if (data) setD(data as DatosPedidos);
  }

  const negados = d.documentos.filter((x) => x.negado).map((x) => DOC[x.recurso] ?? x.recurso);
  const leidos = ["factura_v", "nota_credito_v"].every((x) => d.documentos.some((y) => y.recurso === x && y.desde && y.desde <= desde));
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
        <Kpi etiqueta="Te queda" valor={<span className={r.queda < 0 ? "text-red" : ""}>{plata(r.queda)}</span>} acento
          nota={`${entero(r.contados)} pedidos terminados${r.pauta == null ? ". Falta restar la pauta" : ", ya sin la pauta"}`} />
        <Kpi etiqueta="Entró" valor={plata(r.entro)} nota={r.por_entrar > 0 ? `Faltan por entrar ${plata(r.por_entrar)} de entregados` : "Dinero en Effi Wallet"} />
        <Kpi etiqueta="Se fue" valor={plata(r.cobros + r.costo + (r.pauta ?? 0) - (r.sin_pedido ?? 0))}
          nota={`${plata(r.cobros)} en fletes y cobros · ${plata(r.costo)} en producto · ${r.pauta == null ? "pauta sin datos" : `${plata(r.pauta)} en pauta`}${r.sin_pedido ? ` · ${plata(Math.abs(r.sin_pedido))} ${r.sin_pedido < 0 ? "en otros cobros" : "a favor"} de la wallet` : ""}`} />
        <Kpi etiqueta="Devoluciones" valor={entero(r.devueltos)} nota={`Te costaron ${plata(r.costo_devueltos)}, ya restados`} />
      </div>
      <Panel titulo="Cada pedido, con todo junto" detalle="Effi, Lucid Bot, Lucid Sales y la pauta en un solo renglón. Todo con IVA incluido.">
        <Fuentes fuentes={d.fuentes} className="mb-3" />
        <div className="flex flex-wrap gap-2 mb-3">
          {VER.map(([id, nombre]) => (
            <button key={id} type="button" aria-pressed={ver === id} disabled={ocupado} onClick={() => traer(id, buscar)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold ${ver === id ? "btn-primary text-white" : "border border-line text-muted hover:text-text"}`}>{nombre} {entero(cuantos[id])}</button>
          ))}
          <form onSubmit={(e) => { e.preventDefault(); traer(ver, buscar); }} className="flex min-w-0 flex-1 basis-56 gap-2">
            <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Guía, factura, cliente o producto" aria-label="Buscar pedido"
              className="min-w-0 flex-1 rounded-xl bg-panel-2 border border-line px-3 py-1.5 text-sm outline-none focus:border-blue/60" />
            <button type="submit" disabled={ocupado} className="rounded-full border border-line px-3 py-1.5 text-xs font-semibold">Buscar</button>
          </form>
        </div>
        {error && <p className="text-sm text-red mb-3">{error}</p>}
        {negados.length > 0 && <p className="text-sm text-amber mb-3">Effi no me deja leer {negados.join(", ")}. Falta ese permiso en el usuario de la llave de Effi.</p>}
        {!leidos && !negados.length && <p className="text-sm text-amber mb-3">Todavía estoy copiando las facturas y notas crédito de estas fechas. Mientras tanto, lo que no cuadra puede salir incompleto.</p>}
        {r.sin_costo > 0 && <p className="text-sm text-amber mb-3">{entero(r.sin_costo)} pedidos entregados no están en la cuenta porque falta el costo de su producto. Ponlo en la pestaña Productos.</p>}
        {!!r.pauta_tienda?.length && <p className="text-sm text-muted mb-3">Aparte se gastaron <span className="num">{plata(r.pauta_tienda.reduce((n, x) => n + x.gasto, 0))}</span> en pauta de la tienda física. No se restan aquí.</p>}
        {!!r.sueltos?.length && (
          <ul className="text-sm text-muted mb-3 space-y-0.5">
            {r.sueltos.map((x) => (
              <li key={`${x.tipo}${x.cuenta_en_total}`}>{x.tipo}: <span className="num">{plata(Math.abs(x.valor))}</span> {x.valor < 0 ? "cobrados" : "a tu favor"} en la wallet. {x.cuenta_en_total ? "No es de un pedido, pero ya está en «Te queda»." : "Es de guías que no están en el panel, por eso no cambia «Te queda»."}</li>
            ))}
          </ul>
        )}
        <div className={ocupado ? "opacity-50" : ""}>
          {d.filas.length ? (
            <TablaScroll>
              <thead><tr><th>Pedido</th><th className="text-right">Queda</th><th>Producto</th><th>Anuncio</th><th>En Effi</th>
                {["Entró", "Flete", "4x1.000", "Producto", "Pauta"].map((x) => <th key={x} className="text-right">{x}</th>)}</tr></thead>
              <tbody>
                {d.filas.map((p) => (
                  <tr key={p.guia} className="align-top">
                    <td><span className="block font-medium">{p.cliente ?? "Sin nombre"}</span><Menos>{diaCorto(p.fecha)} · guía {p.guia}</Menos>
                      {p.lucid_sales_id && <Menos>Lucid Sales {p.lucid_sales_id}</Menos>}</td>
                    <td className={`text-right num font-semibold ${Number(p.queda) < 0 ? "text-red" : ""}`}>{p.queda != null ? plata(p.queda) : <span className="text-xs font-normal text-muted">{p.cerrado ? "—" : p.estado === "ENTREGADO" ? "falta el dinero" : "sin terminar"}</span>}</td>
                    <td className="max-w-[15rem]"><span className="block truncate" title={p.productos ?? ""}>{p.productos ?? "—"}</span><Menos>{plata(p.valor)}</Menos></td>
                    <td className="max-w-[12rem]"><span className="block truncate" title={p.anuncio ?? p.anuncio_id ?? ""}>{p.anuncio ?? (p.anuncio_id ? `Anuncio ${p.anuncio_id}` : p.en_lucid ? "Chat sin anuncio" : "No está en Lucid")}</span>
                      {p.red && <Menos>{RED[p.red]}</Menos>}</td>
                    <td><span className="block font-medium">{ESTADO[p.estado] ?? p.estado}</span>
                      <Menos>{p.factura ? `Factura ${p.factura}` : "Sin factura a la vista"}</Menos>
                      {p.nota && <Menos>Nota crédito {p.nota}</Menos>}
                      {p.ingreso ? <Menos>Comprobante {p.ingreso}</Menos> : p.pagada && <Menos>Factura pagada</Menos>}
                      {p.avisos.map((a) => <span key={a} className="block max-w-[15rem] whitespace-normal text-xs text-amber">{AVISO[a]}</span>)}</td>
                    <td className="text-right num">{p.cerrado ? plata(p.entro) : "—"}</td>
                    <td className="text-right num">{p.flete ? plata(p.flete) : "—"}{p.otros !== 0 && <Menos>{p.otros > 0 ? "otros cobros" : "a favor"} {plata(Math.abs(p.otros))}</Menos>}</td>
                    <td className="text-right num">{p.x4 ? plata(p.x4) : "—"}</td>
                    <td className="text-right num">{!p.cerrado ? "—" : p.falta_costo ? <span className="text-xs text-amber">falta el costo</span> : plata(p.costo)}</td>
                    <td className="text-right num">{p.pauta != null ? plata(p.pauta) : <span className="text-xs text-muted">{p.anuncio_id ? "sin datos" : "—"}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </TablaScroll>
          ) : <Vacio>{ver === "no_cuadran" && !buscar ? "Todo cuadra en estas fechas." : "No hay pedidos así en estas fechas."}</Vacio>}
        </div>
        {d.total_filas > d.filas.length && <p className="text-xs text-muted mt-3">Se muestran {entero(d.filas.length)} de {entero(d.total_filas)}. Los totales de arriba sí cuentan todos.</p>}
        <p className="text-xs text-muted mt-3">El dinero se cuenta una sola vez, cuando entra a Effi Wallet. El comprobante de ingreso es el soporte y no se suma. En un devuelto se resta el flete y se cuenta que el producto volvió bueno.
          {r.pauta != null && " «Te queda» resta toda la pauta de las fechas, también la de pedidos que siguen en camino."}</p>
      </Panel>
      {ver === "no_cuadran" && d.solo_lucid.total > 0 && (
        <Panel titulo={`${entero(d.solo_lucid.total)} pedidos están en Lucid y no en Effi`} detalle="Lucid tiene su número de guía, pero Effi no tiene esa guía." className="mt-3">
          <ul className="text-sm space-y-1">{d.solo_lucid.filas.map((x) => <li key={x.guia} className="num">{diaCorto(x.fecha)} · guía {x.guia}{x.lucid_sales_id && ` · Lucid Sales ${x.lucid_sales_id}`}</li>)}</ul>
        </Panel>
      )}
    </>
  );
}

// ───────── Versión corta para Cacharrito: ya viene calculada ─────────
type Lista = { fuentes: Fuente[]; meses: (Resumen & { mes: string; cuenta: string; solo_lucid: number; calculado_en: string })[] };
export type GananciaLista = Lista | null;
const nombreMes = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString("es-CO", { month: "long" });

export function GananciaCorta({ lista, cerrar }: { lista: Lista; cerrar: () => void }) {
  if (!lista.meses.length) return null;
  return (
    <div className="card p-3">
      <div className="mb-2 text-sm font-semibold">🧾 Ventas por internet, todo junto</div>
      <div className="grid grid-cols-2 gap-2">
        {lista.meses.map((m) => (
          <div key={m.mes} className="rounded-lg border border-line p-2.5">
            <div className="text-xs text-muted first-letter:uppercase">{nombreMes(m.mes)}</div>
            <div className={`num text-lg font-semibold ${m.queda < 0 ? "text-red" : ""}`}>{dinero(m.queda, m.cuenta)}</div>
            <div className="text-[11px] text-muted">te queda{m.pauta == null && ", falta la pauta"}</div>
            <div className="mt-1.5 text-[11px]">{entero(m.entregados)} entregados · {entero(m.devueltos)} devueltos · {entero(m.en_camino)} en camino</div>
            {m.no_cuadran + m.solo_lucid > 0 && <div className="text-[11px] text-amber">{entero(m.no_cuadran + m.solo_lucid)} no cuadran</div>}
            {m.sin_costo > 0 && <div className="text-[11px] text-amber">{entero(m.sin_costo)} sin costo de producto</div>}
          </div>
        ))}
      </div>
      <Link href="/ventas-internet" onClick={cerrar} className="mt-2 inline-block text-xs underline">Ver pedido por pedido</Link>
      <Fuentes fuentes={lista.fuentes} className="mt-2" />
    </div>
  );
}

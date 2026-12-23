"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { diaCorto, dinero, entero, haceCuanto, pct } from "@/lib/formato";
import { Kpi, Panel, TablaScroll, Vacio } from "@/components/ui";
import { CalificarAnuncios } from "@/components/calificar-anuncios";

type AnuncioV = { anuncio_id: string; anuncio: string | null; campana: string | null; gasto: number | null; chats: number | null; pedidos: number; entregados: number; devueltos: number; venta: number; queda: number | null; falta_costo: boolean };
type ProductoV = { producto: string; costo_unidad: number | null; pedidos: number; entregados: number; devueltos: number; unidades: number; venta: number; cobros: number; costo: number | null; pauta: number; queda: number | null };
type Dev = { corte: "mes" | "producto" | "ciudad" | "transportadora"; nombre: string; pedidos: number; entregados: number; devueltos: number; pct: number | null; costo: number };
export type DatosInternet = {
  cuenta: string;
  resumen: { pedidos: number; entregados: number; devueltos: number; venta: number; costo_devoluciones: number; con_anuncio: number; sin_anuncio: number; fuera_de_lucid: number; pauta: number | null; pauta_sin_pedidos: number };
  anuncios: AnuncioV[]; productos: ProductoV[]; devoluciones: Dev[];
  copia: { llave: boolean; pendientes: number; revisado_en: string | null };
};
type Clientes = { total: number; repiten: number; devolvieron: number; filas: { telefono: string | null; nombre: string; ciudad: string | null; pedidos: number; entregados: number; devueltos: number; compras: number; ultimo: string }[] };

const VISTAS = [["anuncios", "Anuncios"], ["productos", "Productos"], ["devoluciones", "Devoluciones"], ["clientes", "Clientes"]] as const;
const CORTES = [["mes", "Por mes"], ["producto", "Por producto"], ["ciudad", "Por ciudad"], ["transportadora", "Por transportadora"]] as const;
const D = ({ children, fuerte, rojo }: { children: ReactNode; fuerte?: boolean; rojo?: boolean }) =>
  <td className={`text-right num ${fuerte ? "font-semibold" : ""} ${rojo ? "text-red" : ""}`}>{children}</td>;
const T = ({ children }: { children: ReactNode }) => <th className="text-right">{children}</th>;

export function VentasInternet({ datos }: { datos: DatosInternet }) {
  const [vista, setVista] = useState<(typeof VISTAS)[number][0]>("anuncios");
  const r = datos.resumen, plata = (v: unknown) => dinero(v, datos.cuenta);
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
        <Kpi etiqueta="Entregados" valor={entero(r.entregados)} nota={`de ${entero(r.pedidos)} pedidos con guía`} acento />
        <Kpi etiqueta="Venta neta" valor={plata(r.venta)} nota="Solo lo entregado, sin devoluciones" />
        <Kpi etiqueta="Pauta" valor={r.pauta == null ? "Sin datos" : plata(r.pauta)}
          nota={r.pauta == null ? <Link href="/configuracion" className="underline">Conecta Facebook en Configuración</Link> : `${plata(r.pauta_sin_pedidos)} en anuncios que no trajeron pedidos`} />
        <Kpi etiqueta="Devoluciones" valor={pct(r.entregados + r.devueltos ? r.devueltos / (r.entregados + r.devueltos) : null, 0)}
          nota={`${entero(r.devueltos)} devueltos · te costaron ${plata(r.costo_devoluciones)} en transportadora`} />
      </div>
      <div role="tablist" className="flex flex-wrap gap-2 mb-3">
        {VISTAS.map(([id, nombre]) => (
          <button key={id} type="button" role="tab" aria-selected={vista === id} onClick={() => setVista(id)}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${vista === id ? "btn-primary text-white" : "border border-line text-muted hover:text-text"}`}>{nombre}</button>
        ))}
      </div>
      {vista === "anuncios" && <><CalificarAnuncios cuenta={datos.cuenta} /><Anuncios datos={datos} plata={plata} /></>}
      {vista === "productos" && <Productos filas={datos.productos} plata={plata} />}
      {vista === "devoluciones" && <Devoluciones filas={datos.devoluciones} plata={plata} />}
      {vista === "clientes" && <ClientesInternet plata={plata} />}
    </>
  );
}

type Plata = (v: unknown) => string;

function Anuncios({ datos, plata }: { datos: DatosInternet; plata: Plata }) {
  const { resumen: r, copia } = datos;
  return (
    <Panel titulo="Qué trajo cada anuncio" detalle="«Queda» es lo entregado menos la transportadora, el costo del producto y la pauta de ese anuncio.">
      {!copia.llave ? <Vacio>Falta la llave de Lucid Bot en Configuración.</Vacio> : datos.anuncios.length ? (
        <TablaScroll>
          <thead><tr><th>Anuncio</th><T>Gasto</T><T>Chats</T><T>Pedidos</T><T>Entregados</T><T>Devueltos</T><T>Venta neta</T><T>Queda</T></tr></thead>
          <tbody>
            {datos.anuncios.map((a) => (
              <tr key={a.anuncio_id}>
                <td className="max-w-[20rem]"><span className="block truncate font-medium" title={a.anuncio ?? a.anuncio_id}>{a.anuncio ?? `Anuncio ${a.anuncio_id}`}</span>
                  {a.campana && <span className="block truncate text-xs text-muted">{a.campana}</span>}</td>
                <D>{plata(a.gasto)}</D><D>{entero(a.chats)}</D><D>{entero(a.pedidos)}</D><D fuerte>{entero(a.entregados)}</D><D>{entero(a.devueltos)}</D><D>{plata(a.venta)}</D>
                <D fuerte rojo={Number(a.queda) < 0}>{a.queda == null ? <span className="text-xs text-amber font-normal">{a.falta_costo ? "falta el costo" : "falta la pauta"}</span> : plata(a.queda)}</D>
              </tr>
            ))}
          </tbody>
        </TablaScroll>
      ) : <Vacio>Todavía no hay pedidos con anuncio en estas fechas.</Vacio>}
      <p className="text-xs text-muted mt-3">
        De {entero(r.pedidos)} pedidos, {entero(r.con_anuncio)} tienen anuncio, {entero(r.sin_anuncio)} llegaron por chat sin anuncio y {entero(r.fuera_de_lucid)} no están en Lucid Bot
        (página web, hechos a mano o una compra anterior de un cliente que repitió).
        {copia.pendientes > 0 ? ` Todavía faltan ${entero(copia.pendientes)} chats por revisar: estos números van a subir.` : copia.revisado_en ? ` Revisado ${haceCuanto(copia.revisado_en)}.` : ""}
      </p>
    </Panel>
  );
}

function Productos({ filas, plata }: { filas: ProductoV[]; plata: Plata }) {
  return (
    <Panel titulo="Cuánto deja cada producto" detalle="Escribe una vez lo que te cuesta cada producto, con IVA. La pauta de cada anuncio se reparte entre los pedidos que trajo.">
      {filas.length ? (
        <TablaScroll>
          <thead><tr><th>Producto</th><th>Te cuesta (con IVA)</th><T>Pedidos</T><T>Entregados</T><T>Devueltos</T><T>Venta neta</T><T>Transportadora</T><T>Costo</T><T>Pauta</T><T>Queda</T></tr></thead>
          <tbody>
            {filas.map((p) => (
              <tr key={p.producto}>
                <td className="max-w-[18rem] truncate font-medium" title={p.producto}>{p.producto}</td>
                <td><Costo p={p} plata={plata} /></td>
                <D>{entero(p.pedidos)}</D><D fuerte>{entero(p.entregados)}</D><D>{entero(p.devueltos)}</D><D>{plata(p.venta)}</D><D>{plata(p.cobros)}</D><D>{plata(p.costo)}</D><D>{plata(p.pauta)}</D>
                <D fuerte rojo={Number(p.queda) < 0}>{p.queda == null ? <span className="text-xs text-amber font-normal">falta el costo</span> : plata(p.queda)}</D>
              </tr>
            ))}
          </tbody>
        </TablaScroll>
      ) : <Vacio>Sin pedidos en estas fechas.</Vacio>}
    </Panel>
  );
}

function Costo({ p, plata }: { p: ProductoV; plata: Plata }) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [valor, setValor] = useState("");
  const [pistas, setPistas] = useState<{ nombre: string; costo: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function abrir() {
    setAbierto(true); setValor(p.costo_unidad ? String(Math.round(p.costo_unidad)) : "");
    const { data } = await createClient().rpc("app_costo_sugerido", { p_producto: p.producto });
    setPistas((data as { nombre: string; costo: number }[] | null) ?? []);
  }
  async function guardar() {
    setOcupado(true); setError(null);
    const { error } = await createClient().rpc("app_guardar_costo_producto", { p_producto: p.producto, p_costo: Number(valor.replace(/\D/g, "")) || 0 });
    setOcupado(false);
    if (error) { setError(error.message); return; }
    setAbierto(false); router.refresh();
  }
  if (!abierto) return (
    <button type="button" onClick={abrir} className={`underline num ${p.costo_unidad ? "" : "text-amber"}`}>{p.costo_unidad ? plata(p.costo_unidad) : "Poner costo"}</button>
  );
  return (
    <form onSubmit={(e) => { e.preventDefault(); guardar(); }} className="space-y-1.5 py-1 min-w-[16rem]">
      <div className="flex gap-2">
        <input autoFocus inputMode="numeric" value={valor} onChange={(e) => setValor(e.target.value)} aria-label={`Costo de ${p.producto}`} placeholder="Ej.: 53900"
          className="w-28 rounded-xl bg-panel-2 border border-line px-3 py-1.5 text-sm outline-none focus:border-blue/60" />
        <button type="submit" disabled={ocupado} className="btn-primary rounded-full px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Guardar</button>
        <button type="button" onClick={() => setAbierto(false)} className="text-xs text-muted">Cerrar</button>
      </div>
      {pistas && pistas.length > 0 && <p className="text-xs text-muted">Parecidos en Effi (toca el tuyo):</p>}
      {pistas?.map((x) => (
        <button key={x.nombre} type="button" onClick={() => setValor(String(x.costo))} className="block text-left text-xs underline whitespace-normal">{x.nombre}: {plata(x.costo)}</button>
      ))}
      {error && <p className="text-xs text-red">{error}</p>}
    </form>
  );
}

function Devoluciones({ filas, plata }: { filas: Dev[]; plata: Plata }) {
  const [corte, setCorte] = useState<Dev["corte"]>("producto");
  const ver = filas.filter((x) => x.corte === corte).sort((a, b) => (corte === "mes" ? b.nombre.localeCompare(a.nombre) : 0));
  return (
    <Panel titulo="Devoluciones" detalle="El porcentaje sale de los pedidos que ya terminaron (entregados o devueltos). El costo es lo que te cobró la transportadora por los devueltos."
      accion={<select value={corte} onChange={(e) => setCorte(e.target.value as Dev["corte"])} aria-label="Ver devoluciones" className="rounded-xl bg-panel-2 border border-line px-3 py-1.5 text-sm">
        {CORTES.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>}>
      {ver.length ? (
        <TablaScroll>
          <thead><tr><th>{CORTES.find(([id]) => id === corte)![1].replace("Por ", "").replace(/^./, (x) => x.toUpperCase())}</th><T>Pedidos</T><T>Entregados</T><T>Devueltos</T><T>% devolución</T><T>Te costaron</T></tr></thead>
          <tbody>
            {ver.map((d) => (
              <tr key={d.nombre}>
                <td className="max-w-[20rem] truncate font-medium" title={d.nombre}>{d.nombre}</td>
                <D>{entero(d.pedidos)}</D><D>{entero(d.entregados)}</D><D fuerte>{entero(d.devueltos)}</D>
                <D>{pct(d.pct, 0)}{d.pct != null && d.entregados + d.devueltos < 10 && <span className="text-xs text-muted"> · pocos</span>}</D><D>{plata(d.costo)}</D>
              </tr>
            ))}
          </tbody>
        </TablaScroll>
      ) : <Vacio>Sin pedidos en estas fechas.</Vacio>}
    </Panel>
  );
}

function ClientesInternet({ plata }: { plata: Plata }) {
  const [buscar, setBuscar] = useState("");
  const [c, setC] = useState<Clientes | null>(null);
  const [estado, setEstado] = useState<string | null>(null);
  async function traer() {
    setEstado("Buscando…");
    const { data, error } = await createClient().rpc("app_clientes_internet", { p_buscar: buscar });
    setEstado(error ? error.message : null);
    if (!error) setC(data as Clientes);
  }
  return (
    <Panel titulo="Clientes" detalle="Los que tienen alguna guía en Effi, de todas las fechas. Quien solo escribió por chat y no compró no aparece.">
      <form onSubmit={(e) => { e.preventDefault(); traer(); }} className="flex flex-wrap gap-2 mb-3">
        <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Nombre, teléfono o ciudad" aria-label="Buscar cliente"
          className="min-w-0 flex-1 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60" />
        <button type="submit" className="btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white">{c ? "Buscar" : "Ver clientes"}</button>
      </form>
      {estado && <p className="text-sm text-muted">{estado}</p>}
      {c && (
        <>
          <p className="text-sm mb-3">{entero(c.total)} clientes · {entero(c.repiten)} recibieron más de un pedido · {entero(c.devolvieron)} devolvieron alguno</p>
          {c.filas.length ? (
            <TablaScroll>
              <thead><tr><th>Cliente</th><th>Teléfono</th><th>Ciudad</th><T>Pedidos</T><T>Entregados</T><T>Devueltos</T><T>Ha comprado</T><T>Último</T></tr></thead>
              <tbody>
                {c.filas.map((x, i) => (
                  <tr key={`${x.telefono}${i}`}><td className="font-medium">{x.nombre}</td><td className="num">{x.telefono ?? "—"}</td><td className="text-muted">{x.ciudad ?? "—"}</td>
                    <D>{entero(x.pedidos)}</D><D>{entero(x.entregados)}</D><D rojo={x.devueltos > 1}>{entero(x.devueltos)}</D><D fuerte>{plata(x.compras)}</D><D>{diaCorto(x.ultimo)}</D></tr>
                ))}
              </tbody>
            </TablaScroll>
          ) : <Vacio>Nadie con esos datos.</Vacio>}
          {c.filas.length === 200 && <p className="text-xs text-muted mt-3">Se muestran 200. Busca por nombre, teléfono o ciudad para ver otros.</p>}
        </>
      )}
    </Panel>
  );
}

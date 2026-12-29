"use client";

import { useState, type ReactNode } from "react";
import { diaCorto, entero } from "@/lib/formato";
import { Chip, Kpi, Panel, TablaScroll, Vacio } from "@/components/ui";
import type { Semaforo } from "@/lib/paises";
import type { DatosInternet } from "@/components/ventas-internet";

// 🔗 La cadena: Meta (pauta y chats) → Lucid Bot (pedidos) → Effi (entregas, devoluciones, cobros y costo), en un solo renglón.
export type Paso = "no_vende" | "esperar" | "falta_pauta" | "falta_costo" | "gana" | "gana_devuelve" | "devoluciones" | "precio" | "pauta_cara";
export type SinCerrar = { contacto_id: string; motivo: "sin_confirmar" | "telefono" | "ciudad" | "faltan_datos" | "por_subir" | "otro"; producto: string | null; valor: number | null; dia: string; anuncio_id: string | null };

// El color y las dos frases salen del paso que calcula la base (paso_internet).
export const PASOS: Record<Paso, [Semaforo, string, string]> = {
  no_vende: ["rojo", "Gastó y no vendió", "Páusalo y pasa esa plata al que sí vende"],
  pauta_cara: ["rojo", "La pauta cuesta más de lo que deja", "Páusalo o cambia el video, y revisa cómo cierra el chat"],
  devoluciones: ["rojo", "Se va en devoluciones", "Confirma cada pedido antes de despachar y revisa las ciudades"],
  precio: ["rojo", "El precio no cubre producto y flete", "Sube el precio o vende dos unidades por envío"],
  gana_devuelve: ["naranja", "Gana, pero devuelve mucho", "Confirma cada pedido antes de despachar"],
  gana: ["verde", "Gana", "La pauta sí rinde: es el primero para crecer, si hay mercancía"],
  esperar: ["nada", "Todavía no se sabe", "Pocos datos o pocos pedidos terminados"],
  falta_costo: ["nada", "Falta el costo", "Ponlo en la pestaña Productos"],
  falta_pauta: ["nada", "Sin gasto registrado", "Meta no entregó gasto de este anuncio en estas fechas"],
};
const MOTIVOS: Record<SinCerrar["motivo"], [string, string]> = {
  sin_confirmar: ["El cliente no confirmó", "Escríbele y confirma el pedido"],
  telefono: ["No subió: teléfono mal escrito", "Deja un solo teléfono y vuelve a subirlo"],
  ciudad: ["No subió: ciudad no encontrada", "Corrige la ciudad y el departamento"],
  faltan_datos: ["No subió: faltan datos", "Completa los datos y vuelve a subirlo"],
  por_subir: ["Corregido, falta subirlo", "Súbelo"],
  otro: ["No subió", "Ábrelo en Lucid Bot para ver el error"],
};
type Plata = (v: unknown) => string;
type Fila = {
  id: string; nombre: string; detalle: string | null; pauta: number | null; chats: number | null; sinCerrar: number | null; pedidos: number; entregados: number; devueltos: number;
  venta: number; cobros: number; fleteCamino: number; costo: number | null; queda: number | null; paso: Paso;
};
const D = ({ children, fuerte, rojo }: { children: ReactNode; fuerte?: boolean; rojo?: boolean }) =>
  <td className={`text-right num ${fuerte ? "font-semibold" : ""} ${rojo ? "text-red" : ""}`}>{children}</td>;
const T = ({ children }: { children: ReactNode }) => <th className="text-right">{children}</th>;

export function CadenaInternet({ datos, plata }: { datos: DatosInternet; plata: Plata }) {
  const [por, setPor] = useState<"anuncio" | "producto">("anuncio");
  const r = datos.resumen, sueltos = datos.sin_cerrar ?? [];
  if (r.cobros == null) return <Panel titulo="La cadena"><Vacio>Recarga la página en unos minutos: falta terminar la actualización.</Vacio></Panel>;
  const deAnuncio = new Map<string, number>();
  for (const s of sueltos) if (s.anuncio_id) deAnuncio.set(s.anuncio_id, (deAnuncio.get(s.anuncio_id) ?? 0) + 1);

  const filas: Fila[] = por === "anuncio"
    ? datos.anuncios.map((a) => ({
        id: a.anuncio_id, nombre: a.anuncio ?? `Anuncio ${a.anuncio_id}`, detalle: a.campana, pauta: a.gasto, chats: a.chats, sinCerrar: deAnuncio.get(a.anuncio_id) ?? 0,
        pedidos: a.pedidos, entregados: a.entregados, devueltos: a.devueltos, venta: a.venta, cobros: a.cobros_cerrados ?? 0, fleteCamino: (a.cobros ?? 0) - (a.cobros_cerrados ?? 0),
        costo: a.falta_costo ? null : a.costo ?? 0, queda: a.queda, paso: a.paso ?? "esperar" }))
    : datos.productos.map((p) => ({
        id: p.producto, nombre: p.producto, detalle: null, pauta: p.pauta, chats: p.chats ?? 0, sinCerrar: null,
        pedidos: p.pedidos, entregados: p.entregados, devueltos: p.devueltos, venta: p.venta, cobros: p.cobros_cerrados ?? 0, fleteCamino: p.cobros - (p.cobros_cerrados ?? 0),
        costo: p.unidades > 0 ? p.costo : 0, queda: p.queda, paso: p.paso ?? "esperar" }));

  const camino = r.pedidos - r.entregados - r.devueltos, fleteCamino = r.cobros - (r.cobros_cerrados ?? 0);
  const queda = r.sin_costo || r.pauta == null ? null : r.venta - r.cobros - (r.costo ?? 0) - r.pauta;
  const valor = sueltos.reduce((t, s) => t + (s.valor ?? 0), 0);
  // Lo que ya se perdió, de mayor a menor. Lo que va en camino no es pérdida.
  const fugas = [
    { que: "Anuncios que no trajeron pedidos", plata: r.pauta_sin_pedidos, nota: "pauta gastada" },
    { que: "Devoluciones", plata: r.costo_devoluciones, nota: `${entero(r.devueltos)} devueltos, en transportadora` },
  ].filter((x) => x.plata > 0).sort((a, b) => b.plata - a.plata);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi etiqueta="1. Pauta y chats" valor={r.pauta == null ? "Sin datos" : plata(r.pauta)} nota={r.chats ? `${entero(r.chats)} chats · ${plata((r.pauta ?? 0) / r.chats)} cada uno` : "Sin chats registrados"} />
        <Kpi etiqueta="2. Pedidos con guía" valor={entero(r.pedidos)} nota={`${entero(r.con_anuncio)} de anuncios · ${entero(r.pedidos - r.con_anuncio)} por otro lado`} />
        <Kpi etiqueta="3. Entregados" valor={entero(r.entregados)} nota={`${entero(r.devueltos)} devueltos · ${entero(camino)} en camino`} />
        <Kpi etiqueta="4. Queda" valor={queda == null ? "Incompleto" : <span className={queda < 0 ? "text-red" : ""}>{plata(queda)}</span>} acento
          nota={r.sin_costo ? `Falta el costo de ${entero(r.sin_costo)} entregados` : r.pauta == null ? "Falta la pauta" : `${plata(r.venta)} entregados, menos transportadora, costo con IVA y pauta`} />
      </div>

      {(fugas.length > 0 || sueltos.length > 0) && (
        <Panel titulo="Dónde se va la plata">
          <ul className="space-y-2 text-sm">
            {fugas.map((x) => <li key={x.que} className="flex flex-wrap justify-between gap-x-4"><span>{x.que} <span className="text-muted">({x.nota})</span></span><span className="num font-semibold text-red">{plata(x.plata)}</span></li>)}
            {sueltos.length > 0 && <li className="flex flex-wrap justify-between gap-x-4"><span>Pedidos por rescatar <span className="text-muted">({entero(sueltos.length)} sin confirmar o que no subieron)</span></span><span className="num font-semibold text-amber">{plata(valor)} en ventas</span></li>}
          </ul>
        </Panel>
      )}

      <Panel titulo="La cadena, paso a paso" detalle="Venta entregada, menos transportadora, menos costo con IVA, menos pauta, es lo que queda."
        accion={<select value={por} onChange={(e) => setPor(e.target.value as typeof por)} aria-label="Ver la cadena" className="rounded-xl bg-panel-2 border border-line px-3 py-1.5 text-sm"><option value="anuncio">Por anuncio</option><option value="producto">Por producto</option></select>}>
        {filas.length ? (
          <TablaScroll>
            <thead><tr><th>{por === "anuncio" ? "Anuncio" : "Producto"}</th><th>Qué pasa y qué hacer</th><T>Queda</T><T>Pauta</T><T>Chats</T>{por === "anuncio" && <T>Por rescatar</T>}<T>Pedidos</T><T>Pauta por pedido</T><T>Entregados</T><T>Devueltos</T><T>En camino</T><T>Venta entregada</T><T>Transportadora</T><T>Flete de lo que va en camino</T><T>Costo con IVA</T></tr></thead>
            <tbody>
              {filas.map((f) => {
                const [color, pasa, nota] = PASOS[f.paso];
                const hacer = f.paso === "gana" && Number(f.queda) < 0 ? "Gana en lo terminado. Sale en rojo porque le falta entregar lo que va en camino" : nota;
                return (
                  <tr key={f.id}>
                    <td className="max-w-[16rem]"><span className="block truncate font-medium" title={f.nombre}>{f.nombre}</span>{f.detalle && <span className="block truncate text-xs text-muted">{f.detalle}</span>}</td>
                    <td><div className="w-60 whitespace-normal"><Chip s={color}>{pasa}</Chip><span className="block text-xs text-muted">{hacer}</span></div></td>
                    <D fuerte rojo={Number(f.queda) < 0}>{f.queda == null ? "—" : plata(f.queda)}</D>
                    <D>{f.pauta == null ? "—" : plata(f.pauta)}</D><D>{f.chats == null ? "—" : entero(f.chats)}</D>{por === "anuncio" && <D>{entero(f.sinCerrar)}</D>}<D fuerte>{entero(f.pedidos)}</D>
                    <D>{f.pauta && f.pedidos ? plata(f.pauta / f.pedidos) : "—"}</D>
                    <D>{entero(f.entregados)}</D><D>{entero(f.devueltos)}</D><D>{entero(f.pedidos - f.entregados - f.devueltos)}</D>
                    <D>{plata(f.venta)}</D><D>{plata(f.cobros)}</D><D>{plata(f.fleteCamino)}</D><D>{f.costo == null ? "—" : plata(f.costo)}</D>
                  </tr>
                );
              })}
            </tbody>
          </TablaScroll>
        ) : <Vacio>Sin pauta ni pedidos en estas fechas.</Vacio>}
        <p className="text-xs text-muted mt-3">
          Lo que va en camino todavía no suma venta, pero su pauta y su flete ({plata(fleteCamino)}) ya están restados: «Queda» sube cuando se entregue.
          {por === "producto" && " La pauta y los chats de cada anuncio se reparten entre los pedidos que trajo; los de anuncios sin pedidos no salen aquí."}
        </p>
      </Panel>

      <Panel titulo="Pedidos por rescatar" detalle="Están en Lucid Bot pero no llegaron a Effi. Cuando se despachan, salen solos de esta lista.">
        {sueltos.length ? (
          <TablaScroll>
            <thead><tr><th>Día</th><th>WhatsApp</th><th>Pedido</th><T>Valor</T><th>Qué pasó y qué hacer</th></tr></thead>
            <tbody>
              {sueltos.map((s) => (
                <tr key={s.contacto_id}>
                  <td className="num">{diaCorto(s.dia)}</td>
                  <td className="num">{/^57\d{10}$/.test(s.contacto_id) ? s.contacto_id.slice(2) : <span className="text-muted">Escribió por Facebook</span>}</td>
                  <td className="max-w-[18rem] truncate" title={s.producto ?? ""}>{s.producto ?? <span className="text-muted">Míralo en Lucid Bot</span>}</td>
                  <D fuerte>{s.valor == null ? "—" : plata(s.valor)}</D>
                  <td>{MOTIVOS[s.motivo][0]}<span className="block text-xs text-muted">{MOTIVOS[s.motivo][1]}</span></td>
                </tr>
              ))}
            </tbody>
          </TablaScroll>
        ) : <Vacio>Ninguno en estas fechas.</Vacio>}
      </Panel>
    </div>
  );
}

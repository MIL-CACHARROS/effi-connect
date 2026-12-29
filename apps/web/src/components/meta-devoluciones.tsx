"use client";

import { useState } from "react";
import { dinero, entero, pct } from "@/lib/formato";
import { estadoMeta, tasa, whatsapp, type Cuenta, type DatosDevoluciones, type Estado, type Rescate } from "@/lib/devoluciones";
import { Chip, Panel, TablaScroll } from "@/components/ui";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const mesLargo = (m: string) => MESES[Number(m.slice(5, 7)) - 1]!;
const TEXTO: Record<Estado, string> = { cumple: "Cumple", va_bien: "Va bien, falta terminar", por_encima: "Por encima", pocos: "Pocos pedidos", nada: "Sin terminar" };
const COLOR = { cumple: "verde", va_bien: "naranja", por_encima: "rojo", pocos: "nada", nada: "nada" } as const;
const CAUSAS: Record<string, [string, string]> = {
  oficina: ["Para reclamar en oficina", "Llámalos desde el día 1. Después del día 10 la mayoría se devuelve."],
  domicilio: ["A domicilio", "Confirma el día y que alguien reciba con la plata lista."],
  incompleta: ["Dirección incompleta", "No despachar sin calle, número y barrio, o sin oficina clara."],
  ya_devolvio: ["Clientes que ya habían devuelto", "Llámalos antes de despachar."],
};
const PASOS: [Rescate["paso"], string, string][] = [["oficina", "En oficina, esperando", "Llama primero al que lleva más días."], ["novedad", "No se pudo entregar", "Confirma dirección, día y quién recibe."], ["riesgo", "En camino, con riesgo", "Confirma que sí lo espera."]];

function Mes({ c, meta }: { c: Cuenta | undefined; meta: number }) {
  if (!c || c.entregados + c.devueltos + c.abiertos === 0) return <td className="text-right text-muted">—</td>;
  const e = estadoMeta(c, meta);
  return (
    <td className="text-right">
      <Chip s={COLOR[e]}>{e === "nada" ? "—" : pct(tasa(c), 0)}</Chip>
      <span className="block text-xs text-muted">{entero(c.devueltos)} de {entero(c.entregados + c.devueltos)}{c.abiertos ? ` · faltan ${entero(c.abiertos)}` : ""}</span>
    </td>
  );
}

export function MetaDevoluciones({ datos: d }: { datos: DatosDevoluciones }) {
  const [paso, setPaso] = useState<Rescate["paso"]>(PASOS.find(([p]) => d.rescate.some((r) => r.paso === p))?.[0] ?? "oficina");
  const meses = d.meses.slice(-3), plata = (v: number) => dinero(v, d.cuenta), lista = d.rescate.filter((r) => r.paso === paso);
  if (!d.meses.length) return null;
  return (
    <div className="mb-4 space-y-4">
      <Panel titulo={`🎯 Devoluciones por debajo del ${d.meta} %`} detalle="De cada 100 pedidos terminados, cuántos se devolvieron. Mientras falten pedidos por terminar, el número del mes todavía cambia.">
        <div className="grid gap-3 sm:grid-cols-3">
          {meses.map((m) => {
            const e = estadoMeta(m, d.meta), t = tasa(m);
            return (
              <div key={m.mes} className="rounded-xl bg-panel-2 p-3">
                <p className="text-xs text-muted">{mesLargo(m.mes)}</p>
                <p className="num text-2xl font-semibold">{t == null ? "—" : pct(t, 0)}</p>
                <p className="text-sm"><Chip s={COLOR[e]}>{TEXTO[e]}</Chip></p>
                <p className="mt-1 text-xs text-muted">{entero(m.devueltos)} devueltos de {entero(m.entregados + m.devueltos)} terminados{m.abiertos ? `. Faltan ${entero(m.abiertos)}` : ""}</p>
              </div>
            );
          })}
        </div>
        {!!d.productos.length && (
          <div className="mt-4">
            <TablaScroll>
              <thead><tr><th>Producto</th>{meses.map((m) => <th key={m.mes} className="text-right">{mesLargo(m.mes)}</th>)}</tr></thead>
              <tbody>{d.productos.map((p) => (
                <tr key={p.producto}><td className="max-w-[18rem] truncate font-medium" title={p.producto}>{p.producto}</td>
                  {meses.map((m) => <Mes key={m.mes} meta={d.meta} c={p.meses.find((x) => x.mes === m.mes)} />)}</tr>
              ))}</tbody>
            </TablaScroll>
          </div>
        )}
      </Panel>

      <Panel titulo="Pedidos por rescatar hoy" detalle="Todavía se pueden salvar. El botón abre WhatsApp; el mensaje lo escribes tú."
        accion={<div role="tablist" className="flex flex-wrap justify-end gap-2">{PASOS.map(([id, nombre]) => (
          <button key={id} type="button" role="tab" aria-selected={paso === id} onClick={() => setPaso(id)}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold ${paso === id ? "btn-primary text-white" : "border border-line text-muted hover:text-text"}`}>{nombre} ({entero(d.rescate.filter((r) => r.paso === id).length)})</button>))}</div>}>
        {lista.length ? <>
          <p className="mb-3 text-sm"><b className="num">{plata(lista.reduce((t, r) => t + Number(r.valor), 0))}</b> en juego. {PASOS.find(([id]) => id === paso)![2]}</p>
          <TablaScroll>
            <thead><tr><th>Cliente</th><th>Ciudad</th><th>Producto</th><th className="text-right">Días</th><th className="text-right">Valor</th><th>Ojo</th><th /></tr></thead>
            <tbody>{lista.map((r) => {
              const wa = whatsapp(r.telefono, d.cuenta);
              const ojo = [r.ya_devolvio && "Ya había devuelto", r.ciudad_mala && "Ciudad que devuelve mucho", r.incompleta && "Dirección incompleta"].filter(Boolean).join(" · ");
              return (
                <tr key={r.guia}>
                  <td><span className="font-medium">{r.nombre ?? "Sin nombre"}</span><span className="block text-xs text-muted num">{r.guia}{r.transportadora ? ` · ${r.transportadora}` : ""}</span></td>
                  <td>{r.ciudad}</td><td className="max-w-[16rem] truncate" title={r.contenido ?? ""}>{r.contenido}</td>
                  <td className="text-right num">{entero(r.dias)}</td><td className="text-right num">{plata(r.valor)}</td><td className="text-xs text-muted">{ojo || "—"}</td>
                  <td>{wa ? <a href={wa} target="_blank" rel="noreferrer" className="rounded-full border border-line px-3 py-1.5 text-xs font-semibold whitespace-nowrap hover:text-text">WhatsApp</a> : <span className="text-xs text-muted">Sin teléfono</span>}</td>
                </tr>
              );
            })}</tbody>
          </TablaScroll>
        </> : <p className="text-sm text-muted">Ninguno por ahora.</p>}
      </Panel>

      <details className="card p-4 sm:p-5">
        <summary className="cursor-pointer font-display text-base font-semibold tracking-tight">Por qué se devuelven</summary>
        <p className="mb-4 mt-1 text-xs text-muted">Pedidos de este mes y los tres anteriores. Un mismo pedido puede estar en dos renglones.</p>
        <TablaScroll>
          <thead><tr><th>Cómo iba el pedido</th><th className="text-right">Devueltos</th><th>Qué hacer</th></tr></thead>
          <tbody>{d.causas.map((c) => <tr key={c.causa}><td className="font-medium">{CAUSAS[c.causa]?.[0] ?? c.causa}</td><Mes c={c} meta={d.meta} /><td className="text-sm text-muted">{CAUSAS[c.causa]?.[1]}</td></tr>)}</tbody>
        </TablaScroll>
        {!!d.ciudades.length && <p className="mt-3 text-sm"><b>Ciudades donde casi todo se devuelve:</b> {d.ciudades.map((c) => `${c.ciudad} (${c.devueltos} de ${c.entregados + c.devueltos})`).join(", ")}. Confirma por llamada antes de despachar allí.</p>}
      </details>
    </div>
  );
}

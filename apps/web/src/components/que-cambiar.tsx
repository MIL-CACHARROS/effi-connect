"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { entero, haceCuanto } from "@/lib/formato";
import { Chip, Panel, Vacio } from "@/components/ui";
import { PASOS } from "@/components/cadena-internet";
import type { DatosInternet, MesLS } from "@/components/ventas-internet";

// 🛠️ Qué cambiar para vender más: un solo listado con Meta, Lucid Bot, Effi, Lucid Sales y lo que recomienda su Consola.
type Plata = (v: unknown) => string;
type Consejo = { clave: string; titulo: string; detalle: string | null; hacer: string; anuncios: string[]; estado: "pendiente" | "resuelto" | "descartado"; visto_en: string };
type Cambio = { id: string; titulo: string; cifras: string; hacer: string; detalle?: string | null; plata: number; etiqueta: string; fuentes: string[]; consejo?: Consejo };

const cuantos = (n: number, uno: string, varios: string) => `${entero(n)} ${n === 1 ? uno : varios}`;
const MALOS = ["no_vende", "pauta_cara", "devoluciones", "precio"];

function cambios(datos: DatosInternet, consejos: Consejo[], ls: MesLS | undefined, plata: Plata): Cambio[] {
  const lista: Cambio[] = [], explicados = new Set<string>();
  for (const c of consejos) {
    const suyos = datos.anuncios.filter((a) => c.anuncios.includes(a.anuncio_id));
    suyos.forEach((a) => explicados.add(a.anuncio_id));
    const suma = (k: "gasto" | "chats" | "pedidos") => suyos.reduce((t, a) => t + (a[k] ?? 0), 0);
    lista.push({ id: c.clave, titulo: c.titulo, detalle: c.detalle, hacer: c.hacer, consejo: c, plata: suma("gasto"), etiqueta: "gastados en sus anuncios",
      cifras: suyos.length ? `${suyos.map((a) => a.anuncio ?? a.anuncio_id).join(" y ")}: ${entero(suma("chats"))} chats y ${cuantos(suma("pedidos"), "pedido", "pedidos")} en estas fechas.` : "Sin anuncios con gasto en estas fechas.",
      fuentes: suyos.length ? ["Consola", "Meta", "Lucid Bot", "Effi"] : ["Consola"] });
  }
  // Un anuncio que la Consola ya explicó no sale otra vez: primero se arregla la causa.
  for (const a of datos.anuncios) {
    const pierde = -(a.queda ?? -(a.gasto ?? 0));
    if (!a.paso || !MALOS.includes(a.paso) || pierde <= 0 || explicados.has(a.anuncio_id)) continue;
    const [, pasa, hacer] = PASOS[a.paso];
    lista.push({ id: `a${a.anuncio_id}`, titulo: `Anuncio ${a.anuncio ?? a.anuncio_id}: ${pasa.toLowerCase()}`, hacer, plata: pierde, etiqueta: "en contra hasta ahora",
      cifras: `Gastó ${plata(a.gasto)}, trajo ${entero(a.chats)} chats y ${cuantos(a.pedidos, "pedido", "pedidos")}: ${entero(a.entregados)} entregados y ${entero(a.devueltos)} devueltos.`, fuentes: ["Meta", "Lucid Bot", "Effi"] });
  }
  const sueltos = datos.sin_cerrar ?? [];
  if (sueltos.length) lista.push({ id: "rescatar", titulo: `${cuantos(sueltos.length, "pedido", "pedidos")} por rescatar`, hacer: "Escríbeles hoy o corrige el dato que falta. Están en la pestaña La cadena.", etiqueta: "en ventas por cerrar",
    plata: sueltos.reduce((t, s) => t + (s.valor ?? 0), 0), cifras: "Los clientes pidieron por el chat, pero no confirmaron o el pedido no subió.", fuentes: ["Lucid Bot", "Effi"] });
  const devuelve = datos.productos.filter((p) => p.devueltos >= 3 && p.devueltos > 0.25 * (p.entregados + p.devueltos)).sort((a, b) => b.devueltos - a.devueltos);
  for (const p of devuelve) {
    const costo = datos.devoluciones.find((d) => d.corte === "producto" && d.nombre === p.producto)?.costo ?? 0;
    lista.push({ id: `d${p.producto}`, titulo: `${p.producto}: lo devuelven mucho`, hacer: "Confirma cada pedido antes de despachar y mira las ciudades en Devoluciones.", plata: costo, etiqueta: "en transportadora",
      cifras: `${entero(p.devueltos)} devueltos de ${entero(p.entregados + p.devueltos)} terminados.`, fuentes: ["Effi"] });
  }
  const atascados = (ls?.por_confirmar ?? 0) + (ls?.en_novedad ?? 0);
  if (ls && atascados) lista.push({ id: "ls", titulo: `${cuantos(atascados, "pedido detenido", "pedidos detenidos")} en Lucid Sales`, hacer: "Confírmalos o resuelve la novedad hoy, antes de que se devuelvan.", plata: 0, etiqueta: "",
    cifras: `${entero(ls.por_confirmar)} por confirmar y ${entero(ls.en_novedad)} con novedad en el último mes leído. Leído ${haceCuanto(ls.leido_en)}.`, fuentes: ["Lucid Sales"] });
  const sinCosto = datos.productos.filter((p) => p.costo_unidad == null && p.unidades > 0);
  if (sinCosto.length) lista.push({ id: "costo", titulo: `Falta el costo de ${cuantos(sinCosto.length, "producto", "productos")}`, hacer: "Míralos en la pestaña Productos: sin el costo no se sabe si ganan.", plata: 0, etiqueta: "",
    cifras: sinCosto.map((p) => p.producto).join(" · "), fuentes: ["Effi"] });
  return lista.sort((a, b) => b.plata - a.plata);
}

const Boton = ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
  <button type="button" onClick={onClick} className="rounded-xl border border-line px-3 py-1.5 text-xs hover:text-text text-muted">{children}</button>;

export function QueCambiar({ datos, plata }: { datos: DatosInternet; plata: Plata }) {
  const [consejos, setConsejos] = useState<Consejo[] | null>(null);
  const [ls, setLs] = useState<MesLS[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cargar = useCallback(async () => {
    const sb = createClient(), [c, l] = await Promise.all([sb.rpc("app_consola_ver"), sb.rpc("app_lucid_sales")]);
    const fallo = c.error ?? l.error;
    setError(fallo ? fallo.message : null);
    setConsejos((c.data as Consejo[] | null) ?? []);
    setLs((l.data as MesLS[] | null) ?? []);
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);
  async function marcar(clave: string, estado: Consejo["estado"]) {
    const { error } = await createClient().rpc("app_consola_marcar", { p_clave: clave, p_estado: estado });
    if (error) setError(error.message); else await cargar();
  }
  if (!consejos) return <p className="text-sm text-muted">Cargando…</p>;
  const lista = cambios(datos, consejos.filter((c) => c.estado === "pendiente"), ls[0], plata), listos = consejos.filter((c) => c.estado !== "pendiente");
  const ganan = datos.anuncios.filter((a) => a.paso === "gana"), leido = consejos.map((c) => c.visto_en).sort().at(-1);
  return (
    <div className="space-y-3">
      {error && <p className="text-sm text-red">No pude leer todos los consejos: {error}</p>}
      <Panel titulo="Qué cambiar para vender más" detalle="Lo que recomienda la Consola de Lucid Sales, cruzado con tu pauta en Meta, tus chats en Lucid Bot y tus entregas en Effi. Primero lo que más plata mueve.">
        {lista.length ? (
          <ol className="divide-y divide-line">
            {lista.map((c, i) => (
              <li key={c.id} className="py-3 first:pt-0 flex gap-3">
                <span className="num text-muted w-5 shrink-0">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                    <h3 className="font-semibold text-sm">{c.titulo}</h3>
                    {c.plata > 0 && <span className="text-sm"><span className="num font-semibold">{plata(c.plata)}</span> <span className="text-xs text-muted">{c.etiqueta}</span></span>}
                  </div>
                  <p className="text-sm mt-1"><b>Haz esto:</b> {c.hacer}</p>
                  <p className="text-xs text-muted mt-1">{c.cifras}{c.detalle && ` ${c.detalle}`}</p>
                  <p className="text-xs text-muted mt-1">Sale de: {c.fuentes.join(" + ")}</p>
                  {c.consejo && <div className="flex flex-wrap gap-2 mt-2"><Boton onClick={() => marcar(c.id, "resuelto")}>Ya lo arreglé</Boton><Boton onClick={() => marcar(c.id, "descartado")}>No me sirve</Boton></div>}
                </div>
              </li>
            ))}
          </ol>
        ) : <Vacio>Nada urgente por cambiar en estas fechas.</Vacio>}
        <p className="text-xs text-muted mt-3">
          Son consejos: el panel no cambia anuncios, productos ni mensajes. Las cifras de un renglón pueden repetirse en otro, no las sumes.
          {leido ? ` Consola leída ${haceCuanto(leido)}.` : " Todavía no hay consejos de la Consola guardados: pídele a Claude que la lea."}
        </p>
      </Panel>
      {ganan.length > 0 && (
        <Panel titulo="Lo que sí funciona" detalle="Estos anuncios ganan. Pásales la plata de los que pierden, si hay mercancía.">
          <ul className="space-y-2 text-sm">
            {ganan.map((a) => <li key={a.anuncio_id} className="flex flex-wrap justify-between gap-x-4"><Chip s="verde">{a.anuncio ?? a.anuncio_id}</Chip><span className="text-muted">{entero(a.entregados)} entregados · quedan <span className="num font-semibold text-text">{plata(a.queda)}</span></span></li>)}
          </ul>
        </Panel>
      )}
      {listos.length > 0 && (
        <Panel titulo="Consejos ya cerrados">
          <ul className="space-y-2 text-sm">
            {listos.map((c) => <li key={c.clave} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"><span>{c.titulo} <span className="text-xs text-muted">({c.estado === "resuelto" ? "arreglado" : "no sirve"})</span></span><Boton onClick={() => marcar(c.clave, "pendiente")}>Volver a mostrar</Boton></li>)}
          </ul>
        </Panel>
      )}
    </div>
  );
}

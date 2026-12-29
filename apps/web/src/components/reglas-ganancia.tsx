import type { ReactNode } from "react";
import { Panel } from "@/components/ui";

// Las reglas fijas con las que el dueño confirmó que se calcula todo. No cambiar el texto sin su autorización.
const REGLAS: [string, ReactNode][] = [
  ["Costo", <>el de Effi <b>+ su IVA</b> (19 % o 5 %). Un costo en $0 no vale: dice «Falta costo».</>],
  ["Venta en Principal, Todo es Bello y Mega Precios, y en Caldas", <>el precio <b>dentro</b> del paréntesis.</>],
  ["Venta en Página web", <>el precio de <b>afuera</b>. Ya trae IVA y envío.</>],
  ["Combos de Página web", <>el costo sale del <b>ID de abajo</b>, el artículo original que descuenta inventario.</>],
  ["Utilidad", "venta con IVA − costo con IVA."],
  ["Porcentaje", "utilidad ÷ precio de venta, igual que en Effi."],
  ["Ganancia real en Página web", "a la utilidad se le restan flete de ida, devoluciones, 4x1000, cobros de la wallet y pauta."],
  ["No se resta", "el IVA de la DIAN."],
  ["Effi manda", "si otro sistema dice algo distinto, vale Effi."],
];

export function ReglasGanancia() {
  return (
    <div id="reglas" className="mt-4 scroll-mt-4">
      <Panel titulo="📌 Las 9 reglas fijas" detalle="Así se calcula todo en el panel.">
        <ol className="grid gap-2.5 text-sm">
          {REGLAS.map(([nombre, texto], i) => (
            <li key={nombre} className="flex gap-3"><span className="num w-4 shrink-0 text-right font-semibold text-blue">{i + 1}</span><span><b>{nombre}:</b> {texto}</span></li>
          ))}
        </ol>
        <p className="mt-4 rounded-lg border-l-4 border-l-amber bg-tint/5 p-3 text-sm"><b>Ojo:</b> el dato solo sale bueno si el artículo tiene costo en Effi. En Caldas y en ventas generales como HOGAR y SALDOS falta ese costo, así que ahí todavía no se puede saber la ganancia real.</p>
      </Panel>
    </div>
  );
}

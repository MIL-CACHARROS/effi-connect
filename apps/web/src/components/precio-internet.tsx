import type { CuentaProducto } from "@/lib/ganancia";
import { diaCorto, entero, pct } from "@/lib/formato";
import { Panel, TablaScroll, Vacio } from "@/components/ui";

// Página web: qué queda de cada unidad y desde qué precio no se pierde. Los precios se cambian en Effi, nunca desde aquí.
const plata = (v: number | null) => (v == null ? "—" : `${v < 0 ? "-" : ""}$${entero(Math.abs(Math.round(v)))}`);

export function PrecioInternet({ productos, desde, hasta }: { productos: CuentaProducto[]; desde: string; hasta: string }) {
  const filas = [...productos].sort((a, b) => Number(b.firme) - Number(a.firme) || b.cerrados - a.cerrados);
  return (
    <Panel className="mt-4" titulo="🛍️ Página web: precio para no perder"
      detalle={`Por unidad entregada, con pedidos del ${diaCorto(desde)} al ${diaCorto(hasta)}. Los más nuevos no se cuentan: todavía se pueden devolver.`}>
      {!filas.length ? <Vacio>No hay pedidos terminados en esas fechas.</Vacio> : (
        <TablaScroll>
          <thead><tr><th>Producto</th><th>Le pagan</th><th>Costo + IVA</th><th>Fletes y devoluciones</th><th>Pauta</th><th>Le queda</th><th>Precio para no perder</th><th>Se devuelve</th></tr></thead>
          <tbody>
            {filas.map((p) => (
              <tr key={p.producto} className={p.firme ? "" : "opacity-60"}>
                <td className="max-w-[18rem] whitespace-normal">{p.producto}{!p.firme && <span className="block text-xs text-muted">Solo {entero(p.cerrados)} terminados: no es firme</span>}</td>
                <td className="num">{plata(p.precio)}</td><td className="num">{plata(p.costo)}</td><td className="num">{plata(p.transporte)}</td><td className="num">{plata(p.pauta)}</td>
                <td className={`num font-semibold ${p.queda != null && p.queda <= 0 ? "text-red" : ""}`}>{plata(p.queda)}</td>
                <td className="num font-semibold">{plata(p.minimo)}</td><td className="num">{pct(p.devolucion, 0)}</td>
              </tr>
            ))}
          </tbody>
        </TablaScroll>
      )}
    </Panel>
  );
}

import { deCadaCien, type CuentaProducto } from "@/lib/ganancia";
import { diaCorto, entero, haceCuanto, pct } from "@/lib/formato";
import { Panel, TablaScroll, Vacio } from "@/components/ui";

// Página web: qué queda de verdad de cada venta y desde qué precio no se pierde. Los precios se cambian en Effi, nunca desde aquí.
const plata = (v: number | null) => (v == null ? "—" : `${v < 0 ? "-" : ""}$${entero(Math.abs(Math.round(v)))}`);
const cien = (v: number) => `$${Math.abs(v).toFixed(1).replace(".", ",")}`;
const PARTES = [["producto", "El producto", "var(--muted)"], ["flete", "Flete de ida y cobros", "var(--amber)"], ["pauta", "Pauta", "var(--blue)"], ["devoluciones", "Devoluciones", "var(--cyan)"]] as const;

function Tarjeta({ p }: { p: CuentaProducto }) {
  const d = deCadaCien(p), gana = d.queda > 0, ancho = Math.max(100, 100 - d.queda);
  return (
    <article className="min-w-0 rounded-xl border border-line p-4">
      <h3 className="text-sm font-semibold break-words">{p.producto}</h3>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div><p className="text-xs text-muted">Real, con todo descontado</p><p className={`num mt-1 text-3xl font-semibold leading-none ${gana ? "text-green" : "text-red"}`}>{pct(p.real)}</p></div>
        <div className="text-right"><p className="text-xs text-muted">Solo venta − costo</p><p className="num mt-1 text-lg leading-none text-muted">{pct(p.margen)}</p></div>
      </div>
      <p className="mt-4 text-xs text-muted">De cada $100 que te pagan:</p>
      <div className="mt-1.5 flex h-3 gap-px overflow-hidden rounded-full bg-tint/5" aria-hidden>
        {PARTES.map(([k, , color]) => <span key={k} style={{ width: `${(d[k] / ancho) * 100}%`, background: color }} />)}
        {gana && <span style={{ width: `${(d.queda / ancho) * 100}%`, background: "var(--green)" }} />}
      </div>
      <dl className="mt-3 grid gap-1.5 text-sm">
        {PARTES.map(([k, nombre, color]) => (
          <div key={k} className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: color }} /><dt className="flex-1">{nombre}</dt><dd className="num">{cien(d[k])}</dd></div>
        ))}
        <div className={`mt-1 flex items-center gap-2 border-t border-line pt-2 font-semibold ${gana ? "text-green" : "text-red"}`}><dt className="flex-1">{gana ? "Te quedan" : "Pierdes"}</dt><dd className="num">{cien(d.queda)}</dd></div>
      </dl>
    </article>
  );
}

export function PrecioInternet({ productos, desde, hasta, calculado }: { productos: CuentaProducto[]; desde: string; hasta: string; calculado?: string }) {
  const filas = [...productos].sort((a, b) => Number(b.firme) - Number(a.firme) || b.cerrados - a.cerrados);
  const firmes = filas.filter((p) => p.firme && p.queda != null);
  return (
    <Panel className="mb-4" titulo="🛍️ Página web: tu ganancia real"
      detalle={<>Pedidos ya terminados, del {diaCorto(desde)} al {diaCorto(hasta)}. Los más nuevos no se cuentan: todavía se pueden devolver.{calculado && <span suppressHydrationWarning> Calculado {haceCuanto(calculado)}.</span>}</>}>
      {!filas.length ? <Vacio>No hay pedidos terminados en esas fechas.</Vacio> : (
        <>
          {firmes.length > 0 && <div className="mb-6 grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">{firmes.map((p) => <Tarjeta key={p.producto} p={p} />)}</div>}
          <h3 className="mb-2 text-sm font-semibold">En pesos, por unidad entregada, y el precio para no perder</h3>
          <TablaScroll>
            <thead><tr><th>Producto</th><th>Le pagan</th><th>Costo + IVA</th><th>Flete y cobros</th><th>Devoluciones</th><th>Pauta</th><th>Le queda</th><th>% real</th><th>Precio para no perder</th><th>Se devuelve</th></tr></thead>
            <tbody>
              {filas.map((p) => (
                <tr key={p.producto} className={p.firme ? "" : "opacity-60"}>
                  <td className="min-w-[12rem] max-w-[18rem] whitespace-normal!">{p.producto}{!p.firme && <span className="block text-xs text-muted">Solo {entero(p.cerrados)} {p.cerrados === 1 ? "terminado" : "terminados"}: no es firme</span>}</td>
                  <td className="num">{plata(p.precio)}</td><td className="num">{plata(p.costo)}</td><td className="num">{plata(p.transporte - p.devoluciones)}</td><td className="num">{plata(p.devoluciones)}</td><td className="num">{plata(p.pauta)}</td>
                  <td className={`num font-semibold ${p.queda != null && p.queda <= 0 ? "text-red" : ""}`}>{plata(p.queda)}</td><td className={`num font-semibold ${p.real != null && p.real <= 0 ? "text-red" : ""}`}>{pct(p.real)}</td>
                  <td className="num font-semibold">{plata(p.minimo)}</td><td className="num">{pct(p.devolucion, 0)}</td>
                </tr>
              ))}
            </tbody>
          </TablaScroll>
        </>
      )}
    </Panel>
  );
}

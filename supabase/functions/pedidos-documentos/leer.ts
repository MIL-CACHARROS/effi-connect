// De cada documento de Effi deja solo lo que hace falta para la cuenta del pedido: número, fecha, valor y a qué venta apunta.
// Ni nombres, ni teléfonos, ni direcciones. Sin red, para poder probarlo.
type Json = Record<string, any>;
export type Venta = { t: number; sucursal: number; id: number; numero: string; fecha: string | null; total: number; pdte: number; vigente: boolean };
export type Ajuste = { tipo: 'nota_credito' | 'devolucion' | 'ingreso'; sucursal: number; id: number; numero: string; fecha: string | null; vigente: boolean; t_ref: number; sucursal_ref: number; id_ref: number; valor: number };

const num = (x: unknown) => Number(x) || 0;
const utc = (s: unknown) => (typeof s === 'string' && s ? `${s.replace(' ', 'T')}Z` : null); // Effi entrega las horas en UTC
const vigente = (r: Json) => String(r.vigente) !== '0' && r.vigente !== false && r.fecha_anular == null;
const base = (r: Json) => ({ sucursal: num(r.sucursal), id: num(r.id), numero: String(r.id_transaccion ?? r.id), fecha: utc(r.fecha_trans), vigente: vigente(r) });

export const RECURSOS = ['factura_v', 'remision_v', 'nota_credito_v', 'devolucion_v', 'ingreso'] as const;
export type Recurso = (typeof RECURSOS)[number];

export function leer(recurso: Recurso, filas: Json[]): { ventas: Venta[]; ajustes: Ajuste[] } {
  const ventas: Venta[] = [], ajustes: Ajuste[] = [];
  for (const r of filas) {
    const b = base(r);
    if (recurso === 'factura_v' || recurso === 'remision_v') ventas.push({ t: recurso === 'factura_v' ? 1 : 4, ...b, total: num(r.total), pdte: num(r.pdte_cobro) });
    else if (recurso === 'nota_credito_v') ajustes.push({ tipo: 'nota_credito', ...b, t_ref: num(r.t_trans_ref) || 1, sucursal_ref: num(r.sucursal_ref), id_ref: num(r.id_trans_ref), valor: num(r.total) });
    else if (recurso === 'devolucion_v') ajustes.push({ tipo: 'devolucion', ...b, t_ref: 4, sucursal_ref: num(r.sucursal_remision_v), id_ref: num(r.id_remision_v), valor: num(r.total) });
    else {
      // Un comprobante puede abonar varias ventas, y la misma venta en varios renglones.
      const por = new Map<string, Ajuste>();
      for (const d of Array.isArray(r.lista_detalles) ? r.lista_detalles : []) {
        if (d?.id_trans_ref == null) continue;
        const clave = `${d.t_trans_ref}-${d.sucursal_ref}-${d.id_trans_ref}`, valor = num(d.subtotal ?? d.total), ya = por.get(clave);
        if (ya) ya.valor += valor;
        else por.set(clave, { tipo: 'ingreso', ...b, t_ref: num(d.t_trans_ref), sucursal_ref: num(d.sucursal_ref), id_ref: num(d.id_trans_ref), valor });
      }
      ajustes.push(...por.values());
    }
  }
  return { ventas, ajustes: ajustes.filter((a) => a.id_ref > 0) };
}

export type Tramo = { desde: string; hasta: string; completo: string | null };
const DIA_MS = 86_400_000, TRAMO = 10;
const dia = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Qué fechas leer, en orden: lo último, la historia que falta (del más nuevo al más viejo) y, si ya está completa, 75 días otra vez.
 *  `completo` = al terminar ese tramo la copia va completa desde ese día. */
export function tramos(hoy: number, listo: string | null, inicio: string, reciente: string): Tramo[] {
  const tope = Date.parse(inicio), r: Tramo[] = [];
  let h = Math.max(hoy - TRAMO * DIA_MS, tope);
  r.push({ desde: dia(h), hasta: dia(hoy), completo: listo ? null : dia(h) });
  if (listo && listo <= inicio) {
    for (const fin = Math.max(Date.parse(reciente), tope); h > fin;) { const d = Math.max(h - TRAMO * DIA_MS, fin); r.push({ desde: dia(d), hasta: dia(h), completo: null }); h = d; }
    return r;
  }
  if (listo) h = Math.min(h, Date.parse(listo));
  while (h > tope) { const d = Math.max(h - TRAMO * DIA_MS, tope); r.push({ desde: dia(d), hasta: dia(h), completo: dia(d) }); h = d; }
  return r;
}

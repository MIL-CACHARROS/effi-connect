// El IVA de un artículo de Effi en % (19, 5, 0). Sin red, para poder probarlo.
type Json = Record<string, any>;
const txt = (x: unknown) => (x == null ? '' : String(x).trim());
const numOnull = (x: unknown) => { const n = x == null || x === '' ? NaN : Number(x); return Number.isFinite(n) ? n : null; };
const lista = (x: unknown): Json[] => (Array.isArray(x) ? x : []);

/** Tasa en % de un impuesto de Effi, o null si no es un porcentaje (p. ej. un valor fijo por unidad). */
export function tasa(i: Json): number | null {
  const calculo = txt(i.nombre_t_calculo ?? i.nombre_tipo_calculo ?? i.tipo_calculo);
  if (calculo && !/porc|%/i.test(calculo) && /valor|fij|unidad/i.test(calculo)) return null;
  for (const k of ['porcentaje', 'valor', 'tarifa', 'tasa']) { const v = numOnull(i[k]); if (v != null && v >= 0 && v <= 100) return v; }
  const m = `${txt(i.nombre)} ${txt(i.etiqueta)}`.match(/(\d+(?:[.,]\d+)?)\s*%/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

/** Los impuestos de la empresa que son IVA y tienen un porcentaje: id → %. */
export function tasasIva(impuestos: Json[]): Map<number, number> {
  const r = new Map<number, number>();
  for (const i of impuestos) { const t = tasa(i); if (t != null && /\biva\b/i.test(`${txt(i.nombre)} ${txt(i.etiqueta)}`)) r.set(Number(i.id), t); }
  return r;
}

/** El IVA del artículo. null = Effi no dice cuál tiene (no es lo mismo que 0 %). */
export function ivaDe(r: Json, tasas: Map<number, number>): number | null {
  for (const i of lista(r.lista_impuesto ?? r.lista_impuestos ?? r.impuesto)) {
    const conocido = tasas.get(Number(typeof i === 'object' && i ? (i.impuesto ?? i.id) : i));
    if (conocido != null) return conocido;
    const etiqueta = typeof i === 'object' && i ? txt(i.etiqueta_impuesto ?? i.etiqueta ?? i.nombre) : '';
    if (/\biva\b/i.test(etiqueta)) { const t = tasa({ etiqueta }); if (t != null) return t; }
  }
  return null;
}

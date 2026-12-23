// Lo que se lee en la pantalla de Lucid Sales, revisado antes de guardarlo en el panel. Solo cifras: sin datos de clientes.

export class DatoMalo extends Error {}
type Json = Record<string, any>;

const TOTALES = ['ventas', 'pedidos', 'inversion', 'mensajes', 'confirmados', 'cancelados', 'por_confirmar', 'en_transito', 'en_novedad', 'entregados', 'devueltos'] as const;
const DEL_ANUNCIO = ['mensajes', 'pedidos', 'ventas', 'clics', 'inversion'] as const;

const numero = { type: 'number', minimum: 0 };
const cifras = (campos: readonly string[]) => Object.fromEntries(campos.map((c) => [c, numero]));

export const CAMPOS = {
  mes: { type: 'string', description: 'Mes completo que se leyó, AAAA-MM.' },
  ...cifras(TOTALES),
  anuncios: {
    type: 'array', maxItems: 300, description: 'Todas las filas de la tabla de anuncios. "N/A" va como null.',
    items: {
      type: 'object', additionalProperties: false, required: ['anuncio', 'producto', ...DEL_ANUNCIO],
      properties: { campana: { type: ['string', 'null'] }, conjunto: { type: ['string', 'null'] }, anuncio: { type: 'string' }, producto: { type: 'string' }, ...cifras(DEL_ANUNCIO) },
    },
  },
};
export const OBLIGATORIOS = Object.keys(CAMPOS);

function cifra(o: Json, campo: string): number {
  const n = o?.[campo];
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e12) throw new DatoMalo(`"${campo}" debe ser un número, sin puntos ni signos.`);
  return n;
}
function nombre(o: Json, campo: string, obligatorio: boolean): string | null {
  const v = typeof o?.[campo] === 'string' ? o[campo].trim() : '';
  if ((!v && obligatorio) || v.length > 200) throw new DatoMalo(`Falta "${campo}" en un anuncio o es demasiado largo.`);
  return v || null;
}

/** Devuelve solo los campos conocidos. Si la tabla no suma lo mismo que los totales, algo se leyó mal y no se guarda. */
export function revisar(a: Json): { mes: string; datos: Json } {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(String(a.mes ?? ''))) throw new DatoMalo('"mes" debe ser AAAA-MM.');
  if (!Array.isArray(a.anuncios) || a.anuncios.length > 300) throw new DatoMalo('Falta la lista de anuncios o pasa de 300.');
  const totales = Object.fromEntries(TOTALES.map((c) => [c, cifra(a, c)]));
  const anuncios = a.anuncios.map((x: Json) => ({
    campana: nombre(x, 'campana', false), conjunto: nombre(x, 'conjunto', false), anuncio: nombre(x, 'anuncio', true), producto: nombre(x, 'producto', true),
    ...Object.fromEntries(DEL_ANUNCIO.map((c) => [c, cifra(x, c)])),
  }));
  for (const c of ['ventas', 'pedidos', 'inversion'] as const) {
    const suma = anuncios.reduce((s: number, x: Json) => s + x[c], 0);
    // Cada fila puede venir redondeada a pesos.
    if (Math.abs(suma - totales[c]!) > (c === 'pedidos' ? 0 : anuncios.length)) {
      throw new DatoMalo(`No se guardó: los anuncios suman ${suma} en "${c}" y el total dice ${totales[c]}. Vuelve a leer la pantalla.`);
    }
  }
  return { mes: `${a.mes}-01`, datos: { ...totales, anuncios } };
}

// Consejos leídos en la Consola de Lucid Sales, revisados antes de guardarlos en el panel. Sin datos de clientes.
import { DatoMalo } from './lucid-sales.ts';
type Json = Record<string, any>;

const texto = (max: number, d: string) => ({ type: 'string', maxLength: max, description: d });
export const CAMPOS_CONSOLA = {
  consejos: {
    type: 'array', minItems: 1, maxItems: 30, description: 'Un renglón por problema. Para el mismo problema usa siempre la misma clave (ver ver_consejos_consola).',
    items: {
      type: 'object', additionalProperties: false, required: ['clave', 'titulo', 'hacer'],
      properties: {
        clave: { type: 'string', pattern: '^[a-z0-9-]{3,60}$', description: 'Nombre corto y fijo: minúsculas, números y guiones.' },
        titulo: texto(120, 'Qué pasa, en palabras sencillas.'),
        detalle: texto(500, 'Qué encontró la Consola y qué se comprobó. Sin nombres ni teléfonos de clientes.'),
        hacer: texto(300, 'Qué hay que cambiar.'),
        anuncios: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^\\d{5,25}$' }, description: 'Id de los anuncios de Meta afectados, para cruzarlos con su gasto y sus pedidos.' },
        resuelto: { type: 'boolean', description: 'true si la Consola ya no lo muestra o se comprobó que quedó arreglado.' },
      },
    },
  },
};

/** Devuelve solo los campos conocidos. Un celular o un correo delatan datos de un cliente: no se guarda nada. */
export function revisarConsejos(a: Json): Json[] {
  if (!Array.isArray(a?.consejos) || !a.consejos.length || a.consejos.length > 30) throw new DatoMalo('Falta la lista de consejos o pasa de 30.');
  return a.consejos.map((c: Json) => {
    const leer = (campo: string, max: number, obligatorio = true) => {
      const v = typeof c?.[campo] === 'string' ? c[campo].trim() : '';
      if ((!v && obligatorio) || v.length > max) throw new DatoMalo(`Falta "${campo}" en un consejo o es demasiado largo.`);
      if (/@|3\d{2}[\s.-]?\d{3}[\s.-]?\d{4}/.test(v)) throw new DatoMalo(`"${campo}" parece traer el celular o el correo de un cliente. Quítalo.`);
      return v || null;
    };
    const clave = String(c?.clave ?? ''), anuncios = c?.anuncios ?? [];
    if (!/^[a-z0-9-]{3,60}$/.test(clave)) throw new DatoMalo('"clave" solo lleva minúsculas, números y guiones.');
    if (!Array.isArray(anuncios) || anuncios.length > 20 || anuncios.some((x) => typeof x !== 'string' || !/^\d{5,25}$/.test(x))) throw new DatoMalo('"anuncios" debe ser una lista de id de Meta.');
    return { clave, titulo: leer('titulo', 120)!.replace(/\.+$/, ''), detalle: leer('detalle', 500, false), hacer: leer('hacer', 300), anuncios, resuelto: c.resuelto === true };
  });
}

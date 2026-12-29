// Artículo original de cada combo, leído en la ficha del combo en Effi (la API no lo entrega) y revisado antes de guardarlo. Solo números.
import { DatoMalo } from './lucid-sales.ts';
type Json = Record<string, any>;

const idEffi = (d: string) => ({ type: 'integer', minimum: 1, description: d });
export const CAMPOS_COMBOS = {
  combos: {
    type: 'array', minItems: 1, maxItems: 100, description: 'Un renglón por combo.',
    items: {
      type: 'object', additionalProperties: false, required: ['combo', 'articulos'],
      properties: {
        combo: idEffi('ID del combo en Effi.'),
        articulos: {
          type: 'array', minItems: 1, maxItems: 20, description: 'Todos los renglones de "Artículos del combo".',
          items: {
            type: 'object', additionalProperties: false, required: ['articulo', 'cantidad'],
            properties: { articulo: idEffi('ID del artículo original.'), cantidad: { type: 'number', exclusiveMinimum: 0, maximum: 1000, description: 'Unidades que lleva el combo (el número antes del *).' } },
          },
        },
      },
    },
  },
};

export function revisarCombos(a: Json): Json[] {
  const lista = (v: unknown, max: number): Json[] => {
    if (!Array.isArray(v) || !v.length || v.length > max) throw new DatoMalo('Falta la lista de combos o de artículos, o es demasiado larga.');
    return v;
  };
  const numero = (v: unknown) => { if (!Number.isSafeInteger(v) || (v as number) < 1) throw new DatoMalo('Un ID de Effi no es válido.'); return v; };
  const sinRepetir = (l: Json[], campo: string) => { if (new Set(l.map((x) => x[campo])).size < l.length) throw new DatoMalo('Hay un ID repetido.'); return l; };
  return sinRepetir(lista(a?.combos, 100).map((c) => ({
    combo: numero(c?.combo),
    articulos: sinRepetir(lista(c?.articulos, 20).map((r) => {
      if (typeof r?.cantidad !== 'number' || !(r.cantidad > 0 && r.cantidad <= 1000)) throw new DatoMalo('La cantidad de un artículo no es válida.');
      return { articulo: numero(r.articulo), cantidad: r.cantidad };
    }), 'articulo'),
  })), 'combo');
}

import { describe, expect, it } from 'vitest';
import { ivaDe, tasasIva } from '../functions/compras/iva.ts';

describe('IVA de un artículo de Effi', () => {
  const tasas = tasasIva([{ id: '1', nombre: 'IVA 19%', nombre_t_calculo: 'Porcentaje', valor: '19.0000' }, { id: 2, nombre: 'IVA 5%', valor: 5 },
    { id: 3, nombre: 'IVA exento', valor: 0 }, { id: 4, nombre: 'Impoconsumo', valor: 8 }]);
  it('usa el del artículo: 19, 5 o 0', () => {
    expect([[{ impuesto: '1' }], [{ impuesto: 2 }], [{ impuesto: 4 }, { impuesto: 3 }]].map((impuesto) => ivaDe({ impuesto }, tasas))).toEqual([19, 5, 0]);
  });
  it('sin la lista de impuestos lee la etiqueta', () => {
    expect(ivaDe({ impuesto: [{ impuesto: 9, etiqueta_impuesto: 'IVA 5%' }] }, new Map())).toBe(5);
  });
  it('null cuando Effi no dice cuál tiene', () => {
    expect([ivaDe({}, tasas), ivaDe({ impuesto: [] }, tasas), ivaDe({ impuesto: [{ impuesto: 4, etiqueta_impuesto: 'ICO 8%' }] }, tasas)]).toEqual([null, null, null]);
  });
});

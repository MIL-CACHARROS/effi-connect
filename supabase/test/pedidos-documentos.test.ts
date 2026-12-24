import { describe, expect, it } from 'vitest';
import { leer, tramos } from '../functions/pedidos-documentos/leer.ts';

const doc = { sucursal: '5', id: '10', id_transaccion: 'PRU-10', fecha_trans: '2026-08-05 15:00:00', total: '100000.0000', vigente: '1', fecha_anular: null, nombre_cliente: 'Persona Inventada' };
const base = { sucursal: 5, id: 10, numero: 'PRU-10', fecha: '2026-08-05T15:00:00Z', vigente: true };

describe('documentos de Effi de cada pedido', () => {
  it('deja solo número, fecha, valor y la venta a la que apunta', () => {
    expect(leer('factura_v', [{ ...doc, pdte_cobro: '5000.0000' }])).toEqual({ ventas: [{ t: 1, ...base, total: 100000, pdte: 5000 }], ajustes: [] });
    expect(leer('remision_v', [doc]).ventas[0]).toMatchObject({ t: 4, pdte: 0 });
    expect(leer('nota_credito_v', [{ ...doc, t_trans_ref: '1', sucursal_ref: '5', id_trans_ref: '77' }]).ajustes).toEqual([{ tipo: 'nota_credito', ...base, t_ref: 1, sucursal_ref: 5, id_ref: 77, valor: 100000 }]);
    expect(leer('devolucion_v', [{ ...doc, sucursal_remision_v: '5', id_remision_v: '78' }]).ajustes[0]).toMatchObject({ tipo: 'devolucion', t_ref: 4, id_ref: 78 });
  });
  it('un comprobante de ingreso puede abonar varias ventas', () => {
    const lista_detalles = [{ t_trans_ref: 1, sucursal_ref: 5, id_trans_ref: 77, subtotal: '60000' }, { t_trans_ref: 1, sucursal_ref: 5, id_trans_ref: 77, subtotal: '10000' }, { t_trans_ref: 1, sucursal_ref: 5, id_trans_ref: 78, subtotal: '30000' }, { id_trans_ref: null, subtotal: '1' }];
    expect(leer('ingreso', [{ ...doc, lista_detalles }]).ajustes.map((a) => [a.id_ref, a.valor])).toEqual([[77, 70000], [78, 30000]]);
  });
  it('los anulados quedan marcados', () => {
    expect(leer('factura_v', [{ ...doc, vigente: '0' }, { ...doc, fecha_anular: '2026-08-06 10:00:00' }]).ventas.map((v) => v.vigente)).toEqual([false, false]);
  });
  it('la historia avanza por tramos y sigue donde quedó', () => {
    const hoy = Date.parse('2026-08-31T12:00:00Z');
    expect(tramos(hoy, null, '2026-08-05', '2026-06-17')).toEqual([
      { desde: '2026-08-21', hasta: '2026-08-31', completo: '2026-08-21' },
      { desde: '2026-08-11', hasta: '2026-08-21', completo: '2026-08-11' },
      { desde: '2026-08-05', hasta: '2026-08-11', completo: '2026-08-05' }]);
    expect(tramos(hoy, '2026-08-11', '2026-08-05', '2026-06-17').map((t) => t.desde)).toEqual(['2026-08-21', '2026-08-05']);
    // Completa: relee lo reciente sin tocar hasta dónde va.
    const otra = tramos(hoy, '2026-01-01', '2026-01-01', '2026-06-17');
    expect(otra.at(-1)).toEqual({ desde: '2026-06-17', hasta: '2026-06-22', completo: null });
  });
});

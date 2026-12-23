import { describe, expect, it } from 'vitest';
import { esDePedidos, leerPedido } from '../functions/pedidos-anuncio/leer.ts';

describe('pedidos y anuncios de Lucid Bot', () => {
  it('saca guía y anuncio, venga como lista o como objeto', () => {
    const c = { guia_transportadora: '240000000001', json_lucid_sales: '{"id": 7000002, "notes": "mal "escapado"", "ad": "120000000000000001"}', Mensaje_lucidsales: '{"ok":true,"id":"7000001"}', 'Anuncio Facebook': '120000000000000002' };
    const bien = { contacto_id: '7', guia: '240000000001', anuncio_id: '120000000000000001', lucid_sales_id: '7000001' };
    expect(leerPedido('7', c)).toEqual(bien);
    expect(leerPedido('7', { data: Object.entries(c).map(([name, value]) => ({ name, value })) })).toEqual(bien);
    expect(leerPedido('7', { ...c, Mensaje_lucidsales: '{"ok":true}' }).lucid_sales_id).toBe('7000002');
    expect(leerPedido('7', [{ name: 'Anuncio Facebook', value: '120000000000000002' }])).toEqual({ contacto_id: '7', guia: '', anuncio_id: '120000000000000002', lucid_sales_id: '' });
  });
  it('no inventa cuando faltan o vienen raros', () => {
    for (const d of [null, [], { data: [] }, { guia_transportadora: 'sin guía aún', json_lucid_sales: '{"ad": ""}', 'Anuncio Facebook': 'NO_MATCH' }]) {
      expect(leerPedido('7', d)).toEqual({ contacto_id: '7', guia: '', anuncio_id: '', lucid_sales_id: '' });
    }
  });
  it('reconoce los embudos de pedidos', () => {
    expect(['Pedidos - Chat', 'Pedidos - Landing', 'Estados de pedido', 'Garantía', 'Oficina'].filter(esDePedidos)).toEqual(['Pedidos - Chat', 'Pedidos - Landing', 'Estados de pedido']);
  });
});

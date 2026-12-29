import { describe, expect, it } from 'vitest';
import { esDeCierre, esDePedidos, leerPedido, leerSinCerrar } from '../functions/pedidos-anuncio/leer.ts';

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
  it('saca los pedidos sin cerrar sin guardar nombre ni dirección', () => {
    const o = (title: string, x: object = {}) => ({ id: '9', contact_id: '573000000001', title, value: '0.00', status: 'open', created_at: '2026-12-05 01:00:00', stage: { id: 1, name: 'Pendiente por confirmar' }, ...x });
    const leer = (x: Record<string, any>) => leerSinCerrar(x, (s) => String(s));
    const texto = '*Resumen de tu pedido* 📝\n\n*Nombre:* 👤 Ana Prueba  \n*Productos:* 📦  \n  - 2 x VENTILADOR 16" UNO — Color: Rojo  \n- 1 x VASO\n*Total pedido:* 💰 $105.000\n*Dirección:* 🏡 Calle 1 x 2';
    const r = leer(o(texto, { value: '99.00' }));
    expect(r).toEqual({ oportunidad_id: '9', contacto_id: '573000000001', motivo: 'sin_confirmar', producto: '2 x VENTILADOR 16" UNO + 1 x VASO', valor: 105000, creado_en: '2026-12-05 01:00:00' });
    for (const [t, v] of [['145000 pesos', 145000], ['105.000,00', 105000], ['por definir', null]] as const) expect(leer(o(`*Total pedido:* 💰 ${t}`))!.valor).toBe(v);
    const error = (msg: string, extra = '') => leer(o(`{"ok":false,"msg":"${msg}"${extra}}`, { value: '120000.00', stage: undefined, stage_id: '3' }));
    expect(error('', ',"path":"phone"')).toMatchObject({ motivo: 'telefono', valor: 120000, producto: '' });
    expect(error('Ciudad o departamento no encontrados')!.motivo).toBe('ciudad');
    expect(error('Faltan campos obligatorios')!.motivo).toBe('faltan_datos');
    expect(error('raro')!.motivo).toBe('otro');
    expect(leer(o('1 x VASO', { stage: { name: 'Corregido - Por Subir' } }))).toMatchObject({ motivo: 'por_subir', producto: '1 x VASO' });
    expect(leer(o(texto, { status: 'lost' }))).toBeNull();
    expect(leer(o('1 x VASO', { stage: { name: 'Pedidos Subidos' } }))).toBeNull();
    expect(['Pedidos - Chat', 'Estados de pedido'].map(esDeCierre)).toEqual([true, false]);
  });
  it('reconoce los embudos de pedidos', () => {
    expect(['Pedidos - Chat', 'Pedidos - Landing', 'Estados de pedido', 'Garantía', 'Oficina'].filter(esDePedidos)).toEqual(['Pedidos - Chat', 'Pedidos - Landing', 'Estados de pedido']);
  });
});

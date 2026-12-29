import { describe, expect, it } from 'vitest';
import { HERRAMIENTAS, atender, type Leer } from '../functions/lucid-bot/mcp.ts';

const pedir = (method: string, params?: unknown, leer: Leer | null = async () => ({ status: 200, datos: [] })) =>
  atender({ jsonrpc: '2.0', id: 1, method, params }, leer) as Promise<any>;
const usar = (name: string, args: unknown, leer?: Leer | null) => pedir('tools/call', { name, arguments: args }, leer);

describe('conector de Lucid Bot', () => {
  it('saluda, lista herramientas de solo lectura y no contesta notificaciones', async () => {
    expect((await pedir('initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'lucid-bot' } });
    expect((await pedir('initialize', { protocolVersion: 'otra' })).result.protocolVersion).toBe('2025-11-25');
    const { tools } = (await pedir('tools/list')).result;
    expect(tools).toHaveLength(HERRAMIENTAS.length + 8);
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: !t.name.startsWith('guardar_'), destructiveHint: t.name.startsWith('guardar_') });
    expect(await atender({ jsonrpc: '2.0', method: 'notifications/initialized' }, null)).toBeNull();
    expect((await atender([], null))!.error.code).toBe(-32600);
    expect((await pedir('resources/list')).error.code).toBe(-32601);
    expect((await usar('borrar', {})).error.code).toBe(-32602);
  });
  it('arma las rutas y junta los bloques', async () => {
    const rutas: string[] = [];
    const leer: Leer = async (r) => { rutas.push(r); return { status: 200, datos: { r } }; };
    await usar('oportunidades', { embudo_id: 7, contacto_id: 3, cantidad: 999 }, leer);
    await usar('buscar_contacto', { campo: 'phone', valor: '+57 300&x=1' }, leer);
    await usar('respuestas_de_asesor', { asesor_id: 5, desde: '2026-12-01', hasta: '2026-12-01' }, leer);
    expect(rutas).toEqual([
      '/pipelines/7/opportunities?contact_id=3&offset=0&limit=100',
      '/contacts/find_by_custom_field?field_id=phone&value=%2B57+300%26x%3D1',
      '/analytics/inbox/admins/replies?admin_id=5&start_time=1796101200&end_time=1796187599&filter_time_by=agent_reply_at&offset=0&limit=50',
    ]);
    const r = (await usar('ver_oportunidad', { embudo_id: 1, oportunidad_id: 2 }, leer)).result;
    expect(Object.keys(JSON.parse(r.content[0].text))).toEqual(['oportunidad', 'comentarios']);
  });
  it('no deja salirse de la ruta ni usar datos incompletos', async () => {
    const leer: Leer = async () => { throw new Error('no debía consultar'); };
    for (const [h, a] of [['ver_contacto', {}], ['ver_contacto', { contacto_id: '1/send/text' }], ['ver_pedido', { contacto_id: 1, pedido_id: '../x' }],
      ['buscar_contacto', { campo: 'nombre', valor: 'x' }], ['respuestas_de_asesor', { asesor_id: 1, desde: 'ayer', hasta: 'hoy' }]] as const) {
      expect((await usar(h, a, leer)).result.isError).toBe(true);
    }
  });
  it('da la pauta contra la venta neta aunque falte la llave de Lucid Bot', async () => {
    const ver = (args: unknown, pauta: any) => atender({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pauta_y_venta_neta', arguments: args } }, null, pauta) as Promise<any>;
    const r = (await ver({ desde: '2026-10-01', hasta: '2026-11-30' }, async (d: string, h: string) => ({ d, h }))).result;
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.content[0].text)).toEqual({ d: '2026-10-01', h: '2026-11-30' });
    expect((await ver({ desde: '2026-11-30', hasta: '2026-10-01' }, async () => ({}))).result.isError).toBe(true);
    const mal = (await ver({ desde: '2026-10-01', hasta: '2026-10-02' }, async () => { throw new Error('secreto'); })).result;
    expect(mal.isError).toBe(true);
    expect(mal.content[0].text).not.toContain('secreto');
  });
  it('da la ganancia por artículo de un mes', async () => {
    const ver = async (args: unknown) => ((await atender({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ganancia_por_articulo', arguments: args } }, null, null, null, null, async (mes) => ({ mes }))) as any).result;
    expect(JSON.parse((await ver({ mes: '2026-12' })).content[0].text)).toEqual({ mes: '2026-12' });
    for (const mes of ['2026-13', 'diciembre', undefined]) expect((await ver({ mes })).isError).toBe(true);
  });
  it('guarda Lucid Sales solo si las cifras cuadran', async () => {
    const guardado: any[] = [];
    const sales = { ver: async () => guardado, guardar: async (mes: string, datos: unknown) => { guardado.push({ mes, datos }); } };
    const usar2 = async (name: string, args: unknown) =>
      ((await atender({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, null, sales)) as any).result;
    const fila = { campana: null, conjunto: null, anuncio: 'A1', producto: 'Vaso', mensajes: 5, pedidos: 2, ventas: 200, clics: 9, inversion: 50, telefono: '300' };
    const mes = { mes: '2026-12', ventas: 200, pedidos: 2, inversion: 50, mensajes: 5, confirmados: 2, cancelados: 0, por_confirmar: 0, en_transito: 1, en_novedad: 0, entregados: 1, devueltos: 0, anuncios: [fila] };
    for (const malo of [{ pedidos: 3 }, { ventas: 900 }, { inversion: '50' }, { mes: '2026-13' }, { anuncios: null }]) {
      expect((await usar2('guardar_lucid_sales', { ...mes, ...malo })).isError).toBe(true);
    }
    expect(guardado).toEqual([]);
    expect((await usar2('guardar_lucid_sales', mes)).isError).toBe(false);
    expect(guardado[0].mes).toBe('2026-12-01');
    expect(JSON.stringify(guardado)).not.toContain('telefono'); // solo pasan los campos conocidos
    expect(JSON.parse((await usar2('ver_lucid_sales', {})).content[0].text)).toHaveLength(1);
  });
  it('guarda los consejos de la Consola sin datos de clientes', async () => {
    const guardado: any[] = [];
    const consola = { ver: async () => guardado, guardar: async (c: unknown) => { guardado.push(...(c as any[])); } };
    const usar3 = async (name: string, args: unknown) =>
      ((await atender({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, null, null, consola)) as any).result;
    const c = { clave: 'vaso-sin-mensaje', titulo: 'El vaso no tiene mensaje inicial.', hacer: 'Ponerle mensaje', anuncios: ['120000000000000001'], extra: 'x' };
    for (const malo of [{ clave: 'Con Espacio' }, { titulo: '' }, { hacer: 'Llamar al 300 000 0001' }, { detalle: 'ana@example.com' }, { anuncios: ['1 or 1'] }]) {
      expect((await usar3('guardar_consejos_consola', { consejos: [{ ...c, ...malo }] })).isError).toBe(true);
    }
    expect((await usar3('guardar_consejos_consola', { consejos: [] })).isError).toBe(true);
    expect(guardado).toEqual([]);
    expect((await usar3('guardar_consejos_consola', { consejos: [c] })).isError).toBe(false);
    expect(guardado).toEqual([{ clave: c.clave, titulo: 'El vaso no tiene mensaje inicial', detalle: null, hacer: c.hacer, anuncios: c.anuncios, resuelto: false }]);
    expect(JSON.parse((await usar3('ver_consejos_consola', {})).content[0].text)).toHaveLength(1);
  });
  it('guarda el artículo original de los combos solo con ID y cantidades válidas', async () => {
    const guardado: any[] = [];
    const combos = { ver: async () => guardado, guardar: async (c: unknown) => { guardado.push(...(c as any[])); } };
    const usar4 = async (name: string, args: unknown) =>
      ((await atender({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, null, null, null, null, null, combos)) as any).result;
    const bueno = { combo: 2, articulos: [{ articulo: 1, cantidad: 1, extra: 'x' }] };
    for (const malo of [[], [{ combo: '2', articulos: bueno.articulos }], [{ combo: 2, articulos: [] }], [{ combo: 2, articulos: [{ articulo: 1, cantidad: 0 }] }],
      [{ combo: 2, articulos: [bueno.articulos[0], bueno.articulos[0]] }], [bueno, bueno]]) {
      expect((await usar4('guardar_combos', { combos: malo })).isError).toBe(true);
    }
    expect(guardado).toEqual([]);
    expect((await usar4('guardar_combos', { combos: [bueno] })).isError).toBe(false);
    expect(guardado).toEqual([{ combo: 2, articulos: [{ articulo: 1, cantidad: 1 }] }]);
    expect(JSON.parse((await usar4('ver_combos', {})).content[0].text)).toHaveLength(1);
  });
  it('explica los fallos con palabras sencillas', async () => {
    expect((await usar('cuenta', {}, null)).result.content[0].text).toContain('Falta pegar la API key');
    const negado = (await usar('cuenta', {}, async () => ({ status: 401, datos: { secreto: 'x' } }))).result;
    expect(negado.isError).toBe(true);
    expect(negado.content[0].text).toContain('no aceptó la API key');
    expect(negado.content[0].text).not.toContain('secreto');
    const parcial = (await usar('ver_contacto', { contacto_id: 1 }, async (r) => ({ status: r.endsWith('/cart') ? 404 : 200, datos: { ok: 1 } }))).result;
    expect(parcial.isError).toBe(false);
    const largo = (await usar('agentes_ia', {}, async () => ({ status: 200, datos: 'x'.repeat(90_000) }))).result.content[0].text;
    expect(largo).toContain('está incompleta');
  });
});

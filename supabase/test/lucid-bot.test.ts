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
    expect(tools).toHaveLength(HERRAMIENTAS.length + 1);
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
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

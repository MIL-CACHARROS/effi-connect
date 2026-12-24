import { describe, expect, it } from 'vitest';
import { armarMensaje, diaDelInforme, mismosDiasMesPasado, trocear, type Entrada } from '../functions/informe-telegram/mensaje.ts';

const base = (): Entrada => ({
  empresa: 'Tienda <Demo> & Cía', dia: '2026-12-20', moneda: 'COP', parcial: false,
  ventasDia: { kpis: { ventas: 1_100_000, documentos: 10 }, sucursales: [{ id: 1, nombre: 'Norte', valor: 800_000 }, { id: 2, nombre: 'Sur', valor: 300_000 }] },
  semanaPasada: { kpis: { ventas: 1_000_000 }, sucursales: [] },
  mes: { kpis: { ventas: 20_000_000 }, sucursales: [{ id: 1, nombre: 'Norte', valor: 15_000_000 }, { id: 2, nombre: 'Sur', valor: 5_000_000 }] },
  mesPasado: { kpis: { ventas: 25_000_000 }, sucursales: [] },
  datos: {
    metas: [
      { meta: 42_000_000, sucursal: null, nombre: null, vendido: null }, { meta: 5_000_000, sucursal: 2, nombre: null, vendido: null },
      { meta: 1_000_000, sucursal: 1, nombre: 'NAVIDAD', vendido: 900_000 },
    ],
    categorias: [{ nombre: 'NAVIDAD', ahora: 500, antes: 100 }, { nombre: 'HOGAR', ahora: 50, antes: 90 }],
    agotados: { n: 2, top: [{ nombre: 'Vaso', u30: 30 }] }, por_agotarse: { n: 1, top: [{ nombre: 'Plato', stock: 3, dias: 2 }] }, quietos: { n: 4, valor: 80_000 },
  },
  cartera: { cobrar: { total: 900_000, vencido: 700_000, mas_90: 100_000, quienes: [{ nombre: 'CONSUMIDOR FINAL', valor: 5 }, { nombre: 'Cliente Uno', valor: 4 }] }, pagar: { total: 800_000, vencido: 0, mas_90: 0, quienes: [{ nombre: 'Proveedor Uno', valor: 600_000 }] }, vence_semana: 200_000 }, alertas: [{ titulo: 'Cajas abiertas', cantidad: 7 }],
});

describe('informe de Telegram', () => {
  it('en la mañana informa el día anterior; en la noche, el mismo día', () => {
    expect(diaDelInforme('2026-12-01', 7)).toBe('2026-11-30');
    expect(diaDelInforme('2026-12-01', 20)).toBe('2026-12-01');
  });
  it('compara los mismos días del mes pasado, también con meses más cortos y en enero', () => {
    expect(mismosDiasMesPasado('2026-12-20')).toEqual({ desde: '2026-11-01', hasta: '2026-11-20' });
    expect(mismosDiasMesPasado('2026-03-31')).toEqual({ desde: '2026-02-01', hasta: '2026-02-28' });
    expect(mismosDiasMesPasado('2027-01-05')).toEqual({ desde: '2026-12-01', hasta: '2026-12-05' });
  });
  it('trae ventas, metas, cambios y oportunidades', () => {
    const t = armarMensaje(base());
    expect(t).toContain('Tienda &lt;Demo&gt; &amp; Cía');
    expect(t).toContain('el domingo 20 de diciembre. Nos fue mejor que el domingo pasado');
    expect(t).toContain('🔼 10% más que el domingo pasado');
    expect(t).toContain('🔻 20% menos que los mismos días del mes pasado');
    // 20 M en 20 días → 31 M a fin de mes: no alcanza 42 M. Faltan 22 M en 11 días.
    expect(t).toContain('🟠 Toda la empresa: 47% de $ 42.000.000\n   Faltan $ 22.000.000: $ 2.000.000 por día');
    expect(t).toContain('✅ Sur: 100% de $ 5.000.000. ¡Cumplida!');
    expect(t).toContain('🟢 Norte · NAVIDAD: 90%');
    expect(t).toContain('🔼 Subió: NAVIDAD (+$ 400)');
    expect(t).toContain('🔻 Bajó: HOGAR (−$ 40)');
    expect(t).toContain('2 agotados que sí se venden');
    expect(t).toContain('Te deben: $ 900.000\nYa vencido: $ 700.000, y de eso $ 100.000 hace más de 90 días\nQuién más te debe:\n• Cliente Uno: $ 4\nDebes a proveedores: $ 800.000\nA quién más le debes:');
    expect(t).toContain('Esta semana vencen $ 200.000');
    expect(t).toContain('Cajas abiertas: 7');
  });
  it('con el día a medias lo dice y no compara categorías; sin datos extra no inventa', () => {
    const e = base();
    e.parcial = true; e.semanaPasada = null; e.mesPasado = null; e.cartera = undefined; e.alertas = [];
    e.datos = { metas: [], categorias: e.datos.categorias, agotados: { n: 0, top: [] }, por_agotarse: { n: 0, top: [] }, quietos: null };
    const t = armarMensaje(e);
    expect(t).toContain('(hasta ahora)');
    expect(t).not.toMatch(/pasado|Subió|Ojo con esto/);
    expect(t).toContain('Todavía no hay metas');
  });
  it('logística: trae lo que hay que hacer y calla si la empresa no usa guías', () => {
    const logistica = { guias_dia: 12, flete_dia: 401_180, guias_30: 150, con_estado: 134, pct_entregadas: 54.5, pct_devueltas: 10.4, dias_entrega: 4.3, sin_despachar: 11, en_camino: 21, novedades: 0, en_oficina: 15 };
    const t = armarMensaje({ ...base(), secciones: ['logistica'], logistica });
    expect(t).toContain('Envíos del día: 12 guías</b> · flete $ 401.180');
    expect(t).toContain('150 guías, 55% entregadas y 10% devueltas · 4,3 días en llegar');
    expect(t).toContain('Esperan en oficina: 15');
    expect(t).not.toMatch(/novedad:|Ventas|Contabilidad/);
    expect(armarMensaje({ ...base(), secciones: ['logistica'], logistica: { ...logistica, guias_30: 0 } })).not.toContain('Envíos');
    expect(armarMensaje({ ...base(), secciones: ['logistica'], logistica: null })).toContain('Effi no entregó estas cifras');
  });
  it('proveedores: compras y lo que se debe, sin repetirlo en cartera', () => {
    const proveedores = { compras_dia: 0, documentos_dia: 0, compras_mes: 900, compras_antes: 1000, top: [{ nombre: 'Proveedor Dos', valor: 500 }] };
    const t = armarMensaje({ ...base(), secciones: ['proveedores', 'cartera'], proveedores });
    expect(t).toContain('Ese día no se registraron compras\nCompras del 1 al 20: $ 900\n🔻 10% menos');
    expect(t).toContain('• Proveedor Dos: $ 500\nLes debes: $ 800.000');
    expect(t).toContain('💳 <b>Cartera</b>\nTe deben');
    expect(t.split('Proveedor Uno').length).toBe(2);
    expect(armarMensaje({ ...base(), secciones: ['proveedores'], proveedores: null, cartera: null })).toContain('Effi no entregó las compras');
  });
  it('pauta: compara con lo entregado, avisa si dejó de llegar y calla si no está conectada', () => {
    const mes = { mes: '2026-12', entregadas: 100, devueltas: 30, abiertas: 20, venta_neta: 10_000_000, pauta: 900_000, pauta_por_entregado: 9_000, queda: 7_000_000 };
    const pauta = { falla: false, gasto_dia: 50_000, meses: [mes, { ...mes, mes: '2026-11', pauta: null, pauta_por_entregado: null, queda: null }] };
    const t = armarMensaje({ ...base(), secciones: ['pauta'], pauta });
    expect(t).toContain('Pauta del día: $ 50.000</b>');
    expect(t).toContain('<b>Diciembre, hasta hoy</b>\n• Entregados: 100 · devueltos: 30 · en camino: 20');
    expect(t).toContain('$ 900.000, o sea $ 9.000 por pedido entregado\n• Queda $ 7.000.000');
    expect(t).toContain('<b>Noviembre</b>');
    expect(t).toContain('• Pauta: sin datos');
    const falla = armarMensaje({ ...base(), secciones: ['pauta'], pauta: { ...pauta, falla: true, gasto_dia: 0 } });
    expect(falla).toContain('no se está actualizando');
    expect(falla).not.toContain('Pauta del día');
    expect(armarMensaje({ ...base(), secciones: ['pauta'], pauta: null })).not.toContain('Facebook');
  });
  it('ventas: lo más vendido, descuentos y devoluciones', () => {
    const e = base(); e.secciones = ['ventas']; e.ventasDia.kpis.descuentos = 50;
    e.mas_vendidos = [{ nombre: 'Vaso', unidades: 3, total: 90 }, { nombre: 'Plato', unidades: 1, total: 10 }];
    expect(armarMensaje(e)).toContain('Lo que más salió:\n• Vaso: 3 und · $ 90\n• Plato: 1 und · $ 10\nDescuentos: $ 50\n');
    e.mas_vendidos = [{ nombre: 'GENÉRICO', unidades: 3, total: 90 }];
    expect(armarMensaje(e)).not.toContain('Lo que más salió');
  });
  it('contabilidad: los movimientos entre cajas no se muestran como pagos', () => {
    const contabilidad = { entro: 1000, salio: 400, compras_mes: 900, compras_antes: 1000, egresos: [{ nombre: 'RECOGIDA DE DINERO', valor: 999 }, { nombre: 'CIERRE DE CAJA', valor: 500 }, { nombre: 'ARRIENDO', valor: 100 }, { nombre: 'NÓMINA', valor: 300 }] };
    const t = armarMensaje({ ...base(), secciones: ['contabilidad'], contabilidad });
    expect(t).toContain('Compras del 1 al 20: $ 900\n🔻 10% menos que los mismos días del mes pasado ($ 1.000)');
    expect(t).toContain('• NÓMINA: $ 300\n• ARRIENDO: $ 100');
    expect(t).not.toMatch(/RECOGIDA|CIERRE|Envíos/);
    expect(armarMensaje(base())).not.toMatch(/Contabilidad|Envíos/);
  });
  it('cada grupo recibe solo lo que tiene marcado', () => {
    const inv = armarMensaje({ ...base(), secciones: ['agotados'] });
    expect(inv).toContain('agotados');
    expect(inv).not.toMatch(/Ventas del día|Nos fue|sin ventas en 90|Metas|Subió|Te deben|proveedores|Cajas/);
    const ventas = armarMensaje({ ...base(), secciones: ['ventas'] });
    expect(ventas).toContain('Ventas del día');
    expect(ventas).not.toMatch(/Metas|Subió|Ojo con esto/);
    expect(armarMensaje({ ...base(), parcial: true, secciones: ['cambios'] })).toContain('no hay novedades');
  });
  it('la tienda en línea sale de su sucursal; sin esa sucursal no se inventa', () => {
    const e: Entrada = { ...base(), secciones: ['enlinea'] };
    expect(armarMensaje(e)).toContain('no hay novedades');
    e.mes.sucursales.push({ id: 5, nombre: 'PAGINA INTERNET', valor: 2_000_000 });
    e.mesPasado!.sucursales.push({ id: 5, nombre: 'PAGINA INTERNET', valor: 1_000_000 });
    const t = armarMensaje(e);
    expect(t).toContain('Tienda en línea: $ 0');
    expect(t).toContain('🔼 100% más que los mismos días del mes pasado');
  });
  it('nunca pasa el máximo de Telegram ni deja etiquetas abiertas', () => {
    const e = base();
    e.empresa = '&'.repeat(700);
    e.datos.metas = Array.from({ length: 6 }, () => ({ meta: 10, sucursal: 1, nombre: '&'.repeat(90), vendido: 1 }));
    const t = armarMensaje(e), m = trocear(t);
    expect(m.length).toBeGreaterThan(1);
    for (const x of m) {
      expect(x.length).toBeLessThanOrEqual(4096);
      expect(x.split('<b>').length).toBe(x.split('</b>').length);
    }
    expect(m.join('\n\n')).toBe(t); // no se pierde nada
    expect(trocear('a\n\nb')).toEqual(['a\n\nb']);
    expect(trocear('aaaa\nbbbb\n\ncc', 5)).toEqual(['aaaa', 'bbbb', 'cc']);
  });
});

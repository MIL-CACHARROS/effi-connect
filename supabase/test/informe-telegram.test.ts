import { describe, expect, it } from 'vitest';
import { meta } from '../functions/informe-telegram/internet.ts';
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
  it('pauta contra ventas contra envíos: la cuenta cierra y dice lo que falta', () => {
    const m = { mes: '2026-12', pedidos: 100, entregados: 40, devueltos: 10, en_camino: 50, contados: 45, entro: 5_000_000, cobros: 900_000, costo: 2_600_000, pauta: 1_700_000, queda: -200_000, sin_costo: 3, por_entrar: 80_000, no_cuadran: 2,
      estados: { ENTREGADO: 40, DEVOLUCION: 10, EN_TRANSITO: 45, EN_OFICINA: 5 }, avisos: { sin_nota: 2 } };
    const dia = { despachados: 7, valor: 700_000, entregados: 4, devueltos: 1, wallet: { movimientos: 3, entro: 500_000, cobros: 60_000, traslados: -100_000 }, fuentes: [{ fuente: 'effi', en: new Date().toISOString() }, { fuente: 'lucid_bot', en: null }] };
    const pauta = { falla: false, gasto_dia: 50_000, meses: [] }, pasado = { ...m, mes: '2026-11', en_camino: 0, sin_costo: 0, queda: 300_000, sin_pedido: -9_000, avisos: {}, no_cuadran: 0, por_entrar: 0, pauta_tienda: [{ gasto: 8_000 }] };
    const con = (secciones: any, internet: any) => armarMensaje({ ...base(), secciones, pauta, internet });
    const t = con(['pauta'], { dia, meses: [m, pasado] });
    expect(m.entro - m.cobros - m.costo - m.pauta).toBe(m.queda);
    expect(t).toContain('Pauta del día: $ 50.000\nPedidos del día: 7 por $ 700.000\nEse día se entregaron 4 y se devolvieron 1');
    expect(t).toContain('<b>Diciembre, del 1 al 20</b>\n📦 Pedidos: 100\n✅ Entregados: 40\n↩️ Devueltos: 10 (20% de los terminados)\n🚚 Sin terminar: 50 (45 viajando, 5 en oficina)');
    expect(t).toContain('− Pauta: $ 1.700.000, o sea $ 42.500 por entregado\n🔻 <b>Hasta ahora se pierden $ 200.000</b>');
    expect(t).toContain('no suma la plata de 50 sin terminar ni de 3 entregados sin costo en el panel, y ya tiene restada toda la pauta');
    expect(t).toContain('<b>Noviembre completo</b>');
    expect(t).toContain('− Otros movimientos de la wallet: $ 9.000\n💵 <b>Hasta ahora quedan $ 300.000</b>\nAparte, pauta de la tienda física: $ 8.000');
    expect(t).toContain('Datos sin actualizar: Lucid Bot.');
    expect(t).not.toContain('Venta neta, sin devoluciones'); // la versión sencilla no se repite
    expect(con(['pauta'], { meses: null })).toContain('no alcanzó a calcularlo');
    const w = con(['wallet'], { dia, meses: [m, pasado] });
    expect(w).toContain('Entró: $ 500.000\nCobros de la transportadora y otros: $ 60.000\nRetiros y traslados: $ 100.000\nFalta que entre: $ 80.000 de pedidos ya entregados\n⚠️ No cuadran 2 pedidos de este mes y el pasado:\n• 2: devueltos sin nota crédito');
    // Otra empresa: nada de esto sale.
    expect(con(['anuncios', 'ganancia', 'devoluciones', 'wallet'], {})).toContain('no hay novedades');
  });
  it('meta por internet: cuánto lleva, cuánto falta, el ritmo y la pauta', () => {
    const f = { plata: (x: number) => `$${Math.round(x)}`, num: (x: number) => String(Math.round(x)), corto: (s: string) => s };
    const m = { meta: 1000, meta_pauta: 100, dia: 10, dias: 30, neto: 200, pauta: 150, entregados: 20, en_camino: 5 };
    const t = meta(m, 'Diciembre', f)[0]!;
    expect(t).toContain('$1000, ya sin devoluciones ni fletes\nLlevas $200, el 20%\nFaltan $800: $40 por día\n🟠 A este ritmo cierras el mes en $600\nEn pedidos: son unos 100 entregados. Llevas 20 y 5 sin terminar');
    expect(t).toContain('Pauta: $150 de $100. ⚠️ Vas $50 por encima\nPor cada $ 1.000 de pauta te entran $1333. La meta pide $10000');
    expect(meta({ ...m, neto: 1000, pauta: 90 }, 'Diciembre', f)[0]).toMatch(/Cumplida[^]*\$90 de \$100\n/);
    expect(meta({ ...m, neto: 0, dia: 30, pauta: null, entregados: 0 }, 'Diciembre', f)[0]).toMatch(/Faltaron \$1000\nPauta: sin datos/);
    expect(meta({ ...m, neto: 198 }, 'Diciembre', f)[0]).toContain('el 20%'); // redondea
    expect(meta({ ...m, neto: 999 }, 'Diciembre', f)[0]).toContain('el 99%'); // nunca 100 % si falta algo
    expect(t).toContain('Por eso no dan igual');
    expect(meta({ ...m, meta: null, meta_pauta: null }, 'Diciembre', f)[0]).toContain('Todavía no la has escrito');
  });
  it('la cadena de internet: dónde se pierde y los pedidos por rescatar', () => {
    const cadena = { resumen: { pedidos: 20, con_anuncio: 16, entregados: 9, devueltos: 3, pauta: 300_000, chats: 320 },
      anuncios: [{ anuncio: 'Olla <2>', gasto: 60_000, chats: 40, pedidos: 0, paso: 'no_vende', queda: -60_000 }, { anuncio: 'Vaso', gasto: 90_000, chats: 90, pedidos: 1, paso: 'pauta_cara', queda: -10_000 }],
      sin_cerrar: { sin_confirmar: 5, no_subieron: 2, valor: 700_000, sin_valor: 1 } };
    const con = (c: any, secciones: any = ['pauta']) => armarMensaje({ ...base(), secciones, internet: { cadena: c } });
    const t = con(cadena);
    expect(t).toContain('La cadena de internet en diciembre</b>\n📢 Pauta: $ 300.000\n💬 Chats: 320\n📦 Pedidos: 20 (16 de anuncios, uno por cada 20 chats)\n✅ Entregados: 9 · ↩️ devueltos: 3 · 🚚 en camino: 8');
    expect(t).toContain('Por rescatar: 7 pedidos por $ 700.000</b> (1 sin valor anotado)\n5 sin confirmar y 2 que no subieron.');
    expect(t).toContain('• Olla &lt;2&gt;: gastó $ 60.000, 0 pedidos. Gastó y no vendió\n• Vaso: gastó $ 90.000, 1 pedido. La pauta cuesta más de lo que deja');
    // Lo que la Consola ya explicó sale una sola vez, con la causa.
    const consejo = (x: any = {}) => ({ titulo: 'La olla no tiene mensaje', hacer: 'Ponerle <mensaje>', anuncios: ['7'], gasto: 60_000, chats: 40, pedidos: 0, ...x });
    const conConsola = con({ ...cadena, anuncios: [{ ...cadena.anuncios[0], anuncio_id: '7' }, cadena.anuncios[1]], consejos: [consejo(), consejo({ titulo: 'Otro', gasto: null, chats: null, pedidos: null })] });
    expect(conConsola).toContain('• La olla no tiene mensaje. Sus anuncios llevan $ 60.000, 40 chats y 0 pedidos. Ponerle &lt;mensaje&gt;\n• Otro. Ponerle');
    expect(conConsola).not.toContain('• Olla');
    expect(conConsola).toContain('• Vaso: gastó');
    expect(t).not.toContain('Consola');
    expect(con(null)).toContain('no alcanzó a calcularlo');
    expect(con(cadena, ['ventas'])).not.toContain('cadena');
    expect(con(false)).not.toContain('cadena');
  });
  it('anuncios, ganancia por producto y devoluciones', () => {
    const an = (x: any) => ({ anuncio: 'Olla <2>', campana: 'Camp', activo: true, nota: 'subir', motivo: 'gana_bien', gasto: 100_000, pedidos: 12, devueltos: 1, gana_pedido: 15_000, ...x });
    const anuncios = { anuncios: [an({}), an({ nota: 'apagar', motivo: 'sin_pedidos', pedidos: 0, gana_pedido: null }), an({ nota: 'dejar', activo: false, anuncio: 'Viejo' }), an({ nota: 'faltan_datos', motivo: 'sin_costo' }), an({ nota: 'faltan_datos', motivo: 'pocos' })] };
    const ventas = { resumen: { entregados: 40, devueltos: 10, costo_devoluciones: 200_000 },
      productos: [{ producto: 'OLLA', pedidos: 60, entregados: 30, devueltos: 8, queda: 90_000, costo_unidad: 5 }, { producto: 'VASO', pedidos: 9, entregados: 5, devueltos: 2, queda: -7_000, costo_unidad: 5 }, { producto: 'JARRA', pedidos: 9, entregados: 5, devueltos: 0, queda: null, costo_unidad: null }, { producto: 'NUEVO', pedidos: 3, entregados: 0, devueltos: 0, queda: 0, costo_unidad: 1 }],
      devoluciones: [{ corte: 'producto', nombre: 'OLLA', pedidos: 60, entregados: 30, devueltos: 8, pct: 0.21, costo: 1 }, { corte: 'ciudad', nombre: 'Cali', pedidos: 6, entregados: 3, devueltos: 0, pct: 0, costo: 0 }] };
    const t = armarMensaje({ ...base(), secciones: ['anuncios', 'ganancia', 'devoluciones'], internet: { anuncios, ventas } });
    expect(t).toContain('🔴 Apagar:\n• Olla &lt;2&gt; (Camp): gastó $ 100.000 y no trajo pedidos\n🟢 Subir:\n• Olla &lt;2&gt; (Camp): gastó $ 100.000, 12 pedidos, deja $ 15.000 en cada uno');
    expect(t).toContain('1 sin calificar porque falta el costo'); expect(t).toContain('1 todavía con muy pocos');
    expect(t).toContain('• OLLA: 30 entregados, deja $ 90.000\n• VASO: 5 entregados, pierde $ 7.000\n• JARRA: 5 entregados, falta su costo');
    expect(t).toContain('10 de 50 pedidos terminados (20%). En fletes costaron $ 200.000\nPor producto:\n• OLLA: 8 de 38');
    expect(t).not.toMatch(/Viejo|NUEVO|Cali/);
    expect(t).not.toContain('Meta: devoluciones');
    const c = (mes: string, entregados: number, devueltos: number, abiertos: number) => ({ mes, entregados, devueltos, abiertos });
    const meta_devoluciones = { meta: 20, meses: [c('2026-09', 1, 1, 0), c('2026-10', 90, 10, 0), c('2026-11', 60, 40, 0), c('2026-12', 81, 19, 30)],
      productos: [{ producto: 'OLLA', meses: [c('2026-12', 7, 3, 2)] }, { producto: 'JARRA', meses: [c('2026-11', 1, 9, 0), c('2026-12', 9, 1, 0)] }, { producto: 'VASO', meses: [c('2026-12', 0, 3, 0)] }],
      por_rescatar: { oficina: 12, novedad: 5, riesgo: 2, valor: 1_500_000 } };
    const m = armarMensaje({ ...base(), secciones: ['devoluciones'], internet: { ventas: { ...ventas, meta_devoluciones } } });
    expect(m).toContain('por debajo del 20%</b>\n🟢 Octubre: 10% (10 de 100)\n🔴 Noviembre: 40% (40 de 100)\n🟠 Diciembre: 19% (19 de 100), faltan 30 por terminar\nProductos que pasan la meta este mes:\n• OLLA: 30% (3 de 10)\n📞');
    expect(m).toContain('12 en oficina y 5 que no se pudieron entregar, por $ 1.500.000');
    expect(m).not.toMatch(/Septiembre|JARRA|VASO/);
  });
  it('ganancia real: porcentaje con todo descontado y a dónde se va cada $ 100', () => {
    const p = { producto: 'OLLA', pedidos: 40, entregados: 24, devueltos: 8, unidades: 24, venta: 2_400_000, costo: 1_200_000, cobros_cerrados: 720_000, cobros_devueltos: 240_000, pauta: 400_000 };
    const ventas = { resumen: { entregados: 0, devueltos: 0, costo_devoluciones: 0 }, productos: [], devoluciones: [],
      real: { desde: '2026-10-01', hasta: '2026-11-30', productos: [p, { ...p, producto: 'VASO', costo: 1_800_000, pedidos: 32 }, { ...p, producto: 'POCOS', entregados: 5 }, { ...p, producto: 'SIN COSTO', costo: null }] } };
    const t = armarMensaje({ ...base(), secciones: ['ganancia'], internet: { ventas } });
    // La misma cuenta que prueba apps/web/test/ganancia.test.ts: queda 6,67 %.
    expect(t).toContain('(octubre y noviembre)</i>\n🟢 OLLA: <b>6,7%</b>\n   De cada $ 100: producto 50, flete y cobros 20, pauta 13,3, devoluciones 10\n🔴 VASO: <b>−21,7%</b>');
    expect(t).not.toMatch(/POCOS|SIN COSTO/);
    expect(armarMensaje({ ...base(), secciones: ['ganancia'], internet: { ventas: { ...ventas, real: null } } })).not.toContain('ganancia real');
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

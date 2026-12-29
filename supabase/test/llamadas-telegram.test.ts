import { describe, expect, it } from 'vitest';
import { alertas, detalle, direccion, enHorario, falta, frase, frasePrueba, leerRespuesta, nombreDe, repartir, tocaInternet, type Situacion } from '../functions/informe-telegram/llamadas.ts';

const HOY = '2026-12-24';
const calma = (): Situacion => ({ informe_fallo: null, envios: { novedades: 3, en_oficina: 4 }, umbral_envios: 15, agotados: [{ nombre: 'Vaso', u30: 5 }], ventas: { hoy: 90, antes: 100 }, pagos: null, cartera: null, cajas: 0, moneda: 'COP' });
const mal = (): Situacion => ({ informe_fallo: 'Effi no respondió', envios: { novedades: 9, en_oficina: 8 }, umbral_envios: 15, agotados: [{ nombre: 'Olla <X>', u30: 80 }, { nombre: 'Taza', u30: 40 }], ventas: { hoy: 10, antes: 100 }, pagos: null, cartera: null, cajas: 0, moneda: 'COP' });

describe('llamadas de alerta', () => {
  it('no llama si todo va normal ni si faltan datos', () => {
    expect(alertas(calma(), [], HOY)).toEqual([]);
    expect(alertas({ ...calma(), envios: null, ventas: null, agotados: [] }, [], HOY)).toEqual([]);
  });
  it('junta todo en una sola frase, sin cifras ni nombres; el detalle sí los trae', () => {
    const a = alertas(mal(), [], HOY), f = frase(a), d = detalle('Tienda & Co', a);
    expect(a.map((x) => x.clave)).toEqual(['informe', 'envios', 'agotado:Olla <X>', 'agotado:Taza', 'ventas']);
    expect(f).not.toMatch(/\d|Olla|Taza|Tienda/);
    expect(f.length).toBeLessThanOrEqual(256);
    expect(d).toContain('Olla &lt;X&gt;');
    expect(d).toContain('9 con novedad y 8 esperando');
  });
  it('no repite el tema el mismo día ni el mismo producto en la semana', () => {
    const claves = alertas(mal(), [], HOY).map((x) => x.clave);
    expect(alertas(mal(), [{ fecha: HOY, claves }], HOY)).toEqual([]);
    expect(alertas(mal(), [{ fecha: '2026-12-22', claves }], HOY).map((x) => x.clave)).toEqual(['informe', 'envios', 'ventas']);
  });
  it('a cada persona solo le llega lo que tiene marcado; lo que nadie marcó no llama', () => {
    const p = (usuario: string, avisos: string[]) => ({ chat_id: 1, usuario, avisos });
    const g = repartir(mal(), [p('@ana', ['ventas']), p('@beto', ['ventas']), p('@caro', ['envios', 'agotado'])], [], 'T_CO', HOY);
    expect(g.map((x) => x.personas.map((y) => y.usuario))).toEqual([['@ana', '@beto'], ['@caro']]);
    expect(frase(g[0]!.alertas)).toContain('ventas van muy bajitas');
    expect(detalle('T', g[1]!.alertas)).not.toContain('Hoy van');
    expect(repartir({ ...calma(), informe_fallo: 'x' }, [p('@ana', ['ventas'])], [], 'T_CO', HOY)).toEqual([]);
  });
  it('lo que ya recibió una persona no le quita el aviso a otra; máximo 5 al día por persona', () => {
    const p = (usuario: string, avisos = ['ventas']) => ({ chat_id: 1, usuario, avisos });
    const previa = (n: number, usuarios: string[], claves = ['otra']) => ({ fecha: HOY, claves, cuenta: 'T_CO', tanda: String(n), usuarios });
    const quienes = (previas: any[]) => repartir(mal(), [p('@ana'), p('@beto')], previas, 'T_CO', HOY).flatMap((x) => x.personas.map((y) => y.usuario));
    expect(quienes([previa(1, ['@ana'], ['ventas'])])).toEqual(['@beto']);
    expect(quienes([previa(1, [], ['ventas'])])).toEqual([]); // avisos de antes: contaban para todos
    expect(quienes([1, 2, 3, 4, 5].map((n) => previa(n, ['@ana'])))).toEqual(['@beto']);
    expect([falta('ventas', [p('@ana')], [previa(1, ['@ana'], ['ventas'])], 'T_CO', HOY), falta('ventas', [p('@ana')], [], 'T_CO', HOY), falta('cajas', [p('@ana')], [], 'T_CO', HOY)]).toEqual([false, true, false]);
  });
  it('contabilidad: pagos y cartera una vez por semana, cajas una vez al día', () => {
    const s: Situacion = { ...calma(), pagos: { vence_semana: 500_000, vencido: 90_000 }, cartera: { mas_90: 70_000, vencido: 80_000, quienes: [{ nombre: 'CONSUMIDOR FINAL', valor: 9 }, { nombre: 'Uno & Co', valor: 5 }] }, cajas: 3 };
    const a = alertas(s, [], HOY), d = detalle('T', a), claves = a.map((x) => x.clave);
    expect(claves).toEqual(['pagos', 'cartera', 'cajas']);
    expect(frase(a)).not.toMatch(/\d|Uno/);
    expect(d).toContain('Esta semana se vencen $ 500.000 a proveedores. Ya vencido: $ 90.000');
    expect(d).toContain('Te deben $ 70.000 hace más de 90 días');
    expect(d).toContain('• Uno &amp; Co: $ 5');
    expect(d).not.toContain('CONSUMIDOR');
    expect(alertas(s, [{ fecha: '2026-12-22', claves }], HOY).map((x) => x.clave)).toEqual(['cajas']);
    expect(alertas({ ...s, pagos: { vence_semana: 0, vencido: 9 }, cartera: { mas_90: 0, vencido: 9, quienes: [] }, cajas: 0 }, [], HOY)).toEqual([]);
  });
  describe('ventas por internet', () => {
    const AHORA = Date.parse('2026-12-24T14:00:00Z');
    const mes = (x = {}, meta = {}): any => ({ mes: '2026-12', no_cuadran: 0, avisos: {}, meta: { meta: 1000, meta_pauta: 100, dia: 15, dias: 30, neto: 500, pauta: 50, entregados: 10, en_camino: 2, ...meta }, ...x });
    const prod = (x = {}): any => ({ producto: 'Olla', pedidos: 9, entregados: 5, devueltos: 1, queda: -30, costo_unidad: 1, ...x });
    const con = (i: any, effi = '2026-12-24T13:00:00Z'): Situacion => ({ ...calma(), mes_ventas: '2026-12', internet: { dia: { fuentes: [{ fuente: 'effi', en: effi }] } as any, ...i } });
    const claves = (s: Situacion, previas: any[] = []) => alertas(s, previas, HOY, AHORA).map((x) => x.clave);
    const ventas = (productos: any[], resumen = {}, devoluciones: any[] = []): any => ({ productos, devoluciones, resumen: { entregados: 18, devueltos: 2, costo_devoluciones: 9, ...resumen } });

    it('meta: llama si no alcanza ni con lo que va en camino, desde el día 7 y con Effi al día', () => {
      expect(claves(con({ meses: [mes()] }))).toEqual([]); // 600 a mitad de mes: va bien
      const mal = con({ meses: [mes({}, { neto: 200, entregados: 10, en_camino: 5 })] });
      expect(claves(mal)).toEqual(['pauta:meta']);
      expect(detalle('T', alertas(mal, [], HOY, AHORA))).toContain('A este ritmo cierras el mes en $ 400. Si se entregaran también los 5 sin terminar, en $ 600.');
      expect(claves(con({ meses: [mes({}, { neto: 1, dia: 6 })] }))).toEqual([]);
      expect(claves(con({ meses: mal.internet!.meses }, '2026-12-22T13:00:00Z'))).toEqual([]);
      expect(claves(con({ meses: [mes({}, { meta: null, meta_pauta: null })] }))).toEqual([]);
      expect([claves(con({ meses: null, ventas: null, anuncios: null })), claves({ ...calma(), internet: {} })]).toEqual([[], []]);
    });
    it('pauta: avisa si va muy rápido y otra vez cuando se pasa', () => {
      const p = (pauta: number | null) => con({ meses: [mes({}, { pauta })] });
      expect([54, 60, 120, null].map((x) => claves(p(x)))).toEqual([[], ['pauta:ritmo'], ['pauta:tope'], []]);
      expect(claves(p(120), [{ fecha: '2026-12-22', claves: ['pauta:ritmo'] }])).toEqual(['pauta:tope']);
      expect(claves(p(120), [{ fecha: '2026-12-22', claves: ['pauta:tope'] }])).toEqual([]);
    });
    it('anuncios, ganancia, devoluciones y wallet: solo con motivo', () => {
      const ad = (id: string, x = {}) => ({ anuncio_id: id, anuncio: 'A', campana: null, activo: true, nota: 'apagar', motivo: '', gasto: 70, pedidos: 0, devueltos: 0, gana_pedido: null, ...x });
      expect(claves(con({ anuncios: { anuncios: [ad('1'), ad('2', { activo: false }), ad('3', { nota: 'mejorar' })] } }))).toEqual(['anuncios:1']);
      expect(claves(con({ anuncios: { anuncios: [ad('1'), ad('4')] } }), [{ fecha: '2026-12-22', claves: ['anuncios:1'] }])).toEqual(['anuncios:4']);
      expect(claves(con({ ventas: ventas([prod(), prod({ producto: 'B', pedidos: 20 }), prod({ producto: 'C', queda: 5 }), prod({ producto: 'D', queda: null }), prod({ producto: 'E', pedidos: 3, entregados: 3, devueltos: 0 })]) }))).toEqual(['ganancia:Olla']);
      expect(claves(con({ ventas: ventas([], { entregados: 15, devueltos: 5 }) }))).toEqual(['devoluciones']);
      expect(claves(con({ ventas: ventas([], {}, [{ corte: 'producto', nombre: 'X', pedidos: 9, entregados: 6, devueltos: 3, pct: 0.33, costo: 1 }]) }))).toEqual(['devoluciones']);
      expect(claves(con({ ventas: ventas([]) }))).toEqual([]);
      const w = con({ meses: [mes({ no_cuadran: 2, avisos: { sin_nota: 2 } }), mes({ no_cuadran: 1, avisos: { sin_nota: 1 } })] });
      expect(claves(w)).toEqual(['wallet']);
      expect(detalle('T', alertas(w, [], HOY, AHORA))).toContain('no cuadran: 3\n• 3: devueltos sin nota crédito');
    });
    it('todo junto es una sola frase, sin cifras ni nombres y dentro de las 256 letras; cada quien, lo suyo', () => {
      const s: Situacion = { ...mal(), ...{ internet: con({ meses: [mes({ no_cuadran: 1, avisos: { sin_nota: 1 } }, { neto: 200, pauta: 150 })], ventas: ventas([prod()], { devueltos: 9 }) }).internet, mes_ventas: '2026-12' } };
      const a = alertas(s, [], HOY, AHORA), f = frase(a, 'ANA LUCÍA DEL MAR');
      expect(a).toHaveLength(10);
      expect(f).not.toMatch(/\d|Olla/);
      expect(f).toContain('atrasada para la meta');
      expect(f.length).toBeLessThanOrEqual(256);
      for (const x of a.filter((y) => y.habla)) expect(frase([x])).not.toMatch(/\d/);
      const p = (usuario: string, avisos: string[]) => ({ chat_id: 1, usuario, avisos });
      expect(repartir(con({ ventas: ventas([prod()]) }), [p('@ana', ['ganancia']), p('@beto', ['ventas'])], [], 'T_CO', HOY).map((g) => g.personas[0]!.usuario)).toEqual(['@ana']);
      expect([7, 8, 10, 11].map(tocaInternet)).toEqual([false, true, true, false]);
    });
  });
  it('saluda por el nombre con el que empieza la nota de voz del informe', () => {
    expect(['Ana, ¿cómo vas? Vea…', 'Hola Ana, ¿cómo vas?', 'ANA LUCÍA, ¿cómo vas?', 'Hola, ¿cómo van?', 'Hola equipo, ¿cómo van?', 'Ahí te dejo el informe, miralo', '', null].map(nombreDe))
      .toEqual(['Ana', 'Ana', 'ANA LUCÍA', null, null, null, null, null]);
    const a = alertas(mal(), [], HOY);
    expect(frase(a, 'Ana')).toMatch(/^Ana, ¿cómo vas\? Vea/);
    expect(frase(a, null)).toMatch(/^Hola, ¿cómo vas\? Vea/);
    expect(frasePrueba('Ana')).toMatch(/^Ana, ¿cómo vas\?/);
  });
  it('solo de 8 a. m. a 8 p. m.', () => {
    expect([7, 8, 19, 20].map(enHorario)).toEqual([false, true, true, false]);
  });
  it('arma la dirección con audio o con texto y entiende cuando CallMeBot dice que no', () => {
    expect(direccion('@ana', 'Hola ¿sí?', null)).toContain('user=%40ana&text=Hola+%C2%BFs%C3%AD%3F&lang=es-US');
    expect(direccion('@ana', 'Hola', 'https://x.co/a.mp3')).not.toContain('text=');
    const no = (t: string) => { const r = leerRespuesta(200, t); expect(r.ok).toBe(false); return r.mensaje; };
    expect(no('Authorization for user @ana is not received. <b>Warning! User not authorized.</b>')).toContain('Falta el permiso');
    expect(no('Error: Someone reported CallMeBot as spammer')).toContain('@CallMeBot_API');
    expect(no('Autorization OK Script ended before Timeout. Error: FLOOD - Too many users making calls at this time. This call was skipped.')).toContain('saturado');
    expect([leerRespuesta(200, 'Error: FLOOD').saturado, leerRespuesta(200, 'User not authorized').saturado]).toEqual([true, false]);
    expect(no('ERROR: Two calls to the same user within 65 seconds')).toContain('muy seguidas');
    expect(no(`${'x '.repeat(600)} Call Rejected by user`)).toContain('Timbró');
    expect(leerRespuesta(200, '<p>Making a call to @ana</p>').ok).toBe(true);
    expect(leerRespuesta(500, '').ok).toBe(false);
    expect(leerRespuesta(200, 'Audio File:https://x.co/f/1.mp3 Curl size1').mensaje).toBe('Audio File:(audio) Curl size1');
  });
});

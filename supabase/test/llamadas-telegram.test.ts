import { describe, expect, it } from 'vitest';
import { alertas, detalle, direccion, enHorario, falta, frase, frasePrueba, leerRespuesta, nombreDe, repartir, type Situacion } from '../functions/informe-telegram/llamadas.ts';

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

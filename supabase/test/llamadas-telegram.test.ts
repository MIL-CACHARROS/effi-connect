import { describe, expect, it } from 'vitest';
import { alertas, detalle, direccion, enHorario, frase, leerRespuesta, repartir, type Situacion } from '../functions/informe-telegram/llamadas.ts';

const HOY = '2026-12-24';
const calma = (): Situacion => ({ informe_fallo: null, envios: { novedades: 3, en_oficina: 4 }, umbral_envios: 15, agotados: [{ nombre: 'Vaso', u30: 5 }], ventas: { hoy: 90, antes: 100 }, moneda: 'COP' });
const mal = (): Situacion => ({ informe_fallo: 'Effi no respondió', envios: { novedades: 9, en_oficina: 8 }, umbral_envios: 15, agotados: [{ nombre: 'Olla <X>', u30: 80 }, { nombre: 'Taza', u30: 40 }], ventas: { hoy: 10, antes: 100 }, moneda: 'COP' });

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
    const g = repartir(alertas(mal(), [], HOY), [p('@ana', ['ventas']), p('@beto', ['ventas']), p('@caro', ['envios', 'agotado'])]);
    expect(g.map((x) => x.personas.map((y) => y.usuario))).toEqual([['@ana', '@beto'], ['@caro']]);
    expect(frase(g[0]!.alertas)).toContain('ventas van muy bajitas');
    expect(detalle('T', g[1]!.alertas)).not.toContain('Hoy van');
    expect(repartir(alertas({ ...calma(), informe_fallo: 'x' }, [], HOY), [p('@ana', ['ventas'])])).toEqual([]);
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

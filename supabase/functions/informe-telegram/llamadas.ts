// Llamadas de alerta por Telegram con CallMeBot (servicio externo). Sin red ni base: solo cifras → alertas y textos, para poder probarlo.
// A CallMeBot y a la voz solo les llega la frase corta, con el nombre de quien la recibe: nunca cifras, nombres de clientes ni productos. El detalle va por el bot de la empresa.

import { AVISOS, MESES, type Internet } from './internet.ts';

export const MAX_DIA = 5;            // avisos por día a cada persona, entre todas las empresas
export const DESDE = 8, HASTA = 20;  // hora local en la que se puede llamar
const HORA_VENTAS = 17;              // antes, comparar un día a medias con uno completo engaña
const VENTAS_BAJAS = 0.4;            // menos del 40 % del mismo día de la semana pasada
const SE_VENDE_MUCHO = 30;           // unidades en 30 días
const DIA_RITMO = 7;                 // antes de este día del mes el ritmo todavía no dice nada
const PAUTA_PASADA = 1.1;            // a este ritmo, la pauta cierra más de 10 % por encima de lo presupuestado
const TERMINADOS = 2 / 3;            // de los pedidos de un producto: antes, la pauta ya está restada y la venta no ha entrado
const DEVUELTO_TOTAL = 0.25, DEVUELTO_PRODUCTO = 0.3;

export type Alerta = { clave: string; habla: string; detalle: string };
export type Previa = { fecha: string; claves: string[]; cuenta?: string | null; tanda?: string; usuarios?: string[] };
export type Situacion = {
  informe_fallo: string | null;
  envios: { novedades: number; en_oficina: number } | null;
  umbral_envios: number;
  agotados: { nombre: string; u30: number }[];
  ventas: { hoy: number; antes: number } | null;
  pagos: { vence_semana: number; vencido: number } | null;                    // a proveedores
  cartera: { mas_90: number; vencido: number; quienes: { nombre: string; valor: number }[] } | null;
  cajas: number;                                                              // abiertas hace más de un día
  moneda: string;
  internet?: Internet;                                                        // lo mismo del informe; vacío si la empresa no vende por internet
  mes_ventas?: string;                                                        // AAAA-MM al que pertenece internet.ventas
};

export const enHorario = (hora: number) => hora >= DESDE && hora < HASTA;
export const tocaInternet = (hora: number) => hora >= DESDE && hora < DESDE + 3; // una revisión en la mañana, con dos intentos más si falla: son consultas pesadas
export const tocaVentas = (hora: number) => hora >= HORA_VENTAS;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Ventas por internet: las cinco casillas del informe. Cada una habla solo cuando hay algo que atender y se repite, si sigue igual, a la semana.
function deInternet(s: Situacion, semana: Set<string>, plata: (x: number) => string, ahora: number): Alerta[] {
  const i = s.internet, r: Alerta[] = [], pct = (x: number) => `${Math.round(x * 100)}%`, corto = (t: string) => esc(t.length > 45 ? `${t.slice(0, 44)}…` : t);
  if (!i) return r;
  const varios = <T>(tema_: string, filas: T[], id: (x: T) => string, habla: string, titulo: string, linea: (x: T) => string) => {
    const nuevas = filas.filter((x) => !semana.has(`${tema_}:${id(x)}`));
    const lista = [...nuevas.slice(0, 8).map((x) => `• ${linea(x)}`), ...(nuevas.length > 8 ? [`• y ${nuevas.length - 8} más`] : [])].join('\n');
    nuevas.forEach((x, n) => r.push({ clave: `${tema_}:${id(x)}`, habla: n ? '' : habla, detalle: n ? '' : `${titulo}\n${lista}` }));
  };
  // Si Effi lleva más de un día sin actualizarse, la meta y la wallet se verían mal sin estarlo.
  const effi = i.dia ? i.dia.fuentes.find((f) => f.fuente === 'effi')?.en : null;
  const meses = i.meses && effi && ahora - Date.parse(effi) < 24 * 3_600_000 ? i.meses : [];

  const m = meses[0]?.meta;
  if (m?.meta && m.meta_pauta) {
    // Al que va en camino se le da por entregado: si ni así alcanza, va atrasado de verdad.
    const posible = m.entregados && m.neto > 0 ? m.neto + m.en_camino * (m.neto / m.entregados) : null, cierre = posible === null ? null : (posible / m.dia) * m.dias;
    if (m.dia >= DIA_RITMO && cierre !== null && cierre < m.meta && !semana.has('pauta:meta')) {
      r.push({ clave: 'pauta:meta', habla: 'la venta por internet va atrasada para la meta', detalle: `🎯 Meta por internet: llevas ${plata(m.neto)} de ${plata(m.meta)}, ya sin devoluciones ni fletes. Faltan ${plata(m.meta - m.neto)}.\nA este ritmo cierras el mes en ${plata((m.neto / m.dia) * m.dias)}${m.en_camino ? `. Si se entregaran también los ${m.en_camino} sin terminar, en ${plata(cierre)}` : ''}.` /* la primera cifra es la misma del informe */ });
    }
    const p = m.pauta ?? 0, pasada = p > m.meta_pauta, va = (p / m.dia) * m.dias;
    if (pasada && !semana.has('pauta:tope')) {
      r.push({ clave: 'pauta:tope', habla: 'la pauta ya se pasó de lo presupuestado', detalle: `📢 Pauta: van ${plata(p)} de ${plata(m.meta_pauta)}. Te pasaste por ${plata(p - m.meta_pauta)}.` });
    } else if (!pasada && m.dia >= DIA_RITMO && va > m.meta_pauta * PAUTA_PASADA && !semana.has('pauta:ritmo')) {
      r.push({ clave: 'pauta:ritmo', habla: 'la pauta va muy rápido para lo presupuestado', detalle: `📢 Pauta: van ${plata(p)} de ${plata(m.meta_pauta)}. A este ritmo cierras el mes en ${plata(va)}.` });
    }
  }
  if (i.anuncios) {
    varios('anuncios', i.anuncios.anuncios.filter((a) => a.activo && a.nota === 'apagar'), (a) => a.anuncio_id ?? a.anuncio ?? '', 'hay anuncios gastando sin dejar ganancia', '🔴 Anuncios para apagar (ninguno se apaga solo):',
      (a) => `${corto(a.anuncio ?? 'Sin nombre')}: gastó ${plata(a.gasto ?? 0)}${a.pedidos === 0 ? ' y no trajo pedidos' : a.gana_pedido !== null && a.gana_pedido < 0 ? ` y pierde ${plata(-a.gana_pedido)} en cada pedido` : ''}`);
  }
  if (i.ventas) {
    const v = i.ventas, mes = MESES[Number(s.mes_ventas?.slice(5, 7)) - 1]?.toLowerCase() ?? 'el mes';
    varios('ganancia', v.productos.filter((p) => p.queda !== null && p.queda < 0 && p.entregados + p.devueltos >= 5 && p.entregados + p.devueltos >= p.pedidos * TERMINADOS), (p) => p.producto,
      'hay productos dando pérdida por internet', `🏷️ Productos que dan pérdida en ${mes}, ya con fletes, costo con IVA y pauta:`, (p) => `${corto(p.producto)}: pierde ${plata(-p.queda!)} en ${p.entregados} entregados`);
    const { entregados, devueltos, costo_devoluciones } = v.resumen, total = entregados + devueltos;
    const altos = v.devoluciones.filter((d) => d.corte === 'producto' && d.devueltos >= 3 && d.devueltos >= (d.entregados + d.devueltos) * DEVUELTO_PRODUCTO).sort((a, b) => b.devueltos - a.devueltos).slice(0, 5);
    if (((total >= 20 && devueltos >= total * DEVUELTO_TOTAL) || altos.length) && !semana.has('devoluciones')) {
      r.push({ clave: 'devoluciones', habla: 'están devolviendo muchos pedidos', detalle: `↩️ Devoluciones de ${mes}: ${devueltos} de ${total} pedidos terminados (${pct(devueltos / total)}). En fletes costaron ${plata(costo_devoluciones)}${altos.length ? `\nLos que más devuelven:\n${altos.map((d) => `• ${corto(d.nombre)}: ${d.devueltos} de ${d.entregados + d.devueltos}`).join('\n')}` : ''}` });
    }
  }
  const n = meses.reduce((t, x) => t + Number(x.no_cuadran), 0);
  if (n && !semana.has('wallet')) {
    const por: Record<string, number> = {};
    for (const x of meses) for (const [k, c] of Object.entries(x.avisos)) por[k] = (por[k] ?? 0) + c;
    r.push({ clave: 'wallet', habla: 'hay pedidos que no cuadran con la plata', detalle: `🪙 Pedidos de este mes y el pasado que no cuadran: ${n}\n${Object.entries(por).sort((a, b) => b[1] - a[1]).map(([k, c]) => `• ${c}: ${AVISOS[k] ?? k}`).join('\n')}` });
  }
  return r;
}

// Cada tema llama una vez al día; un mismo producto agotado, los pagos, la cartera y lo de internet, una vez por semana.
export function alertas(s: Situacion, previas: Previa[], hoy: string, ahora = Date.now()): Alerta[] {
  const hechas = new Set(previas.filter((p) => p.fecha === hoy).flatMap((p) => p.claves)), semana = new Set(previas.flatMap((p) => p.claves));
  const plata = (x: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: s.moneda, maximumFractionDigits: 0 }).format(x).replace(/\u00a0/g, ' ');
  const r: Alerta[] = [];
  if (s.informe_fallo !== null && !hechas.has('informe')) r.push({ clave: 'informe', habla: 'el informe de hoy no ha salido', detalle: `📨 El informe de hoy no ha salido: ${esc(s.informe_fallo || 'sin detalle')}` });
  r.push(...deInternet(s, semana, plata, ahora));
  if (s.envios && s.envios.novedades + s.envios.en_oficina >= s.umbral_envios && !hechas.has('envios')) {
    r.push({ clave: 'envios', habla: 'hay varios envíos que necesitan atención', detalle: `🚚 Envíos por atender: ${s.envios.novedades} con novedad y ${s.envios.en_oficina} esperando en oficina` });
  }
  const nuevos = s.agotados.filter((a) => a.u30 >= SE_VENDE_MUCHO && !semana.has(`agotado:${a.nombre}`));
  if (nuevos.length) {
    const lista = nuevos.map((a) => `• ${esc(a.nombre)} (${a.u30} vendidos en 30 días)`).join('\n');
    nuevos.forEach((a, i) => r.push({ clave: `agotado:${a.nombre}`, habla: i ? '' : 'se agotó algo que se vende mucho', detalle: i ? '' : `🛒 Se agotó y se vende mucho:\n${lista}` }));
  }
  if (s.ventas && s.ventas.antes > 0 && s.ventas.hoy < s.ventas.antes * VENTAS_BAJAS && !hechas.has('ventas')) {
    r.push({ clave: 'ventas', habla: 'hoy las ventas van muy bajitas', detalle: `📉 Hoy van ${plata(s.ventas.hoy)}. El mismo día de la semana pasada cerró en ${plata(s.ventas.antes)}` });
  }
  if (s.pagos && s.pagos.vence_semana > 0 && !semana.has('pagos')) {
    r.push({ clave: 'pagos', habla: 'esta semana se vencen pagos a proveedores', detalle: `📤 Esta semana se vencen ${plata(s.pagos.vence_semana)} a proveedores${s.pagos.vencido > 0 ? `. Ya vencido: ${plata(s.pagos.vencido)}` : ''}` });
  }
  if (s.cartera && s.cartera.mas_90 > 0 && !semana.has('cartera')) {
    const q = s.cartera.quienes.filter((x) => x.valor > 0 && !/consumidor final/i.test(x.nombre)).slice(0, 3);
    r.push({ clave: 'cartera', habla: 'hay clientes que deben hace rato', detalle: `💳 Te deben ${plata(s.cartera.mas_90)} hace más de 90 días. Todo lo vencido: ${plata(s.cartera.vencido)}${q.length ? `\nQuién más te debe:\n${q.map((x) => `• ${esc(x.nombre)}: ${plata(x.valor)}`).join('\n')}` : ''}` });
  }
  if (s.cajas > 0 && !hechas.has('cajas')) r.push({ clave: 'cajas', habla: 'hay cajas sin cerrar', detalle: `🧾 Cajas abiertas hace más de un día: ${s.cajas}` });
  return r;
}

// Cada persona recibe solo lo que tiene marcado. Quienes reciben lo mismo van juntos: una frase y un audio para todos.
export type Persona = { chat_id: number; usuario: string; avisos: string[] };
export const tema = (a: Alerta) => a.clave.split(':')[0]!;
export function repartir(s: Situacion, personas: Persona[], previas: Previa[], cuenta: string, hoy: string): { alertas: Alerta[]; personas: Persona[] }[] {
  const grupos = new Map<string, { alertas: Alerta[]; personas: Persona[] }>();
  for (const p of personas) {
    const antes = delUsuario(previas, p.usuario);
    if (new Set(antes.filter((x) => x.fecha === hoy).map((x) => x.tanda)).size >= MAX_DIA) continue;
    const suyas = alertas(s, antes.filter((x) => x.cuenta === cuenta), hoy).filter((a) => p.avisos.includes(tema(a)));
    if (!suyas.length) continue;
    const id = suyas.map((a) => a.clave).join('|'), g = grupos.get(id);
    if (g) g.personas.push(p); else grupos.set(id, { alertas: suyas, personas: [p] });
  }
  return [...grupos.values()];
}
// Los avisos de antes no guardaban a quién le llegaron: cuentan para todos.
const delUsuario = (previas: Previa[], usuario: string) => previas.filter((x) => !x.usuarios?.length || x.usuarios.includes(usuario));
// ¿Alguien espera todavía este tema? Si no, no se le pide a Effi.
export const falta = (que: string, personas: Persona[], previas: Previa[], cuenta: string, desde: string) =>
  personas.some((p) => p.avisos.includes(que) && !delUsuario(previas, p.usuario).some((x) => x.cuenta === cuenta && x.fecha >= desde && x.claves.includes(que)));

// Cómo se le dice a cada persona: el nombre con el que empieza su nota de voz del informe («Ana, ¿cómo vas?…»), que el dueño escribe en el panel.
export function nombreDe(vozTexto: string | null | undefined): string | null {
  const n = /^\s*(?:hola,?\s+)?(\p{L}+(?: \p{L}+){0,3}),\s*¿/iu.exec(vozTexto ?? '')?.[1] ?? null;
  return n && !/^(hola|buenas|buenos|equipo)\b/i.test(n) ? n : null;
}
const saludo = (nombre?: string | null) => `${nombre || 'Hola'}, ¿cómo vas?`;

export function frase(as: Alerta[], nombre?: string | null): string {
  const todo = as.map((a) => a.habla).filter(Boolean), t = todo.length > 4 ? [...todo.slice(0, 3), 'otras cositas más'] : todo; // CallMeBot corta en 256 letras
  const lista = t.length > 1 ? `${t.slice(0, -1).join(', ')} y ${t[t.length - 1]}` : t[0] ?? '';
  return `${saludo(nombre)} Vea, ponele cuidado a esto: ${lista}. Abajito te dejo el detalle, ¿listo?`;
}
export const detalle = (empresa: string, as: Alerta[]) => `📞 <b>Ojo con esto en ${esc(empresa)}</b>\n\n${as.map((a) => a.detalle).filter(Boolean).join('\n\n')}`;
export const frasePrueba = (nombre?: string | null) => `${saludo(nombre)} Vea, esta es una notica de prueba. Si me escuchás bien, ya quedó, ¿listo?`;

// audio = dirección del MP3 con la voz propia; sin él, CallMeBot lee el texto con una voz de Google.
export function direccion(usuario: string, texto: string, audio: string | null): string {
  const u = new URL('https://api.callmebot.com/start.php');
  u.searchParams.set('user', usuario);
  if (audio) u.searchParams.set('file', audio);
  else { u.searchParams.set('text', texto.slice(0, 256)); u.searchParams.set('lang', 'es-US-Standard-A'); }
  return u.toString();
}

// CallMeBot responde siempre 200, también cuando falla: el motivo viene en el texto. Lo conocido se explica; el resto se guarda tal cual para poder verlo.
const SATURADO = /flood|too many users making calls/i;
const FALLAS: [RegExp, string][] = [
  [SATURADO, 'CallMeBot está saturado y se saltó la llamada'],
  [/spam/i, 'Telegram no deja que CallMeBot llame a esta cuenta. Agrega a @CallMeBot_API a los contactos, mándale un mensaje y prueba otra vez'],
  [/not authori[sz]ed|authori[sz]ation for .{0,60}not (received|found)/i, 'Falta el permiso. Esa persona debe entrar en api2.callmebot.com/txt/login.php con su Telegram'],
  [/within 65 seconds|two calls to the same user/i, 'Hubo dos llamadas muy seguidas. Espera dos minutos y prueba otra vez'],
  [/too many requests|too often/i, 'Hubo muchos intentos seguidos. Espera unos minutos y prueba otra vez'],
  [/privacy|calls? (is |are )?disabled/i, 'La privacidad de Telegram bloquea la llamada. Revisa Ajustes → Privacidad → Llamadas'],
  [/rejected by user/i, 'Timbró, pero no se contestó o se rechazó'],
];
export function leerRespuesta(status: number, html: string): { ok: boolean; mensaje: string; saturado: boolean } {
  const t = html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/https?:\S+/g, '(audio)').replace(/\s+/g, ' ').trim();
  const falla = FALLAS.find(([r]) => r.test(t))?.[1];
  // El resultado viene al final: si es largo, se conserva la cola.
  const crudo = t.length > 700 ? `…${t.slice(-700)}` : t;
  const ok = !falla && status >= 200 && status < 300 && !/error|not (been )?(allowed|found)|blocked|invalid|denied|failed|cannot|can't|could not/i.test(t);
  return { ok, saturado: SATURADO.test(t), mensaje: falla ? `${falla}. (CallMeBot: ${crudo})` : crudo || `HTTP ${status}` };
}

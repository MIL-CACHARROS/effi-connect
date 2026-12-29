// informe-telegram: informe diario del negocio (ventas, metas, cambios, inventario, logística, contabilidad, proveedores, cartera, pauta y ventas por internet) a grupos y personas por Telegram,
// con una nota de voz que saluda antes del informe (ver voz.ts).
//
// POST /functions/v1/informe-telegram
//   Con la sesión del dueño (Authorization: Bearer):
//     { accion: "buscar" }          → comprueba la clave del bot y busca los grupos donde lo agregaron y las personas que tocaron Iniciar.
//     { accion: "vista", cuenta }   → devuelve el texto del informe completo sin enviarlo.
//     { accion: "probar", cuenta, grupo } → le envía ya a ese grupo lo que tiene marcado de esa empresa, como prueba.
//     { accion: "llamar", persona } → hace ya una llamada de prueba a esa persona (ver llamadas.ts).
//   Con la cabecera x-sync-token (cron cada hora):
//     { accion: "llamadas" }        → revisa si pasó algo serio y, si pasó, llama.
//     { accion: "fila" }            → hace los timbres que esperan turno, de a uno (cada minuto, solo si hay).
//     { accion: "cron" }            → anota personas y grupos nuevos y envía lo que toque a esta hora. Uno por grupo, empresa y día; si falla, reintenta 2 horas.
//
// GET /functions/v1/informe-telegram/<id>.mp3 → audio de una llamada, para que CallMeBot lo reproduzca. Solo trae la frase, sin cifras.
//
// Las ventas se piden a Effi en el momento (MCP "indicadores"); los avisos salen de lo que ya guarda el asistente.
// Para agregar una sección: 1) su nombre en `Seccion` y su texto en mensaje.ts, 2) sus cifras en `cifras`, 3) su casilla en
// SECCIONES de apps/web/src/components/informe-telegram.tsx. La base acepta cualquier nombre: no hace falta migración.
// La clave del bot vive en el Vault. Va dentro de la dirección de la API de Telegram, así que ningún error de red se
// devuelve ni se registra tal cual (ver `telegram`).

import { armarMensaje, diaDelInforme, inicioMes, mismosDiasMesPasado, sumarDias, trocear, type Datos, type Deuda, type Entrada, type Seccion, type Ventas } from './mensaje.ts';

import type { Cadena, Internet, Parte } from './internet.ts';
import { crearVoz, hablar } from './voz.ts';
import { detalle, direccion, enHorario, falta, frase, frasePrueba, leerRespuesta, nombreDe, repartir, tocaInternet, tocaVentas, type Persona, type Previa } from './llamadas.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_ENV = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const MCP = 'https://effi.com.co/mcp';
const REINTENTOS_H = 2;

type D = Record<string, any>;
type Cuenta = { slug: string; nombre: string; divisa: string | null; tz_offset_min: number };
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const texto = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 300);

async function sb(path: string, init: RequestInit = {}, token = SERVICE_KEY, apikey = SERVICE_KEY) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const t = await res.text();
  if (!res.ok) throw new Error(`supabase ${path.split('?')[0]} HTTP ${res.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const rpc = (fn: string, body: unknown, token?: string, apikey?: string) => sb(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(body) }, token, apikey);

// ───────── Effi ─────────
class Mcp {
  sid: string | null = null;
  id = 1;
  constructor(private key: string) {}
  async rpc(method: string, params?: unknown, notificacion = false) {
    for (let intento = 0; ; intento++) {
      const h: Record<string, string> = { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      if (this.sid) h['Mcp-Session-Id'] = this.sid;
      const body = notificacion ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: this.id++, method, params };
      const res = await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      if (res.status === 429 && intento < 2) { await res.body?.cancel(); await sleep(Math.min(Number(res.headers.get('retry-after') || 8), 15) * 1000); continue; }
      this.sid = res.headers.get('Mcp-Session-Id') ?? this.sid;
      const txt = await res.text();
      if (!res.ok) throw new Error(`Effi ${method} HTTP ${res.status}`);
      if (notificacion || !txt.trim()) return null;
      const datos = txt.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      return JSON.parse(datos.length ? datos[datos.length - 1] : txt);
    }
  }
  async iniciar() {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'informe-telegram', version: '1' } });
    await this.rpc('notifications/initialized', undefined, true).catch(() => {});
  }
  // `clave` es la cifra que no puede faltar: sin ella no se informa un cero que no es cierto. Varias secciones usan el mismo bloque: se pide una vez.
  private pedidos = new Map<string, Promise<D>>();
  bloque(bloque: string, clave: string, desde: string, hasta: string): Promise<D> {
    const id = [bloque, clave, desde, hasta].join('|');
    if (!this.pedidos.has(id)) this.pedidos.set(id, this.pedir(bloque, clave, desde, hasta));
    return this.pedidos.get(id)!;
  }
  private async pedir(bloque: string, clave: string, desde: string, hasta: string): Promise<D> {
    const r = await this.rpc('tools/call', { name: 'indicadores', arguments: { bloque, desde, hasta } });
    const t = r?.result?.content?.[0]?.text;
    if (r?.result?.isError || !t) throw new Error(`Effi no dio ${bloque}: ${String(t ?? r?.error?.message ?? '').slice(0, 150)}`);
    const d = JSON.parse(t);
    if (d?.disponible === false || typeof d?.kpis?.[clave] !== 'number') throw new Error(`Effi no tiene listo: ${bloque}`);
    return d;
  }
  async ventas(desde: string, hasta: string): Promise<Ventas> {
    const d = await this.bloque('ventas', 'ventas', desde, hasta);
    const s: D = d.graficos?.sucursal ?? {};
    return { kpis: d.kpis, sucursales: (s.ids ?? []).map((id: number, i: number) => ({ id: Number(id), nombre: String(s.categorias?.[i] ?? id), valor: Number(s.valores?.[i] ?? 0) })) };
  }
}

const barras = (g: D | undefined) => ((g?.ids ?? g?.categorias ?? []) as unknown[]).map((id, i) => ({ id: String(id), nombre: String(g?.categorias?.[i] ?? id), valor: Number(g?.valores?.[i] ?? 0) }));

// Los saldos de bancos y cajas de Effi no se usan: solo son ciertos si la empresa registra allí todos los movimientos del banco.
async function logistica(mcp: Mcp, dia: string): Promise<Entrada['logistica']> {
  const hoy = await mcp.bloque('logistica', 'guias', dia, dia), mes = await mcp.bloque('logistica', 'guias', sumarDias(dia, -29), dia);
  const estados = barras(mes.graficos?.estado), estado = (id: number) => estados.find((x) => x.id === String(id))?.valor ?? 0;
  return {
    guias_dia: hoy.kpis.guias, flete_dia: hoy.kpis.flete ?? 0, guias_30: mes.kpis.guias, con_estado: mes.kpis.guias_effi ?? 0,
    pct_entregadas: mes.kpis.pct_entregadas ?? 0, pct_devueltas: mes.kpis.pct_devoluciones ?? 0, dias_entrega: mes.kpis.dias_entrega_promedio ?? null,
    sin_despachar: estado(1), en_camino: estado(2) + estado(8), novedades: estado(3), en_oficina: estado(9),
  };
}
async function proveedores(mcp: Mcp, dia: string, pasado: { desde: string; hasta: string }): Promise<Entrada['proveedores']> {
  const hoy = await mcp.bloque('compras', 'compras', dia, dia), mes = await mcp.bloque('compras', 'compras', inicioMes(dia), dia);
  const antes = await mcp.bloque('compras', 'compras', pasado.desde, pasado.hasta).catch(() => null);
  return {
    compras_dia: hoy.kpis.compras, documentos_dia: hoy.kpis.documentos ?? 0, compras_mes: mes.kpis.compras, compras_antes: antes?.kpis.compras ?? null,
    top: barras(mes.graficos?.proveedores),
  };
}
// Saldos de hoy (no del día del informe): es lo que hay que cobrar y pagar ahora.
async function cartera(mcp: Mcp, hoy: string): Promise<Entrada['cartera']> {
  const lado = async (k: 'cxc' | 'cxp', serie: string, quienes: string): Promise<[Deuda | null, D]> => {
    const d = await mcp.bloque('cartera', 'cxp_total', inicioMes(hoy), hoy).catch(() => mcp.bloque('cartera', 'cxc_total', inicioMes(hoy), hoy));
    if (typeof d.kpis[`${k}_total`] !== 'number') return [null, d];
    const edades = d.graficos?.antiguedad?.series?.find((s: D) => s.nombre === serie)?.datos ?? [];
    return [{ total: d.kpis[`${k}_total`], vencido: d.kpis[`${k}_vencida`] ?? 0, mas_90: Number(edades[4] ?? 0), quienes: barras(d.graficos?.[quienes]) }, d];
  };
  const [cobrar] = await lado('cxc', 'Por cobrar', 'deudores'), [pagar, d] = await lado('cxp', 'Por pagar', 'acreedores');
  return { cobrar, pagar, vence_semana: Number(d.graficos?.flujo_esperado?.series?.find((s: D) => s.nombre === 'Por pagar')?.datos?.[0] ?? 0) };
}
async function contabilidad(mcp: Mcp, dia: string, pasado: { desde: string; hasta: string }): Promise<Entrada['contabilidad']> {
  const caja = await mcp.bloque('tesoreria', 'ingresos', dia, dia), compras = await mcp.bloque('compras', 'compras', inicioMes(dia), dia);
  const antes = await mcp.bloque('compras', 'compras', pasado.desde, pasado.hasta).catch(() => null);
  return {
    entro: caja.kpis.ingresos, salio: caja.kpis.egresos ?? 0, compras_mes: compras.kpis.compras, compras_antes: antes?.kpis.compras ?? null,
    egresos: barras(compras.graficos?.egresos_categoria).map(({ nombre, valor }) => ({ nombre, valor })),
  };
}

const horaLocal = (c: Cuenta) => new Date(Date.now() + c.tz_offset_min * 60_000).toISOString();

// Las cifras de una empresa se piden una sola vez, aunque vayan a varios grupos.
// Ventas por internet: las mismas cifras del panel. La base responde null si la empresa no es la que vende por internet.
// Cada parte va en su propia consulta: si una se demora, las demás salen.
async function internet(c: Cuenta, dia: string, secciones: Seccion[]): Promise<Internet> {
  const pide = (...s: Seccion[]) => s.some((x) => secciones.includes(x));
  const leer = async <T>(si: boolean, fn: string, cuerpo: D): Promise<Parte<T>> => {
    if (!si) return undefined;
    try { return ((await rpc(fn, { p_cuenta: c.slug, ...cuerpo })) as T | null) ?? false; } catch (e) { console.error(fn, c.slug, texto(e)); return null; }
  };
  const d = await leer<Internet['dia'] & object>(pide('pauta', 'wallet'), 'tg_internet_dia', { p_dia: dia });
  if (d === false) return {};
  const mes = (hasta: string) => leer<NonNullable<Exclude<Internet['meses'], false>>[number]>(pide('pauta', 'wallet'), 'tg_ganancia_mes', { p_hasta: hasta });
  const este = await mes(dia), pasado = await mes(sumarDias(inicioMes(dia), -1));
  return {
    dia: d, meses: este ? [este, ...(pasado ? [pasado] : [])] : este,
    ventas: await leer(pide('ganancia', 'devoluciones'), 'tg_ventas_internet', { p_hasta: dia }),
    anuncios: await leer(pide('anuncios'), 'tg_anuncios', {}),
  };
}

async function cifras(c: Cuenta, key: string, hora: number, secciones: Seccion[]): Promise<Entrada> {
  const hoy = horaLocal(c).slice(0, 10), dia = diaDelInforme(hoy, hora), pasado = mismosDiasMesPasado(dia);
  const mcp = new Mcp(key);
  await mcp.iniciar();
  const ventasDia = await mcp.ventas(dia, dia);
  const mes = await mcp.ventas(inicioMes(dia), dia);
  // Las comparaciones son un extra: si Effi no las da, el informe sale sin ellas.
  const semanaPasada = await mcp.ventas(sumarDias(dia, -7), sumarDias(dia, -7)).catch(() => null);
  const mesPasado = await mcp.ventas(pasado.desde, pasado.hasta).catch(() => null);
  const extra = <T>(s: Seccion, f: () => Promise<T>, o: Seccion = s): Promise<T | null | undefined> =>
    secciones.includes(s) || secciones.includes(o) ? f().catch((e) => { console.error(s, c.slug, texto(e)); return null; }) : Promise.resolve(undefined);
  const envios = await extra('logistica', () => logistica(mcp, dia));
  const cuentas = await extra('contabilidad', () => contabilidad(mcp, dia, pasado));
  const compras = await extra('proveedores', () => proveedores(mcp, dia, pasado));
  const deudas = await extra('cartera', () => cartera(mcp, hoy), 'proveedores');
  const top = await extra('ventas', () => rpc('tg_mas_vendidos', { p_cuenta: c.slug, p_dia: dia }) as Promise<NonNullable<Entrada['mas_vendidos']>>);
  const pauta = await extra('pauta', () => rpc('tg_pauta', { p_cuenta: c.slug, p_dia: dia }) as Promise<Entrada['pauta']>);
  const web = await internet(c, dia, secciones);
  // La cadena va solo en el informe: las llamadas no la usan.
  if (web.dia !== undefined && secciones.includes('pauta')) {
    web.cadena = await (rpc('tg_cadena_internet', { p_cuenta: c.slug, p_hasta: dia }) as Promise<Cadena | null>).then((x) => x ?? false, (e) => { console.error('tg_cadena_internet', c.slug, texto(e)); return null; });
  }
  const datos: Datos = await rpc('tg_datos', { p_cuenta: c.slug, p_dia: dia });
  const bloques: D[] = await sb(`asis_indicadores?cuenta=eq.${c.slug}&bloque=eq.alertas&select=datos`);
  return {
    empresa: c.nombre, dia, moneda: c.divisa || 'COP', parcial: dia === hoy, ventasDia, semanaPasada, mes, mesPasado, datos,
    alertas: bloques[0]?.datos?.alertas ?? [], mas_vendidos: top ?? undefined,
    logistica: envios, contabilidad: cuentas, proveedores: compras, cartera: deudas, pauta, internet: web,
  };
}

// ───────── Telegram ─────────
class ErrorTelegram extends Error { constructor(m: string, public migrado?: number) { super(m); } }
async function telegram(clave: string, metodo: string, cuerpo: unknown = {}) {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${clave}/${metodo}`, {
      method: 'POST', signal: AbortSignal.timeout(20_000),
      ...(cuerpo instanceof FormData ? { body: cuerpo } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }),
    });
  } catch { throw new ErrorTelegram('Telegram no respondió. Intenta otra vez en un minuto.'); } // el error original trae la clave
  const j: D | null = await res.json().catch(() => null);
  if (j?.ok) return j.result;
  if (res.status === 401 || res.status === 404) throw new ErrorTelegram('Telegram no reconoce la clave del bot. Cópiala otra vez desde BotFather.');
  if (res.status === 403) throw new ErrorTelegram('El bot ya no puede escribir ahí. Si es un grupo, agrégalo otra vez; si es una persona, que abra el bot y toque Iniciar.');
  throw new ErrorTelegram(`Telegram: ${String(j?.description ?? `error ${res.status}`).slice(0, 150)}`, j?.parameters?.migrate_to_chat_id);
}

const migrar = (viejo: number, nuevo: number) =>
  sb(`tg_grupos?chat_id=eq.${viejo}`, { method: 'PATCH', body: JSON.stringify({ chat_id: nuevo }) });

// `cuerpo` recibe el número del grupo. Devuelve lo que respondió Telegram y el número con el que quedó el grupo.
async function mandar(clave: string, chat: number, metodo: string, cuerpo: (chat: number) => unknown): Promise<{ r: D; chat: number }> {
  try { return { r: await telegram(clave, metodo, cuerpo(chat)), chat }; } catch (e) {
    // Telegram le cambia el número al grupo cuando lo convierte en supergrupo.
    if (!(e instanceof ErrorTelegram) || !e.migrado) throw e;
    const nuevo = e.migrado, r = await telegram(clave, metodo, cuerpo(nuevo));
    return { r, chat: await migrar(chat, nuevo).then(() => nuevo, (x) => { console.error('migrar', texto(x)); return chat; }) };
  }
}
async function enviar(clave: string, chat: number, informe: string) {
  for (const text of trocear(informe)) ({ chat } = await mandar(clave, chat, 'sendMessage', (chat_id) => ({ chat_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } })));
  return chat;
}

// La voz creada queda guardada. Si no se puede crear, se intenta una sola vez por ejecución y se usa la de reserva.
let vozFallo: string | null = null;
let creando: Promise<string | null> | null = null; // dos envíos a la vez no crean dos voces
const vozPropia = (llave: string) => creando ??= buscarOCrearVoz(llave).finally(() => { creando = null; });
async function buscarOCrearVoz(llave: string): Promise<string | null> {
  const [a] = await sb('tg_ajustes?select=voz_id');
  if (a?.voz_id || vozFallo) return a?.voz_id ?? null;
  try {
    const id = await crearVoz(llave);
    await sb('tg_ajustes?id=eq.true', { method: 'PATCH', body: JSON.stringify({ voz_id: id }) });
    return id;
  } catch (e) { vozFallo = texto(e); console.error('crear voz', vozFallo); return null; }
}

// Saludo de voz. Nunca detiene el informe: devuelve null si salió bien (o está apagado); si no, el motivo.
type Saludo = { sin_voz?: string; voz_reserva?: string } | null;
async function saludar(clave: string, chat: number): Promise<Saludo> {
  try {
    const [g] = await sb(`tg_grupos?chat_id=eq.${chat}&select=voz,voz_texto,voz_archivo`);
    if (!g?.voz) return null;
    if (g.voz_archivo) {
      try { await mandar(clave, chat, 'sendVoice', (chat_id) => ({ chat_id, voice: g.voz_archivo })); return null; }
      catch (e) { console.error('voz guardada', texto(e)); } // se vuelve a generar
    }
    const llave = await rpc('tg_gemini', {});
    if (!llave) return { sin_voz: 'Falta la llave de Gemini para la nota de voz' };
    const vozId = await vozPropia(llave);
    const { audio, segundos, propia, perdida, error } = await hablar(llave, g.voz_texto, vozId);
    if (perdida) await sb(`tg_ajustes?voz_id=eq.${encodeURIComponent(vozId!)}`, { method: 'PATCH', body: JSON.stringify({ voz_id: null }) });
    const { r, chat: final } = await mandar(clave, chat, 'sendVoice', (chat_id) => {
      const f = new FormData();
      f.set('chat_id', String(chat_id)); f.set('duration', String(segundos)); f.set('voice', audio, 'saludo.mp3');
      return f;
    });
    // El filtro por frase evita guardar un audio viejo si el dueño la cambió mientras tanto.
    const archivo = r.voice?.file_id;
    // La voz de reserva no se guarda: el siguiente envío vuelve a intentar con la propia.
    if (archivo && propia) await sb(`tg_grupos?chat_id=eq.${final}&voz_texto=eq.${encodeURIComponent(g.voz_texto)}`, { method: 'PATCH', body: JSON.stringify({ voz_archivo: archivo }) });
    return propia ? null : { voz_reserva: vozFallo ?? error };
  } catch (e) { console.error('saludar', texto(e)); return { sin_voz: texto(e) }; }
}

async function buscarGrupos(clave: string) {
  const yo = await telegram(clave, 'getMe');
  await sb('tg_ajustes?id=eq.true', { method: 'PATCH', body: JSON.stringify({ bot: yo.username }) });
  const vistos = new Map<number, { tipo: string; titulo: string; nombre: string }>(), fuera = new Set<number>();
  for (let offset = 0, vuelta = 0; vuelta < 10; vuelta++) {
    const avisos: D[] = await telegram(clave, 'getUpdates', { offset, limit: 100, allowed_updates: ['message', 'my_chat_member'] });
    if (!avisos.length) break;
    for (const a of avisos) {
      offset = a.update_id + 1;
      const chat = a.my_chat_member?.chat ?? a.message?.chat;
      if (!chat || !['group', 'supergroup', 'private'].includes(chat.type)) continue;
      const estado = a.my_chat_member?.new_chat_member?.status;
      if (estado === 'left' || estado === 'kicked' || a.message?.migrate_to_chat_id) {
        if (a.message?.migrate_to_chat_id) await migrar(chat.id, a.message.migrate_to_chat_id).catch(() => {}); // ya estaba migrado
        vistos.delete(chat.id); fuera.add(chat.id);
      } else {
        const nombre = String(chat.first_name ?? '').trim().slice(0, 40) || 'Hola';
        const titulo = chat.type === 'private'
          ? [chat.first_name, chat.last_name, chat.username ? `(@${chat.username})` : null].filter(Boolean).join(' ') || 'Sin nombre' : String(chat.title ?? 'Grupo');
        vistos.set(chat.id, { tipo: chat.type === 'private' ? 'persona' : 'grupo', titulo: titulo.slice(0, 120), nombre }); fuera.delete(chat.id);
      }
    }
    // Se guarda antes de pedir la siguiente tanda: al pedirla, Telegram olvida esta.
    if (fuera.size) await sb(`tg_grupos?chat_id=in.(${[...fuera].join(',')})`, { method: 'DELETE' });
    const filas = [...vistos].map(([chat_id, { tipo, titulo }]) => ({ chat_id, tipo, titulo, visto_en: new Date().toISOString() }));
    if (filas.length) {
      // Las personas nuevas entran con su saludo; a las que ya estaban no se les toca la frase.
      const nuevas = filas.filter((f) => f.tipo === 'persona').map((f) => ({ ...f, voz_texto: `${vistos.get(f.chat_id)!.nombre}, ¿cómo vas? Vea, ahí te dejo cómo va el negocio. Miralo con calmita y cualquier cosa me contás, ¿listo?` }));
      if (nuevas.length) await sb('tg_grupos?on_conflict=chat_id', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify(nuevas) });
      await sb('tg_grupos?on_conflict=chat_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(filas) });
    }
  }
  return { bot: yo.username };
}

// ───────── Entradas ─────────
const cuentasTienda = (): Promise<Cuenta[]> => sb('effi_accounts?select=slug,nombre,divisa,tz_offset_min&tipo=eq.tienda&activa=eq.true');
const llaves = (): Promise<{ slug: string; api_key: string }[]> => rpc('effi_get_api_keys', {});

async function cron() {
  const [[ajustes], clave] = await Promise.all([sb('tg_ajustes?select=activo,hora'), rpc('tg_clave', {})]);
  if (!clave) return { omitido: 'sin clave' };
  await buscarGrupos(clave).catch((e) => console.error('buscar', texto(e)));
  if (!ajustes?.activo) return { omitido: 'apagado' };
  const [cuentas, keys, destinos] = await Promise.all([cuentasTienda(), llaves(), sb('tg_destinos?select=cuenta,chat_id,secciones') as Promise<D[]>]);
  const resumen: Record<string, string> = {};
  const saludos = new Map<number, Promise<Saludo>>(); // un solo saludo aunque reciba varias empresas
  await Promise.all(cuentas.map(async (c) => {
    const suyos = destinos.filter((d) => d.cuenta === c.slug);
    const local = horaLocal(c), atraso = Number(local.slice(11, 13)) - ajustes.hora;
    if (!suyos.length || atraso < 0 || atraso > REINTENTOS_H) return;
    const fecha = local.slice(0, 10);
    const key = keys.find((k) => k.slug === c.slug)?.api_key;
    let datos: Promise<Entrada> | null = null;
    for (const d of suyos) {
      if (!(await rpc('tg_reclamar', { p_chat: d.chat_id, p_cuenta: c.slug, p_fecha: fecha }))) continue;
      let ok = false, mensaje: string | null = null, chat: number = d.chat_id;
      try {
        if (!key) throw new Error('Falta la API key de Effi de esta empresa');
        datos ??= cifras(c, key, ajustes.hora, suyos.flatMap((x) => x.secciones));
        const t = armarMensaje({ ...(await datos), secciones: d.secciones });
        if (!saludos.has(d.chat_id)) saludos.set(d.chat_id, saludar(clave, d.chat_id));
        mensaje = (await saludos.get(d.chat_id))?.sin_voz ?? null;
        chat = await enviar(clave, d.chat_id, t);
        ok = true;
      } catch (e) { mensaje = texto(e); console.error('informe-telegram', c.slug, mensaje); }
      await sb(`tg_envios?chat_id=eq.${chat}&cuenta=eq.${c.slug}&fecha=eq.${fecha}`, { method: 'PATCH', body: JSON.stringify({ ok, mensaje }) });
      resumen[`${c.slug} → ${chat}`] = ok ? 'enviado' : mensaje!;
    }
  }));
  return resumen;
}

// ───────── Llamadas ─────────
// El usuario va en la dirección: ningún error de red se registra ni se devuelve tal cual.
// Primero lo que se oye y se lee por el bot propio; el timbre va de último: CallMeBot puede estar saturado o no dejar contestar.
async function timbrar(clave: string, personas: { usuario: string; chat_id: number }[], frase_: string, detalle_: string | null, aviso: { cuenta: string | null; fecha: string; claves: string[]; tanda?: string }): Promise<{ ok: boolean; mensaje: string; sin_voz?: string; voz_enviada: boolean }> {
  const id = crypto.randomUUID();
  await sb('tg_llamadas', { method: 'POST', body: JSON.stringify({ id, ...aviso, usuarios: personas.map((p) => p.usuario), texto: frase_, mensaje: 'Llamando…' }) }); // se anota antes: si algo se corta, no se repite
  let voz: { audio: Blob; segundos: number } | null = null, sin_voz: string | undefined;
  try {
    const llave = await rpc('tg_gemini', {});
    if (!llave) throw new Error('Falta la llave de Gemini para la nota de voz');
    voz = await hablar(llave, frase_, await vozPropia(llave));
  } catch (e) { sin_voz = texto(e); console.error('voz de la llamada', sin_voz); }
  for (const p of personas) {
    let chat = p.chat_id;
    if (voz) {
      const { audio, segundos } = voz;
      try {
        ({ chat } = await mandar(clave, chat, 'sendVoice', (chat_id) => {
          const f = new FormData();
          f.set('chat_id', String(chat_id)); f.set('duration', String(segundos)); f.set('voice', audio, 'alerta.mp3');
          return f;
        }));
      } catch (e) { sin_voz = texto(e); console.error('nota de voz de la alerta', sin_voz); }
    }
    if (detalle_) await enviar(clave, chat, detalle_).catch((e) => console.error('detalle', texto(e)));
  }
  if (voz) {
    try { // CallMeBot baja el audio de aquí
      const b = new Uint8Array(await voz.audio.arrayBuffer());
      let bin = ''; for (let i = 0; i < b.length; i += 8192) bin += String.fromCharCode(...b.subarray(i, i + 8192));
      await sb(`tg_llamadas?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ audio: btoa(bin) }) });
    } catch (e) { voz = null; console.error('guardar audio', texto(e)); }
  }
  if (aviso.cuenta) { // una alerta: el timbre queda en fila (ver `fila`)
    await sb(`tg_llamadas?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ por_llamar: personas.map((p) => p.usuario), mensaje: 'En fila para timbrar' }) });
    return { ok: true, mensaje: 'En fila', sin_voz, voz_enviada: !sin_voz };
  }
  // Una prueba timbra de una vez y no se reintenta: sonaría cuando ya nadie la espera.
  const usuario = personas[0]!.usuario, { r } = await marcar(usuario, frase_, voz && id), mensaje = `${usuario}: ${r.mensaje}`;
  await sb(`tg_llamadas?id=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ ok: r.ok, mensaje }) });
  return { ok: r.ok, mensaje, sin_voz, voz_enviada: !sin_voz };
}

async function marcar(usuario: string, frase_: string, audioId: string | null): Promise<{ r: { ok: boolean; mensaje: string; saturado: boolean } }> {
  try {
    const res = await fetch(direccion(usuario, frase_, audioId && `${SUPABASE_URL}/functions/v1/informe-telegram/${audioId}.mp3`), { signal: AbortSignal.timeout(50_000) });
    return { r: leerRespuesta(res.status, await res.text()) };
  } catch { return { r: { ok: false, saturado: false, mensaje: 'CallMeBot no confirmó la llamada a tiempo. Si no timbró, intenta otra vez en unos minutos.' } }; }
}

// Fila de timbres: de a uno, hasta que se acabe la fila o el tiempo de la función. Lo que falte sigue al minuto siguiente.
async function fila() {
  const limite = Date.now() + 80_000;
  let hechos = 0;
  while (Date.now() < limite) {
    const [t] = await rpc('tg_llamada_tomar', {}) as { id: string; usuario: string; texto: string | null; tiene_audio: boolean }[];
    if (!t) break;
    const { r } = await marcar(t.usuario, t.texto ?? frasePrueba(), t.tiene_audio ? t.id : null);
    await rpc('tg_llamada_resultado', { p_id: t.id, p_usuario: t.usuario, p_ok: r.ok, p_saturado: r.saturado, p_mensaje: r.mensaje });
    hechos++;
  }
  return { hechos };
}

async function audioLlamada(id: string): Promise<Response> {
  const [l] = await sb(`tg_llamadas?id=eq.${id}&select=audio`);
  if (!l?.audio) return new Response('No existe', { status: 404 });
  return new Response(Uint8Array.from(atob(l.audio), (c) => c.charCodeAt(0)), { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' } });
}

// A cada persona se le habla por su nombre. Sin nombre (o si no se puede leer), el saludo es «Hola».
async function nombres(): Promise<Map<number, string | null>> {
  const g: D[] = await sb('tg_grupos?tipo=eq.persona&select=chat_id,voz_texto').catch((e) => { console.error('nombres', texto(e)); return []; });
  return new Map(g.map((x) => [x.chat_id, nombreDe(x.voz_texto)]));
}

async function llamadas() {
  const [[a], personas, clave] = await Promise.all([sb('tg_llamadas_ajustes?select=activo,envios'), sb('tg_llamadas_personas?select=chat_id,usuario,avisos') as Promise<Persona[]>, rpc('tg_clave', {})]);
  if (!a?.activo || !personas.length || !clave) return { omitido: 'apagado' };
  const [cuentas, keys, como] = await Promise.all([cuentasTienda(), llaves(), nombres()]);
  const resumen: Record<string, string> = {};
  for (const c of cuentas) { // una tras otra: el tope del día de cada persona es entre todas
    const local = horaLocal(c), hoy = local.slice(0, 10), hora = Number(local.slice(11, 13));
    if (!enHorario(hora)) continue;
    await sb(`tg_llamadas?fecha=lt.${hoy}&audio=not.is.null`, { method: 'PATCH', body: JSON.stringify({ audio: null }) });
    const previas: Previa[] = await sb(`tg_llamadas?fecha=gt.${sumarDias(hoy, -7)}&cuenta=not.is.null&select=fecha,claves,cuenta,tanda,usuarios`);
    const quieren = (que: string, desde = hoy) => falta(que, personas, previas, c.slug, desde);
    const key = keys.find((k) => k.slug === c.slug)?.api_key;
    const falla = (que: string) => (e: unknown) => { console.error('llamadas', que, c.slug, texto(e)); return null; };
    const mcp = key ? new Mcp(key) : null;
    const listo = mcp ? await mcp.iniciar().then(() => true, () => false) : false;
    const espera = new Date(Date.now() - 10 * 60_000).toISOString();
    const [informe] = await sb(`tg_envios?cuenta=eq.${c.slug}&fecha=eq.${hoy}&ok=eq.false&intento_en=lt.${espera}&select=mensaje&limit=1`);
    const envios = listo && quieren('envios') ? await logistica(mcp!, hoy).catch(falla('envios')) : null;
    const ventas = listo && tocaVentas(hora) && quieren('ventas')
      ? await Promise.all([mcp!.ventas(hoy, hoy), mcp!.ventas(sumarDias(hoy, -7), sumarDias(hoy, -7))]).then(([x, y]) => ({ hoy: x.kpis.ventas ?? 0, antes: y.kpis.ventas ?? 0 })).catch(falla('ventas')) : null;
    const datos: Datos | null = await rpc('tg_datos', { p_cuenta: c.slug, p_dia: hoy }).catch(falla('inventario'));
    const cuentas_ = listo && (quieren('pagos', sumarDias(hoy, -6)) || quieren('cartera', sumarDias(hoy, -6))) ? await cartera(mcp!, hoy).catch(falla('cartera')) : null;
    const bloques: D[] = quieren('cajas') ? await sb(`asis_indicadores?cuenta=eq.${c.slug}&bloque=eq.alertas&select=datos`).catch(falla('cajas')) ?? [] : [];
    const cajas = (bloques[0]?.datos?.alertas ?? []).find((x: D) => /cajas? abierta/i.test(String(x.titulo)))?.cantidad;
    // Los productos y las devoluciones se miran con el mes ya andado: hasta el 15, los del mes pasado.
    const pedidas = tocaInternet(hora) ? (['pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet'] as Seccion[]).filter((x) => quieren(x, sumarDias(hoy, -6))) : [];
    const corte = Number(hoy.slice(8)) <= 15 ? sumarDias(inicioMes(hoy), -1) : hoy, delMes: Seccion[] = pedidas.filter((x) => x === 'ganancia' || x === 'devoluciones');
    const web: Internet = pedidas.length ? { ...(await internet(c, hoy, pedidas.filter((x) => !delMes.includes(x)))), ...(delMes.length ? { ventas: (await internet(c, corte, delMes)).ventas } : {}) } : {};
    // Lo que nadie tiene marcado no se anota ni gasta llamada.
    const grupos = repartir({
      informe_fallo: informe ? informe.mensaje ?? '' : null, envios: envios ?? null, umbral_envios: a.envios,
      agotados: datos?.agotados.top ?? [], ventas, moneda: c.divisa || 'COP',
      pagos: cuentas_?.pagar ? { vence_semana: cuentas_.vence_semana, vencido: cuentas_.pagar.vencido } : null, cartera: cuentas_?.cobrar ?? null, cajas: Number(cajas ?? 0), internet: web, mes_ventas: corte.slice(0, 7),
    }, personas, previas, c.slug, hoy);
    if (!grupos.length) { resumen[c.slug] = 'sin novedades'; continue; }
    const tanda = crypto.randomUUID();
    // Mismo aviso y mismo nombre = un solo audio.
    const envios_ = grupos.flatMap((g) => [...new Set(g.personas.map((p) => como.get(p.chat_id) ?? null))]
      .map((nombre) => ({ alertas: g.alertas, nombre, personas: g.personas.filter((p) => (como.get(p.chat_id) ?? null) === nombre) })));
    const r = await Promise.all(envios_.map((g) => timbrar(clave, g.personas, frase(g.alertas, g.nombre), detalle(c.nombre, g.alertas), { cuenta: c.slug, fecha: hoy, claves: g.alertas.map((x) => x.clave), tanda })));
    resumen[c.slug] = `${r.length} avisos enviados`;
  }
  return resumen;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const mp3 = /\/([0-9a-f-]{36})\.mp3$/.exec(new URL(req.url).pathname);
  if (mp3 && (req.method === 'GET' || req.method === 'HEAD')) return await audioLlamada(mp3[1]!).catch(() => new Response('No disponible', { status: 500 }));
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  try {
    const b: D = await req.json().catch(() => ({}));
    const sync = req.headers.get('x-sync-token');
    if (sync) {
      if (!(await rpc('effi_check_sync_token', { p_token: sync }))) return json(401, { ok: false, mensaje: 'Token inválido' });
      return json(200, { ok: true, resumen: b.accion === 'llamadas' ? await llamadas() : b.accion === 'fila' ? await fila() : await cron() });
    }
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const dueno = token ? await rpc('app_es_owner', {}, token, req.headers.get('apikey') || ANON_ENV).catch(() => false) : false;
    if (dueno !== true) return json(403, { ok: false, mensaje: 'Solo el dueño del panel puede usar esto.' });

    if (b.accion === 'vista' || b.accion === 'probar') {
      const c = (await cuentasTienda()).find((x) => x.slug === b.cuenta);
      const key = (await llaves()).find((k) => k.slug === b.cuenta)?.api_key;
      if (!c || !key) return json(400, { ok: false, mensaje: 'Esa empresa no está conectada o está pausada.' });
      const [ajustes] = await sb('tg_ajustes?select=hora');
      if (b.accion === 'vista') return json(200, { ok: true, texto: armarMensaje(await cifras(c, key, ajustes.hora, ['ventas', 'logistica', 'contabilidad', 'proveedores', 'cartera', 'pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet'])) });
      const clave = await rpc('tg_clave', {});
      const grupo = /^-?\d+$/.test(String(b.grupo)) ? String(b.grupo) : '0';
      const [destino] = await sb(`tg_destinos?cuenta=eq.${c.slug}&chat_id=eq.${grupo}&select=chat_id,secciones`);
      if (!clave || !destino) return json(400, { ok: false, mensaje: 'Primero guarda la clave del bot y marca qué recibe ese grupo.' });
      const t = armarMensaje({ ...(await cifras(c, key, ajustes.hora, destino.secciones)), secciones: destino.secciones, prueba: true });
      vozFallo = null; // la prueba siempre vuelve a intentar
      const saludo = await saludar(clave, destino.chat_id);
      await enviar(clave, destino.chat_id, t);
      return json(200, { ok: true, ...saludo });
    }
    if (b.accion === 'llamar') {
      const chat = /^\d+$/.test(String(b.persona)) ? String(b.persona) : '0';
      const [p] = await sb(`tg_llamadas_personas?chat_id=eq.${chat}&select=usuario,chat_id`), clave = await rpc('tg_clave', {});
      if (!p || !clave) return json(400, { ok: false, mensaje: 'Primero guarda la clave del bot y el usuario de esa persona.' });
      vozFallo = null;
      return json(200, await timbrar(clave, [p], frasePrueba((await nombres()).get(p.chat_id)), null, { cuenta: null, fecha: new Date().toISOString().slice(0, 10), claves: [] }));
    }
    if (b.accion === 'buscar') {
      const clave = await rpc('tg_clave', {});
      if (!clave) return json(400, { ok: false, mensaje: 'Primero guarda la clave del bot.' });
      return json(200, { ok: true, ...(await buscarGrupos(clave)) });
    }
    return json(400, { ok: false, mensaje: 'Acción no válida.' });
  } catch (e) {
    console.error('informe-telegram', texto(e));
    return json(500, { ok: false, mensaje: texto(e) });
  }
});

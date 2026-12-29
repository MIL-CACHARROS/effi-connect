// asistente: trae de Effi (MCP "indicadores") lo que muestra el 🤖 Asistente del negocio de cada tienda y lo guarda en
// asis_indicadores: ventas del mes (con la serie diaria), cartera (lo que se debe a proveedores), inventario (bajo el
// mínimo) y las alertas de Effi. Son cifras que Effi ya calcula: 4 consultas por tienda, sin cargar la base.
//
// Además cuenta las ventas de TODOS los artículos por día y sucursal (asis_ventas_dia) para las metas por categoría y
// marca: Effi da hasta 1.000 artículos por resumen, así que se pide día por día y sucursal por sucursal, y si un tramo
// llega a 1.000 se parte en dos (mañana/tarde…) hasta que quepa. Hoy se cuenta en cada pasada; los días pasados, una vez.
//
// POST /functions/v1/asistente   (cabecera x-sync-token)   ← cron cada 10 min (asis_refrescar); indicadores cada 30

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const MCP = 'https://effi.com.co/mcp';


async function rpc(fn: string, body: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${fn} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
async function sb(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${path.split('?')[0]} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Cliente MCP mínimo (HTTP "streamable"), igual que en proveeduria.
class Mcp {
  sid: string | null = null;
  id = 1;
  constructor(private key: string) {}
  async rpc(method: string, params?: unknown, notificacion = false) {
    for (let intento = 0; ; intento++) {
      const h: Record<string, string> = { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      if (this.sid) h['Mcp-Session-Id'] = this.sid;
      const body = notificacion ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: this.id++, method, params };
      const res = await fetch(MCP, { method: 'POST', headers: h, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
      if (res.status === 429 && intento < 3) { await sleep(Number(res.headers.get('retry-after') ?? 10) * 1000); continue; }
      this.sid = res.headers.get('Mcp-Session-Id') ?? this.sid;
      const txt = await res.text();
      if (!res.ok) throw new Error(`MCP ${method} HTTP ${res.status}: ${txt.slice(0, 200)}`);
      if (notificacion || !txt.trim()) return null;
      const datos = txt.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      return JSON.parse(datos.length ? datos[datos.length - 1] : txt);
    }
  }
  async iniciar() {
    await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'asistente', version: '1' } });
    await this.rpc('notifications/initialized', undefined, true).catch(() => {});
  }
  async empresa() {
    const r = await this.rpc('tools/call', { name: 'empresa_contexto', arguments: {} });
    const texto = r?.result?.content?.[0]?.text;
    if (r?.result?.isError || !texto) throw new Error(`empresa_contexto: ${String(texto ?? JSON.stringify(r?.error ?? r)).slice(0, 200)}`);
    return JSON.parse(texto);
  }
  async indicadores(bloque: string, desde: string, hasta: string, agrupacion?: string) {
    const r = await this.rpc('tools/call', { name: 'indicadores', arguments: { bloque, desde, hasta, ...(agrupacion ? { agrupacion } : {}) } });
    const texto = r?.result?.content?.[0]?.text;
    if (r?.result?.isError || !texto) throw new Error(`indicadores ${bloque}: ${String(texto ?? JSON.stringify(r?.error ?? r)).slice(0, 200)}`);
    const d = JSON.parse(texto);
    if (d?.disponible === false) throw new Error(`indicadores ${bloque}: no disponible`);
    return d;
  }
}

type D = Record<string, any>;
const filas = (l: D | undefined, n: number, campos: string[]) => ({
  total: l?.total ?? null,
  filas: (l?.filas ?? []).slice(0, n).map((f: D) => Object.fromEntries(campos.map((c) => [c, f[c] ?? null]))),
});

// Solo se guarda lo que el asistente muestra (las respuestas completas de Effi pesan decenas de KB).
const RECORTE: Record<string, (d: D) => D> = {
  ventas: (d) => ({
    kpis: d.kpis, kpis_anterior: d.kpis_anterior, tiempo: d.graficos?.tiempo ?? null, sucursal: d.graficos?.sucursal ?? null, ultima_carga: d.ultima_carga ?? null,
  }),
  cartera: (d) => ({
    permisos: d.permisos ?? null, kpis: d.kpis, acreedores: d.graficos?.acreedores ?? null,
    antiguedad: d.graficos?.antiguedad ?? null, flujo_esperado: d.graficos?.flujo_esperado ?? null, ultima_carga: d.ultima_carga ?? null,
  }),
  inventario: (d) => ({
    kpis: d.kpis, bajo_stock_minimo: filas(d.bajo_stock_minimo, 8, ['id', 'referencia', 'nombre', 'stock_actual', 'stock_minimo', 'faltante']),
    ultima_carga: d.ultima_carga ?? null,
  }),
  alertas: (d) => ({ kpis: d.kpis, alertas: (d.alertas ?? []).filter((a: D) => Number(a.cantidad) > 0), ultima_carga: d.ultima_carga ?? null }),
};

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// Empresa y usuario de Effi detrás de la llave (una vez al día), para mostrarlos en Configuración.
async function empresa(cuenta: string, key: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  const huella = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const [e] = await sb(`effi_empresa?cuenta=eq.${cuenta}&select=actualizado_en,key_huella`);
  // Se vuelve a leer cada 24 h, o enseguida si cambiaron la API key (otro usuario de Effi).
  if (e && e.key_huella === huella && Date.now() - Date.parse(e.actualizado_en) < 24 * 3600_000) return;
  const mcp = new Mcp(key);
  await mcp.iniciar();
  const d = await mcp.empresa();
  await sb('effi_empresa?on_conflict=cuenta', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      cuenta, empresa_id: d?.empresa?.id ?? null, empresa_nombre: d?.empresa?.nombre ?? null,
      usuario_nombre: d?.usuario?.nombre ?? null, perfil: d?.usuario?.perfil ?? null, key_huella: huella, actualizado_en: new Date().toISOString(),
    }),
  });
}

async function refrescar(cuenta: { slug: string; tz_offset_min: number }, key: string) {
  await empresa(cuenta.slug, key).catch((e) => console.error('empresa', cuenta.slug, String(e).slice(0, 200)));
  const [ult] = await sb(`asis_indicadores?cuenta=eq.${cuenta.slug}&bloque=eq.ventas&select=actualizado_en,sucursal:datos->sucursal`);
  if (ult?.sucursal && Date.now() - Date.parse(ult.actualizado_en) < 25 * 60_000) return { guardados: 0, errores: [], omitido: 'reciente' };
  const hoy = iso(Date.now() + cuenta.tz_offset_min * 60_000), inicioMes = `${hoy.slice(0, 8)}01`;
  const pedidos: [string, string, string, string?][] = [
    ['ventas', inicioMes, hoy, 'diaria'], ['cartera', inicioMes, hoy], ['inventario', hoy, hoy], ['alertas', hoy, hoy],
  ];
  const mcp = new Mcp(key);
  await mcp.iniciar();
  const guardar: unknown[] = [], errores: string[] = [];
  for (const [bloque, desde, hasta, agrupacion] of pedidos) {
    try {
      const d = await mcp.indicadores(bloque, desde, hasta, agrupacion);
      guardar.push({ cuenta: cuenta.slug, bloque, desde, hasta, datos: RECORTE[bloque](d), actualizado_en: new Date().toISOString() });
    } catch (e) { errores.push(`${bloque}: ${(e as Error).message}`); }
    await sleep(300);
  }
  if (guardar.length) await sb('asis_indicadores?on_conflict=cuenta,bloque', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify(guardar) });
  return { guardados: guardar.length, errores };
}

// ───────── Ventas por artículo, día y sucursal (API de Effi) ─────────
const EFFI_API = 'https://effi.com.co/api';
const LIMITE = 1000;
let inicio = Date.now(); // se reinicia en cada petición (el proceso se reutiliza)
const PRESUPUESTO_MS = 110_000; // la función gratis se corta a los 150 s

class Effi {
  private ultima = 0;
  constructor(private key: string) {}
  async resumen(recurso: string, params: Record<string, string | number>) {
    for (let intento = 0; ; intento++) {
      const espera = this.ultima + 560 - Date.now(); // 120 peticiones/min por llave, compartida con otras funciones
      if (espera > 0) await sleep(espera);
      this.ultima = Date.now();
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res = await fetch(`${EFFI_API}/${recurso}?${qs}`, { headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 429 && intento < 3) { await sleep(Math.min(Number(res.headers.get('retry-after') || 5), 20) * 1000); continue; }
      if (res.status >= 500 && intento < 2) { await sleep(2000); continue; }
      const j = await res.json().catch(() => null);
      if (!res.ok || j?.ok !== true) throw new Error(`${recurso} HTTP ${res.status}: ${String(j?.mensaje ?? '').slice(0, 150)}`);
      return (Array.isArray(j.data) ? j.data : []) as D[];
    }
  }
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// Ventas por artículo de un tramo del día [a, b) en minutos; si Effi llega al tope, parte el tramo en dos.
async function tramo(effi: Effi, recurso: string, extra: Record<string, string | number>, dia: string, a: number, b: number): Promise<D[]> {
  const filas = await effi.resumen(recurso, { ...extra, desde: `${dia} ${hhmm(a)}:00`, hasta: `${dia} ${hhmm(b - 1)}:59`, agrupar_por: 'articulo', limite: LIMITE });
  if (filas.length < LIMITE || b - a <= 15) return filas;
  const m = a + Math.floor((b - a) / 2);
  return [...await tramo(effi, recurso, extra, dia, a, m), ...await tramo(effi, recurso, extra, dia, m, b)];
}

// Facturas + remisiones sin facturar: lo facturado desde una remisión cuenta una sola vez (igual que Inventario).
const DOCUMENTOS: [string, Record<string, number>][] = [['factura_v', { vigente: 1 }], ['remision_v', { vigente: 1, est_remision_v: 1 }]];

async function contarDia(effi: Effi, cuenta: string, dia: string, sucursales: number[]) {
  const filas: D[] = [], impuestos: D[] = [];
  for (const sucursal of sucursales) {
    for (const [recurso, extra] of DOCUMENTOS) {
      for (const f of await tramo(effi, recurso, { ...extra, sucursal }, dia, 0, 24 * 60)) {
        const articulo = Number(f.clave);
        if (!Number.isFinite(articulo) || articulo <= 0) continue;
        filas.push({ sucursal, articulo, unidades: Number(f.unidades ?? 0), total: Number(f.total ?? 0) });
      }
    }
  }
  // Effi da la venta por artículo sin impuestos: con los impuestos de cada sucursal la base la deja con IVA, igual a lo facturado.
  for (const [recurso, extra] of DOCUMENTOS) {
    for (const s of await effi.resumen(recurso, { ...extra, desde: `${dia} 00:00:00`, hasta: `${dia} 23:59:59`, agrupar_por: 'sucursal', limite: LIMITE }))
      impuestos.push({ sucursal: Number(s.clave), impuestos: Number(s.impuestos ?? 0) });
  }
  return rpc('asis_guardar_dia', { p_cuenta: cuenta, p_dia: dia, p_filas: filas, p_impuestos: impuestos });
}

async function contarArticulos(cuenta: { slug: string; tz_offset_min: number }, key: string) {
  const ahora = Date.now() + cuenta.tz_offset_min * 60_000;
  const hoy = iso(ahora), ayer = iso(ahora - 86_400_000), inicioMes = `${hoy.slice(0, 8)}01`;
  const [v] = await sb(`asis_indicadores?cuenta=eq.${cuenta.slug}&bloque=eq.ventas&select=datos`);
  const sucursales: number[] = (v?.datos?.sucursal?.ids ?? []).map(Number).filter((x: number) => x > 0);
  if (!sucursales.length) return { dias: 0, nota: 'sin sucursales con ventas todavía' };
  const hechos = new Map<string, number>((await sb(`asis_dias?cuenta=eq.${cuenta.slug}&dia=gte.${inicioMes}&con_iva=is.true&select=dia,cargado_en`))
    .map((x: D) => [x.dia, Date.parse(x.cargado_en)]));
  // Hoy siempre; ayer si no se contó después de que terminó; los demás días del mes que falten.
  const finAyerUtc = Date.parse(`${hoy}T00:00:00Z`) - cuenta.tz_offset_min * 60_000;
  const pendientes = [hoy];
  if (ayer >= inicioMes && !((hechos.get(ayer) ?? 0) > finAyerUtc)) pendientes.push(ayer);
  for (let d = Date.parse(`${inicioMes}T12:00:00Z`); iso(d) < ayer; d += 86_400_000) if (!hechos.has(iso(d))) pendientes.push(iso(d));
  const effi = new Effi(key);
  const hechosAhora: string[] = [], errores: string[] = [];
  for (const dia of pendientes) {
    if (Date.now() - inicio > PRESUPUESTO_MS) break;
    try { await contarDia(effi, cuenta.slug, dia, sucursales); hechosAhora.push(dia); } catch (e) { errores.push(`${dia}: ${(e as Error).message}`); break; }
  }
  return { dias: hechosAhora.length, faltan: pendientes.length - hechosAhora.length, errores };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  inicio = Date.now();
  const token = req.headers.get('x-sync-token') || '';
  if (!token || !(await rpc('effi_check_sync_token', { p_token: token }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  try {
    const keys: { slug: string; api_key: string }[] = await rpc('effi_get_api_keys', {});
    const cuentas: { slug: string; tz_offset_min: number }[] = await sb('effi_accounts?select=slug,tz_offset_min&tipo=eq.tienda&activa=eq.true');
    const resumen: Record<string, unknown> = {};
    await Promise.all(cuentas.map(async (c) => {
      const key = keys.find((k) => k.slug === c.slug)?.api_key;
      if (!key) { resumen[c.slug] = 'sin API key'; return; }
      const r: Record<string, unknown> = (resumen[c.slug] = {});
      try { r.indicadores = await refrescar(c, key); } catch (e) { r.indicadores = { error: (e as Error).message }; }
      try { r.articulos = await contarArticulos(c, key); } catch (e) { r.articulos = { error: (e as Error).message }; }
    }));
    return json(200, { ok: true, resumen });
  } catch (e) {
    return json(500, { ok: false, mensaje: String((e as Error).message ?? e).slice(0, 300) });
  }
});


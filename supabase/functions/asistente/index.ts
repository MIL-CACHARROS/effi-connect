// asistente: trae de Effi (MCP "indicadores") lo que muestra el 🤖 Asistente del negocio de cada tienda y lo guarda en
// asis_indicadores: ventas del mes (con la serie diaria), cartera (lo que se debe a proveedores), inventario (bajo el
// mínimo) y las alertas de Effi. Son cifras que Effi ya calcula: 4 consultas por tienda, sin cargar la base.
//
// POST /functions/v1/asistente   (cabecera x-sync-token)   ← cron cada 30 min (asis_refrescar)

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
  ventas: (d) => ({ kpis: d.kpis, kpis_anterior: d.kpis_anterior, tiempo: d.graficos?.tiempo ?? null, ultima_carga: d.ultima_carga ?? null }),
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

async function refrescar(cuenta: { slug: string; tz_offset_min: number }, key: string) {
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

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  const token = req.headers.get('x-sync-token') || '';
  if (!token || !(await rpc('effi_check_sync_token', { p_token: token }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  try {
    const keys: { slug: string; api_key: string }[] = await rpc('effi_get_api_keys', {});
    const cuentas: { slug: string; tz_offset_min: number }[] = await sb('effi_accounts?select=slug,tz_offset_min&tipo=eq.tienda&activa=eq.true');
    const resumen: Record<string, unknown> = {};
    await Promise.all(cuentas.map(async (c) => {
      const key = keys.find((k) => k.slug === c.slug)?.api_key;
      if (!key) { resumen[c.slug] = 'sin API key'; return; }
      try { resumen[c.slug] = await refrescar(c, key); } catch (e) { resumen[c.slug] = { error: (e as Error).message }; }
    }));
    return json(200, { ok: true, resumen });
  } catch (e) {
    return json(500, { ok: false, mensaje: String((e as Error).message ?? e).slice(0, 300) });
  }
});


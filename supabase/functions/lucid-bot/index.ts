// lucid-bot: conector MCP (Streamable HTTP, sin sesión) para consultar Lucid Bot desde Claude.
//
// POST /functions/v1/lucid-bot   (Authorization: Bearer <clave del conector, creada en Configuración>)
//
// A Lucid Bot únicamente le hace GET (ver mcp.ts); en el panel solo guarda las cifras de Lucid Sales, los consejos de su Consola y el artículo original de los combos. Sin la clave correcta responde 401 a todo.
// Ni la clave ni la API key de Lucid Bot se escriben en los registros.
import { atender, type Combos, type Consola, type Leer, type LeerGanancia, type LeerPauta, type LucidSales } from './mcp.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const LUCID_API = 'https://panel.lucidbot.co/api';
const MAX_CUERPO = 100_000;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** undefined = clave equivocada; null = clave buena pero falta la llave de Lucid Bot. */
async function entrar(clave: string): Promise<string | null | undefined> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/lucid_bot_entrar`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_clave: clave }),
  });
  if (!res.ok) throw new Error(`lucid_bot_entrar HTTP ${res.status}`);
  const filas = await res.json() as { api_key: string | null }[];
  return filas.length ? filas[0].api_key : undefined;
}

const lector = (key: string): Leer => async (ruta) => {
  try {
    const res = await fetch(LUCID_API + ruta, {
      method: 'GET', redirect: 'error', headers: { 'X-ACCESS-TOKEN': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000),
    });
    const t = await res.text();
    try { return { status: res.status, datos: JSON.parse(t) }; } catch { return { status: res.ok ? 502 : res.status, datos: null }; }
  } catch {
    return { status: 0, datos: null };
  }
};

async function rpc(fn: string, body: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${fn} HTTP ${res.status}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}
const pauta: LeerPauta = (desde, hasta) => rpc('pauta_para_conector', { p_desde: desde, p_hasta: hasta });
const ganancia: LeerGanancia = (mes) => rpc('ganancia_para_conector', { p_mes: `${mes}-01` });
const sales: LucidSales = {
  ver: () => rpc('lucid_sales_ver', {}),
  guardar: async (mes, datos) => { await rpc('lucid_sales_guardar', { p_mes: mes, p_datos: datos }); },
};
const consola: Consola = {
  ver: () => rpc('consola_ver', {}),
  guardar: async (consejos) => { await rpc('consola_guardar', { p_consejos: consejos }); },
};
const combos: Combos = {
  ver: () => rpc('combos_ver', {}),
  guardar: async (lista) => { await rpc('combos_guardar', { p_combos: lista }); },
};

Deno.serve(async (req) => {
  try {
    const clave = /^Bearer\s+(mc_[0-9a-f]{64})$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    const key = clave ? await entrar(clave) : undefined;
    if (key === undefined) return json(401, { error: 'Clave del conector no válida' });
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const cuerpo = await req.text();
    if (cuerpo.length > MAX_CUERPO) return json(413, { error: 'Petición demasiado grande' });
    let mensaje: unknown;
    try { mensaje = JSON.parse(cuerpo); } catch {
      return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON no válido' } });
    }
    const r = await atender(mensaje, key ? lector(key) : null, pauta, sales, consola, ganancia, combos);
    return r ? json(200, r) : new Response(null, { status: 202 });
  } catch (e) {
    console.error('lucid-bot', e instanceof Error ? e.message : 'error');
    return json(500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Error interno del conector' } });
  }
});

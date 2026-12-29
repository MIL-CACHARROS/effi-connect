// pedidos-anuncio: copia de Lucid Bot la guía y el anuncio de cada pedido, para saber qué anuncio trae ventas entregadas.
//
// POST /functions/v1/pedidos-anuncio   (cabecera x-sync-token)   ← cron cada 10 minutos (lucid_refrescar)
//
// A Lucid Bot solo le hace GET. Recorre los embudos de pedidos, anota los contactos y revisa hasta 200 por pasada (la
// primera vez tarda varias pasadas en ponerse al día). Guarda solo guía, anuncio, número en Lucid Sales e id del contacto: ni textos ni direcciones.
// De los pedidos sin confirmar o que no subieron guarda además qué pidió y cuánto vale.
import { esDeCierre, esDePedidos, leerPedido, leerSinCerrar, type Pedido, type SinCerrar } from './leer.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const API = 'https://panel.lucidbot.co/api';
const POR_PASADA = 200, A_LA_VEZ = 4, PAGINA = 100, MAX_PAGINAS = 60, TIEMPO_MS = 110_000;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function rpc(fn: string, body: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const t = await res.text();
  if (!res.ok) throw new Error(`supabase ${fn} HTTP ${res.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

class Parar extends Error {} // la llave no sirve o Lucid Bot pidió esperar: no se insiste

async function leer(key: string, ruta: string): Promise<unknown> {
  const res = await fetch(API + ruta, { redirect: 'error', headers: { 'X-ACCESS-TOKEN': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if ([401, 403, 429].includes(res.status)) throw new Parar(`Lucid Bot HTTP ${res.status}`);
  if (!res.ok) throw new Error(`Lucid Bot HTTP ${res.status}`);
  return await res.json();
}
const lista = (d: unknown): Record<string, any>[] => ((d as { data?: unknown })?.data ?? d) as Record<string, any>[] ?? [];
const utc = (s: unknown) => (typeof s === 'string' && s ? `${s.replace(' ', 'T')}Z` : null); // Lucid Bot da las horas en UTC

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false });
  const sync = req.headers.get('x-sync-token') || '';
  if (!sync || !(await rpc('effi_check_sync_token', { p_token: sync }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  const inicio = Date.now();
  try {
    const key = await rpc('lucid_llave', {}) as string | null;
    if (!key) return json(200, { ok: true, mensaje: 'Falta la llave de Lucid Bot' });
    let contactos = 0, deCierre = 0, completos = 0;
    const sinCerrar: SinCerrar[] = [];
    for (const e of lista(await leer(key, '/pipelines?offset=0&limit=100')).filter((x) => esDePedidos(x.name))) {
      const cierra = esDeCierre(e.name);
      if (cierra) deCierre++;
      for (let p = 0; p < MAX_PAGINAS; p++) {
        const filas = lista(await leer(key, `/pipelines/${Number(e.id)}/opportunities?offset=${p * PAGINA}&limit=${PAGINA}`));
        if (filas.length) await rpc('lucid_anotar_contactos', { p_filas: filas.map((o) => ({ contacto_id: String(o.contact_id), pedido_en: utc(o.updated_at ?? o.created_at) })) });
        contactos += filas.length;
        if (cierra) sinCerrar.push(...filas.flatMap((o) => leerSinCerrar(o, utc) ?? []));
        if (filas.length < PAGINA) { if (cierra) completos++; break; }
      }
    }
    // Solo con los embudos completos: así ninguno se da por cerrado sin haberlo visto.
    if (contactos && deCierre && completos === deCierre) {
      await rpc('lucid_guardar_sin_cerrar', { p_filas: sinCerrar }).catch((e) => console.error('sin cerrar', String(e).slice(0, 200))); // si falla, las guías siguen
    }
    const cola = await rpc('lucid_por_revisar', { p_max: POR_PASADA }) as string[];
    let revisados = 0, fallas = 0, motivo: string | null = null;
    while (cola.length && !motivo && Date.now() - inicio < TIEMPO_MS) {
      const tanda = cola.splice(0, A_LA_VEZ);
      const res = await Promise.allSettled(tanda.map(async (id) => leerPedido(id, await leer(key, `/contacts/${id}/custom_fields`))));
      const bien = res.flatMap((r) => (r.status === 'fulfilled' ? [r.value as Pedido] : []));
      for (const r of res) if (r.status === 'rejected') { fallas++; if (r.reason instanceof Parar) motivo = r.reason.message; }
      if (bien.length) await rpc('lucid_guardar_pedidos', { p_filas: bien });
      revisados += bien.length;
      if (fallas > 20) motivo = 'demasiadas fallas';
    }
    return json(200, { ok: !motivo, contactos, sin_cerrar: sinCerrar.length, revisados, fallas, motivo });
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e).slice(0, 200);
    console.error('pedidos-anuncio', m);
    return json(500, { ok: false, mensaje: m });
  }
});

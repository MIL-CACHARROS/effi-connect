// pedidos-documentos: copia de Effi los documentos de cada pedido de internet (facturas, remisiones, notas crédito, devoluciones
// y comprobantes de ingreso) para saber cuánto queda de verdad por pedido.
//
// POST /functions/v1/pedidos-documentos   (cabecera x-sync-token)   ← cron cada 30 minutos (documentos_refrescar)
//
// A Effi solo le hace GET, y de las ventas pide solo las que tienen guía: una tienda física puede hacer miles de facturas al día.
// Cada pasada lee los últimos días, sigue la historia hacia atrás en tramos cortos (cada tramo queda anotado, así que si se acaba
// el tiempo la siguiente sigue ahí) y, con la historia completa, relee 75 días. Cada documento tiene su parte del tiempo.
import { leer, RECURSOS, tramos } from './leer.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const API = 'https://effi.com.co/api';
const PAUSA_MS = 800; // la llave admite 120 peticiones/min y la comparte con effi-sync
const TIEMPO_MS = 115_000, DIA_MS = 86_400_000;

type Json = Record<string, any>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc(fn: string, body: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const t = await res.text();
  if (!res.ok) throw new Error(`supabase ${fn} HTTP ${res.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

class Negado extends Error {}
class SinTiempo extends Error {}

function cliente(key: string) {
  let ultima = 0;
  return async (limite: number, recurso: string, params: Record<string, string | number>): Promise<Json> => {
    for (let intento = 0; ; intento++) {
      if (Date.now() > limite) throw new SinTiempo();
      await dormir(Math.max(0, ultima + PAUSA_MS - Date.now()));
      ultima = Date.now();
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res = await fetch(`${API}/${recurso}?${qs}`, { redirect: 'error', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 401 || res.status === 403) throw new Negado(`HTTP ${res.status}`);
      if (res.status === 429 && intento < 3) { await dormir(Math.min(Number(res.headers.get('retry-after') || 5), 20) * 1000); continue; }
      if (res.status >= 500 && intento < 2) { await dormir(2000); continue; }
      const j: Json = await res.json().catch(() => ({}));
      if (j.ok !== true) throw new Error(`Effi ${recurso} HTTP ${res.status}: ${String(j.mensaje ?? '').slice(0, 160)}`);
      return j;
    }
  };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false });
  const sync = req.headers.get('x-sync-token') || '';
  if (!sync || !(await rpc('effi_check_sync_token', { p_token: sync }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  const fin = Date.now() + TIEMPO_MS;
  try {
    const q = await rpc('documentos_por_leer', {}) as { cuenta: string; sucursales: number[]; inicio: string | null; listos: Record<string, string>; reciente: string } | null;
    if (!q?.inicio || !q.sucursales.length) return json(200, { ok: true, mensaje: 'Sin guías todavía' });
    const key = ((await rpc('effi_get_api_keys', {})) as { slug: string; api_key: string }[]).find((k) => k.slug === q.cuenta)?.api_key;
    if (!key) return json(200, { ok: true, mensaje: 'La cuenta no tiene llave de Effi' });
    const effi = cliente(key), resumen: Json = {}, hoy = Date.now();

    for (const [i, recurso] of RECURSOS.entries()) {
      const limite = Date.now() + (fin - Date.now()) / (RECURSOS.length - i); // lo que no use uno le queda a los siguientes
      let n = 0, avanzo = false;
      const anotar = (desde: string | null, error: string | null, negado = false) =>
        rpc('documentos_anotar', { p_cuenta: q.cuenta, p_recurso: recurso, p_desde: desde, p_negado: negado, p_error: error });
      try {
        for (const t of tramos(hoy, q.listos[recurso] ?? null, q.inicio, q.reciente)) {
          for (const sucursal of q.sucursales) for (let p = 1, paginas = 1; p <= paginas; p++) {
            const guia = recurso === 'factura_v' || recurso === 'remision_v' ? { guia_transporte: 1 } : {};
            const j = await effi(limite, recurso, { sucursal, ...guia, desde: t.desde, hasta: `${t.hasta} 23:59:59`, por_pagina: 100, pagina: p });
            paginas = Number(j.paginacion?.total_paginas) || 1;
            const { ventas, ajustes } = leer(recurso, j.data ?? []);
            if (ventas.length || ajustes.length) await rpc('documentos_guardar', { p_cuenta: q.cuenta, p_ventas: ventas, p_ajustes: ajustes });
            n += (j.data ?? []).length;
          }
          await anotar(t.completo, null);
          avanzo = true;
        }
        resumen[recurso] = n;
      } catch (e) {
        const m = e instanceof SinTiempo ? 'sin tiempo: sigue en la próxima pasada' : String(e instanceof Error ? e.message : e);
        // Quedarse sin tiempo con lo reciente ya leído no es una falla: solo falta historia.
        if (!(e instanceof SinTiempo && avanzo)) await anotar(null, m, e instanceof Negado);
        resumen[recurso] = e instanceof Negado ? 'sin permiso' : m.slice(0, 160);
      }
    }
    return json(200, { ok: true, resumen });
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e).slice(0, 200);
    console.error('pedidos-documentos', m);
    return json(500, { ok: false, mensaje: m });
  }
});

// compras: orden de compra por foto.
//
// POST /functions/v1/compras   (Authorization: Bearer <sesión de quien tiene el módulo "compras" en la cuenta>)
//   { accion: "estado", cuenta }        → si hay llave de Gemini y cómo va la copia del catálogo de artículos.
//   { accion: "sincronizar", cuenta }   → copia un tramo del catálogo de artículos de Effi (llamar hasta listo=true).
//   { accion: "maestros", cuenta }      → sucursales, bodegas, centros de costos, formas de pago, impuestos y lo que
//                                         la cuenta suele usar en sus órdenes de compra.
//   { accion: "sucursales", cuenta }    → solo las sucursales (para asignarlas a los usuarios).
//   { accion: "proveedores", cuenta, texto } → busca proveedores en Effi por nombre o NIT.
//   { accion: "ventas", cuenta }        → unidades vendidas por artículo en 30 y 90 días (para Inventario).
//   { accion: "leer_foto", cuenta, modo, foto: { tipo, datos } } → solo Gemini sobre una foto (el panel la pide apenas se toma).
//   { accion: "leer", cuenta, modo, leido, modelo }         → lo que Gemini sacó de varias fotos, ya juntado: solo se cruza con Effi.
//   { accion: "leer", cuenta, modo, fotos: [{ tipo, datos }] }
//                                       → modo "documento": Gemini lee la factura o la lista del proveedor y se busca
//                                         el proveedor en Effi. Modo "estante": Gemini cuenta lo que se ve en el
//                                         estante o la bodega. Cada renglón se cruza con el catálogo y trae su stock y
//                                         sus ventas para sugerir cuánto pedir. Devuelve un borrador para revisar.
//   { accion: "crear_proveedor", cuenta, proveedor: { t_dni, numero, nombre, t_regimen_iva, celular?, email? } }
//                                       → crea el proveedor en Effi cuando no existe.
//   { accion: "crear", cuenta, clave, orden }
//                                       → crea la orden de compra en Effi (orden_c). `clave` hace que repetir no
//                                         duplique la orden.
//
//   Cron (cabecera x-sync-token, cada 5 min): un tramo del catálogo de cada cuenta y, cada 3 horas, sus ventas.
//
// Estado, catálogo y ventas: quien tenga Compras o Inventario. Leer y crear: quien tenga Compras.
// Si el dueño le limitó las sucursales a la persona, solo ve y usa esas sucursales (y sus bodegas).
// Las llaves (Gemini y Effi) nunca salen de aquí.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_ENV = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const EFFI_API = 'https://effi.com.co/api';
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta/models';
// Los dos primeros se piden A LA VEZ y gana el que responda primero (cada modelo tiene su propio cupo gratis).
// Flash-Lite es el más rápido; Flash lee mejor las fotos difíciles. Si los dos fallan, se prueban los demás.
const MODELOS_BASE = (Deno.env.get('GEMINI_MODELO') ?? 'gemini-flash-lite-latest,gemini-flash-latest').split(',').map((m) => m.trim()).filter(Boolean);
// Google retira modelos seguido: los de respaldo se toman de la lista que Google da hoy para esta llave
// (los Flash y Flash-Lite que leen fotos, del más nuevo al más viejo). Se guarda una hora.
let modelosCache: { hasta: number; lista: string[] } | null = null;
async function modelos(llave: string): Promise<string[]> {
  if (modelosCache && modelosCache.hasta > Date.now()) return modelosCache.lista;
  let otros: string[] = [];
  try {
    const res = await fetch(`${GEMINI_API}?pageSize=1000`, { headers: { 'x-goog-api-key': llave }, signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const j = await res.json();
      otros = lista(j?.models)
        .filter((m) => lista(m.supportedGenerationMethods).includes('generateContent'))
        .map((m) => txt(m.name).replace(/^models\//, ''))
        .filter((n) => /^gemini-[\d.]+-flash(-lite)?(-\d+)?$/.test(n))
        .sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)) || Number(b.includes('lite')) - Number(a.includes('lite')));
    }
  } catch { /* sin lista: solo los de base */ }
  const lista_ = [...new Set([...MODELOS_BASE, ...otros])].slice(0, 6);
  modelosCache = { hasta: Date.now() + 3600_000, lista: lista_ };
  console.log('modelos', lista_.join(','));
  return lista_;
}
const MIN_GAP_MS = 560; // 120 peticiones/min por API key
const PAGINAS_POR_TRAMO = 20;
const MAX_FOTOS = 4;
const MAX_FOTO_BYTES = 4_000_000; // en base64

type Json = Record<string, any>;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (x: unknown) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const txt = (x: unknown) => (x == null ? '' : String(x).trim());
const entero = (x: unknown) => (x == null || txt(x) === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const numOnull = (x: unknown) => (x == null || txt(x) === '' || !Number.isFinite(Number(x)) ? null : Number(x));
const r2 = (x: number) => Math.round(x * 100) / 100;
const lista = (x: unknown): Json[] => (Array.isArray(x) ? x : []);

async function rpc(fn: string, body: unknown, token = SERVICE_KEY, apikey = SERVICE_KEY) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${fn} HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** Lectura de una tabla con la llave del servidor, de 1.000 en 1.000 (el tope por respuesta de la API). */
async function tabla(ruta: string): Promise<Json[]> {
  const filas: Json[] = [];
  const pedir = async (desde: number): Promise<Json[]> => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${ruta}`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Range: `${desde}-${desde + 999}`, 'Range-Unit': 'items' },
    });
    if (!res.ok) throw new Error(`Lectura HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  };
  // De 8 en 8 a la vez: el catálogo (~38.000 artículos) se lee en pocos segundos.
  for (let desde = 0; desde < 60_000; desde += 8000) {
    const tramos = await Promise.all(Array.from({ length: 8 }, (_, i) => pedir(desde + i * 1000)));
    for (const xs of tramos) filas.push(...xs);
    if (tramos.some((xs) => xs.length < 1000)) break;
  }
  return filas;
}

class Effi {
  private ultima = 0;
  constructor(private key: string, private gap = MIN_GAP_MS) {}
  private async turno() {
    const espera = this.ultima + this.gap - Date.now();
    if (espera > 0) await sleep(espera);
    this.ultima = Date.now();
  }
  async get(recurso: string, params: Record<string, string | number>): Promise<{ status: number; j: Json }> {
    for (let intento = 0; ; intento++) {
      await this.turno();
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res = await fetch(`${EFFI_API}/${recurso}?${qs}`, { headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' } });
      if (res.status === 429 && intento < 3) { await sleep(Math.min(Number(res.headers.get('retry-after') || 5), 20) * 1000); continue; }
      if (res.status >= 500 && intento < 2) { await sleep(2000); continue; }
      const j = await res.json().catch(() => ({}));
      return { status: res.status, j };
    }
  }
  async post(recurso: string, cuerpo: Json): Promise<{ status: number; ok: boolean; j: Json }> {
    await this.turno();
    const res = await fetch(`${EFFI_API}/${recurso}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const t = await res.text();
    let j: Json;
    try { j = JSON.parse(t); } catch { j = { mensaje: t.slice(0, 300) }; }
    return { status: res.status, ok: res.ok && j?.ok === true, j };
  }
  /** Todas las páginas (hasta `max`). `negado` = la API key no tiene permiso sobre ese recurso. */
  async todo(recurso: string, params: Record<string, string | number> = {}, max = 30) {
    const filas: Json[] = [];
    let paginas = 1;
    for (let p = 1; p <= paginas && p <= max; p++) {
      const { status, j } = await this.get(recurso, { ...params, por_pagina: 100, pagina: p });
      if (status === 401 || status === 403) return { filas, negado: true };
      if (j?.ok !== true) throw new Error(`Effi ${recurso} HTTP ${status}: ${txt(j?.mensaje).slice(0, 160)}`);
      filas.push(...lista(j.data));
      paginas = num(j.paginacion?.total_paginas) || 1;
    }
    return { filas, negado: false };
  }
}

const mensajeEffi = (r: { status: number; j: Json }) => { const m = r.j?.mensaje ?? r.j?.error ?? `HTTP ${r.status}`; return (typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 400); };
const primero = (j: Json) => { const d = j?.data; return (Array.isArray(d) ? d[0] : d) as Json | undefined; };
const idsDe = (x: unknown): number[] => (Array.isArray(x) ? x.map((i) => Number(typeof i === 'object' && i ? (i.impuesto ?? i.id) : i)) : typeof x === 'string' ? x.split(',').map(Number) : [])
  .filter((n) => Number.isInteger(n) && n > 0);
const nombreDe = (r: Json) => txt(r.nombre) || txt(r.descripcion) || txt(r.etiqueta) || `#${txt(r.id)}`;

/* ---------- catálogo de artículos ---------- */
// Dirección de la foto del artículo en Effi ('' = no tiene). Se busca por nombre de campo para no depender de uno solo.
function fotoDe(r: Json): string {
  const url = (v: unknown) => { const t = txt(v); return /^https?:\/\/\S+$/i.test(t) ? t : ''; };
  for (const k of ['url_foto', 'foto', 'url_imagen', 'imagen', 'foto_url', 'imagen_url']) { const u = url(r[k]); if (u) return u; }
  for (const [k, v] of Object.entries(r)) if (/foto|imagen|image/i.test(k)) { const u = url(v); if (u) return u; }
  return '';
}

function articulo(r: Json) {
  const bodegas = lista(r.lista_stock_bodegas ?? r.stock_bodegas).map((b) => ({
    sucursal: entero(b.sucursal), bodega: entero(b.bodega), nombre_bodega: txt(b.nombre_bodega), nombre_sucursal: txt(b.nombre_sucursal), stock: num(b.stock),
  }));
  const codigos = [txt(r.gtin ?? r.codigo_gtin), ...lista(r.lista_codigos_barras ?? r.codigos_barras).map((c) => txt(typeof c === 'object' && c ? (c.codigo ?? c.c_barras) : c))].filter(Boolean);
  return {
    id: entero(r.id), referencia: txt(r.referencia), descripcion: txt(r.descripcion),
    categoria: entero(r.categoria), nombre_categoria: txt(r.nombre_categoria), marca: entero(r.marca), nombre_marca: txt(r.nombre_marca),
    compras: String(r.compras ?? '1') !== '0', ventas: String(r.ventas ?? '1') !== '0', gestion_stock: entero(r.gestion_stock),
    stock_empresa: numOnull(r.stock_empresa), stock_minimo: numOnull(r.stock_minimo), stock_en_compras: numOnull(r.stock_empresa_orden_c),
    costo_promedio: numOnull(r.p_costo_promedio), costo_ultimo: numOnull(r.p_costo_ultimo),
    impuestos: idsDe(r.lista_impuesto ?? r.lista_impuestos ?? r.impuesto), codigos, stock_bodegas: bodegas, foto: fotoDe(r),
  };
}

async function sincronizar(effi: Effi, cuenta: string, tramo = PAGINAS_POR_TRAMO) {
  const [estado] = await tabla(`inv_sync?cuenta=eq.${encodeURIComponent(cuenta)}&select=pagina,total_paginas`);
  let pagina = num(estado?.pagina) || 1;
  let total = num(estado?.total_paginas) || 1;
  for (let i = 0; i < tramo; i++) {
    const { status, j } = await effi.get('articulo', { por_pagina: 100, pagina });
    if (status === 401 || status === 403) return { ok: false, mensaje: 'La API key de Effi no tiene permiso para consultar artículos.' };
    if (j?.ok !== true) return { ok: false, mensaje: `Effi no entregó los artículos: ${mensajeEffi({ status, j })}` };
    total = Math.max(num(j.paginacion?.total_paginas), 1);
    const fin = pagina >= total;
    await rpc('inv_guardar_articulos', { p_cuenta: cuenta, p_filas: lista(j.data).map(articulo).filter((a) => a.id != null), p_pagina: pagina, p_total_paginas: total, p_fin: fin });
    if (fin) return { ok: true, listo: true, pagina: total, total_paginas: total };
    pagina++;
  }
  return { ok: true, listo: false, pagina: pagina - 1, total_paginas: total };
}

/* ---------- ventas por artículo ---------- */
// Remisiones sin facturar + facturas: lo facturado desde una remisión cuenta una sola vez. Effi devuelve hasta 1.000
// artículos por consulta (los de mayor venta), que alcanza para reposición y rotación.
async function ventas(effi: Effi, cuenta: string) {
  const ahora = Date.now() - 5 * 3600e3; // fecha de Colombia (UTC-5)
  const hasta = new Date(ahora).toISOString().slice(0, 10);
  for (const dias of [30, 90]) {
    const desde = new Date(ahora - dias * 864e5).toISOString().slice(0, 10);
    const por = new Map<number, { unidades: number; total: number }>();
    for (const [recurso, extra, nombre] of [['remision_v', { est_remision_v: 1 }, 'remisiones'], ['factura_v', {}, 'facturas']] as const) {
      const { status, j } = await effi.get(recurso, { ...extra, desde, hasta, agrupar_por: 'articulo', limite: 1000 });
      if (status === 401 || status === 403) return { ok: false, mensaje: `La API key no tiene permiso para consultar ${nombre} de venta.` };
      if (j?.ok !== true) return { ok: false, mensaje: `Effi no entregó las ventas: ${mensajeEffi({ status, j })}` };
      for (const f of lista(j.data)) {
        const id = entero(f.clave);
        if (id == null) continue;
        const e = por.get(id) ?? { unidades: 0, total: 0 };
        e.unidades += num(f.unidades); e.total += num(f.total);
        por.set(id, e);
      }
    }
    await rpc('inv_guardar_ventas', { p_cuenta: cuenta, p_dias: dias, p_filas: [...por].map(([articulo, v]) => ({ articulo, ...v })) });
  }
  return { ok: true };
}

async function cron() {
  const cuentas: string[] = (await rpc('inv_cuentas_activas', {})) ?? [];
  const res: Json = {};
  for (const cuenta of cuentas) {
    try {
      const [llaves] = (await rpc('compras_llaves', { p_cuenta: cuenta })) ?? [];
      if (!llaves?.effi) continue;
      const effi = new Effi(llaves.effi, 1500); // despacio: el sync de guías usa la misma API key
      const cat = await sincronizar(effi, cuenta, 8);
      const [v] = await tabla(`inv_ventas?cuenta=eq.${encodeURIComponent(cuenta)}&select=actualizado_en&order=actualizado_en.desc&limit=1`);
      const viejas = !v || Date.now() - new Date(v.actualizado_en).getTime() > 3 * 3600e3;
      res[cuenta] = { catalogo: cat, ventas: viejas ? await ventas(effi, cuenta) : 'al día' };
    } catch (e) {
      res[cuenta] = { error: String(e instanceof Error ? e.message : e).slice(0, 200) };
    }
  }
  return { ok: true, cuentas: res };
}

/* ---------- maestros de Effi ---------- */
/** Tasa en % de un impuesto de Effi, o null si no es un porcentaje (p. ej. un valor fijo por unidad). */
function tasa(i: Json): number | null {
  const calculo = txt(i.nombre_t_calculo ?? i.nombre_tipo_calculo ?? i.tipo_calculo);
  if (calculo && !/porc|%/i.test(calculo) && /valor|fij|unidad/i.test(calculo)) return null;
  for (const k of ['porcentaje', 'valor', 'tarifa', 'tasa']) { const v = numOnull(i[k]); if (v != null && v >= 0 && v <= 100) return v; }
  const m = `${txt(i.nombre)} ${txt(i.etiqueta)}`.match(/(\d+(?:[.,]\d+)?)\s*%/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

const masComun = <T,>(xs: T[]): T | null => {
  const n = new Map<string, { v: T; n: number }>();
  for (const x of xs) { if (x == null) continue; const k = JSON.stringify(x); const e = n.get(k) ?? { v: x, n: 0 }; e.n++; n.set(k, e); }
  return [...n.values()].sort((a, b) => b.n - a.n)[0]?.v ?? null;
};

async function maestros(effi: Effi, permitidas: number[] | null) {
  const avisos: string[] = [];
  const [suc, bod, cc, fp, imp] = [await effi.todo('sucursal'), await effi.todo('bodega'), await effi.todo('centro_costos'), await effi.todo('forma_pago'), await effi.todo('impuesto')];
  for (const [r, n] of [[suc, 'sucursales'], [bod, 'bodegas'], [cc, 'centros de costos'], [fp, 'formas de pago'], [imp, 'impuestos']] as const) {
    if (r.negado) avisos.push(`La API key no tiene permiso para consultar ${n} en Effi.`);
  }
  const desde = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
  const { status, j } = await effi.get('orden_c', { desde, por_pagina: 100, pagina: 1 });
  const ordenes = status === 200 && j?.ok === true ? lista(j.data) : [];
  const usual = {
    sucursal: masComun(ordenes.map((o) => entero(o.sucursal))),
    bodega: masComun(ordenes.map((o) => entero(o.bodega))),
    centro_costos: masComun(ordenes.map((o) => entero(o.centro_costos))),
    t_forma_pago: masComun(ordenes.flatMap((o) => lista(o.lista_formas_pago ?? o.formas_pago).map((f) => entero(f.t_forma_pago)))),
  };
  const deja = (s: number | null) => !permitidas || (s != null && permitidas.includes(s));
  if (!deja(usual.sucursal)) { usual.sucursal = null; usual.bodega = null; }
  return {
    ok: true, avisos, usual, limitado: !!permitidas,
    sucursales: suc.filas.map((r) => ({ id: entero(r.id), nombre: nombreDe(r) })).filter((x) => x.id != null && deja(x.id)),
    bodegas: bod.filas.map((r) => ({ id: entero(r.id), sucursal: entero(r.sucursal), nombre: nombreDe(r) })).filter((x) => x.id != null && deja(x.sucursal)),
    centros: cc.filas.map((r) => ({ id: entero(r.id), nombre: nombreDe(r) })).filter((x) => x.id != null),
    formas: fp.filas.map((r) => ({ id: entero(r.id), nombre: nombreDe(r) })).filter((x) => x.id != null),
    impuestos: imp.filas.map((r) => ({ id: entero(r.id), nombre: txt(r.etiqueta) || nombreDe(r), tasa: tasa(r) })).filter((x) => x.id != null),
  };
}

/* ---------- leer la foto con Gemini ---------- */
const INSTRUCCIONES = `Eres un asistente de compras de una tienda en Colombia. Te doy una o varias fotos de UNA factura de un proveedor,
o de una lista de pedido escrita a mano, o de otro papel con productos para comprar. Extrae lo que se ve, sin inventar nada.

Responde SOLO con este JSON:
{
  "tipo": "factura" | "lista" | "otro",
  "proveedor": { "nombre": texto o null, "nit": texto o null },
  "numero_documento": texto o null,
  "fecha": "AAAA-MM-DD" o null,
  "precios_incluyen_iva": true | false | null,
  "renglones": [
    { "referencia": texto o null, "codigo_barras": texto o null, "descripcion": texto,
      "cantidad": número, "costo_unitario": número o null, "iva_porcentaje": número o null }
  ],
  "total": número o null,
  "notas": texto corto o null
}

Reglas:
- Un renglón por producto. No incluyas subtotales, totales, fletes ni descuentos globales como renglones.
- Números en formato colombiano: el punto separa miles y la coma los decimales ("1.250,50" = 1250.5). Devuelve números JSON sin separadores de miles.
- costo_unitario es el precio de UNA unidad ANTES de IVA si la factura lo muestra así. Si solo aparece el valor total del renglón, divídelo por la cantidad. Si no hay precio (lista a mano), usa null.
- Si la cantidad no se lee, usa 1 y dilo en "notas".
- El NIT va sin puntos ni espacios; si trae dígito de verificación, déjalo después de un guion (ej. 900123456-7).
- Si algo no se lee bien, déjalo en null. Nunca inventes productos ni precios.`;

const INSTRUCCIONES_ESTANTE = `Eres un asistente de inventario de una tienda en Colombia. Te doy una o varias fotos de un estante, una
vitrina o una bodega. Identifica cada producto distinto que se vea y cuenta cuántas unidades se ven de cada uno. No inventes nada.

Responde SOLO con este JSON:
{
  "tipo": "estante",
  "renglones": [
    { "referencia": texto o null, "codigo_barras": texto o null, "descripcion": texto, "cantidad": número }
  ],
  "notas": texto corto o null
}

Reglas:
- Un renglón por producto distinto. La descripción con lo que se lee en la etiqueta o el empaque: marca, tipo, tamaño, color.
- "cantidad" son las unidades que se ven. Si unas tapan a otras y no se pueden contar bien, da tu mejor cuenta y dilo en "notas".
- Si una referencia o un código de barras se lee claramente en la etiqueta, escríbelo; si no, null.
- Si no se ve ningún producto, devuelve "renglones": [].`;

async function gemini(llave: string, fotos: { tipo: string; datos: string }[], instrucciones = INSTRUCCIONES) {
  const cuerpo = {
    contents: [{ role: 'user', parts: [{ text: instrucciones }, ...fotos.map((f) => ({ inline_data: { mime_type: f.tipo, data: f.datos } }))] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 },
  };
  // Pensar lo mínimo: leer una factura no lo necesita y así responde mucho más rápido.
  // Gemini 3 usa thinkingLevel; Gemini 2.5 usa thinkingBudget; si el modelo no acepta ninguno, va sin ajuste.
  const PENSAR: (Json | null)[] = [{ thinkingLevel: 'minimal' }, { thinkingBudget: 0 }, null];
  const inicio = Date.now();
  type Res = { modelo: string; datos: Json } | { falla: string; grave?: string };
  const intentar = async (modelo: string, señal: AbortSignal): Promise<Res> => {
    let p = 0, reintento = false;
    while (true) {
      const queda = 30_000 - (Date.now() - inicio); // nunca más de 30 s esperando a Gemini
      if (queda < 2000) return { falla: `${modelo}: 504 sin tiempo` };
      const pensar = PENSAR[p];
      let res: Response, t: string;
      try {
        res = await fetch(`${GEMINI_API}/${encodeURIComponent(modelo)}:generateContent`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': llave },
          body: JSON.stringify(pensar ? { ...cuerpo, generationConfig: { ...cuerpo.generationConfig, thinkingConfig: pensar } } : cuerpo),
          signal: AbortSignal.any([señal, AbortSignal.timeout(queda)]),
        });
        t = await res.text();
      } catch {
        return { falla: señal.aborted ? `${modelo}: cancelado` : `${modelo}: 504 tardó demasiado` };
      }
      if (res.status === 400 && /thinking/i.test(t) && p < PENSAR.length - 1) { p++; continue; }
      if ((res.status === 503 || res.status === 500) && !reintento) { reintento = true; await sleep(1500); continue; }
      if (res.status === 404) return { falla: `${modelo}: no disponible` };
      if (res.status === 429) return { falla: `${modelo}: cupo` };
      if (res.status === 400 && /api.?key/i.test(t)) return { falla: modelo, grave: 'Gemini no aceptó la llave. Revisa la llave de Gemini en Configuración.' };
      if (res.status === 403) return { falla: modelo, grave: 'Gemini no dejó usar la llave (permiso negado). Revisa la llave de Gemini en Configuración.' };
      if (!res.ok) return { falla: `${modelo}: ${res.status} ${t.replace(/\s+/g, ' ').slice(0, 160)}` };
      const j = JSON.parse(t);
      const texto = lista(j?.candidates?.[0]?.content?.parts).filter((x) => !x.thought).map((x) => txt(x.text)).join('');
      const limpio = texto.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
      try { return { modelo, datos: JSON.parse(limpio) as Json }; } catch { return { falla: `${modelo}: respuesta ilegible` }; }
    }
  };
  const fallas: string[] = [];
  // Carrera: los dos primeros modelos salen ya; si a los 6 s ninguno ha respondido, salen también los de respaldo.
  // Gana el primero que responda bien y a los demás se les cancela.
  const ctl = new AbortController();
  let hecho = false;
  const lanzar = (m: string) => intentar(m, ctl.signal).then((r) => {
    if ('datos' in r) { hecho = true; ctl.abort(); return r; }
    fallas.push(r.falla); if (r.grave) { hecho = true; ctl.abort(); throw new Error(r.grave); }
    return Promise.reject(new Error(r.falla));
  });
  const MODELOS = await modelos(llave);
  const primeros = MODELOS.slice(0, 2).map(lanzar);
  const respaldo = new Promise<Res & { modelo: string; datos: Json }>((ok, mal) => {
    let lanzado = false;
    const ir = () => { if (lanzado || hecho) return mal(new Error('sin respaldo')); lanzado = true; MODELOS.length > 2 ? Promise.any(MODELOS.slice(2, 5).map(lanzar)).then(ok, mal) : mal(new Error('sin respaldo')); };
    const reloj = setTimeout(ir, 6000);
    // Si los primeros fallan rápido (cupo, ocupado), el respaldo sale enseguida.
    Promise.allSettled(primeros).then(() => { clearTimeout(reloj); ir(); });
  });
  let r: { modelo: string; datos: Json } | null = null;
  try { r = await Promise.any([...primeros, respaldo]) as { modelo: string; datos: Json }; } catch (e) {
    const errores = e instanceof AggregateError ? e.errors : [e];
    const grave = errores.find((x) => /Revisa la llave/.test(String(x?.message)));
    if (grave) throw grave;
  }
  if (r) { console.log('gemini', r.modelo, `${((Date.now() - inicio) / 1000).toFixed(1)} s`, fallas.join(' | ')); return r; }
  console.error('gemini', fallas);
  if (fallas.some((f) => /ilegible/.test(f))) throw new Error('Gemini respondió algo que no se pudo leer. Intenta con una foto más clara.');
  if (fallas.length && fallas.every((f) => /: (cupo|no disponible)$/.test(f))) throw new Error('Se usó todo el cupo gratis de Gemini por ahora. Espera un minuto y vuelve a intentar.');
  if (fallas.some((f) => /: 50[034] /.test(f))) throw new Error('Google (Gemini) está muy ocupado o lento en este momento. Toca "Leer la foto" otra vez.');
  throw new Error(`Gemini no pudo leer la foto (${fallas.join(' | ') || 'sin respuesta'}).`);
}

/* ---------- cruzar con Effi ---------- */
const normal = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const fichas = (s: string) => normal(s).split(' ').filter((w) => w.length >= 2 || /\d/.test(w));
// Raíz sencilla en español para que "lápiz" y "LAPICES" o "corrector" y "CORRECTORES" coincidan.
const raiz = (w: string) => {
  if (/\d/.test(w) || w.length < 4) return w;
  let r = w.replace(/(ces)$/, 'z');
  if (r === w) r = w.length > 5 && /[^aeiou]es$/.test(w) ? w.slice(0, -2) : w.endsWith('s') ? w.slice(0, -1) : w;
  return r.replace(/z/g, 'c');
};
const raices = (s: string) => fichas(s).map(raiz);
const soloDigitos = (s: string) => s.replace(/\D+/g, '');

type Art = {
  id: number; referencia: string | null; descripcion: string; codigos: string[]; impuestos: number[]; costo_ultimo: number | null; costo_promedio: number | null;
  stock_empresa: number | null; stock_minimo: number | null; stock_en_compras: number | null; foto: string | null; u30?: number; f?: Set<string>; fl?: string[];
};

function candidatos(arts: Art[], r: Json) {
  const ref = normal(txt(r.referencia)), cod = soloDigitos(txt(r.codigo_barras));
  const fs = [...new Set(raices(`${txt(r.descripcion)} ${txt(r.referencia)}`))];
  const puntuados = arts.map((a) => {
    let p = 0;
    if (ref && a.referencia && normal(a.referencia) === ref) p = 1;
    else if (cod.length >= 6 && a.codigos.some((c) => soloDigitos(c) === cod)) p = 1;
    else if (fs.length) {
      a.f ??= new Set(raices(`${a.descripcion} ${a.referencia ?? ''}`));
      a.fl ??= [...a.f];
      // Palabra igual = 1; palabra que empieza igual (4 letras o más) = 0,7.
      const hits = fs.reduce((t, w) => t + (a.f!.has(w) ? 1 : w.length >= 4 && a.fl!.some((x) => x.startsWith(w) || (x.length >= 4 && w.startsWith(x))) ? 0.7 : 0), 0);
      p = hits / Math.max(fs.length, Math.min(a.f.size, fs.length + 2));
    }
    return { a, p };
  }).filter((x) => x.p >= 0.25)
    // A igual parecido, primero lo que se vende y lo que tiene foto.
    .sort((x, y) => y.p - x.p || (y.a.u30 ?? 0) - (x.a.u30 ?? 0) || Number(!!y.a.foto) - Number(!!x.a.foto)).slice(0, 8);
  return puntuados.map(({ a, p }) => ({
    id: a.id, referencia: a.referencia, descripcion: a.descripcion, impuestos: a.impuestos, costo: a.costo_ultimo ?? a.costo_promedio, puntaje: Math.round(p * 100),
    stock: a.stock_empresa, minimo: a.stock_minimo, en_compras: a.stock_en_compras, u30: a.u30 ?? 0, foto: a.foto,
  }));
}

async function buscarProveedor(effi: Effi, p: Json) {
  const conv = (r: Json) => ({ codigo: entero(r.tercero ?? r.codigo), nombre: txt(r.nombre), nit: txt(r.id) });
  const nit = txt(p?.nit);
  const base = soloDigitos(nit.split('-')[0] ?? '');
  for (const numero of [...new Set([base, soloDigitos(nit)].filter((x) => x.length >= 5))]) {
    const { j } = await effi.get('proveedor', { numero, por_pagina: 5, pagina: 1 });
    const x = lista(j?.data)[0];
    if (x) return { elegido: conv(x), opciones: [] };
  }
  const palabras = fichas(txt(p?.nombre)).filter((w) => !['sas', 's', 'a', 'ltda', 'de', 'y', 'la', 'el', 'los', 'cia'].includes(w)).slice(0, 3);
  if (!palabras.length) return { elegido: null, opciones: [] };
  const { j } = await effi.get('proveedor', { nombre: palabras.join(' '), por_pagina: 10, pagina: 1 });
  const xs = lista(j?.data).map(conv).filter((x) => x.codigo != null);
  return { elegido: xs.length === 1 ? xs[0] : null, opciones: xs };
}

const SELECT_ART = 'id,referencia,descripcion,codigos,impuestos,costo_ultimo,costo_promedio,stock_empresa,stock_minimo,stock_en_compras,foto';
const VACIAS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'para', 'por', 'und', 'unid', 'unidad', 'unidades', 'x', 'y', 'en', 'un', 'una']);

/** Artículos de Effi que se parecen a un renglón: se buscan en la base (no se carga el catálogo entero). */
async function parecidos(cuenta: string, r: Json): Promise<Art[]> {
  const base = `inv_articulos?cuenta=eq.${encodeURIComponent(cuenta)}&compras=is.true&select=${SELECT_ART}`;
  const leer1 = async (filtro: string, limite: number): Promise<Art[]> => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${base}&${filtro}&limit=${limite}`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } });
    if (!res.ok) throw new Error(`Búsqueda HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  };
  const out = new Map<number, Art>();
  const sumar = (xs: Art[]) => { for (const a of xs) out.set(a.id, a); };
  const ref = txt(r.referencia).replace(/[^A-Za-z0-9-]/g, ''), cod = soloDigitos(txt(r.codigo_barras));
  // Raíz recortada: "lápiz", "lapices" → "lapi"; "correctores" → "correct".
  const pref = [...new Set(fichas(txt(r.descripcion)).filter((w) => !VACIAS.has(w) && (w.length >= 3 || /\d/.test(w)))
    .map((w) => { const x = raiz(w); return /\d/.test(x) ? x : x.slice(0, Math.max(4, x.length - 2)); }))].slice(0, 6);
  const cond = pref.map((w) => `descripcion.ilike.*${w}*`);
  // Todas las búsquedas a la vez (antes iban una tras otra).
  const [porRef, porCod, todas, alguna] = await Promise.all([
    ref.length >= 3 ? leer1(`referencia=ilike.${encodeURIComponent(ref)}`, 5) : [],
    cod.length >= 6 ? leer1(`codigos=cs.${encodeURIComponent(`{${cod}}`)}`, 5) : [],
    pref.length ? leer1(`and=(${cond.join(',')})`, 60) : [],
    pref.length > 1 ? leer1(`or=(${cond.join(',')})`, 300) : [],
  ]);
  sumar(porRef); sumar(porCod); sumar(todas);
  if (out.size < 8) sumar(alguna);
  return [...out.values()];
}

/** Parecidos de todos los renglones en una sola consulta a la base (y sus datos y ventas en dos más).
 *  Si la consulta nueva no está (base sin actualizar), se busca renglón por renglón como antes. */
async function parecidosTodos(cuenta: string, filas: Json[]): Promise<Art[][]> {
  const c = encodeURIComponent(cuenta);
  let porFila: { fila: number; ids: number[] }[];
  const t0 = Date.now();
  try {
    const todas = filas.map((r, i) => ({
      i, ref: txt(r.referencia).replace(/[^A-Za-z0-9-]/g, '') || null, cod: soloDigitos(txt(r.codigo_barras)) || null,
      texto: [txt(r.descripcion), txt(r.referencia)].filter(Boolean).join(' ').slice(0, 200) || null,
    }));
    // De 8 renglones por consulta, todas a la vez: la base trabaja en paralelo.
    const partes: (typeof todas)[] = [];
    for (let i = 0; i < todas.length; i += 8) partes.push(todas.slice(i, i + 8));
    porFila = (await Promise.all(partes.map((p) => rpc('compras_parecidos', { p_cuenta: cuenta, p_filas: p })))).flatMap((x) => x ?? []);
  } catch (e) {
    console.error('compras_parecidos', String(e).slice(0, 200));
    const grupos: Art[][] = [];
    for (let i = 0; i < filas.length; i += 12) grupos.push(...await Promise.all(filas.slice(i, i + 12).map((r) => parecidos(cuenta, r))));
    return grupos;
  }
  const tRpc = Date.now();
  const ids = [...new Set(porFila.flatMap((x) => x.ids ?? []))];
  const arts = new Map<number, Art>();
  const u30 = new Map<number, number>();
  await Promise.all(Array.from({ length: Math.ceil(ids.length / 300) }, (_, k) => ids.slice(k * 300, k * 300 + 300)).flatMap((parte) => [
    tabla(`inv_articulos?cuenta=eq.${c}&id=in.(${parte.join(',')})&select=${SELECT_ART}`).then((xs) => { for (const a of xs) arts.set(Number(a.id), a as Art); }),
    tabla(`inv_ventas?cuenta=eq.${c}&dias=eq.30&articulo=in.(${parte.join(',')})&select=articulo,unidades`).then((xs) => { for (const v of xs) u30.set(Number(v.articulo), num(v.unidades)); }),
  ]));
  const tBase = Date.now();
  const grupos: Art[][] = filas.map(() => []);
  console.log('parecidos', `${filas.length} renglones`, `consulta ${((tRpc - t0) / 1000).toFixed(1)} s`, `datos ${((tBase - tRpc) / 1000).toFixed(1)} s`, `${ids.length} artículos`);
  for (const x of porFila) {
    // Cada renglón con su propia copia: candidatos() guarda datos de trabajo en el artículo.
    grupos[x.fila] = (x.ids ?? []).map((id) => arts.get(Number(id))).filter((a): a is Art => !!a).map((a) => ({ ...a, u30: u30.get(a.id) ?? 0 }));
  }
  return grupos;
}

async function leer(effi: Effi, cuenta: string, llave: string, fotos: { tipo: string; datos: string }[], modo: 'documento' | 'estante', yaLeido?: { modelo: string; datos: Json }) {
  const t0 = Date.now();
  const c = encodeURIComponent(cuenta);
  // Si el panel ya leyó las fotos una por una (por detrás, mientras se tomaban), solo falta cruzar con Effi.
  const { modelo, datos } = yaLeido ?? await gemini(llave, fotos, modo === 'estante' ? INSTRUCCIONES_ESTANTE : INSTRUCCIONES);
  const segundos = (Date.now() - t0) / 1000;
  const filas = lista(datos.renglones).slice(0, 300);
  // El proveedor se busca en Effi al mismo tiempo que los productos.
  const proveedorP = modo === 'estante' ? Promise.resolve({ elegido: null, opciones: [] }) : buscarProveedor(effi, datos.proveedor ?? {});
  proveedorP.catch(() => {}); // si algo falla antes de esperarlo, que no tumbe la función
  const grupos = await parecidosTodos(cuenta, filas);
  const tBusca = Date.now();
  const ids = [...new Set(grupos.flat().map((a) => a.id))];
  const tVentas = Date.now();
  const proveedor = await proveedorP;
  const tProv = Date.now();
  const renglones = filas.map((r, i) => {
    const cands = candidatos(grupos[i] ?? [], r);
    const elegido = cands[0] && cands[0].puntaje >= 50 ? cands[0] : null;
    return {
      leido: { referencia: txt(r.referencia) || null, codigo_barras: txt(r.codigo_barras) || null, descripcion: txt(r.descripcion), iva: numOnull(r.iva_porcentaje) },
      cantidad: num(r.cantidad) > 0 ? num(r.cantidad) : 1,
      costo: numOnull(r.costo_unitario),
      articulo: elegido, opciones: cands,
    };
  });
  console.log('leer', modo, `${filas.length} renglones`, `gemini ${segundos.toFixed(1)} s`, `total ${((Date.now() - t0) / 1000).toFixed(1)} s`, `productos hasta ${((tBusca - t0) / 1000).toFixed(1)}`, `ventas hasta ${((tVentas - t0) / 1000).toFixed(1)}`, `proveedor hasta ${((tProv - t0) / 1000).toFixed(1)}`);
  return {
    ok: true, modelo, modo, catalogo: ids.length, tiempos: { gemini: segundos, total: (Date.now() - t0) / 1000 },
    leido: { tipo: modo === 'estante' ? 'estante' : txt(datos.tipo), proveedor: datos.proveedor ?? null, numero: txt(datos.numero_documento) || null, fecha: txt(datos.fecha) || null, incluye_iva: datos.precios_incluyen_iva ?? null, total: numOnull(datos.total), notas: txt(datos.notas) || null },
    proveedor, renglones,
  };
}

/** Fotos que la copia del catálogo todavía no trajo: se piden a Effi (pocas, para no demorar) y se guardan. */
async function completarFotos(effi: Effi, cuenta: string, cands: { id: number; foto: string | null }[]) {
  const faltan = [...new Set(cands.filter((c) => c.foto == null).map((c) => c.id))].slice(0, 6);
  const halladas: { id: number; foto: string }[] = [];
  for (const id of faltan) {
    const { status, j } = await effi.get('articulo', { id, por_pagina: 1, pagina: 1 }).catch(() => ({ status: 0, j: {} as Json }));
    if (status !== 200 || j?.ok !== true) continue;
    const r = lista(j.data)[0];
    if (r) halladas.push({ id, foto: fotoDe(r) });
  }
  if (!halladas.length) return;
  const por = new Map(halladas.map((h) => [h.id, h.foto]));
  for (const c of cands) if (por.has(c.id)) c.foto = por.get(c.id)!;
  await rpc('inv_guardar_fotos', { p_cuenta: cuenta, p_filas: halladas }).catch((e) => console.error('inv_guardar_fotos', e));
}

/* ---------- crear el proveedor ---------- */
async function crearProveedor(effi: Effi, p: Json) {
  const t_dni = entero(p.t_dni), regimen = entero(p.t_regimen_iva);
  const numero = soloDigitos(txt(p.numero).split('-')[0] ?? '');
  const nombre = txt(p.nombre).slice(0, 120);
  if (t_dni == null || ![1, 2, 3, 4].includes(t_dni)) return { ok: false, mensaje: 'Elige el tipo de documento.' };
  if (numero.length < 5 || numero.length > 15) return { ok: false, mensaje: 'Escribe el NIT o la cédula, solo números (sin dígito de verificación).' };
  if (nombre.length < 3) return { ok: false, mensaje: 'Escribe el nombre del proveedor.' };
  if (regimen == null || regimen < 1 || regimen > 5) return { ok: false, mensaje: 'Elige el régimen tributario.' };
  const cuerpo: Json = { t_dni, numero, nombre, t_regimen_iva: regimen, t_persona: t_dni === 1 ? 2 : 1, observacion: 'Proveedor creado desde Effi Connect (orden por foto)' };
  const cel = soloDigitos(txt(p.celular));
  if (cel) { if (cel.length < 8 || cel.length > 15) return { ok: false, mensaje: 'El celular debe tener entre 8 y 15 números.' }; cuerpo.celular = cel; }
  const email = txt(p.email).slice(0, 255);
  if (email) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, mensaje: 'El correo no es válido.' }; cuerpo.email = email; }
  const r = await effi.post('proveedor', cuerpo);
  if (r.status === 401 || r.status === 403) return { ok: false, mensaje: 'La API key de Effi no tiene permiso para crear proveedores. Pídele al administrador de Effi que le dé ese permiso al usuario de la API key.' };
  if (!(r.ok || ((r.status === 200 || r.status === 201) && r.j?.ok !== false))) return { ok: false, mensaje: `Effi no dejó crear el proveedor: ${mensajeEffi(r)}` };
  const d = primero(r.j);
  let codigo = entero(d?.tercero ?? d?.codigo);
  if (codigo == null) {
    const { j } = await effi.get('proveedor', { numero, por_pagina: 5, pagina: 1 });
    codigo = entero(lista(j?.data)[0]?.tercero ?? lista(j?.data)[0]?.codigo);
  }
  if (codigo == null) return { ok: false, mensaje: 'Effi creó el proveedor pero no devolvió su código. Búscalo por el NIT.' };
  return { ok: true, mensaje: 'Proveedor creado en Effi.', proveedor: { codigo, nombre, nit: numero } };
}

/* ---------- crear la orden de compra ---------- */
async function crear(effi: Effi, cuenta: string, usuario: string | null, clave: string, o: Json, permitidas: number[] | null) {
  const fin = async (ok: boolean, mensaje: string, extra: Json = {}) => {
    await rpc('compras_registrar', { p_cuenta: cuenta, p_usuario: usuario, p_proveedor: txt(o.proveedor_nombre) || txt(o.proveedor), p_ok: ok, p_numero: extra.numero ?? null, p_total: extra.total ?? null, p_mensaje: mensaje, p_detalle: extra.detalle ?? {} })
      .catch((e) => console.error('compras_registrar', e));
    return { ok, mensaje, ...extra, detalle: undefined };
  };
  if (!/^[A-Za-z0-9-]{8,30}$/.test(clave)) return { ok: false, mensaje: 'Falta la clave del borrador. Recarga la página.' };
  const sucursal = entero(o.sucursal), bodega = entero(o.bodega), centro = entero(o.centro_costos), proveedor = entero(o.proveedor), forma = entero(o.t_forma_pago);
  if (sucursal == null || bodega == null || centro == null) return { ok: false, mensaje: 'Elige la sucursal, la bodega y el centro de costos.' };
  if (permitidas && !permitidas.includes(sucursal)) return { ok: false, mensaje: 'No tienes permiso para crear órdenes en esa sucursal.' };
  if (permitidas) {
    const bods = await effi.todo('bodega');
    const b = bods.filas.find((x) => entero(x.id) === bodega);
    if (!b || entero(b.sucursal) !== sucursal) return { ok: false, mensaje: 'Esa bodega no es de tu sucursal.' };
  }
  if (proveedor == null) return { ok: false, mensaje: 'Elige el proveedor.' };
  if (forma == null) return { ok: false, mensaje: 'Elige la forma de pago.' };
  const lineas = lista(o.lineas).map((l) => ({ articulo: entero(l.articulo), descripcion: txt(l.descripcion).slice(0, 120), cantidad: num(l.cantidad), precio: num(l.precio), impuestos: idsDe(l.impuestos) }));
  if (!lineas.length) return { ok: false, mensaje: 'La orden no tiene productos.' };
  if (lineas.length > 1000) return { ok: false, mensaje: 'Máximo 1.000 productos por orden.' };
  for (const [i, l] of lineas.entries()) {
    if (l.articulo == null) return { ok: false, mensaje: `El renglón ${i + 1} no tiene artículo de Effi.` };
    if (!(l.cantidad > 0)) return { ok: false, mensaje: `El renglón ${i + 1} no tiene cantidad.` };
    if (!(l.precio >= 0)) return { ok: false, mensaje: `El renglón ${i + 1} no tiene costo.` };
  }
  // Effi exige que las formas de pago sumen el total con impuestos: se calcula con las tasas de los impuestos de Effi.
  const imp = await effi.todo('impuesto');
  const tasas = new Map(imp.filas.map((r) => [entero(r.id), tasa(r)]));
  let total = 0;
  for (const [i, l] of lineas.entries()) {
    const base = r2(l.cantidad * l.precio);
    total += base;
    for (const id of l.impuestos) {
      const t = tasas.get(id);
      if (t == null) return { ok: false, mensaje: `El impuesto del renglón ${i + 1} no es un porcentaje que el panel pueda calcular. Quítalo y agrégalo en Effi.` };
      total += r2(base * t / 100);
    }
  }
  total = r2(total);
  const impuestos: Record<string, number[]> = {};
  lineas.forEach((l, i) => { if (l.impuestos.length) impuestos[String(i + 1)] = l.impuestos; });
  const hoy = new Date().toISOString().slice(0, 10);
  const fecha = txt(o.fecha_entrega).slice(0, 10);
  const cuerpo: Json = {
    idempotency_key: `ec-oc-${clave}`.slice(0, 36),
    sucursal, bodega, centro_costos: centro, proveedor,
    fecha_entrega: /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha >= hoy ? fecha : hoy,
    articulo: lineas.map((l) => String(l.articulo)), descripcion: lineas.map((l) => l.descripcion || `Artículo ${l.articulo}`),
    cantidad: lineas.map((l) => l.cantidad), precio: lineas.map((l) => l.precio), descuento: lineas.map(() => 0),
    t_forma_pago: [forma], valor_forma_pago: [total],
    observacion: (txt(o.observacion) || 'Orden de compra creada desde Effi Connect (foto)').slice(0, 255),
  };
  if (Object.keys(impuestos).length) cuerpo.impuestos = impuestos;
  const p = await effi.post('orden_c', cuerpo);
  const creada = primero(p.j);
  const numero = txt(creada?.id_transaccion ?? creada?.numero ?? creada?.id) || null;
  if (p.status === 409) return fin(true, `Esta orden ya se había creado en Effi${numero ? ` (número ${numero})` : ''}.`, { numero, total });
  if (p.status === 401 || p.status === 403) return fin(false, 'La API key de Effi no tiene permiso para crear órdenes de compra. Pon en Configuración la API key de un usuario que sí lo tenga.', { total, detalle: { respuesta: p.j } });
  if (!p.ok) return fin(false, `Effi no dejó crear la orden: ${mensajeEffi(p)}`, { total, detalle: { enviado: cuerpo, respuesta: p.j } });
  return fin(true, `Orden de compra creada en Effi${numero ? `: número ${numero}` : ''}.`, { numero, total, detalle: { orden: creada?.id ?? null, sucursal } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  try {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const ANON_KEY = req.headers.get('apikey') || ANON_ENV;
    const b: Json = await req.json().catch(() => ({}));
    const tokenCron = req.headers.get('x-sync-token') || '';
    if (tokenCron) {
      if (!(await rpc('effi_check_sync_token', { p_token: tokenCron }))) return json(401, { ok: false, mensaje: 'Token inválido' });
      return json(200, await cron());
    }
    const cuenta = txt(b.cuenta);
    if (!/^[A-Z0-9_]{3,32}$/.test(cuenta)) return json(400, { ok: false, mensaje: 'Cuenta no válida.' });
    const ver = (modulo: string) => (token ? rpc('app_puede_ver', { p_cuenta: cuenta, p_modulo: modulo }, token, ANON_KEY).catch(() => false) : Promise.resolve(false));
    const comun = ['estado', 'sincronizar', 'ventas', 'sucursales'].includes(b.accion);
    const puede = (await ver('compras')) === true || (comun && (await ver('inventario')) === true);
    if (!puede) return json(403, { ok: false, mensaje: comun ? 'No tienes el permiso de Compras ni de Inventario en esta cuenta.' : 'No tienes el permiso de Compras en esta cuenta.' });

    const [llaves] = (await rpc('compras_llaves', { p_cuenta: cuenta })) ?? [];
    if (!llaves?.effi) return json(400, { ok: false, mensaje: 'Esa cuenta de Effi no está conectada o está pausada.' });
    const effi = new Effi(llaves.effi);
    const suc = token ? await rpc('app_sucursales_permitidas', { p_cuenta: cuenta }, token, ANON_KEY).catch(() => null) : null;
    const permitidas: number[] | null = Array.isArray(suc) && suc.length ? suc.map(Number) : null;

    switch (b.accion) {
      case 'estado': {
        const [s] = await tabla(`inv_sync?cuenta=eq.${encodeURIComponent(cuenta)}&select=pagina,total_paginas,terminado_en`);
        const res = await fetch(`${SUPABASE_URL}/rest/v1/inv_articulos?cuenta=eq.${encodeURIComponent(cuenta)}&select=id`, {
          method: 'HEAD', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: 'count=exact', Range: '0-0' },
        });
        const articulos = Number(res.headers.get('content-range')?.split('/')[1] ?? 0) || 0;
        return json(200, { ok: true, gemini: !!llaves.gemini, llave_compras: llaves.effi_compras === true, articulos, catalogo: s ?? null });
      }
      case 'sincronizar': return json(200, await sincronizar(effi, cuenta));
      case 'ventas': return json(200, await ventas(effi, cuenta));
      case 'maestros': return json(200, await maestros(effi, permitidas));
      case 'sucursales': {
        const r = await effi.todo('sucursal');
        if (r.negado) return json(200, { ok: false, mensaje: 'La API key no tiene permiso para consultar sucursales en Effi.' });
        return json(200, { ok: true, sucursales: r.filas.map((x) => ({ id: entero(x.id), nombre: nombreDe(x) })).filter((x) => x.id != null && (!permitidas || permitidas.includes(x.id))) });
      }
      case 'fotos': {
        // Fotos que faltan de unos artículos: el panel las pide después de mostrar el borrador, para no demorar la lectura.
        const ids = lista(b.ids).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 6);
        if (!ids.length) return json(200, { ok: true, fotos: {} });
        const ya = await tabla(`inv_articulos?cuenta=eq.${encodeURIComponent(cuenta)}&id=in.(${ids.join(',')})&select=id,foto`);
        const cands = ya.map((a) => ({ id: Number(a.id), foto: a.foto as string | null }));
        await completarFotos(effi, cuenta, cands);
        return json(200, { ok: true, fotos: Object.fromEntries(cands.map((c) => [c.id, c.foto ?? ''])) });
      }
      case 'crear_proveedor': return json(200, await crearProveedor(effi, b.proveedor ?? {}));
      case 'proveedores': {
        const texto = txt(b.texto).slice(0, 60);
        if (texto.length < 2) return json(200, { ok: true, proveedores: [] });
        const digitos = soloDigitos(texto);
        const { status, j } = await effi.get('proveedor', digitos.length >= 5 && digitos.length === texto.replace(/[\s.-]/g, '').length ? { numero: digitos, por_pagina: 10, pagina: 1 } : { nombre: texto, por_pagina: 20, pagina: 1 });
        if (status === 401 || status === 403) return json(200, { ok: false, mensaje: 'La API key no tiene permiso para consultar proveedores.' });
        return json(200, { ok: true, proveedores: lista(j?.data).map((r) => ({ codigo: entero(r.tercero ?? r.codigo), nombre: txt(r.nombre), nit: txt(r.id) })).filter((x) => x.codigo != null) });
      }
      case 'leer_foto': {
        // Una sola foto, solo Gemini (sin cruzar con Effi): el panel la pide apenas se toma la foto.
        if (!llaves.gemini) return json(400, { ok: false, mensaje: 'Falta la llave de Gemini. El dueño la pone en Configuración.' });
        const f = { tipo: txt(b.foto?.tipo), datos: txt(b.foto?.datos) };
        if (!/^image\/(jpeg|png|webp|heic|heif)$|^application\/pdf$/.test(f.tipo)) return json(400, { ok: false, mensaje: 'Solo fotos (JPG, PNG, WEBP) o PDF.' });
        if (!f.datos || f.datos.length > MAX_FOTO_BYTES || !/^[A-Za-z0-9+/=]+$/.test(f.datos)) return json(400, { ok: false, mensaje: 'La foto es muy grande o no se pudo leer.' });
        const t0 = Date.now();
        const r = await gemini(llaves.gemini, [f], b.modo === 'estante' ? INSTRUCCIONES_ESTANTE : INSTRUCCIONES);
        console.log('leer_foto', r.modelo, `${((Date.now() - t0) / 1000).toFixed(1)} s`, `${lista(r.datos.renglones).length} renglones`);
        return json(200, { ok: true, modelo: r.modelo, datos: r.datos });
      }
      case 'leer': {
        // Fotos ya leídas en el panel: llega lo que Gemini sacó de todas, juntado, y aquí solo se cruza con Effi.
        if (b.leido && typeof b.leido === 'object') {
          const d = b.leido as Json;
          const datos = { ...d, renglones: lista(d.renglones).slice(0, 300) };
          return json(200, await leer(effi, cuenta, '', [], b.modo === 'estante' ? 'estante' : 'documento', { modelo: txt(b.modelo) || 'gemini', datos }));
        }
        if (!llaves.gemini) return json(400, { ok: false, mensaje: 'Falta la llave de Gemini. El dueño la pone en Configuración.' });
        const fotos = lista(b.fotos).slice(0, MAX_FOTOS).map((f) => ({ tipo: txt(f.tipo), datos: txt(f.datos) }));
        if (!fotos.length) return json(400, { ok: false, mensaje: 'Sube al menos una foto.' });
        for (const f of fotos) {
          if (!/^image\/(jpeg|png|webp|heic|heif)$|^application\/pdf$/.test(f.tipo)) return json(400, { ok: false, mensaje: 'Solo fotos (JPG, PNG, WEBP) o PDF.' });
          if (f.datos.length > MAX_FOTO_BYTES || !/^[A-Za-z0-9+/=]+$/.test(f.datos)) return json(400, { ok: false, mensaje: 'La foto es muy grande o no se pudo leer.' });
        }
        return json(200, await leer(effi, cuenta, llaves.gemini, fotos, b.modo === 'estante' ? 'estante' : 'documento'));
      }
      case 'crear': {
        const usuario = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` } })
          .then((r) => r.json()).then((u) => u?.email ?? null).catch(() => null);
        return json(200, await crear(effi, cuenta, usuario, txt(b.clave), b.orden ?? {}, permitidas));
      }
      default: return json(400, { ok: false, mensaje: 'Acción no válida.' });
    }
  } catch (e) {
    console.error('compras', e);
    return json(500, { ok: false, mensaje: String(e instanceof Error ? e.message : e).slice(0, 300) });
  }
});

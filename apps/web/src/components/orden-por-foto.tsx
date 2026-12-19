"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Image as ImageIcon, Package, Plus, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

// 🧾 Orden de compra por foto: se sube la factura del proveedor o una lista (a mano o impresa), Gemini la lee (función
// `compras`), cada renglón se cruza con los artículos de Effi y, después de revisar, se crea la orden de compra en Effi.

type Id = number;
type Opcion = { id: Id; nombre: string };
type Impuesto = Opcion & { tasa: number | null };
type Maestros = {
  sucursales: Opcion[]; bodegas: (Opcion & { sucursal: Id | null })[]; centros: Opcion[]; formas: Opcion[]; impuestos: Impuesto[];
  usual: { sucursal: Id | null; bodega: Id | null; centro_costos: Id | null; t_forma_pago: Id | null }; avisos: string[]; limitado?: boolean;
};
type Art = { id: Id; referencia: string | null; descripcion: string; impuestos: Id[]; costo: number | null; puntaje?: number; stock?: number | null; minimo?: number | null; en_compras?: number | null; u30?: number; foto?: string | null };
type Modo = "documento" | "estante";
type Proveedor = { codigo: Id; nombre: string; nit: string };
type Linea = { clave: string; leido: string; articulo: Art | null; opciones: Art[]; cantidad: string; costo: string; impuesto: Id | null; contado: number | null };
type Lectura = {
  modelo: string; modo: Modo; catalogo: number;
  leido: { tipo: string; proveedor: { nombre?: string | null; nit?: string | null } | null; numero: string | null; fecha: string | null; incluye_iva: boolean | null; total: number | null; notas: string | null };
  proveedor: { elegido: Proveedor | null; opciones: Proveedor[] };
  renglones: { leido: { referencia: string | null; descripcion: string; iva: number | null }; cantidad: number; costo: number | null; articulo: Art | null; opciones: Art[] }[];
};
type Estado = { gemini: boolean; llave_compras: boolean; articulos: number; catalogo: { pagina: number; total_paginas: number | null; terminado_en: string | null } | null };

const CAMPO = "rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm outline-none focus:border-blue min-w-0";
const MINI = "w-full min-w-0 rounded-md border border-line bg-panel px-1.5 py-1 text-sm outline-none focus:border-blue";
const BOTON = "inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm font-semibold hover:border-blue disabled:opacity-50";
const dinero = (n: number) => n.toLocaleString("es-CO", { maximumFractionDigits: 0 });
const nuevaClave = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 24) : `${Date.now()}${Math.random().toString(36).slice(2, 12)}`);
/** Cuánto pedir: lo que falta para cubrir `cobertura` días de venta (o llegar al mínimo), menos lo que hay y lo ya pedido.
 *  En el modo estante "lo que hay" es lo que se contó en la foto. null = no se puede calcular (sin artículo). */
export function sugerido(a: Art | null, cobertura: number, contado: number | null) {
  if (!a) return null;
  const meta = Math.max(Math.ceil(((a.u30 ?? 0) * cobertura) / 30), a.minimo ?? 0);
  const hay = contado ?? a.stock ?? 0;
  return Math.max(0, Math.ceil(meta - Math.max(hay, 0) - (a.en_compras ?? 0)));
}
/** Foto del artículo como está en Effi (o un recuadro vacío si no tiene). */
export function FotoArticulo({ url, tam = 56 }: { url?: string | null; tam?: number }) {
  const [mal, setMal] = useState(false);
  const caja = { width: tam, height: tam };
  if (!url || mal) return <span style={caja} className="flex shrink-0 items-center justify-center rounded-md border border-line bg-tint/5 text-muted" title="Sin foto en Effi"><Package size={Math.round(tam / 2.5)} /></span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setMal(true)} style={caja} className="shrink-0 rounded-md border border-line bg-white object-contain" />;
}

const REGIMENES = [[4, "Régimen ordinario · Responsable de IVA"], [5, "Régimen ordinario · No responsable de IVA"], [3, "Régimen simple"], [2, "Régimen común"], [1, "Régimen simplificado"]] as const;

/** Crear en Effi un proveedor que no existe. Llega con lo que se leyó en la foto. */
function CrearProveedor({ cuenta, inicial, onCreado, onCerrar }: { cuenta: string; inicial: { nombre?: string | null; nit?: string | null } | null; onCreado: (p: Proveedor) => void; onCerrar: () => void }) {
  const [f, setF] = useState({ t_dni: "1", numero: (inicial?.nit ?? "").split("-")[0]!.replace(/\D/g, ""), nombre: inicial?.nombre ?? "", t_regimen_iva: "", celular: "", email: "" });
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function crear() {
    setEnviando(true); setError(null);
    const r = await llamar<{ proveedor: Proveedor }>({ accion: "crear_proveedor", cuenta, proveedor: { ...f, t_dni: Number(f.t_dni), t_regimen_iva: Number(f.t_regimen_iva) } });
    setEnviando(false);
    if (!r.ok) setError(r.mensaje ?? "No se pudo crear."); else onCreado(r.proveedor);
  }
  const ok = f.numero.length >= 5 && f.nombre.trim().length >= 3 && !!f.t_regimen_iva;
  return (
    <div className="mt-2 space-y-2 rounded-xl border border-blue/40 bg-blue/[0.05] p-3">
      <p className="font-semibold">Crear proveedor en Effi</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-xs text-muted">Tipo de documento
          <select value={f.t_dni} onChange={(e) => setF({ ...f, t_dni: e.target.value })} className={CAMPO}>
            <option value="1">NIT</option><option value="2">Cédula de ciudadanía</option><option value="4">Cédula de extranjería</option><option value="3">Pasaporte</option>
          </select></label>
        <label className="grid gap-1 text-xs text-muted">Número (sin dígito de verificación)
          <input inputMode="numeric" value={f.numero} onChange={(e) => setF({ ...f, numero: e.target.value.replace(/\D/g, "") })} className={CAMPO} /></label>
        <label className="grid gap-1 text-xs text-muted sm:col-span-2">Nombre o razón social
          <input value={f.nombre} maxLength={120} onChange={(e) => setF({ ...f, nombre: e.target.value })} className={CAMPO} /></label>
        <label className="grid gap-1 text-xs text-muted sm:col-span-2">Régimen tributario
          <select value={f.t_regimen_iva} onChange={(e) => setF({ ...f, t_regimen_iva: e.target.value })} className={CAMPO}>
            <option value="">Elige… (sale en la factura o en el RUT)</option>{REGIMENES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select></label>
        <label className="grid gap-1 text-xs text-muted">Celular (opcional)
          <input inputMode="tel" value={f.celular} onChange={(e) => setF({ ...f, celular: e.target.value })} className={CAMPO} /></label>
        <label className="grid gap-1 text-xs text-muted">Correo (opcional)
          <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} className={CAMPO} /></label>
      </div>
      {error && <p className="text-sm text-red">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button onClick={crear} disabled={!ok || enviando} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">{enviando ? "Creando…" : "Crear proveedor"}</button>
        <button onClick={onCerrar} disabled={enviando} className={BOTON}>Cancelar</button>
      </div>
    </div>
  );
}

const numero = (s: string) => { const n = Number(String(s).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };

export async function llamar<T>(cuerpo: Record<string, unknown>): Promise<T & { ok: boolean; mensaje?: string }> {
  const { data } = await createClient().auth.getSession();
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/compras`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(150_000),
    });
    const j = await res.json().catch(() => ({ ok: false, mensaje: `El servidor respondió ${res.status}` }));
    return res.ok ? j : { ...j, ok: false, mensaje: j.mensaje ?? `El servidor respondió ${res.status}` };
  } catch {
    return { ok: false, mensaje: "Se perdió la conexión con el servidor (puede ser la señal del celular). Intenta de nuevo; si se repite, prueba con wifi." } as T & { ok: boolean; mensaje?: string };
  }
}

/** Foto → base64 JPEG de máximo 1.400 px (las fotos del celular pesan mucho). Los PDF pasan tal cual. */
async function preparar(archivo: File): Promise<{ tipo: string; datos: string }> {
  const base64 = (b: Blob) => new Promise<string>((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = mal; r.readAsDataURL(b); });
  if (archivo.type === "application/pdf") return { tipo: "application/pdf", datos: await base64(archivo) };
  try {
    const img = await createImageBitmap(archivo);
    const escala = Math.min(1, 1400 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * escala); canvas.height = Math.round(img.height * escala);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error("foto"))), "image/jpeg", 0.78));
    return { tipo: "image/jpeg", datos: await base64(blob) };
  } catch {
    return { tipo: archivo.type || "image/jpeg", datos: await base64(archivo) };
  }
}

const MAX_FOTOS = 15;
type FotoLeida = { ok: boolean; mensaje?: string; modelo?: string; datos?: Record<string, unknown> };

/** Junta lo que Gemini leyó de varias fotos en una sola lectura. Un producto repetido (misma referencia,
 *  descripción y costo) se suma en un solo renglón. */
function juntar(leidas: Record<string, unknown>[]) {
  const primero = <T,>(k: string) => (leidas.map((d) => d[k]).find((v) => v != null && v !== "") ?? null) as T | null;
  const renglones = new Map<string, Record<string, unknown>>();
  for (const d of leidas) {
    for (const r of (Array.isArray(d.renglones) ? d.renglones : []) as Record<string, unknown>[]) {
      const clave = [r.referencia, r.descripcion, r.costo_unitario].map((x) => String(x ?? "").trim().toLowerCase()).join("|");
      const ya = renglones.get(clave);
      if (ya) ya.cantidad = (Number(ya.cantidad) || 0) + (Number(r.cantidad) || 0);
      else renglones.set(clave, { ...r });
    }
  }
  // Notas de Gemini sin repetir (cada hoja suele traer la misma), máximo 3.
  const notas = [...new Set(leidas.flatMap((d) => String(d.notas ?? "").split(/(?<=\.)\s+/)).map((x) => x.trim()).filter(Boolean))].slice(0, 3).join(" ");
  const prov = leidas.map((d) => d.proveedor as Record<string, unknown> | null).find((p) => p && (p.nombre || p.nit)) ?? null;
  return {
    tipo: primero<string>("tipo"), proveedor: prov, numero_documento: primero<string>("numero_documento"), fecha: primero<string>("fecha"),
    precios_incluyen_iva: primero<boolean>("precios_incluyen_iva"), total: leidas.length === 1 ? leidas[0].total ?? null : null,
    notas: notas || null, renglones: [...renglones.values()],
  };
}

function BuscarArticulo({ cuenta, onElegir }: { cuenta: string; onElegir: (a: Art) => void }) {
  const [texto, setTexto] = useState("");
  const [res, setRes] = useState<Art[]>([]);
  useEffect(() => {
    const q = texto.replace(/[^\p{L}\p{N} ]+/gu, " ").trim();
    if (q.length < 2) { setRes([]); return; }
    const t = setTimeout(async () => {
      const filtro = q.split(/\s+/).slice(0, 4).map((w) => `descripcion.ilike.%${w}%`).join(",");
      const sb = createClient();
      const { data } = await sb.from("inv_articulos").select("id,referencia,descripcion,impuestos,costo_ultimo,costo_promedio,stock_empresa,stock_minimo,stock_en_compras,foto")
        .eq("cuenta", cuenta).eq("compras", true).or(`and(${filtro}),referencia.ilike.%${q}%`).limit(12);
      const ids = (data ?? []).map((a) => a.id as Id);
      const { data: v } = ids.length ? await sb.from("inv_ventas").select("articulo,unidades").eq("cuenta", cuenta).eq("dias", 30).in("articulo", ids) : { data: [] };
      const u30 = new Map((v ?? []).map((x) => [Number(x.articulo), Number(x.unidades)]));
      setRes((data ?? []).map((a) => ({
        id: a.id as Id, referencia: a.referencia as string | null, descripcion: a.descripcion as string, impuestos: (a.impuestos as Id[]) ?? [], costo: (a.costo_ultimo ?? a.costo_promedio) as number | null,
        stock: a.stock_empresa as number | null, minimo: a.stock_minimo as number | null, en_compras: a.stock_en_compras as number | null, u30: u30.get(Number(a.id)) ?? 0, foto: a.foto as string | null,
      })));
    }, 300);
    return () => clearTimeout(t);
  }, [texto, cuenta]);
  return (
    <div className="mt-1">
      <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Buscar en Effi por nombre o referencia" className={MINI} />
      {res.length > 0 && (
        <ul className="mt-1 max-h-64 overflow-auto rounded-md border border-line bg-panel text-xs">
          {res.map((a) => (
            <li key={a.id}><button type="button" onClick={() => { onElegir(a); setTexto(""); }} className="flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-blue/10">
              <FotoArticulo url={a.foto} tam={36} />
              <span>{a.descripcion}{a.referencia ? <span className="text-muted"> · {a.referencia}</span> : null}</span>
            </button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function OrdenPorFoto({ cuentas, esDueno, modoInicial = "documento" }: { cuentas: { slug: string; nombre: string }[]; esDueno: boolean; modoInicial?: Modo }) {
  const [cuenta, setCuenta] = useState(cuentas[0]?.slug ?? "");
  const [modo, setModo] = useState<Modo>(modoInicial);
  const [cobertura, setCobertura] = useState(30);
  const [estado, setEstado] = useState<Estado | null>(null);
  const [maestros, setMaestros] = useState<Maestros | null>(null);
  const [cargando, setCargando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fotos, setFotos] = useState<File[]>([]);
  // Cada foto se empieza a leer apenas se toma (por detrás), así al tocar "Leer" casi todo está listo.
  const lecturas = useRef(new Map<File, { modo: Modo; promesa: Promise<FotoLeida>; listo: boolean }>());
  const activos = useRef(0);
  const [, setAvance] = useState(0); // para refrescar "leídas X de Y"
  const [lectura, setLectura] = useState<Lectura | null>(null);
  const [proveedor, setProveedor] = useState<Proveedor | null>(null);
  const [buscaProv, setBuscaProv] = useState("");
  const [provs, setProvs] = useState<Proveedor[]>([]);
  const [nuevoProv, setNuevoProv] = useState(false);
  const [cab, setCab] = useState({ sucursal: "", bodega: "", centro: "", forma: "", entrega: "", observacion: "" });
  const [conIva, setConIva] = useState(false);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [clave, setClave] = useState(nuevaClave);
  const [resultado, setResultado] = useState<{ ok: boolean; mensaje: string } | null>(null);
  const archivo = useRef<HTMLInputElement>(null);
  const camara = useRef<HTMLInputElement>(null);

  // Al elegir la cuenta: estado, catálogo (si hace falta) y maestros de Effi.
  useEffect(() => {
    if (!cuenta) return;
    let vivo = true;
    (async () => {
      setError(null); setEstado(null); setMaestros(null); reiniciar();
      // Sucursales, bodegas y formas de pago: se muestran al instante desde lo guardado en este equipo
      // y se actualizan desde Effi por detrás (Effi tarda ~10 s en darlas).
      // Guardado por persona: cada usuario ve solo sus sucursales.
      const { data: sesion } = await createClient().auth.getSession();
      if (!vivo) return;
      const llaveCache = `mc-maestros-${sesion.session?.user.id ?? "x"}-${cuenta}`;
      const aplicar = (m: Maestros, primera: boolean) => {
        setMaestros(m);
        setCab((c) => primera || !c.sucursal ? ({
          ...c,
          sucursal: String(m.usual.sucursal ?? m.sucursales[0]?.id ?? ""),
          bodega: String(m.usual.bodega ?? m.bodegas.find((b) => b.sucursal === (m.usual.sucursal ?? m.sucursales[0]?.id))?.id ?? m.bodegas[0]?.id ?? ""),
          centro: String(m.usual.centro_costos ?? m.centros[0]?.id ?? ""),
          forma: String(m.usual.t_forma_pago ?? m.formas[0]?.id ?? ""),
        }) : c);
      };
      let enCache = false;
      try { const g = localStorage.getItem(llaveCache); if (g) { aplicar(JSON.parse(g) as Maestros, true); enCache = true; } } catch { /* sin caché */ }
      const pedirMaestros = llamar<Maestros>({ accion: "maestros", cuenta });
      const e = await llamar<Estado>({ accion: "estado", cuenta });
      if (!vivo) return;
      if (!e.ok) { setError(e.mensaje ?? "No se pudo revisar la cuenta."); return; }
      setEstado(e);
      // La primera vez se copia el catálogo aquí; después lo mantiene al día el servidor cada pocos minutos.
      if (!e.articulos) await actualizarCatalogo(() => vivo);
      if (!vivo) return;
      if (!enCache) setCargando("Leyendo sucursales, bodegas y formas de pago de Effi…");
      const m = await pedirMaestros;
      if (!vivo) return;
      if (!enCache) setCargando(null);
      if (!m.ok) { if (!enCache) setError(m.mensaje ?? "No se pudieron leer los datos de Effi."); return; }
      try { localStorage.setItem(llaveCache, JSON.stringify(m)); } catch { /* sin espacio */ }
      aplicar(m, !enCache);
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuenta]);

  async function actualizarCatalogo(sigue: () => boolean = () => true) {
    for (let i = 0; i < 100 && sigue(); i++) {
      const r = await llamar<{ listo: boolean; pagina: number; total_paginas: number }>({ accion: "sincronizar", cuenta });
      if (!r.ok) { setError(r.mensaje ?? "No se pudieron copiar los artículos de Effi."); break; }
      setCargando(`Copiando los artículos de Effi… ${Math.min(100, Math.round((r.pagina / Math.max(r.total_paginas, 1)) * 100))}%`);
      if (r.listo) break;
    }
    const e = await llamar<Estado>({ accion: "estado", cuenta });
    if (e.ok) setEstado(e);
    setCargando(null);
  }

  function reiniciar() {
    setFotos([]); lecturas.current.clear(); setLectura(null); setProveedor(null); setProvs([]); setBuscaProv(""); setNuevoProv(false); setLineas([]); setResultado(null); setClave(nuevaClave());
    setCab((c) => ({ ...c, entrega: "", observacion: "" })); setConIva(false);
    if (archivo.current) archivo.current.value = "";
    if (camara.current) camara.current.value = "";
  }

  const ivaDe = (ids: Id[]) => (maestros?.impuestos.find((i) => ids.includes(i.id))?.id ?? null);
  const tasaDe = (id: Id | null) => (id == null ? 0 : maestros?.impuestos.find((i) => i.id === id)?.tasa ?? 0);

  function leerPorDetras(f: File, m: Modo) {
    const l = { modo: m, listo: false, promesa: null as unknown as Promise<FotoLeida> };
    l.promesa = (async (): Promise<FotoLeida> => {
      // Máximo 3 fotos a la vez hacia Gemini, para no gastar de golpe el cupo gratis por minuto.
      while (activos.current >= 3) await new Promise((ok) => setTimeout(ok, 150));
      activos.current++;
      try {
        const foto = await preparar(f);
        // Si Google está ocupado o se acabó el cupo del minuto, se reintenta solo, por detrás, mientras sigues tomando fotos.
        for (let intento = 0; ; intento++) {
          const r = await llamar<FotoLeida>({ accion: "leer_foto", cuenta, modo: m, foto });
          if (r.ok || intento >= 3 || !/cupo|ocupado|lento|conexión/i.test(r.mensaje ?? "")) return r;
          await new Promise((ok) => setTimeout(ok, 6000 * (intento + 1)));
          if (lecturas.current.get(f) !== l) return r; // la quitaron
        }
      } finally {
        activos.current--; l.listo = true; setAvance((n) => n + 1);
      }
    })();
    lecturas.current.set(f, l);
  }

  function sumarFotos(nuevas: File[]) {
    const todas = [...fotos, ...nuevas].slice(0, MAX_FOTOS);
    for (const f of todas) if (!lecturas.current.has(f)) leerPorDetras(f, modo);
    setFotos(todas);
  }

  async function leer() {
    if (!fotos.length) return;
    // Lo leído por detrás sirve si se leyó en el mismo modo; si no, se vuelve a leer.
    for (const f of fotos) { const l = lecturas.current.get(f); if (!l || l.modo !== modo) leerPorDetras(f, modo); }
    setError(null); setResultado(null);
    setCargando(fotos.length > 1 ? `Terminando de leer las ${fotos.length} fotos…` : "Leyendo la foto…");
    // Cada foto ya se reintentó sola por detrás si Google estaba ocupado.
    const res = await Promise.all(fotos.map((f) => lecturas.current.get(f)!.promesa));
    const falla = res.find((x) => !x.ok || !x.datos);
    if (falla) {
      // Las que fallaron se vuelven a mandar, para que el siguiente "Leer" las tenga.
      fotos.forEach((f, i) => { if (!res[i].ok || !res[i].datos) leerPorDetras(f, modo); });
      setCargando(null); setError(`${falla.mensaje ?? "No se pudo leer alguna foto."} Las fotos que faltan se siguen leyendo; toca Leer otra vez en un momento.`); return;
    }
    setCargando("Buscando los productos en Effi…");
    const r = await llamar<Lectura>({ accion: "leer", cuenta, modo, modelo: res[0].modelo, leido: juntar(res.map((x) => x.datos!)) });
    setCargando(null);
    if (!r.ok) { setError(r.mensaje ?? "No se pudo leer la foto."); return; }
    mostrar(r);
  }

  function mostrar(r: Lectura & { ok: boolean }) {
    setLectura(r);
    setProveedor(r.proveedor.elegido);
    setProvs(r.proveedor.opciones);
    setConIva(r.leido.incluye_iva === true);
    const estante = r.modo === "estante";
    setCab((c) => ({ ...c, observacion: estante ? "Reposición por foto del estante · Mil Cacharros Connect" : [r.leido.tipo === "factura" ? "Factura" : r.leido.tipo === "lista" ? "Lista" : "Documento", r.leido.numero, "· leída por foto en Mil Cacharros Connect"].filter(Boolean).join(" ") }));
    // Las fotos que faltan se piden aparte, de a pocas, sin hacer esperar la lectura.
    const sinFoto = [...new Set(r.renglones.flatMap((x) => x.opciones).filter((o) => o.foto == null).map((o) => o.id))];
    (async () => {
      for (let i = 0; i < sinFoto.length && i < 60; i += 6) {
        const f = await llamar<{ fotos: Record<string, string> }>({ accion: "fotos", cuenta, ids: sinFoto.slice(i, i + 6) });
        if (!f.ok) break;
        const con = (a: Art | null) => (a && a.foto == null && a.id in f.fotos ? { ...a, foto: f.fotos[a.id] } : a);
        setLineas((ls) => ls.map((l) => ({ ...l, articulo: con(l.articulo), opciones: l.opciones.map((o) => con(o)!) })));
      }
    })();
    setLineas(r.renglones.map((x, i) => ({
      clave: `l${i}`, leido: [x.leido.referencia, x.leido.descripcion].filter(Boolean).join(" · ") + (estante ? ` · se ven ${x.cantidad}` : ""),
      articulo: x.articulo, opciones: x.opciones, contado: estante ? x.cantidad : null,
      cantidad: String(estante ? (sugerido(x.articulo, cobertura, x.cantidad) ?? 0) : x.cantidad),
      costo: x.costo != null ? String(x.costo) : x.articulo?.costo != null ? String(Math.round(x.articulo.costo)) : "",
      impuesto: x.articulo ? ivaDe(x.articulo.impuestos) : null,
    })));
  }

  async function buscarProveedores() {
    if (buscaProv.trim().length < 2) return;
    setCargando("Buscando el proveedor en Effi…");
    const r = await llamar<{ proveedores: Proveedor[] }>({ accion: "proveedores", cuenta, texto: buscaProv.trim() });
    setCargando(null);
    if (!r.ok) setError(r.mensaje ?? "No se pudo buscar."); else setProvs(r.proveedores);
  }

  const poner = (clave: string, cambio: Partial<Linea>) => setLineas((ls) => ls.map((l) => (l.clave === clave ? { ...l, ...cambio } : l)));
  const elegir = (l: Linea, a: Art) => poner(l.clave, { articulo: a, impuesto: ivaDe(a.impuestos), costo: l.costo || (a.costo != null ? String(Math.round(a.costo)) : "") });

  // Precio que va a Effi: sin IVA. Si la foto trae precios con IVA, se le quita el de cada renglón.
  const calculo = useMemo(() => {
    let sub = 0, iva = 0;
    const filas = lineas.map((l) => {
      const t = tasaDe(l.impuesto);
      const precio = conIva ? numero(l.costo) / (1 + t / 100) : numero(l.costo);
      const base = numero(l.cantidad) * precio;
      sub += base; iva += (base * t) / 100;
      return { clave: l.clave, precio: Math.round(precio * 100) / 100, base };
    });
    return { filas, sub, iva, total: sub + iva };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineas, conIva, maestros]);

  const faltan = [
    !proveedor && "el proveedor", !cab.sucursal && "la sucursal", !cab.bodega && "la bodega", !cab.centro && "el centro de costos", !cab.forma && "la forma de pago",
    !lineas.length && "al menos un producto", lineas.some((l) => !l.articulo) && "el artículo de Effi en cada renglón",
    lineas.some((l) => !(numero(l.cantidad) > 0)) && "la cantidad en cada renglón", lineas.some((l) => l.costo.trim() === "") && "el costo en cada renglón",
  ].filter(Boolean) as string[];

  async function crear() {
    if (faltan.length || !proveedor) return;
    setCargando("Creando la orden de compra en Effi…"); setResultado(null);
    const r = await llamar<{ numero?: string | null }>({
      accion: "crear", cuenta, clave,
      orden: {
        sucursal: Number(cab.sucursal), bodega: Number(cab.bodega), centro_costos: Number(cab.centro), t_forma_pago: Number(cab.forma),
        proveedor: proveedor.codigo, proveedor_nombre: proveedor.nombre, fecha_entrega: cab.entrega, observacion: cab.observacion,
        lineas: lineas.map((l, i) => ({ articulo: l.articulo!.id, descripcion: l.articulo!.descripcion, cantidad: numero(l.cantidad), precio: calculo.filas[i]!.precio, impuestos: l.impuesto != null ? [l.impuesto] : [] })),
      },
    });
    setCargando(null);
    setResultado({ ok: r.ok, mensaje: r.mensaje ?? (r.ok ? "Orden creada." : "No se pudo crear.") });
  }

  // Partes de cada renglón: las usan la tabla (computador) y las tarjetas (celular).
  const articuloDe = (l: Linea) => (
    <>
                      {l.articulo ? (
                        <div className="flex items-center gap-2">
                          <FotoArticulo url={l.articulo.foto} tam={48} />
                          <p className="text-sm">{l.articulo.descripcion}{l.articulo.referencia ? <span className="text-muted"> · {l.articulo.referencia}</span> : null} <button onClick={() => poner(l.clave, { articulo: null })} className="ml-1 text-xs underline">Cambiar</button></p>
                        </div>
                      ) : (
                        <>
                          {l.opciones.length > 0 && (
                            <div>
                              <p className="mb-1 text-xs font-semibold text-amber">¿Es alguno de estos? Toca el correcto:</p>
                              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-2 xl:grid-cols-3">
                                {l.opciones.map((o) => (
                                  <button key={o.id} type="button" onClick={() => elegir(l, o)} title={o.descripcion}
                                    className="flex flex-col items-center gap-1 rounded-lg border border-line bg-panel p-1.5 text-center text-[11px] leading-tight hover:border-blue hover:bg-blue/10">
                                    <FotoArticulo url={o.foto} tam={72} />
                                    <span className="line-clamp-3">{o.descripcion}</span>
                                    {o.referencia && <span className="text-muted">{o.referencia}</span>}
                                    <span className="text-muted">Stock {o.stock ?? "—"} · vende {o.u30 ?? 0}</span>
                                  </button>
                                ))}
                              </div>
                              <p className="mt-1 text-[11px] text-muted">¿Ninguno? Búscalo aquí abajo:</p>
                            </div>
                          )}
                          <BuscarArticulo cuenta={cuenta} onElegir={(a) => elegir(l, a)} />
                        </>
                      )}
    </>
  );
  const sugeridoDe = (l: Linea) => (
    <>
                      {l.articulo ? (() => {
                        const sg = sugerido(l.articulo, cobertura, l.contado);
                        return (<>
                          <span className="num">{l.articulo.stock ?? "—"}</span> · <span className="num">{l.articulo.u30 ?? 0}</span> ·{" "}
                          <button type="button" onClick={() => poner(l.clave, { cantidad: String(sg ?? 0) })} className="num font-semibold underline" title="Usar esta cantidad">{sg ?? "—"}</button>
                        </>);
                      })() : <span className="text-muted">—</span>}
    </>
  );
  const cantidadDe = (l: Linea) => <input inputMode="decimal" value={l.cantidad} onChange={(e) => poner(l.clave, { cantidad: e.target.value })} className={MINI} aria-label="Cantidad" />;
  const costoDe = (l: Linea) => <input inputMode="decimal" value={l.costo} onChange={(e) => poner(l.clave, { costo: e.target.value })} className={MINI} placeholder="0" aria-label="Costo unitario" />;
  const ivaSelect = (l: Linea) => (
    <select value={l.impuesto ?? ""} onChange={(e) => poner(l.clave, { impuesto: e.target.value ? Number(e.target.value) : null })} className={MINI} aria-label="IVA">
      <option value="">Sin impuesto</option>
      {(maestros?.impuestos ?? []).map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
    </select>
  );
  const quitarDe = (l: Linea) => <button onClick={() => setLineas((ls) => ls.filter((x) => x.clave !== l.clave))} aria-label="Quitar producto" className="text-muted hover:text-red"><Trash2 size={16} /></button>;

  const cabecera = (
    <div className="pt-8 mb-5">
      <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">🧾 Orden de compra por foto</h1>
      <p className="text-sm text-muted mt-1.5 max-w-[80ch]">Toma una foto de la factura del proveedor o de una lista. El panel la lee, busca cada producto en Effi y te muestra la orden para que la revises. Al confirmar, la orden de compra se crea en Effi.</p>
    </div>
  );
  if (!cuentas.length) return (<>{cabecera}<p className="card p-4 text-sm">No tienes ninguna cuenta de Effi con el permiso de Compras.</p></>);

  const bodegas = (maestros?.bodegas ?? []).filter((b) => !cab.sucursal || b.sucursal == null || String(b.sucursal) === cab.sucursal);
  const listo = !!estado && !!maestros && estado.gemini;

  return (
    <>
      {cabecera}
      <section className="card mb-4 flex flex-wrap items-end gap-3 p-4">
        {cuentas.length > 1 && (
          <label className="grid gap-1 text-xs text-muted">Cuenta de Effi
            <select value={cuenta} onChange={(e) => setCuenta(e.target.value)} className={CAMPO}>
              {cuentas.map((c) => <option key={c.slug} value={c.slug}>{c.nombre}</option>)}
            </select>
          </label>
        )}
        {estado && <p className="text-xs text-muted">{estado.articulos.toLocaleString("es-CO")} artículos de Effi copiados{estado.catalogo?.terminado_en ? ` · ${new Date(estado.catalogo.terminado_en).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}` : ""}</p>}
        {estado && <button onClick={() => actualizarCatalogo()} disabled={!!cargando} className={BOTON}><RefreshCw size={14} /> Actualizar artículos</button>}
      </section>

      {estado && !estado.gemini && (
        <p className="card mb-4 border-l-4 border-l-amber p-3 text-sm">
          Falta la llave de Gemini, que es la que lee las fotos. {esDueno ? <>Ponla en <a href="/configuracion" className="underline">Configuración</a> → «Orden de compra por foto».</> : "Pídele al dueño del panel que la ponga en Configuración."}
        </p>
      )}
      {cargando && <p className="card mb-4 p-3 text-sm text-muted">{cargando}</p>}
      {error && <p className="card mb-4 border-l-4 border-l-red p-3 text-sm">{error}</p>}
      {(maestros?.avisos ?? []).map((a) => <p key={a} className="card mb-4 border-l-4 border-l-amber p-3 text-sm">{a}</p>)}

      {listo && !lectura && (
        <section className="card mb-4 p-4 space-y-3">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Qué vas a fotografiar">
            {([["documento", "Factura o lista del proveedor"], ["estante", "Estante o bodega (reposición)"]] as const).map(([m, t]) => (
              <button key={m} role="radio" aria-checked={modo === m} onClick={() => setModo(m)}
                className={`rounded-full border px-3.5 py-1.5 text-sm ${modo === m ? "border-blue bg-blue/15 text-text font-medium" : "border-line text-muted hover:text-text"}`}>{t}</button>
            ))}
          </div>
          <p className="text-sm">{modo === "estante"
            ? "1. Toma la foto del estante o de la bodega. El panel cuenta lo que se ve y te sugiere cuánto pedir según lo que vendes. Revisa siempre las cantidades: la IA se puede equivocar al contar."
            : "1. Toma la foto de la factura, la cotización o la lista del proveedor (hasta 15 fotos si tiene varias hojas). Cada foto se empieza a leer apenas la tomas."}</p>
          <div className="grid gap-2 sm:flex sm:flex-wrap">
            {/* La cámara del celular se abre directo; cada foto se suma (hasta 15, para facturas de varias hojas). */}
            <label className="btn-primary inline-flex cursor-pointer items-center justify-center gap-2 px-5 py-3 text-base font-semibold">
              <Camera size={20} /> {fotos.length ? "Tomar otra foto" : "Tomar foto"}
              <input ref={camara} type="file" accept="image/*" capture="environment" className="sr-only"
                onChange={(e) => { sumarFotos(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            </label>
            <label className={`${BOTON} cursor-pointer justify-center py-3`}>
              <ImageIcon size={16} /> Elegir de la galería o un archivo
              <input ref={archivo} type="file" accept="image/*,application/pdf" multiple className="sr-only"
                onChange={(e) => { sumarFotos(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            </label>
          </div>
          {fotos.length > 0 && (
            <p className="text-sm">📎 {fotos.length === 1 ? "1 foto" : `${fotos.length} fotos`}{fotos.length >= MAX_FOTOS ? " (máximo)" : ""} · {(() => { const n = fotos.filter((f) => lecturas.current.get(f)?.listo).length; return n >= fotos.length ? "ya leídas ✓" : `leídas ${n} de ${fotos.length}…`; })()} <button onClick={() => { setFotos([]); lecturas.current.clear(); }} className="ml-2 text-xs underline">Quitar</button></p>
          )}
          <button onClick={leer} disabled={!fotos.length || !!cargando} className={`${BOTON} w-full justify-center py-3 text-base sm:w-auto`}>2. Leer {fotos.length > 1 ? "las fotos" : "la foto"}</button>
        </section>
      )}

      {lectura && maestros && (
        <>
          <section className="card mb-4 p-4 space-y-3 text-sm">
            <h2 className="font-display text-lg font-semibold">2. Revisa los datos</h2>
            {lectura.leido.notas && <p className="text-xs text-amber">Nota de la lectura: {lectura.leido.notas}</p>}
            <div>
              <p className="text-xs text-muted">Proveedor{lectura.leido.proveedor?.nombre ? ` (en la foto: ${lectura.leido.proveedor.nombre}${lectura.leido.proveedor.nit ? ` · NIT ${lectura.leido.proveedor.nit}` : ""})` : ""}</p>
              {proveedor ? (
                <p className="mt-1"><b>{proveedor.nombre}</b> <span className="text-muted">· {proveedor.nit}</span> <button onClick={() => setProveedor(null)} className="ml-2 text-xs underline">Cambiar</button></p>
              ) : (
                <div className="mt-1 space-y-1">
                  <div className="flex flex-wrap gap-2">
                    <input value={buscaProv} onChange={(e) => setBuscaProv(e.target.value)} onKeyDown={(e) => e.key === "Enter" && buscarProveedores()} placeholder="Nombre o NIT del proveedor" className={CAMPO} />
                    <button onClick={buscarProveedores} className={BOTON}>Buscar en Effi</button>
                  </div>
                  {provs.map((p) => <button key={p.codigo} onClick={() => setProveedor(p)} className="block text-left text-sm underline">{p.nombre} · {p.nit}</button>)}
                  {!provs.length && <p className="text-xs text-amber">{lectura.modo === "estante" ? "Busca el proveedor al que le vas a pedir, por nombre o NIT." : "No encontré el proveedor en Effi. Búscalo por nombre o NIT. Si no existe, créalo aquí."}</p>}
                  {nuevoProv ? (
                    <CrearProveedor cuenta={cuenta} inicial={lectura.leido.proveedor} onCerrar={() => setNuevoProv(false)}
                      onCreado={(p) => { setProveedor(p); setNuevoProv(false); }} />
                  ) : (
                    <button onClick={() => setNuevoProv(true)} className={BOTON}><UserPlus size={14} /> Crear proveedor en Effi</button>
                  )}
                </div>
              )}
            </div>
            {maestros.limitado && <p className="text-xs text-muted">Solo ves las sucursales que el dueño te asignó.</p>}
            <div className="flex flex-wrap gap-3">
              <label className="grid gap-1 text-xs text-muted">Sucursal
                <select value={cab.sucursal} onChange={(e) => setCab({ ...cab, sucursal: e.target.value, bodega: "" })} className={CAMPO}>
                  <option value="">Elige…</option>{maestros.sucursales.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                </select></label>
              <label className="grid gap-1 text-xs text-muted">Bodega que recibe
                <select value={cab.bodega} onChange={(e) => setCab({ ...cab, bodega: e.target.value })} className={CAMPO}>
                  <option value="">Elige…</option>{bodegas.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
                </select></label>
              <label className="grid gap-1 text-xs text-muted">Centro de costos
                <select value={cab.centro} onChange={(e) => setCab({ ...cab, centro: e.target.value })} className={CAMPO}>
                  <option value="">Elige…</option>{maestros.centros.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select></label>
              <label className="grid gap-1 text-xs text-muted">Forma de pago
                <select value={cab.forma} onChange={(e) => setCab({ ...cab, forma: e.target.value })} className={CAMPO}>
                  <option value="">Elige…</option>{maestros.formas.map((f) => <option key={f.id} value={f.id}>{f.nombre}</option>)}
                </select></label>
              <label className="grid gap-1 text-xs text-muted">Fecha de entrega
                <input type="date" value={cab.entrega} onChange={(e) => setCab({ ...cab, entrega: e.target.value })} className={CAMPO} /></label>
            </div>
            <label className="grid gap-1 text-xs text-muted">Observación
              <input value={cab.observacion} maxLength={255} onChange={(e) => setCab({ ...cab, observacion: e.target.value })} className={CAMPO} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={conIva} onChange={(e) => setConIva(e.target.checked)} /> Los costos de la foto ya incluyen IVA (el panel se lo quita a cada producto)</label>
          </section>

          <div className="mb-3 space-y-3 md:hidden">
            {lineas.map((l, i) => (
              <div key={l.clave} className="card space-y-2 p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs text-muted">{l.leido ? `En la foto: ${l.leido}` : "Agregado a mano"}</p>
                  {quitarDe(l)}
                </div>
                <div>{articuloDe(l)}</div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="grid gap-1 text-xs text-muted">Cantidad{cantidadDe(l)}</label>
                  <label className="grid gap-1 text-xs text-muted">Costo unitario{costoDe(l)}</label>
                  <label className="grid gap-1 text-xs text-muted">IVA{ivaSelect(l)}</label>
                  <div className="grid gap-1 text-xs text-muted">Subtotal<span className="num py-1 text-sm text-text">{dinero(calculo.filas[i]?.base ?? 0)}</span></div>
                </div>
                {l.articulo && <p className="text-xs text-muted">Stock · vende 30 días · sugerido: {sugeridoDe(l)}</p>}
              </div>
            ))}
          </div>

          <section className="card mb-4 overflow-x-auto p-0">
            <table className="hidden w-full min-w-[56rem] text-sm md:table">
              <thead className="text-left text-xs text-muted"><tr>
                <th className="p-2">En la foto</th><th className="p-2 w-[30%]">Artículo de Effi</th><th className="p-2 w-24">Cantidad</th>
                <th className="p-2 w-36" title="Stock en Effi, unidades vendidas en 30 días y cuánto conviene pedir">Stock · vende 30 d · sugerido</th>
                <th className="p-2 w-32">Costo unitario</th><th className="p-2 w-32">IVA</th><th className="p-2 w-28 text-right">Subtotal</th><th className="p-2 w-10" />
              </tr></thead>
              <tbody>
                {lineas.map((l, i) => (
                  <tr key={l.clave} className="border-t border-line align-top">
                    <td className="p-2 text-xs">{l.leido || <span className="text-muted">Agregado a mano</span>}</td>
                    <td className="p-2">{articuloDe(l)}</td>
                    <td className="p-2">{cantidadDe(l)}</td>
                    <td className="p-2 text-xs">{sugeridoDe(l)}</td>
                    <td className="p-2">{costoDe(l)}</td>
                    <td className="p-2">{ivaSelect(l)}</td>
                    <td className="p-2 text-right num">{dinero(calculo.filas[i]?.base ?? 0)}</td>
                    <td className="p-2">{quitarDe(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center justify-between gap-3 border-line p-3 md:border-t">
              <div className="flex flex-wrap items-center gap-2">
                <button onClick={() => setLineas((ls) => [...ls, { clave: `m${Date.now()}`, leido: "", articulo: null, opciones: [], cantidad: "1", costo: "", impuesto: null, contado: null }])} className={BOTON}><Plus size={14} /> Agregar producto</button>
                <button onClick={() => setLineas((ls) => ls.map((l) => (l.articulo ? { ...l, cantidad: String(sugerido(l.articulo, cobertura, l.contado) ?? 0) } : l)))} className={BOTON}>Usar las cantidades sugeridas</button>
                <button onClick={() => setLineas((ls) => ls.filter((l) => numero(l.cantidad) > 0))} className={BOTON}>Quitar los que quedan en 0</button>
                <label className="flex items-center gap-1 text-xs text-muted">Sugerido para
                  <select value={cobertura} onChange={(e) => setCobertura(Number(e.target.value))} className={MINI + " w-auto"}>
                    {[15, 30, 45, 60, 90].map((d) => <option key={d} value={d}>{d} días</option>)}
                  </select> de venta</label>
              </div>
              <p className="text-sm">Subtotal <b className="num">{dinero(calculo.sub)}</b> · Impuestos <b className="num">{dinero(calculo.iva)}</b> · Total <b className="num">{dinero(calculo.total)}</b>
                {lectura.leido.total != null && <span className="text-muted"> (la foto dice {dinero(lectura.leido.total)})</span>}</p>
            </div>
          </section>

          <section className="card mb-8 p-4 space-y-3">
            {faltan.length > 0 && <p className="text-sm text-amber">Falta: {faltan.join(", ")}.</p>}
            {resultado && <p className={`text-sm ${resultado.ok ? "text-green" : "text-red"}`}>{resultado.mensaje}</p>}
            <div className="flex flex-wrap gap-2">
              {!resultado?.ok && <button onClick={crear} disabled={!!faltan.length || !!cargando} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">3. Crear la orden de compra en Effi</button>}
              <button onClick={reiniciar} disabled={!!cargando} className={BOTON}>{resultado?.ok ? "Hacer otra orden" : "Empezar de nuevo"}</button>
            </div>
            {!resultado?.ok && <p className="text-xs text-muted">La orden queda «pendiente de recibir» en Effi. No mueve inventario ni dinero hasta que la recibas allá.</p>}
          </section>
        </>
      )}
    </>
  );
}

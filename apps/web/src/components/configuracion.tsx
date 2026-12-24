"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, KeyRound, Pause, Pencil, Play, Plus, Radio, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Llave } from "@/components/llaves-compras";
import { InformeTelegram } from "@/components/informe-telegram";
import { LlamadasTelegram } from "@/components/llamadas-telegram";
import { LucidBot } from "@/components/lucid-bot";
import { MetaPauta } from "@/components/meta-pauta";
import { entero, haceCuanto } from "@/lib/formato";
import { infoCuenta } from "@/lib/paises";
import type { ModoFide } from "@/lib/modulos";
import {
  ACCIONES_EFFI, DIAS_VIGENCIA_KEY, EVENTO_RE, NEGOCIOS, PAISES_CONFIG, RECURSOS_EFFI, armarSlug, eventosDe, nombreEvento, refrescaPanel,
  type TipoCuenta,
} from "@/lib/configuracion";

// Configuración (solo el dueño). Todo lo que antes se hacía pegando SQL en Supabase:
// 1. Conectar una cuenta de Effi (país, tipo de negocio, nombre y API key). Se puede conectar más de una.
// 2. Activar los avisos en vivo: se copia la dirección, se crea un webhook por evento en Effi y se pega aquí su secreto.
// Las llaves solo viajan hacia la base de datos; ninguna consulta las devuelve. Las confirmaciones van en la misma
// pantalla (el navegador de la app bloquea las ventanas de confirmación).

type Cuenta = {
  slug: string; nombre: string; tipo: TipoCuenta; pais: string; activa: boolean;
  tiene_key: boolean; key_guardada_en: string | null; guias: number; ultimo_ok: string | null; error: string | null;
  carga: { recurso: string; estado: "pendiente" | "listo" | "error" }[];
  secretos: string[]; avisos: number; ultimos_avisos: Record<string, string>; pendientes?: Record<string, string>;
};
export type DatosConfig = { funciones_listas: boolean; cuentas: Cuenta[] };
// Qué empresa y qué usuario de Effi hay detrás de cada cuenta (lo lee el asistente con la API key cada día).
type Empresa = { empresa_id: number | null; empresa_nombre: string | null; usuario_nombre: string | null; perfil: string | null };
type EstadoCompras = { gemini: boolean; cuentas: { slug: string; llave_compras: boolean }[] };
// Un color por empresa para que los bloques no se confundan.
const COLORES = ["#d71920", "#2563eb", "#16a34a", "#9333ea", "#ea580c"];

const CAMPO = "w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm outline-none focus:border-blue";
const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";
const bandera = (slug: string) => infoCuenta(slug)?.bandera ?? "🏳️";

export function Configuracion({ datos, supabaseUrl, entradaLibre = false, fide = "oculto" }: { datos: DatosConfig; supabaseUrl: string; entradaLibre?: boolean; fide?: ModoFide }) {
  const router = useRouter();
  const [agregando, setAgregando] = useState(datos.cuentas.length === 0);
  const refrescar = () => router.refresh();

  // La primera vez que el dueño entra se guarda la dirección de las funciones del proyecto; sin ella los trabajos
  // programados (sincronización cada minuto) no actúan.
  const intentado = useRef(false);
  const [errorInicio, setErrorInicio] = useState<string | null>(null);
  useEffect(() => {
    if (datos.funciones_listas || intentado.current || !supabaseUrl) return;
    intentado.current = true;
    createClient().rpc("app_config_guardar_funciones_url", { p_url: supabaseUrl }).then(({ error }) => {
      if (error) setErrorInicio(error.message); else router.refresh();
    });
  }, [datos.funciones_listas, supabaseUrl, router]);

  // ID de Effi de cada empresa y estado de las llaves de compras (Gemini es una sola para todo el panel).
  const [empresas, setEmpresas] = useState<Record<string, Empresa>>({});
  const [compras, setCompras] = useState<EstadoCompras | null>(null);
  const cargarExtras = async () => {
    const sb = createClient();
    const [e, c] = await Promise.all([sb.rpc("app_config_empresas"), sb.rpc("app_config_compras_estado")]);
    if (!e.error && e.data) setEmpresas(e.data as Record<string, Empresa>);
    if (!c.error && c.data) setCompras(c.data as EstadoCompras);
  };
  useEffect(() => { cargarExtras(); }, []);
  const guardarLlave = async (fn: string, args: Record<string, string>) => {
    const { error } = await createClient().rpc(fn, args);
    if (error) return error.message;
    await cargarExtras();
    return null;
  };

  return (
    <div className="space-y-4">
      {errorInicio && (
        <div className="card border-l-4 border-l-red p-4 text-sm">
          No se pudo dejar lista la sincronización automática: {errorInicio}. Recarga la página; si sigue igual, pide ayuda a quien instaló el panel.
        </div>
      )}

      <section className="card p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold">Empresas Mil Cacharros</h2>
            <p className="text-xs text-muted mt-0.5">Cada bloque es una empresa distinta, con su ID de Effi y todo lo suyo adentro.</p>
          </div>
          {!agregando && (
            <button onClick={() => setAgregando(true)} className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-sm">
              <Plus size={16} /> Agregar cuenta
            </button>
          )}
        </div>

        {agregando && (
          <div className="mb-4 rounded-2xl border border-blue/40 bg-blue/[0.04] p-4">
            <FormularioCuenta
              existentes={datos.cuentas.map((c) => c.slug)}
              onCancelar={datos.cuentas.length ? () => setAgregando(false) : undefined}
              onListo={() => { setAgregando(false); refrescar(); }}
            />
          </div>
        )}

        {datos.cuentas.length ? (
          <div className="space-y-3">
            {datos.cuentas.map((c, i) => (
              <TarjetaCuenta key={c.slug} c={c} supabaseUrl={supabaseUrl} onCambio={refrescar} color={COLORES[i % COLORES.length]}
                empresa={empresas[c.slug]} llaveCompras={compras?.cuentas.find((x) => x.slug === c.slug)?.llave_compras}
                onGuardarCompras={(v) => guardarLlave("app_config_guardar_llave_compras", { p_cuenta: c.slug, p_key: v })} />
            ))}
          </div>
        ) : (
          !agregando && <p className="text-sm text-muted">Todavía no hay cuentas conectadas.</p>
        )}
      </section>

      <div className="pt-4">
        <h2 className="font-display text-xl font-semibold">Para todo el panel</h2>
        <p className="text-xs text-muted mt-0.5">Esto sirve igual para todas las empresas.</p>
      </div>
      <section className="card p-4 sm:p-5">
        <h2 className="font-display text-lg font-semibold flex items-center gap-2"><KeyRound size={18} /> Llave de Gemini (lee las fotos)</h2>
        <div className="mt-3 text-sm">
          {!compras ? <p className="text-muted">Revisando…</p> : (
            <Llave titulo="Llave de Gemini · para todas las empresas" guardada={compras.gemini}
              ayuda="Lee las fotos de facturas, listas y estantes. Se crea gratis en Google AI Studio (aistudio.google.com) → «Get API key»."
              onGuardar={(v) => guardarLlave("app_config_guardar_gemini", { p_key: v })} />
          )}
        </div>
      </section>

      <InformeTelegram />
      <LlamadasTelegram />

      <MetaPauta />

      <LucidBot supabaseUrl={supabaseUrl} />

      <ModulosPanel modo={fide} />
      <AccesoPanel libre={entradaLibre} onCambio={refrescar} />
    </div>
  );
}

// Qué pantallas muestra el panel: las de la tienda, las de fidelización o ambas.
const MODOS: { id: ModoFide; nombre: string; detalle: string }[] = [
  { id: "oculto", nombre: "Tienda", detalle: "Datos, novedades, dinero y lo demás. Fidelización no aparece." },
  { id: "junto", nombre: "Fidelización y Desarrollos Effi", detalle: "Dos grupos en el menú: Fidelización, y Desarrollos Effi con las pantallas de tienda." },
  { id: "solo", nombre: "Solo fidelización", detalle: "Solo bonificación, cumpleaños, volumen y clientes. Lo demás se oculta." },
];
function ModulosPanel({ modo }: { modo: ModoFide }) {
  const [ocupado, setOcupado] = useState<ModoFide | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function elegir(m: ModoFide) {
    if (m === modo) return;
    setOcupado(m); setError(null);
    const { error } = await createClient().rpc("app_config_fidelizacion", { p_modo: m });
    if (error) { setOcupado(null); setError(error.message); return; }
    // Cambia el menú entero: se recarga la página completa.
    window.location.assign(m === "oculto" ? "/configuracion" : "/fidelizacion");
  }
  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold">Módulos del panel</h2>
      <p className="text-xs text-muted mt-0.5">Qué pantallas se ven en el menú. Ocultar un módulo no borra sus datos.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {MODOS.map((m) => (
          <button key={m.id} disabled={ocupado !== null} aria-pressed={modo === m.id} onClick={() => elegir(m.id)}
            className={`rounded-xl border p-3 text-left text-sm disabled:opacity-60 ${modo === m.id ? "border-blue bg-blue/[0.06]" : "border-line hover:border-blue/60"}`}>
            <span className="flex items-center gap-1.5 font-semibold">{modo === m.id && <Check size={14} />}{m.nombre}</span>
            <span className="mt-1 block text-xs text-muted">{m.detalle}</span>
          </button>
        ))}
      </div>
      {error && <p className="mt-2 text-sm text-red">{error}</p>}
    </section>
  );
}

// Acceso al panel: abierto (sin login, cualquiera con la dirección entra) o protegido con correo y clave.
function AccesoPanel({ libre, onCambio }: { libre: boolean; onCambio: () => void }) {
  const [confirmar, setConfirmar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cambiar(activa: boolean) {
    setOcupado(true); setError(null);
    const supabase = createClient();
    const { error } = await supabase.rpc("app_config_entrada_libre", { p_activa: activa });
    if (error) { setOcupado(false); setError(error.message); return; }
    if (!activa) {
      // Se apagó la entrada libre: se cierra esta sesión compartida y se crea la cuenta del dueño con correo y clave.
      await supabase.auth.signOut();
      window.location.replace("/registro");
      return;
    }
    setOcupado(false); setConfirmar(false);
    onCambio();
  }

  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold">Acceso al panel</h2>
      {libre ? (
        <div className="mt-2 space-y-3 text-sm">
          <p><b>Abierto, sin login.</b> Quien abre la dirección del panel entra de inmediato, sin correo ni clave.</p>
          <p className="rounded-lg border border-amber/40 bg-amber/[0.06] px-3 py-2 text-xs">
            Cualquier persona que conozca la dirección puede ver las guías, los clientes y el dinero, y cambiar esta configuración. No compartas la dirección con quien no deba verlo.
          </p>
          {confirmar ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>Al protegerlo se cierra esta sesión y creas tu cuenta de dueño con correo y clave. ¿Continuar?</span>
              <button disabled={ocupado} onClick={() => cambiar(false)} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">Sí, proteger</button>
              <button onClick={() => setConfirmar(false)} className={BOTON}>No</button>
            </div>
          ) : (
            <button onClick={() => setConfirmar(true)} className={BOTON}><KeyRound size={14} /> Proteger con correo y clave</button>
          )}
        </div>
      ) : (
        <div className="mt-2 space-y-3 text-sm">
          <p><b>Protegido con correo y clave.</b> Solo entran las personas que tú apruebas en “Usuarios y permisos”.</p>
          {confirmar ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>Sin login, cualquiera que tenga la dirección verá todos los datos y podrá cambiar la configuración. ¿Quitar el login?</span>
              <button disabled={ocupado} onClick={() => cambiar(true)} className="rounded-full border border-red/50 px-3 py-1.5 font-semibold text-red disabled:opacity-50">Sí, quitar el login</button>
              <button onClick={() => setConfirmar(false)} className={BOTON}>No</button>
            </div>
          ) : (
            <button onClick={() => setConfirmar(true)} className={BOTON}>Quitar el login</button>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red">{error}</p>}
    </section>
  );
}

function ComoSacarKey() {
  return (
    <p className="text-xs text-muted">
      ¿Dónde está? En Effi: <b>Administración → Usuarios</b> → un usuario de <b>solo consulta</b> → <b>Ver más detalles</b> → <b>API key</b>.
      Es una por empresa de Effi y vence a los {DIAS_VIGENCIA_KEY} días.
    </p>
  );
}

function FormularioCuenta({ existentes, onListo, onCancelar }: { existentes: string[]; onListo: () => void; onCancelar?: () => void }) {
  const [pais, setPais] = useState("CO");
  const [negocio, setNegocio] = useState(NEGOCIOS[0].id);
  const [marca, setMarca] = useState("");
  const [key, setKey] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slug = useMemo(() => armarSlug(marca, pais), [marca, pais]);
  const repetida = existentes.includes(slug);
  const nombrePais = PAISES_CONFIG.find((p) => p.codigo === pais)?.nombre ?? pais;

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!slug || repetida) return;
    setGuardando(true); setError(null);
    const tipo = NEGOCIOS.find((n) => n.id === negocio)!.tipo;
    const { error } = await createClient().rpc("app_config_guardar_cuenta", {
      p_slug: slug, p_nombre: `${marca.trim()} ${nombrePais}`, p_tipo: tipo, p_pais: pais, p_api_key: key,
    });
    setGuardando(false);
    if (error) { setError(error.message); return; }
    setKey("");
    onListo();
  }

  return (
    <form onSubmit={guardar} className="space-y-3" autoComplete="off">
      <div className="font-semibold">Conectar una cuenta</div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs text-muted">País
          <select value={pais} onChange={(e) => setPais(e.target.value)} className={`${CAMPO} mt-1 text-text`}>
            {PAISES_CONFIG.map((p) => <option key={p.codigo} value={p.codigo}>{p.nombre}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted">Tipo de negocio
          <select value={negocio} onChange={(e) => setNegocio(e.target.value)} className={`${CAMPO} mt-1 text-text`}>
            {NEGOCIOS.map((n) => <option key={n.id} value={n.id}>{n.etiqueta}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted">Nombre de tu marca
          <input value={marca} onChange={(e) => setMarca(e.target.value)} maxLength={40} required placeholder="Mi marca" className={`${CAMPO} mt-1 text-text`} />
        </label>
      </div>
      {slug && (
        <p className="text-xs text-muted">
          Se guardará como <span className="font-mono text-text">{slug}</span>
          {repetida && <span className="text-red"> · Ya hay una cuenta con ese nombre: cambia la marca o el país.</span>}
        </p>
      )}
      <label className="block text-xs text-muted">API key de Effi
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} required minLength={20} autoComplete="new-password"
          placeholder="Pega aquí la API key" className={`${CAMPO} mt-1 font-mono text-text`} />
      </label>
      <ComoSacarKey />
      {pais === "DO" && <p className="text-xs text-amber">República Dominicana funciona con valores por defecto: el panel todavía no trae su bandera ni sus umbrales propios.</p>}
      {error && <p className="text-sm text-red">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={guardando || !slug || repetida} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">
          {guardando ? "Conectando…" : "Conectar cuenta"}
        </button>
        {onCancelar && <button type="button" onClick={onCancelar} className={BOTON}>Cancelar</button>}
      </div>
    </form>
  );
}

function estadoDe(c: Cuenta): { texto: string; color: string } {
  if (!c.activa) return { texto: "Pausada: no se actualiza", color: "var(--muted)" };
  if (!c.tiene_key) return { texto: "Falta la API key", color: "var(--red)" };
  if (c.error) return { texto: `Con error: ${c.error}`, color: "var(--red)" };
  if (!c.ultimo_ok) return { texto: "Recién conectada: los primeros datos llegan en unos minutos", color: "var(--amber)" };
  return { texto: `Conectada: se actualiza sola (última vez ${haceCuanto(c.ultimo_ok)})`, color: "var(--green)" };
}

function TarjetaCuenta({ c, supabaseUrl, onCambio, color, empresa, llaveCompras, onGuardarCompras }: {
  c: Cuenta; supabaseUrl: string; onCambio: () => void; color: string; empresa?: Empresa; llaveCompras?: boolean;
  onGuardarCompras: (v: string) => Promise<string | null>;
}) {
  const [panel, setPanel] = useState<"nada" | "key" | "avisos" | "eliminar">("nada");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const estado = estadoDe(c);
  const cargando = c.carga.filter((j) => j.estado === "pendiente").length;
  const diasKey = c.key_guardada_en ? Math.floor((Date.now() - new Date(c.key_guardada_en).getTime()) / 86400000) : null;
  const porVencer = diasKey !== null && diasKey >= DIAS_VIGENCIA_KEY - 30;

  async function activar(activa: boolean) {
    setOcupado(true); setError(null);
    const { error } = await createClient().rpc("app_config_activar_cuenta", { p_slug: c.slug, p_activa: activa });
    setOcupado(false);
    if (error) setError(error.message); else onCambio();
  }

  return (
    <div className="rounded-2xl border-2 p-4" style={{ borderColor: color }}>
      <div className="-mx-4 -mt-4 mb-3 rounded-t-[14px] px-4 py-3 text-white" style={{ background: color }}>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-display text-xl font-bold">{bandera(c.slug)} {c.nombre}</span>
          <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-sm font-semibold">
            {empresa?.empresa_id ? `ID Effi ${empresa.empresa_id}` : "ID Effi: se lee en unos minutos"}
          </span>
        </div>
        {empresa?.usuario_nombre && (
          <div className="mt-1 text-xs text-white/90">Usuario de Effi: {empresa.usuario_nombre}{empresa.perfil ? ` · perfil ${empresa.perfil}` : ""}</div>
        )}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-muted">{c.slug}</span>
            <span className="rounded-full bg-tint/5 px-2 py-0.5 text-[11px] text-muted">{c.tipo === "proveeduria" ? "Proveeduría" : "Tienda"}</span>
          </div>
          <div className="mt-1 text-sm" style={{ color: estado.color }}>● {estado.texto}</div>
          <div className="mt-0.5 text-xs text-muted">
            {entero(c.guias)} guías cargadas
            {cargando > 0 && ` · trayendo la historia (${c.carga.length - cargando} de ${c.carga.length} partes listas)`}
            {` · avisos en vivo: ${c.secretos.length} ${c.secretos.length === 1 ? "evento" : "eventos"} con secreto, ${entero(c.avisos)} recibidos`}
          </div>
          {porVencer && <div className="mt-1 text-xs text-amber">La API key se guardó hace {diasKey} días y vence a los {DIAS_VIGENCIA_KEY}: renuévala en Effi y pégala de nuevo.</div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setPanel(panel === "avisos" ? "nada" : "avisos")} className={BOTON}><Radio size={14} /> Avisos en vivo</button>
          <button onClick={() => setPanel(panel === "key" ? "nada" : "key")} className={BOTON}><KeyRound size={14} /> Cambiar API key</button>
          <button onClick={() => activar(!c.activa)} disabled={ocupado} className={BOTON}>
            {c.activa ? <><Pause size={14} /> Pausar</> : <><Play size={14} /> Reactivar</>}
          </button>
          <button onClick={() => setPanel(panel === "eliminar" ? "nada" : "eliminar")} className={`${BOTON} text-red`}><Trash2 size={14} /> Eliminar</button>
        </div>
      </div>
      {error && <p className="mt-2 text-sm text-red">{error}</p>}
      {panel === "key" && <CambiarKey c={c} onListo={() => { setPanel("nada"); onCambio(); }} />}
      {panel === "avisos" && <Avisos c={c} supabaseUrl={supabaseUrl} onCambio={onCambio} />}
      {panel === "eliminar" && <EliminarCuenta c={c} onCancelar={() => setPanel("nada")} onListo={onCambio} />}
      {llaveCompras !== undefined && (
        <div className="mt-4 border-t border-line pt-4 text-sm">
          <Llave titulo={`API key para crear órdenes de compra · ${c.nombre}`} guardada={llaveCompras}
            ayuda="Opcional. La de un usuario de Effi de esta empresa con permiso de crear órdenes de compra. Si no la pones, se usa la API key de esta empresa."
            onGuardar={onGuardarCompras} />
        </div>
      )}
    </div>
  );
}

function EliminarCuenta({ c, onCancelar, onListo }: { c: Cuenta; onCancelar: () => void; onListo: () => void }) {
  const [texto, setTexto] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function eliminar(e: React.FormEvent) {
    e.preventDefault();
    setOcupado(true); setError(null);
    const { error } = await createClient().rpc("app_config_eliminar_cuenta", { p_slug: c.slug, p_confirmar: texto.trim() });
    setOcupado(false);
    if (error) setError(error.message); else onListo();
  }

  return (
    <form onSubmit={eliminar} className="mt-3 rounded-xl border border-red/40 bg-red/5 p-3 text-sm">
      <p className="font-semibold">Eliminar {c.nombre}</p>
      <p className="mt-1 text-muted">
        Se borra la cuenta del panel con todo lo que trajo de Effi ({entero(c.guias)} guías, wallet, novedades, avisos y permisos) y sus llaves guardadas.
        En Effi no se toca nada. No se puede deshacer; si solo quieres que deje de actualizarse, usa Pausar.
      </p>
      <label className="mt-3 grid gap-1 text-xs text-muted">Para confirmar, escribe <span className="font-mono text-text">{c.slug}</span>
        <input value={texto} onChange={(e) => setTexto(e.target.value)} autoComplete="off" spellCheck={false} className="w-64 max-w-full rounded-lg border border-line bg-panel px-2.5 py-1.5 font-mono text-sm text-text outline-none focus:border-red" />
      </label>
      {error && <p className="mt-2 text-red">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={ocupado || texto.trim() !== c.slug} className="rounded-lg bg-red px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40">{ocupado ? "Eliminando…" : "Eliminar cuenta"}</button>
        <button type="button" onClick={onCancelar} disabled={ocupado} className={BOTON}>Cancelar</button>
      </div>
    </form>
  );
}

function CambiarKey({ c, onListo }: { c: Cuenta; onListo: () => void }) {
  const [key, setKey] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setGuardando(true); setError(null);
    const { error } = await createClient().rpc("app_config_guardar_cuenta", {
      p_slug: c.slug, p_nombre: c.nombre, p_tipo: c.tipo, p_pais: c.pais, p_api_key: key,
    });
    setGuardando(false);
    if (error) { setError(error.message); return; }
    setKey("");
    onListo();
  }

  return (
    <form onSubmit={guardar} className="mt-4 space-y-2 border-t border-line pt-4" autoComplete="off">
      <div className="flex items-center gap-2 text-sm font-semibold"><Pencil size={14} /> Cambiar la API key de {c.slug}</div>
      <input type="password" value={key} onChange={(e) => setKey(e.target.value)} required minLength={20} autoComplete="new-password"
        placeholder="Pega aquí la API key nueva" className={`${CAMPO} font-mono`} />
      <ComoSacarKey />
      {error && <p className="text-sm text-red">{error}</p>}
      <button type="submit" disabled={guardando} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">{guardando ? "Guardando…" : "Guardar API key"}</button>
    </form>
  );
}

function Avisos({ c, supabaseUrl, onCambio }: { c: Cuenta; supabaseUrl: string; onCambio: () => void }) {
  const url = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/effi-webhook?cuenta=${c.slug}`;
  const [copiado, setCopiado] = useState(false);
  const [confirmarBorrado, setConfirmarBorrado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agregados, setAgregados] = useState<string[]>([]);
  const pendientes = c.pendientes ?? {};
  const recomendados = eventosDe(c.tipo);
  // Otros eventos de Effi: los que ya tienen secreto, los que ya llegaron, los que llegaron sin secreto y los que el
  // dueño agregó en esta visita.
  const otros = useMemo(() => {
    const todos = new Set([...c.secretos, ...Object.keys(c.ultimos_avisos), ...Object.keys(pendientes), ...agregados]);
    return [...todos].filter((e) => EVENTO_RE.test(e) && !recomendados.includes(e)).sort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.secretos, c.ultimos_avisos, c.pendientes, agregados, c.tipo]);
  const usados = [...recomendados, ...otros].filter((e) => c.ultimos_avisos[e] || pendientes[e]);
  const faltan = c.secretos.length > 0 ? usados.filter((e) => !c.secretos.includes(e)).length + Object.keys(pendientes).filter((e) => !usados.includes(e)).length : 0;

  const copiar = async () => {
    try { await navigator.clipboard.writeText(url); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* sin portapapeles */ }
  };
  async function borrar() {
    setError(null);
    const { error } = await createClient().rpc("app_config_borrar_secretos", { p_cuenta: c.slug });
    setConfirmarBorrado(false);
    if (error) setError(error.message); else onCambio();
  }
  async function quitar(evento: string) {
    setError(null);
    setAgregados((a) => a.filter((e) => e !== evento));
    if (!c.secretos.includes(evento) && !pendientes[evento]) return;
    const { error } = await createClient().rpc("app_config_quitar_evento", { p_cuenta: c.slug, p_evento: evento });
    if (error) setError(error.message); else onCambio();
  }

  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4 text-sm">
      <div>
        <div className="font-semibold">Avisos en vivo (webhooks)</div>
        <p className="text-xs text-muted mt-0.5">
          Es opcional: sin esto el panel se actualiza solo cada minuto. Con esto, Effi avisa al instante cuando una guía cambia de estado, se anula o tiene una novedad.
        </p>
      </div>
      <ol className="list-decimal space-y-2 pl-5">
        <li>En Effi entra a <b>Integraciones → Webhooks → Crear</b>.</li>
        <li>
          En <b>URL</b> pega esta dirección (plataforma destino: <b>Otra</b>, sin cabeceras adicionales):
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-blue-2 break-all">{url}</span>
            <button onClick={copiar} className={BOTON}>{copiado ? <Check size={14} /> : <Copy size={14} />} {copiado ? "Copiada" : "Copiar"}</button>
          </div>
        </li>
        <li>Crea un webhook por cada evento que quieras recibir, todos con la misma dirección. Sirve <b>cualquier evento de Effi</b>, no solo los recomendados.</li>
        <li>Al guardar cada uno, Effi muestra un <b>secreto</b> una sola vez: pégalo aquí, en la fila de ese evento.</li>
      </ol>
      {faltan > 0 && (
        <p className="rounded-lg border border-amber/40 bg-amber/[0.06] px-3 py-2 text-xs">
          Hay {faltan} {faltan === 1 ? "evento que está llegando sin secreto" : "eventos que están llegando sin secreto"}. Mientras falte, esos avisos se rechazan: pega el secreto de cada webhook que hayas creado en Effi.
        </p>
      )}

      <div>
        <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Recomendados para este panel</div>
        <div className="divide-y divide-line rounded-xl border border-line">
          {recomendados.map((e) => (
            <FilaEvento key={e} cuenta={c.slug} evento={e} guardado={c.secretos.includes(e)} ultimo={c.ultimos_avisos[e]} pendiente={pendientes[e]} onListo={onCambio} />
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Otros eventos de Effi</div>
        <p className="mb-2 text-xs text-muted">
          Clientes, artículos, facturas, inventario, contabilidad y los demás. El panel los recibe y comprueba su firma; solo los de guías, novedades, wallet, ventas y compras cambian los datos que ves aquí. Si creas en Effi un webhook de un evento que no está en la lista, aparecerá aquí solo cuando llegue su primer aviso.
        </p>
        {otros.length > 0 && (
          <div className="mb-2 divide-y divide-line rounded-xl border border-line">
            {otros.map((e) => (
              <FilaEvento key={e} cuenta={c.slug} evento={e} guardado={c.secretos.includes(e)} ultimo={c.ultimos_avisos[e]} pendiente={pendientes[e]}
                onListo={onCambio} onQuitar={() => quitar(e)} abiertoAlInicio={agregados.includes(e) && !c.secretos.includes(e)} />
            ))}
          </div>
        )}
        <AgregarEvento existentes={[...recomendados, ...otros]} onAgregar={(e) => setAgregados((a) => [...a, e])} />
      </div>

      {error && <p className="text-sm text-red">{error}</p>}
      {c.secretos.length > 0 && (
        confirmarBorrado ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span>¿Borrar los {c.secretos.length} secretos de esta cuenta? Los avisos seguirán llegando, pero sin comprobar la firma de Effi.</span>
            <button onClick={borrar} className="rounded-full border border-red/50 px-3 py-1.5 font-semibold text-red">Sí, borrar</button>
            <button onClick={() => setConfirmarBorrado(false)} className={BOTON}>No</button>
          </div>
        ) : (
          <button onClick={() => setConfirmarBorrado(true)} className="text-xs text-muted underline hover:text-text">Borrar todos los secretos</button>
        )
      )}
    </div>
  );
}

// Agregar un evento de Effi que no está en la lista: se elige sobre qué (recurso) y qué pasó (acción), o se escribe
// el código tal como lo muestra Effi.
function AgregarEvento({ existentes, onAgregar }: { existentes: string[]; onAgregar: (evento: string) => void }) {
  const [abierto, setAbierto] = useState(false);
  const [recurso, setRecurso] = useState("cliente");
  const [accion, setAccion] = useState("crear");
  const [codigo, setCodigo] = useState("");
  const evento = (codigo.trim().toLowerCase() || `${recurso}.${accion}`);
  const valido = EVENTO_RE.test(evento);
  const repetido = existentes.includes(evento);

  if (!abierto) {
    return <button onClick={() => setAbierto(true)} className={BOTON}><Plus size={14} /> Agregar otro evento de Effi</button>;
  }
  return (
    <div className="rounded-xl border border-blue/40 bg-blue/[0.04] p-3 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs text-muted">¿Sobre qué quieres que avise?
          <select value={recurso} onChange={(e) => { setRecurso(e.target.value); setCodigo(""); }} className={`${CAMPO} mt-1 text-text`}>
            {Object.entries(RECURSOS_EFFI).sort((a, b) => a[1].localeCompare(b[1], "es")).map(([k, v]) => <option key={k} value={k}>{v[0].toUpperCase() + v.slice(1)}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted">¿Cuándo?
          <select value={accion} onChange={(e) => { setAccion(e.target.value); setCodigo(""); }} className={`${CAMPO} mt-1 text-text`}>
            {Object.entries(ACCIONES_EFFI).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-xs text-muted">O escribe el código del evento tal como lo muestra Effi (opcional)
        <input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="por ejemplo: factura_v.crear" className={`${CAMPO} mt-1 font-mono text-text`} />
      </label>
      <p className="text-xs text-muted">
        Se agregará <span className="font-mono text-text">{evento}</span>
        {!valido && <span className="text-red"> · El código lleva minúsculas, guiones bajos y un punto (recurso.acción).</span>}
        {valido && repetido && <span className="text-red"> · Ese evento ya está en la lista.</span>}
      </p>
      <div className="flex flex-wrap gap-2">
        <button disabled={!valido || repetido} onClick={() => { onAgregar(evento); setAbierto(false); setCodigo(""); }} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">Agregar a la lista</button>
        <button onClick={() => setAbierto(false)} className={BOTON}>Cancelar</button>
      </div>
    </div>
  );
}

function FilaEvento({ cuenta, evento, guardado, ultimo, pendiente, onListo, onQuitar, abiertoAlInicio = false }: {
  cuenta: string; evento: string; guardado: boolean; ultimo?: string; pendiente?: string; onListo: () => void; onQuitar?: () => void; abiertoAlInicio?: boolean;
}) {
  const [abierto, setAbierto] = useState(abiertoAlInicio);
  const [secreto, setSecreto] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setGuardando(true); setError(null);
    const { error } = await createClient().rpc("app_config_guardar_secreto", { p_cuenta: cuenta, p_evento: evento, p_secreto: secreto });
    setGuardando(false);
    if (error) { setError(error.message); return; }
    setSecreto(""); setAbierto(false);
    onListo();
  }

  return (
    <div className="px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div>{nombreEvento(evento)}</div>
          <div className="text-xs text-muted">
            <span className="font-mono">{evento}</span>
            {ultimo ? ` · último aviso ${haceCuanto(ultimo)}` : pendiente ? "" : " · aún no ha llegado ningún aviso"}
            {!refrescaPanel(evento) && " · se recibe, pero no cambia los datos del panel"}
          </div>
          {pendiente && !guardado && <div className="text-xs text-amber">Effi ya está enviando este evento ({haceCuanto(pendiente)}), pero falta su secreto: pégalo para aceptarlo.</div>}
        </div>
        <div className="flex items-center gap-2">
          {guardado && <span className="inline-flex items-center gap-1 text-xs text-green"><Check size={14} /> Secreto guardado</span>}
          <button onClick={() => setAbierto(!abierto)} className={BOTON}>{abierto ? "Cerrar" : guardado ? "Cambiar secreto" : "Pegar secreto"}</button>
          {onQuitar && <button onClick={onQuitar} className={BOTON} title="Quitar este evento de la lista y borrar su secreto">Quitar</button>}
        </div>
      </div>
      {abierto && (
        <form onSubmit={guardar} className="mt-2 flex flex-wrap items-center gap-2" autoComplete="off">
          <input type="password" value={secreto} onChange={(e) => setSecreto(e.target.value)} required minLength={32} autoComplete="new-password"
            placeholder="Secreto del webhook (64 caracteres)" className={`${CAMPO} flex-1 min-w-52 font-mono`} />
          <button type="submit" disabled={guardando} className="btn-primary px-4 py-2 text-sm disabled:opacity-50">{guardando ? "Guardando…" : "Guardar secreto"}</button>
          {error && <p className="w-full text-sm text-red">{error}</p>}
        </form>
      )}
    </div>
  );
}

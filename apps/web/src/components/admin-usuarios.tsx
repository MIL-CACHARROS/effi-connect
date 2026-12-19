"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, IdCard, Link2, Pencil, Plus, Search, ShieldCheck, Trash2, UserPlus, Users, CopyPlus } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { haceCuanto } from "@/lib/formato";
import { infoCuenta } from "@/lib/paises";
import { MODULOS, ROLES, type Rol } from "@/lib/modulos";
import { llamar } from "@/components/orden-por-foto";

// Administración de usuarios (solo el dueño), con una ficha como la de Effi pero todo dentro del panel:
// 1. «Crear usuario»: el dueño escribe correo, clave inicial, documento, nombres, apellidos y celular, elige un perfil
//    (módulos ya marcados), las empresas y la sucursal principal. La persona queda activa al instante.
// 2. Perfiles del panel: nombre + módulos; el dueño los crea, cambia o borra.
// 3. Lista con búsqueda (nombre, documento, correo, perfil, empresa, estado), último acceso, Modificar, Duplicar e
//    Inactivar/Activar. El link de registro sigue: quien se registra queda pendiente hasta que el dueño lo apruebe.
// Las confirmaciones van en la misma pantalla (el navegador de la app bloquea las ventanas de confirmación).

type Permiso = { cuenta: string; modulos: string[]; sucursales?: number[]; sucursal_principal?: number | null };
type UsuarioAdmin = {
  user_id: string; email: string; nombre: string | null; cedula: string | null; rol: Rol; activo: boolean; sociedades: string[];
  nombres?: string | null; apellidos?: string | null; tipo_doc?: string | null; celular?: string | null; perfil?: string | null; ips?: string[];
  creado_en: string; aprobado_por: string | null; aprobado_en: string | null; ultimo_ingreso: string | null; permisos: Permiso[];
};
type Cuenta = { slug: string; nombre: string; tipo: "tienda" | "proveeduria"; pais: string; sociedad: string; empresa_id?: number | null };
type Sociedad = { nombre: string; tipo: "tiendas" | "proveeduria" };
type Perfil = { nombre: string; detalle: string | null; modulos: string[] };
export type DatosAdmin = { usuarios: UsuarioAdmin[]; cuentas: Cuenta[]; sociedades: Sociedad[]; perfiles?: Perfil[] };
type RolAprobado = "socio" | "empleado" | "proveedor";
type Modo = "crear" | "duplicar" | "modificar" | "aprobar";

const ETIQUETA_ROL: Record<Rol, { texto: string; color: string }> = {
  owner: { texto: "Dueño", color: "var(--blue-2)" },
  socio: { texto: "Socio", color: "#b48cff" },
  empleado: { texto: "Empleado", color: "var(--green)" },
  proveedor: { texto: "Proveeduría", color: "var(--amber)" },
  pendiente: { texto: "Pendiente", color: "var(--amber)" },
  rechazado: { texto: "Rechazado", color: "var(--red)" },
};
const TIPOS_DOC = [
  { id: "CC", nombre: "Cédula de ciudadanía (CC)" },
  { id: "CE", nombre: "Cédula de extranjería (CE)" },
  { id: "TI", nombre: "Tarjeta de identidad (TI)" },
  { id: "PA", nombre: "Pasaporte (PA)" },
  { id: "PPT", nombre: "Permiso por protección temporal (PPT)" },
  { id: "NIT", nombre: "NIT" },
];
const bandera = (slug: string) => infoCuenta(slug)?.bandera ?? "🏳️";
const nombreCuenta = (c: Cuenta) => `${c.nombre}${c.empresa_id ? ` · ID ${c.empresa_id}` : ""}`;
const nombreModulo = (m: string) => MODULOS.find((x) => x.id === m)?.nombre ?? m;
const CAMPO = "w-full rounded-xl border border-line bg-panel px-3 py-2 text-sm outline-none focus:border-blue";
const ETIQUETA = "grid gap-1 text-xs font-semibold text-muted";
const chip = (on: boolean) =>
  `rounded-xl border px-3 py-2 text-left text-xs transition-colors ${on ? "border-blue bg-blue/25 text-text ring-2 ring-blue/40" : "border-line text-muted opacity-70 hover:opacity-100 hover:text-text"}`;
const alternar = <T,>(xs: T[], x: T) => (xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x]);

export function AdminUsuarios({ datos, yo }: { datos: DatosAdmin; yo: string }) {
  const router = useRouter();
  const perfiles = datos.perfiles ?? [];
  const [ficha, setFicha] = useState<{ modo: Modo; u?: UsuarioAdmin } | null>(null);
  const [texto, setTexto] = useState("");
  const [fPerfil, setFPerfil] = useState("");
  const [fCuenta, setFCuenta] = useState("");
  const [fEstado, setFEstado] = useState<"activos" | "inactivos" | "todos">("activos");
  const listo = () => { setFicha(null); router.refresh(); };

  const pendientes = datos.usuarios.filter((u) => u.rol === "pendiente");
  const resto = datos.usuarios.filter((u) => u.rol !== "pendiente");
  const vistos = useMemo(() => {
    const q = texto.trim().toLowerCase();
    return resto.filter((u) => {
      if (fEstado === "activos" && (!u.activo || u.rol === "rechazado")) return false;
      if (fEstado === "inactivos" && u.activo && u.rol !== "rechazado") return false;
      if (fPerfil && (u.perfil ?? "") !== fPerfil) return false;
      if (fCuenta && !u.permisos.some((p) => p.cuenta === fCuenta)) return false;
      if (!q) return true;
      return [u.nombre, u.nombres, u.apellidos, u.cedula, u.email, u.celular, u.perfil].some((v) => (v ?? "").toLowerCase().includes(q));
    });
  }, [resto, texto, fPerfil, fCuenta, fEstado]);

  return (
    <div className="space-y-4">
      {/* Crear */}
      <div className="card p-5 flex flex-wrap items-center gap-4" style={{ background: "linear-gradient(90deg, rgb(215 25 32 / 0.10), transparent)" }}>
        <div className="flex size-11 items-center justify-center rounded-xl bg-red/15 text-red"><UserPlus size={20} /></div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Crear usuario</div>
          <div className="text-xs text-muted">Escribe sus datos, elige su perfil, la empresa y la sucursal principal. Entra con su correo y la clave que tú le entregues.</div>
        </div>
        <button onClick={() => setFicha({ modo: "crear" })} className="btn-primary inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold">
          <Plus size={16} /> Crear usuario
        </button>
      </div>
      {ficha && (ficha.modo === "crear" || ficha.modo === "duplicar") && (
        <section className="card border-2 border-red/40 p-4">
          <Ficha modo={ficha.modo} u={ficha.u} datos={datos} onListo={listo} onCancelar={() => setFicha(null)} />
        </section>
      )}

      <PerfilesPanel perfiles={perfiles} onCambio={() => router.refresh()} />

      {/* Solicitudes del link de registro */}
      {pendientes.length > 0 && (
        <section className="card p-4">
          <div className="mb-3 flex items-center gap-2">
            <UserPlus size={18} className="text-amber" />
            <span className="font-display text-lg font-semibold">Solicitudes por aprobar</span>
            <span className="rounded-full bg-amber/15 px-2 py-0.5 text-xs font-semibold text-amber">{pendientes.length}</span>
          </div>
          <div className="space-y-3">
            {pendientes.map((u) => (
              <div key={u.user_id} className="rounded-2xl border border-amber/30 bg-amber/[0.04] p-4">
                <Persona u={u} />
                <Ficha modo="aprobar" u={u} datos={datos} onListo={listo} />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Usuarios */}
      <section className="card p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Users size={18} className="text-blue-2" />
          <span className="font-display text-lg font-semibold">Usuarios</span>
          <span className="rounded-full bg-tint/5 px-2 py-0.5 text-xs text-muted">{vistos.length} de {resto.length}</span>
        </div>
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Buscar nombre, documento o correo" className={`${CAMPO} pl-8`} aria-label="Buscar" />
          </label>
          <select value={fPerfil} onChange={(e) => setFPerfil(e.target.value)} className={CAMPO} aria-label="Perfil">
            <option value="">Todos los perfiles</option>
            {perfiles.map((p) => <option key={p.nombre} value={p.nombre}>{p.nombre}</option>)}
          </select>
          <select value={fCuenta} onChange={(e) => setFCuenta(e.target.value)} className={CAMPO} aria-label="Empresa">
            <option value="">Todas las empresas</option>
            {datos.cuentas.map((c) => <option key={c.slug} value={c.slug}>{nombreCuenta(c)}</option>)}
          </select>
          <select value={fEstado} onChange={(e) => setFEstado(e.target.value as typeof fEstado)} className={CAMPO} aria-label="Estado">
            <option value="activos">Activos</option>
            <option value="inactivos">Inactivos</option>
            <option value="todos">Todos</option>
          </select>
        </div>
        <div className="divide-y divide-line">
          {vistos.map((u) => (
            <div key={u.user_id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <Persona u={u} />
                <div className="flex flex-wrap items-center gap-2">
                  {u.user_id !== yo && u.rol !== "owner" && (
                    <>
                      <button onClick={() => setFicha(ficha?.modo === "modificar" && ficha.u?.user_id === u.user_id ? null : { modo: "modificar", u })}
                        className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-xs font-semibold text-muted hover:text-text">
                        <Pencil size={12} /> {ficha?.modo === "modificar" && ficha.u?.user_id === u.user_id ? "Cerrar" : u.rol === "rechazado" ? "Aprobar" : "Modificar"}
                      </button>
                      <button onClick={() => { setFicha({ modo: "duplicar", u }); window.scrollTo({ top: 0, behavior: "smooth" }); }}
                        className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-xs font-semibold text-muted hover:text-text">
                        <CopyPlus size={12} /> Duplicar
                      </button>
                      {u.rol !== "rechazado" && <BotonActivo u={u} onListo={() => router.refresh()} />}
                    </>
                  )}
                </div>
              </div>
              <Acceso u={u} cuentas={datos.cuentas} />
              {ficha?.modo === "modificar" && ficha.u?.user_id === u.user_id && (
                <Ficha modo="modificar" u={u} datos={datos} onListo={listo} onCancelar={() => setFicha(null)} />
              )}
            </div>
          ))}
          {!vistos.length && <p className="py-3 text-sm text-muted">No hay usuarios con esa búsqueda.</p>}
        </div>
      </section>

      <LinkRegistro />
    </div>
  );
}

function LinkRegistro() {
  const [link, setLink] = useState("/registro");
  const [copiado, setCopiado] = useState(false);
  const [verManual, setVerManual] = useState(false);
  useEffect(() => setLink(`${window.location.origin}/registro`), []);
  const copiar = async () => {
    try { await navigator.clipboard.writeText(link); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* sin portapapeles */ }
  };
  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Link2 size={18} className="text-blue-2" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-sm">Otra forma: link de registro</div>
          <div className="text-xs text-muted">La persona se registra sola y queda en «Solicitudes por aprobar» hasta que tú le des acceso.</div>
          <div className="mt-1 font-mono text-xs text-blue-2 break-all">{link}</div>
        </div>
        <button onClick={copiar} className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text">
          {copiado ? <Check size={14} /> : <Copy size={14} />} {copiado ? "Copiado" : "Copiar link"}
        </button>
      </div>
      <button onClick={() => setVerManual(!verManual)} className="flex w-full items-center justify-between border-t border-line pt-3 text-left">
        <span className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16} className="text-green" /> Cómo funcionan los usuarios</span>
        <span className="text-xs text-muted">{verManual ? "Ocultar" : "Ver"}</span>
      </button>
      {verManual && <Manual />}
    </div>
  );
}

function Persona({ u }: { u: UsuarioAdmin }) {
  const r = ETIQUETA_ROL[u.rol];
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{u.nombre ?? u.email}</span>
        {u.perfil && u.rol !== "owner" ? (
          <span className="rounded-full bg-red/10 px-2 py-0.5 text-[11px] font-semibold text-red">{u.perfil}</span>
        ) : (
          <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ color: r.color, background: "rgba(127,127,127,.10)" }}>{r.texto}</span>
        )}
        {!u.activo && <span className="rounded-full bg-red/15 px-2 py-0.5 text-[11px] font-semibold text-red">Inactivo</span>}
        {(u.ips ?? []).length > 0 && u.rol !== "owner" && <span className="rounded-full bg-amber/15 px-2 py-0.5 text-[11px] font-semibold text-amber" title={(u.ips ?? []).join(", ")}>Solo desde IP de la tienda</span>}
      </div>
      <div className="mt-0.5 text-xs text-muted">
        {u.email}{u.cedula ? ` · ${u.tipo_doc ?? "CC"} ${u.cedula}` : ""}{u.celular ? ` · ${u.celular}` : ""}
        {u.ultimo_ingreso ? ` · último acceso ${haceCuanto(u.ultimo_ingreso)}` : " · nunca ha entrado"}
      </div>
    </div>
  );
}

// Resumen del acceso actual: sociedades (socio) o empresas + módulos (empleado / proveeduría).
function Acceso({ u, cuentas }: { u: UsuarioAdmin; cuentas: Cuenta[] }) {
  if (u.rol === "owner") return <div className="mt-1.5 text-xs text-muted">Ve todo y administra los usuarios.</div>;
  if (u.rol === "socio") {
    return (
      <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
        {u.sociedades.map((s) => (
          <span key={s} className="rounded-full border border-line px-2 py-0.5">
            {s} · {cuentas.filter((c) => c.sociedad === s).map((c) => bandera(c.slug)).join(" ") || "sin tiendas conectadas"}
          </span>
        ))}
        <span className="text-muted">· todos los módulos</span>
      </div>
    );
  }
  if (!u.permisos.length) return null;
  const mods = [...new Set(u.permisos.flatMap((p) => p.modulos))];
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
      {u.permisos.map((p) => {
        const c = cuentas.find((x) => x.slug === p.cuenta);
        return (
          <span key={p.cuenta} className="rounded-full border border-line px-2 py-0.5">
            {bandera(p.cuenta)} {c ? nombreCuenta(c) : p.cuenta}
            {p.sucursales?.length ? ` · ${p.sucursales.length === 1 ? "1 sucursal" : `${p.sucursales.length} sucursales`}` : ""}
          </span>
        );
      })}
      <span className="text-muted">· {mods.map(nombreModulo).join(", ")}</span>
    </div>
  );
}

// Ficha del usuario: crear, duplicar (copia perfil, empresas, sucursales y módulos; no los datos personales),
// modificar o aprobar una solicitud del link.
function Ficha({ modo, u, datos, onListo, onCancelar }: {
  modo: Modo; u?: UsuarioAdmin; datos: DatosAdmin; onListo: () => void; onCancelar?: () => void;
}) {
  const { cuentas, sociedades: listaSociedades } = datos;
  const perfiles = datos.perfiles ?? [];
  const nueva = modo === "crear" || modo === "duplicar";
  const personal = modo === "modificar" || modo === "aprobar";
  const base = u;
  const [email, setEmail] = useState("");
  const [clave, setClave] = useState("");
  const [clave2, setClave2] = useState("");
  const [tipoDoc, setTipoDoc] = useState(personal ? base?.tipo_doc ?? "CC" : "CC");
  const [cedula, setCedula] = useState(personal ? base?.cedula ?? "" : "");
  const [nombres, setNombres] = useState(personal ? base?.nombres ?? (base?.apellidos ? "" : base?.nombre ?? "") : "");
  const [apellidos, setApellidos] = useState(personal ? base?.apellidos ?? "" : "");
  const [celular, setCelular] = useState(personal ? base?.celular ?? "" : "");

  const inicialRol: RolAprobado = base?.rol === "socio" || base?.rol === "proveedor" ? base.rol : "empleado";
  const [rol, setRol] = useState<RolAprobado>(inicialRol);
  const [otroAcceso, setOtroAcceso] = useState(inicialRol !== "empleado");
  const [perfil, setPerfil] = useState(base?.perfil ?? "");
  const [sociedades, setSociedades] = useState<string[]>(base?.sociedades ?? []);
  const tiendas = cuentas.filter((c) => c.tipo === "tienda");
  const [sel, setSel] = useState<string[]>(base ? base.permisos.map((p) => p.cuenta) : tiendas.length === 1 ? [tiendas[0].slug] : []);
  const [modulos, setModulos] = useState<string[]>(base ? [...new Set(base.permisos.flatMap((p) => p.modulos))] : []);
  const [sucs, setSucs] = useState<Record<string, number[]>>(Object.fromEntries((base?.permisos ?? []).map((p) => [p.cuenta, p.sucursales ?? []])));
  const [principal, setPrincipal] = useState<Record<string, number | null>>(Object.fromEntries((base?.permisos ?? []).map((p) => [p.cuenta, p.sucursal_principal ?? null])));
  const [restringir, setRestringir] = useState((base?.ips ?? []).length > 0);
  const [ips, setIps] = useState((base?.ips ?? []).join("\n"));
  const [leyendoIp, setLeyendoIp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [rechazar, setRechazar] = useState(false);
  const listaIps = ips.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  async function miIp() {
    setLeyendoIp(true);
    try {
      const r = await fetch("/api/mi-ip", { cache: "no-store" });
      const j = await r.json();
      if (j.ip && !listaIps.includes(j.ip)) setIps([...listaIps, j.ip].join("\n"));
    } catch { setError("No se pudo leer la IP de este internet. Intenta de nuevo."); }
    setLeyendoIp(false);
  }

  const tipo = rol === "proveedor" ? "proveeduria" : "tienda";
  const porSociedad = useMemo(() => {
    const m = new Map<string, Cuenta[]>();
    for (const c of cuentas.filter((x) => x.tipo === tipo)) m.set(c.sociedad, [...(m.get(c.sociedad) ?? []), c]);
    return [...m.entries()];
  }, [cuentas, tipo]);
  const todasSociedades = listaSociedades.filter((s) => s.tipo === "tiendas").map((s) => s.nombre);
  const elegidas = sel.filter((s) => cuentas.find((c) => c.slug === s)?.tipo === tipo);
  const conSucursales = modulos.includes("compras") || modulos.includes("inventario") || modulos.includes("asistente");

  function elegirPerfil(nombre: string) {
    setPerfil(nombre);
    const p = perfiles.find((x) => x.nombre === nombre);
    if (p) setModulos(p.modulos.filter((m) => MODULOS.some((x) => x.id === m)));
  }

  async function guardar() {
    setError(null);
    if (nueva) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) return setError("Escribe un correo válido.");
      if (clave.length < 8 || /\s/.test(clave)) return setError("La clave debe tener mínimo 8 caracteres y sin espacios.");
      if (clave !== clave2) return setError("La clave y su confirmación no coinciden.");
    }
    if (!nombres.trim() || !apellidos.trim()) return setError("Escribe nombres y apellidos.");
    if (!/^[A-Za-z0-9-]{3,20}$/.test(cedula.replace(/[\s.]/g, ""))) return setError("Escribe el número de documento.");
    const dig = celular.replace(/\D/g, "").length;
    if (dig < 10 || dig > 15) return setError("El celular debe tener entre 10 y 15 números.");
    if (rol !== "socio" && !elegidas.length) return setError("Elige al menos una empresa.");
    if (rol !== "socio" && !modulos.length) return setError("Elige un perfil o marca al menos un módulo.");
    if (rol === "socio" && !sociedades.length) return setError("Elige al menos una sociedad.");
    if (restringir && !listaIps.length) return setError("Escribe la IP autorizada o toca «Usar la IP de donde estoy ahora».");

    setGuardando(true);
    const sb = createClient();
    let id = base?.user_id ?? "";
    if (nueva) {
      const { data } = await sb.auth.getSession();
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/registro`, {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${data.session?.access_token ?? ""}` },
          body: JSON.stringify({ accion: "crear", email: email.trim(), clave, nombres, apellidos, tipo_doc: tipoDoc, cedula: cedula.replace(/[\s.]/g, ""), celular }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok || !j.user_id) { setGuardando(false); return setError(j.mensaje ?? `El servidor respondió ${res.status}`); }
        id = j.user_id;
      } catch {
        setGuardando(false);
        return setError("Se perdió la conexión con el servidor. Intenta de nuevo.");
      }
    }
    const pasos: (() => PromiseLike<{ error: { message: string } | null }>)[] = [
      () => sb.rpc("app_admin_guardar", {
        p_user_id: id, p_rol: rol, p_sociedades: rol === "socio" ? sociedades : [],
        p_cuentas: rol === "socio" ? [] : elegidas, p_modulos: rol === "socio" ? [] : modulos,
      }),
      () => sb.rpc("app_admin_datos", {
        p_user_id: id, p_nombres: nombres, p_apellidos: apellidos, p_tipo_doc: tipoDoc, p_cedula: cedula.replace(/[\s.]/g, ""),
        p_celular: celular, p_perfil: rol === "socio" ? "" : perfil,
      }),
      () => sb.rpc("app_admin_ips", { p_user_id: id, p_ips: restringir ? listaIps : [] }),
      ...(rol === "socio" ? [] : elegidas.flatMap((c) => [
        () => sb.rpc("app_admin_sucursales", { p_user_id: id, p_cuenta: c, p_sucursales: conSucursales ? sucs[c] ?? [] : [] }),
        () => sb.rpc("app_admin_sucursal_principal", { p_user_id: id, p_cuenta: c, p_sucursal: principal[c] ?? 0 }),
      ])),
    ];
    for (const paso of pasos) {
      const { error: e } = await paso();
      if (e) { setGuardando(false); return setError(nueva ? `El usuario se creó, pero falta su acceso: ${e.message}. Búscalo en Solicitudes por aprobar.` : e.message); }
    }
    setGuardando(false);
    onListo();
  }
  async function hacerRechazo() {
    if (!base) return;
    setGuardando(true); setError(null);
    const { error: e } = await createClient().rpc("app_admin_rechazar", { p_user_id: base.user_id });
    setGuardando(false);
    if (e) setError(e.message); else onListo();
  }

  const titulo = modo === "crear" ? "Crear usuario" : modo === "duplicar" ? `Crear usuario igual a ${base?.nombre ?? base?.email}` : modo === "aprobar" ? "Aprobar solicitud" : `Modificar ${base?.nombre ?? base?.email}`;
  return (
    <div className="mt-3 space-y-4 rounded-xl border border-line bg-tint/[0.02] p-3 sm:p-4">
      <div className="font-display text-lg font-semibold flex items-center gap-2"><IdCard size={18} className="text-red" /> {titulo}</div>
      {modo === "duplicar" && <p className="text-xs text-muted">Ya trae el perfil, las empresas, las sucursales y los módulos. Escribe los datos de la persona nueva.</p>}

      <div>
        <div className="mb-2 text-[11px] uppercase tracking-widest font-mono text-muted">1. Datos de la persona</div>
        <div className="grid gap-3 sm:grid-cols-2">
          {nueva && (
            <>
              <label className={`${ETIQUETA} sm:col-span-2`}>Correo electrónico*
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" className={CAMPO} />
              </label>
              <label className={ETIQUETA}>Clave inicial* (mínimo 8, sin espacios)
                <input type="password" value={clave} onChange={(e) => setClave(e.target.value)} autoComplete="new-password" className={CAMPO} />
              </label>
              <label className={ETIQUETA}>Confirmar la clave*
                <input type="password" value={clave2} onChange={(e) => setClave2(e.target.value)} autoComplete="new-password" className={CAMPO} />
              </label>
            </>
          )}
          {!nueva && base && <div className="text-xs text-muted sm:col-span-2">Correo: <b className="text-text">{base.email}</b> (la clave la cambia la persona con «Olvidé mi clave» en la entrada).</div>}
          <label className={ETIQUETA}>Tipo de identificación*
            <select value={tipoDoc} onChange={(e) => setTipoDoc(e.target.value)} className={CAMPO}>
              {TIPOS_DOC.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
            </select>
          </label>
          <label className={ETIQUETA}>Número de identificación*
            <input value={cedula} onChange={(e) => setCedula(e.target.value)} inputMode="numeric" autoComplete="off" className={CAMPO} />
          </label>
          <label className={ETIQUETA}>Nombres completos*
            <input value={nombres} onChange={(e) => setNombres(e.target.value)} autoComplete="off" className={CAMPO} />
          </label>
          <label className={ETIQUETA}>Apellidos completos*
            <input value={apellidos} onChange={(e) => setApellidos(e.target.value)} autoComplete="off" className={CAMPO} />
          </label>
          <label className={ETIQUETA}>Celular / WhatsApp*
            <input value={celular} onChange={(e) => setCelular(e.target.value)} inputMode="tel" placeholder="310 000 0000" autoComplete="off" className={CAMPO} />
          </label>
        </div>
      </div>

      {rol !== "socio" && (
        <div>
          <div className="mb-2 text-[11px] uppercase tracking-widest font-mono text-muted">2. Perfil</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {perfiles.map((p) => (
              <button key={p.nombre} type="button" onClick={() => elegirPerfil(p.nombre)} className={chip(perfil === p.nombre)}>
                <div className="font-semibold text-sm">{perfil === p.nombre ? "✓ " : ""}{p.nombre}</div>
                <div className="mt-0.5">{p.detalle || p.modulos.map(nombreModulo).join(", ")}</div>
              </button>
            ))}
            <button type="button" onClick={() => setPerfil("")} className={chip(perfil === "")}>
              <div className="font-semibold text-sm">{perfil === "" ? "✓ " : ""}Sin perfil</div>
              <div className="mt-0.5">Marcas tú los módulos uno por uno</div>
            </button>
          </div>
        </div>
      )}

      {rol === "socio" ? (
        <div>
          <div className="mb-2 text-[11px] uppercase tracking-widest font-mono text-muted">2. Sociedad(es)</div>
          <div className="grid gap-2 sm:grid-cols-3">
            {todasSociedades.map((s) => (
              <button key={s} type="button" onClick={() => setSociedades(alternar(sociedades, s))} className={chip(sociedades.includes(s))}>
                <div className="font-semibold text-sm">{sociedades.includes(s) ? "✓ " : ""}{s}</div>
                <div className="mt-0.5">{cuentas.filter((c) => c.sociedad === s && c.tipo === "tienda").map((c) => `${bandera(c.slug)} ${c.nombre}`).join(" · ") || "Aún sin empresas conectadas"}</div>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-muted">Ve todos los módulos de esas empresas, y las que se conecten después a su sociedad.</p>
        </div>
      ) : (
        <>
          <div>
            <div className="mb-2 text-[11px] uppercase tracking-widest font-mono text-muted">3. {rol === "proveedor" ? "Cuentas de proveeduría" : "Empresas"} y sucursal principal</div>
            {porSociedad.length ? (
              <div className="flex flex-wrap gap-2">
                {porSociedad.flatMap(([, cs]) => cs).map((c) => (
                  <button key={c.slug} type="button" onClick={() => setSel(alternar(sel, c.slug))} className={chip(sel.includes(c.slug))}>
                    <span className="font-semibold">{sel.includes(c.slug) ? "✓ " : ""}{bandera(c.slug)} {nombreCuenta(c)}</span>
                  </button>
                ))}
              </div>
            ) : <p className="text-xs text-amber">Todavía no hay empresas conectadas.</p>}
            {elegidas.map((slug) => (
              <SucursalesCuenta key={slug} cuenta={cuentas.find((c) => c.slug === slug)!} elegidas={sucs[slug] ?? []} limitar={conSucursales}
                principal={principal[slug] ?? null} onPrincipal={(n) => setPrincipal((m) => ({ ...m, [slug]: n }))}
                onCambio={(xs) => setSucs((m) => ({ ...m, [slug]: xs }))} />
            ))}
          </div>
          <div>
            <div className="mb-2 text-[11px] uppercase tracking-widest font-mono text-muted">4. Lo que puede ver y usar {perfil && <span className="normal-case tracking-normal">(del perfil {perfil}; puedes ajustarlo)</span>}</div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {MODULOS.map((m) => (
                <button key={m.id} type="button" onClick={() => setModulos(alternar(modulos, m.id))} className={chip(modulos.includes(m.id))}>
                  <div className="font-semibold">{modulos.includes(m.id) ? "✓ " : ""}{m.nombre}</div>
                  <div className="mt-0.5">{m.detalle}</div>
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-muted">Solo ve y usa lo que esté marcado. Las demás pantallas no le aparecen y, si abre su dirección, el panel no lo deja entrar.</p>
          </div>
        </>
      )}

      <div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={restringir} onChange={(e) => setRestringir(e.target.checked)} className="size-4 accent-[#d71920]" />
          Restringir acceso por dirección IP
        </label>
        <p className="mt-1 text-[11px] text-muted">Solo podrá entrar desde el internet de la tienda (wifi o cable). Con datos del celular u otra red el panel no lo deja entrar.</p>
        {restringir && (
          <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-start">
            <label className={ETIQUETA}>IP autorizada (una por línea; puedes poner varias tiendas)*
              <textarea value={ips} onChange={(e) => setIps(e.target.value)} rows={2} placeholder="181.50.120.33" spellCheck={false} className={`${CAMPO} font-mono`} />
            </label>
            <button type="button" onClick={miIp} disabled={leyendoIp} className="mt-5 rounded-full border border-line px-3 py-2 text-xs font-semibold text-muted hover:text-text disabled:opacity-60">
              {leyendoIp ? "Leyendo…" : "Usar la IP de donde estoy ahora"}
            </button>
            <p className="text-[11px] text-amber sm:col-span-2">Toca el botón estando conectado al internet de la tienda. Si el internet no tiene IP fija, puede cambiar (por ejemplo al reiniciar el módem): ese día la persona verá su IP nueva en pantalla y tú la actualizas aquí.</p>
          </div>
        )}
      </div>

      <div>
        <button type="button" onClick={() => setOtroAcceso(!otroAcceso)} className="text-xs text-muted underline">
          {otroAcceso ? "Ocultar otros tipos de acceso" : "Otro tipo de acceso (socio o proveeduría)"}
        </button>
        {otroAcceso && (
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {(Object.keys(ROLES) as RolAprobado[]).map((r) => (
              <button key={r} type="button" onClick={() => setRol(r)} className={chip(rol === r)}>
                <div className="font-semibold text-sm">{ROLES[r].nombre}</div>
                <div className="mt-0.5">{ROLES[r].detalle}</div>
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p className="text-sm text-red">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={guardar} disabled={guardando} className="btn-primary rounded-full px-5 py-2 text-sm font-bold disabled:opacity-60">
          {guardando ? "Guardando…" : nueva ? "Crear usuario" : modo === "aprobar" ? "Aprobar y dar acceso" : "Guardar cambios"}
        </button>
        {onCancelar && <button onClick={onCancelar} disabled={guardando} className="rounded-full border border-line px-4 py-2 text-sm text-muted hover:text-text">Cancelar</button>}
        {modo === "aprobar" && (rechazar ? (
          <>
            <span className="text-xs text-muted">¿Rechazar esta solicitud?</span>
            <button onClick={hacerRechazo} disabled={guardando} className="rounded-full bg-red px-4 py-2 text-sm font-bold text-white">Sí, rechazar</button>
            <button onClick={() => setRechazar(false)} className="rounded-full border border-line px-4 py-2 text-sm text-muted hover:text-text">No</button>
          </>
        ) : (
          <button onClick={() => setRechazar(true)} className="rounded-full border border-red/40 px-4 py-2 text-sm font-semibold text-red hover:bg-red/10">Rechazar</button>
        ))}
      </div>
    </div>
  );
}

// Perfiles del panel: nombre + módulos ya marcados. Al crear un usuario se elige uno y sus módulos quedan marcados.
function PerfilesPanel({ perfiles, onCambio }: { perfiles: Perfil[]; onCambio: () => void }) {
  const [abierto, setAbierto] = useState(false);
  const [editando, setEditando] = useState<string | null>(null); // nombre, o "" para uno nuevo
  return (
    <section className="card p-4">
      <button onClick={() => setAbierto(!abierto)} className="flex w-full items-center justify-between text-left">
        <span className="flex items-center gap-2 font-display text-lg font-semibold"><IdCard size={18} className="text-red" /> Perfiles
          <span className="rounded-full bg-tint/5 px-2 py-0.5 text-xs text-muted font-sans">{perfiles.length}</span></span>
        <span className="text-xs text-muted">{abierto ? "Ocultar" : "Ver y cambiar"}</span>
      </button>
      {abierto && (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-muted">Cada perfil trae ya marcado lo que puede usar la persona. Si cambias un perfil, los usuarios que ya lo tienen no cambian: ábrelos con Modificar.</p>
          {perfiles.map((p) => editando === p.nombre ? (
            <EditorPerfil key={p.nombre} p={p} onListo={() => { setEditando(null); onCambio(); }} onCancelar={() => setEditando(null)} />
          ) : (
            <div key={p.nombre} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2">
              <div className="min-w-0">
                <div className="font-semibold text-sm">{p.nombre}</div>
                <div className="text-xs text-muted">{p.modulos.map(nombreModulo).join(", ")}</div>
              </div>
              <button onClick={() => setEditando(p.nombre)} className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-xs font-semibold text-muted hover:text-text"><Pencil size={12} /> Cambiar</button>
            </div>
          ))}
          {editando === "" ? (
            <EditorPerfil onListo={() => { setEditando(null); onCambio(); }} onCancelar={() => setEditando(null)} />
          ) : (
            <button onClick={() => setEditando("")} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text"><Plus size={14} /> Nuevo perfil</button>
          )}
        </div>
      )}
    </section>
  );
}

function EditorPerfil({ p, onListo, onCancelar }: { p?: Perfil; onListo: () => void; onCancelar: () => void }) {
  const [nombre, setNombre] = useState(p?.nombre ?? "");
  const [detalle, setDetalle] = useState(p?.detalle ?? "");
  const [modulos, setModulos] = useState<string[]>(p?.modulos ?? []);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [borrar, setBorrar] = useState(false);
  async function guardar() {
    setOcupado(true); setError(null);
    const { error: e } = await createClient().rpc("app_perfil_guardar", { p_nombre: nombre, p_anterior: p?.nombre ?? null, p_detalle: detalle, p_modulos: modulos });
    setOcupado(false);
    if (e) setError(e.message); else onListo();
  }
  async function quitar() {
    if (!p) return;
    setOcupado(true); setError(null);
    const { error: e } = await createClient().rpc("app_perfil_borrar", { p_nombre: p.nombre });
    setOcupado(false);
    if (e) setError(e.message); else onListo();
  }
  return (
    <div className="space-y-3 rounded-xl border border-blue/40 bg-blue/[0.04] p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={ETIQUETA}>Nombre del perfil<input value={nombre} onChange={(e) => setNombre(e.target.value)} className={CAMPO} /></label>
        <label className={ETIQUETA}>Para qué es (opcional)<input value={detalle} onChange={(e) => setDetalle(e.target.value)} className={CAMPO} /></label>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {MODULOS.map((m) => (
          <button key={m.id} type="button" onClick={() => setModulos(alternar(modulos, m.id))} className={chip(modulos.includes(m.id))}>
            <div className="font-semibold">{modulos.includes(m.id) ? "✓ " : ""}{m.nombre}</div>
          </button>
        ))}
      </div>
      {error && <p className="text-sm text-red">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={guardar} disabled={ocupado} className="btn-primary rounded-full px-4 py-1.5 text-sm font-semibold disabled:opacity-60">Guardar perfil</button>
        <button onClick={onCancelar} className="rounded-full border border-line px-4 py-1.5 text-sm text-muted hover:text-text">Cancelar</button>
        {p && (borrar ? (
          <>
            <span className="text-xs text-muted">¿Borrar el perfil {p.nombre}? Los usuarios que lo tienen conservan su acceso.</span>
            <button onClick={quitar} disabled={ocupado} className="rounded-full bg-red px-3 py-1.5 text-sm font-bold text-white">Sí, borrar</button>
            <button onClick={() => setBorrar(false)} className="rounded-full border border-line px-3 py-1.5 text-sm text-muted">No</button>
          </>
        ) : (
          <button onClick={() => setBorrar(true)} className="inline-flex items-center gap-1 rounded-full border border-red/40 px-3 py-1.5 text-sm font-semibold text-red hover:bg-red/10"><Trash2 size={14} /> Borrar</button>
        ))}
      </div>
    </div>
  );
}

// Sucursales de Effi de una empresa: se leen de Effi al abrir la ficha. Sucursal principal y, con Compras, Inventario
// o Asistente, a cuáles más tiene permiso (sin marcar = todas).
function SucursalesCuenta({ cuenta, elegidas, limitar, principal, onPrincipal, onCambio }: {
  cuenta: Cuenta; elegidas: number[]; limitar: boolean; principal: number | null; onPrincipal: (n: number | null) => void; onCambio: (xs: number[]) => void;
}) {
  const [lista, setLista] = useState<{ id: number; nombre: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    llamar<{ sucursales: { id: number; nombre: string }[] }>({ accion: "sucursales", cuenta: cuenta.slug }).then((r) => {
      if (!vivo) return;
      if (r.ok) setLista(r.sucursales); else setError(r.mensaje ?? "No se pudieron leer las sucursales de Effi.");
    });
    return () => { vivo = false; };
  }, [cuenta.slug]);
  return (
    <div className="mt-2 rounded-xl border border-line p-3">
      <div className="mb-2 text-xs font-semibold">{bandera(cuenta.slug)} {nombreCuenta(cuenta)}</div>
      {error ? <p className="text-xs text-red">{error}</p> : !lista ? <p className="text-xs text-muted">Leyendo las sucursales de Effi…</p> : (
        <div className="space-y-2">
          <label className={ETIQUETA}>Sucursal principal
            <select value={principal ?? ""} onChange={(e) => onPrincipal(e.target.value ? Number(e.target.value) : null)} className={`${CAMPO} sm:max-w-xs`}>
              <option value="">Sin definir</option>
              {lista.map((s) => <option key={s.id} value={s.id}>{s.id} - {s.nombre}</option>)}
            </select>
          </label>
          {limitar && (
            <div>
              <div className="mb-1 text-[11px] text-muted">Otras sucursales con permiso: {elegidas.length ? `${elegidas.length} marcada${elegidas.length === 1 ? "" : "s"}` : "todas (no marques ninguna para dejar todas)"}</div>
              <div className="flex flex-wrap gap-2">
                {lista.map((s) => (
                  <button key={s.id} type="button" onClick={() => onCambio(alternar(elegidas, s.id))} className={chip(elegidas.includes(s.id))}>
                    {elegidas.includes(s.id) ? "✓ " : ""}{s.nombre}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BotonActivo({ u, onListo }: { u: UsuarioAdmin; onListo: () => void }) {
  const [confirmar, setConfirmar] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function cambiar() {
    const { error: e } = await createClient().rpc("app_admin_activo", { p_user_id: u.user_id, p_activo: !u.activo });
    setConfirmar(false);
    if (e) setError(e.message); else onListo();
  }
  if (confirmar) {
    return (
      <span className="flex items-center gap-1.5 text-xs">
        {u.activo ? "¿Quitarle el acceso?" : "¿Devolverle el acceso?"}
        <button onClick={cambiar} className={`rounded-full px-3 py-1 font-bold ${u.activo ? "bg-red text-white" : "bg-green text-black"}`}>Sí</button>
        <button onClick={() => setConfirmar(false)} className="rounded-full border border-line px-3 py-1 text-muted">No</button>
      </span>
    );
  }
  return (
    <>
      <button onClick={() => setConfirmar(true)}
        className={`rounded-full border px-3 py-1 text-xs font-semibold ${u.activo ? "border-red/40 text-red hover:bg-red/10" : "border-green/40 text-green hover:bg-green/10"}`}>
        {u.activo ? "Desactivar" : "Activar"}
      </button>
      {error && <span className="text-xs text-red">{error}</span>}
    </>
  );
}

function Manual() {
  return (
    <div className="mt-3 grid gap-3 text-sm md:grid-cols-2">
      <div className="space-y-2">
        <div className="font-semibold">Paso a paso</div>
        <ol className="list-decimal space-y-1 pl-5 text-muted">
          <li>Pulsa <b className="text-text">Crear usuario</b> y escribe correo, clave inicial, documento, nombres, apellidos y celular.</li>
          <li>Elige su <b className="text-text">perfil</b>: ya trae marcado lo que puede usar (puedes ajustarlo).</li>
          <li>Marca la <b className="text-text">empresa</b> (o las dos) y su <b className="text-text">sucursal principal</b>.</li>
          <li>Entrégale el correo y la clave: entra a este panel y solo ve lo que le diste.</li>
          <li>Con <b className="text-text">Modificar</b> cambias sus datos o su acceso, con <b className="text-text">Duplicar</b> creas otro igual y con <b className="text-text">Desactivar</b> le quitas la entrada.</li>
        </ol>
      </div>
      <div className="space-y-2">
        <div className="font-semibold">Roles</div>
        <ul className="space-y-1 text-muted">
          <li><b className="text-text">Dueño (tú):</b> ve todas las sociedades, la proveeduría y administra usuarios, cargas y el Agente.</li>
          <li><b className="text-text">Socio:</b> entra a su sociedad completa (todas sus tiendas y todos los módulos). Si se conecta una tienda nueva de su sociedad, la ve sola.</li>
          <li><b className="text-text">Empleado:</b> solo las tiendas y los módulos que marques (por ejemplo, Disponible en oficina de Colombia). Con Compras o Inventario también puedes marcar sus sucursales.</li>
          <li><b className="text-text">Proveeduría:</b> solo las cuentas de proveeduría que marques, con sus módulos.</li>
        </ul>
        <p className="text-xs text-muted">Los países nunca se mezclan: cada persona solo ve los países de las tiendas que tiene asignadas.</p>
      </div>
    </div>
  );
}

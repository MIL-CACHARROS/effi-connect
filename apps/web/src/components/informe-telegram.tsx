"use client";

import { useCallback, useEffect, useState } from "react";
import { Search, Send, User, Users } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Llave } from "@/components/llaves-compras";

// 📨 Informe diario por Telegram (solo el dueño): clave del bot → qué recibe cada persona o grupo (y su nota de voz) → hora. La clave nunca se vuelve a mostrar.

type Destino = { grupo: string; cuenta: string; secciones: string[]; ultimo: { fecha: string; ok: boolean; mensaje: string | null } | null };
type Chat = { id: string; titulo: string; tipo: "grupo" | "persona"; voz: boolean; voz_texto: string };
type Estado = {
  clave: boolean; gemini: boolean; bot: string | null; activo: boolean; hora: number;
  grupos: Chat[]; cuentas: { slug: string; nombre: string }[]; destinos: Destino[];
};
const SECCIONES = [
  { id: "ventas", nombre: "Ventas" }, { id: "metas", nombre: "Metas" }, { id: "cambios", nombre: "Qué subió y bajó" },
  { id: "agotados", nombre: "Agotados" }, { id: "quietos", nombre: "Productos quietos" }, { id: "enlinea", nombre: "Tienda en línea" },
  { id: "logistica", nombre: "Logística" }, { id: "contabilidad", nombre: "Contabilidad" }, { id: "proveedores", nombre: "Proveedores" },
  { id: "cartera", nombre: "Cartera y avisos" },
  { id: "pauta", nombre: "Pauta, ventas y envíos" }, { id: "anuncios", nombre: "Anuncios" },
  { id: "ganancia", nombre: "Ganancia por producto" }, { id: "devoluciones", nombre: "Devoluciones" }, { id: "wallet", nombre: "Wallet y lo que no cuadra" },
];
// Lo que se marca al activar una empresa en un grupo: cartera, proveedores, contabilidad, pauta y ventas por internet quedan por fuera hasta que el dueño las marque.
const INICIALES = ["ventas", "metas", "cambios", "agotados", "quietos", "logistica"];
const CAMPO = "min-w-0 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60 disabled:opacity-50";
const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";
const HORAS = [5, 6, 7, 8, 9, 10, 18, 19, 20, 21];
const nombreHora = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "a. m." : "p. m."}`;
const cuenta = (h: number) => (h < 12 ? "las ventas del día anterior, completo" : "las ventas de ese mismo día, hasta esa hora");

export async function llamar(cuerpo: Record<string, string>): Promise<{ ok: boolean; mensaje?: string; sin_voz?: string; voz_reserva?: string; voz_enviada?: boolean }> {
  try {
    const { data } = await createClient().auth.getSession();
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/informe-telegram`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify(cuerpo),
    });
    return await res.json();
  } catch { return { ok: false, mensaje: "No se pudo conectar. Intenta otra vez." }; }
}

export function InformeTelegram() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);

  const cargar = useCallback(async () => {
    const { data, error } = await createClient().rpc("app_config_telegram");
    if (error) setAviso({ ok: false, texto: error.message }); else setEstado(data as Estado | null);
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  async function buscar() {
    setOcupado("buscar"); setAviso(null);
    const r = await llamar({ accion: "buscar" });
    await cargar();
    setOcupado(null);
    setAviso(r.ok ? { ok: true, texto: "Listo. Si falta alguien, que abra el bot y toque Iniciar. Si falta un grupo, saca el bot y agrégalo otra vez. Luego pulsa «Buscar»." }
      : { ok: false, texto: r.mensaje ?? "No se pudo buscar." });
  }
  async function guardarClave(v: string) {
    const { error } = await createClient().rpc("app_config_guardar_telegram_clave", { p_key: v });
    if (error) return error.message;
    if (v) await buscar(); else await cargar();
    return null;
  }
  async function guardar(fn: string, args: Record<string, unknown>, listo: string) {
    setOcupado(fn); setAviso(null);
    const { error } = await createClient().rpc(fn, args);
    await cargar();
    setOcupado(null);
    setAviso(error ? { ok: false, texto: error.message } : { ok: true, texto: listo });
  }
  async function probar(d: Destino, titulo: string) {
    setOcupado(`${d.grupo}${d.cuenta}`); setAviso(null);
    const r = await llamar({ accion: "probar", cuenta: d.cuenta, grupo: d.grupo });
    await cargar(); // el grupo pudo cambiar de número en Telegram
    setOcupado(null);
    setAviso(r.ok ? { ok: !r.sin_voz, texto: r.sin_voz ? `El informe llegó a «${titulo}», pero sin nota de voz: ${r.sin_voz}` : `Enviado a «${titulo}». Míralo en Telegram.${r.voz_reserva ? ` La voz paisa no estuvo disponible y salió la de reserva (${r.voz_reserva}).` : ""}` } : { ok: false, texto: r.mensaje ?? "No se pudo enviar." });
  }
  const marcar = (grupo: string, cuenta: string, secciones: string[]) =>
    guardar("app_config_telegram_destino", { p_grupo: grupo, p_cuenta: cuenta, p_secciones: secciones }, "Guardado.");

  return (
    <section id="telegram" className="card p-4 sm:p-5 scroll-mt-24">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><Send size={18} /> Informe diario por Telegram</h2>
      <p className="text-xs text-muted mt-0.5">Cada día llega solo a las personas y grupos que marques: ventas, metas, cambios y qué mejorar. Un mensaje por empresa.</p>
      {!estado ? !aviso && <p className="mt-3 text-sm text-muted">Revisando…</p> : (
        <div className="mt-4 space-y-5 text-sm">
          <Llave titulo="1. Clave del bot" guardada={estado.clave}
            ayuda={estado.bot ? `Tu bot es @${estado.bot}.` : "La que te dio @BotFather en Telegram. Se guarda cifrada y no se vuelve a mostrar."}
            onGuardar={guardarClave} />

          {estado.clave && (
            <div className="space-y-2">
              <p className="font-medium">2. Quién lo recibe</p>
              <p className="text-xs text-muted"><b>Una persona:</b> que abra {estado.bot ? <a className="underline" href={`https://t.me/${estado.bot}`} target="_blank" rel="noreferrer">t.me/{estado.bot}</a> : "tu bot"} y toque Iniciar. <b>Un grupo:</b> agrega el bot al grupo. Después pulsa «Buscar». Nadie recibe nada hasta que lo marques.</p>
              <button type="button" disabled={ocupado !== null} onClick={buscar} className={BOTON}><Search size={14} /> {ocupado === "buscar" ? "Buscando…" : "Buscar"}</button>
              {estado.grupos.map((g) => (
                <div key={g.id} className="rounded-xl border border-line p-3 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex min-w-0 items-center gap-1.5 font-semibold">{g.tipo === "persona" ? <User size={15} className="shrink-0" /> : <Users size={15} className="shrink-0" />}<span className="truncate">{g.titulo}</span></p>
                    <button type="button" disabled={ocupado !== null} onClick={() => guardar("app_config_telegram_quitar", { p_grupo: g.id }, `«${g.titulo}» ya no está en la lista.`)} className={BOTON}>Quitar</button>
                  </div>
                  {estado.cuentas.map((c) => {
                    const d = estado.destinos.find((x) => x.grupo === g.id && x.cuenta === c.slug);
                    return (
                      <div key={c.slug} className="space-y-2">
                        <label className="flex items-center gap-2 font-medium">
                          <input type="checkbox" className="size-4" checked={!!d} disabled={ocupado !== null} onChange={() => marcar(g.id, c.slug, d ? [] : INICIALES)} /> {c.nombre}
                        </label>
                        {d && (
                          <div className="space-y-2 pl-6">
                            <div className="flex flex-wrap gap-x-4 gap-y-2">
                              {SECCIONES.map((s) => {
                                const va = d.secciones.includes(s.id);
                                return (
                                  <label key={s.id} className="flex items-center gap-1.5 text-xs">
                                    <input type="checkbox" checked={va} disabled={ocupado !== null || (va && d.secciones.length === 1)}
                                      onChange={() => marcar(g.id, c.slug, va ? d.secciones.filter((x) => x !== s.id) : [...d.secciones, s.id])} /> {s.nombre}
                                  </label>
                                );
                              })}
                            </div>
                            <button type="button" disabled={ocupado !== null} onClick={() => probar(d, g.titulo)} className={BOTON}><Send size={14} /> {ocupado === `${d.grupo}${d.cuenta}` ? "Enviando…" : "Enviar prueba"}</button>
                            {d.ultimo && (
                              <p className={`text-xs ${d.ultimo.ok ? "text-green" : "text-red"}`}>
                                {d.ultimo.ok ? `Último informe enviado: ${d.ultimo.fecha}` : `El informe del ${d.ultimo.fecha} no ha salido: ${d.ultimo.mensaje ?? "sin detalle"}`}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <Voz key={g.voz_texto} chat={g} gemini={estado.gemini} ocupado={ocupado !== null}
                    onGuardar={(voz, t) => guardar("app_config_telegram_voz", { p_grupo: g.id, p_voz: voz, p_texto: t }, "Guardado.")} />
                </div>
              ))}
            </div>
          )}

          {estado.clave && (
            <div className="space-y-2">
              <p className="font-medium">3. Hora de envío {estado.activo ? <span className="text-green">· encendido ✓</span> : <span className="text-amber">· apagado</span>}</p>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Hora de envío" value={estado.hora} disabled={ocupado !== null} className={CAMPO}
                  onChange={(e) => guardar("app_config_telegram_horario", { p_activo: estado.activo, p_hora: Number(e.target.value) }, "Hora guardada.")}>
                  {HORAS.map((h) => <option key={h} value={h}>{nombreHora(h)}</option>)}
                </select>
                <button type="button" disabled={ocupado !== null || (!estado.activo && !estado.destinos.length)}
                  onClick={() => guardar("app_config_telegram_horario", { p_activo: !estado.activo, p_hora: estado.hora }, estado.activo ? "Apagado." : "Encendido.")}
                  className={estado.activo ? BOTON : "btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"}>
                  {estado.activo ? "Apagar" : "Encender envío diario"}
                </button>
              </div>
              <p className="text-xs text-muted">A las {nombreHora(estado.hora)} cuenta {cuenta(estado.hora)}. Puede llegar unos minutos después.</p>
            </div>
          )}
        </div>
      )}
      {aviso && <p role="status" className={`mt-3 text-sm ${aviso.ok ? "text-green" : "text-red"}`}>{aviso.texto}</p>}
    </section>
  );
}

function Voz({ chat, gemini, ocupado, onGuardar }: { chat: Chat; gemini: boolean; ocupado: boolean; onGuardar: (voz: boolean, texto: string) => void }) {
  const [texto, setTexto] = useState(chat.voz_texto);
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" className="size-4" checked={chat.voz} disabled={ocupado} onChange={() => onGuardar(!chat.voz, chat.voz_texto)} /> 🎙️ Nota de voz
      </label>
      {chat.voz && (
        <form className="flex flex-wrap items-center gap-2 pl-6" onSubmit={(e) => { e.preventDefault(); onGuardar(true, texto); }}>
          <textarea rows={2} maxLength={300} value={texto} disabled={ocupado} onChange={(e) => setTexto(e.target.value)} aria-label={`Lo que dice la nota de voz para ${chat.titulo}`} className={`${CAMPO} w-full`} />
          {texto.trim() !== chat.voz_texto && <button type="submit" disabled={ocupado || !texto.trim()} className={BOTON}>Guardar frase</button>}
          {!gemini && <p className="text-xs text-amber">Falta la llave de Gemini (arriba, en esta misma pantalla). Sin ella el informe llega sin voz.</p>}
        </form>
      )}
    </div>
  );
}

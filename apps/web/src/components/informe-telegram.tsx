"use client";

import { useCallback, useEffect, useState } from "react";
import { Search, Send } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Llave } from "@/components/llaves-compras";

// 📨 Informe diario por Telegram (solo el dueño): clave del bot → grupo de cada empresa → hora. La clave nunca se vuelve a mostrar.

type Cuenta = { slug: string; nombre: string; grupo: string | null; ultimo: { fecha: string; ok: boolean; mensaje: string | null } | null };
type Estado = { clave: boolean; bot: string | null; activo: boolean; hora: number; grupos: { id: string; titulo: string }[]; cuentas: Cuenta[] };
const CAMPO = "min-w-0 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60 disabled:opacity-50";
const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";
const HORAS = [5, 6, 7, 8, 9, 10, 18, 19, 20, 21];
const nombreHora = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "a. m." : "p. m."}`;
const cuenta = (h: number) => (h < 12 ? "las ventas del día anterior, completo" : "las ventas de ese mismo día, hasta esa hora");

async function llamar(cuerpo: Record<string, string>): Promise<{ ok: boolean; mensaje?: string; nuevos?: number }> {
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
    if (!r.ok) setAviso({ ok: false, texto: r.mensaje ?? "No se pudo buscar." });
    else if (!r.nuevos) setAviso({ ok: false, texto: "No vi grupos nuevos. En Telegram, saca el bot del grupo, agrégalo otra vez y vuelve a pulsar «Buscar grupos»." });
    else setAviso({ ok: true, texto: "Listo. Ahora elige el grupo de cada empresa." });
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
  async function probar(c: Cuenta) {
    setOcupado(c.slug); setAviso(null);
    const r = await llamar({ accion: "probar", cuenta: c.slug });
    setOcupado(null);
    setAviso(r.ok ? { ok: true, texto: `Enviado. Mira el grupo de ${c.nombre} en Telegram.` } : { ok: false, texto: r.mensaje ?? "No se pudo enviar." });
  }

  const hayGrupo = estado?.cuentas.some((c) => c.grupo) ?? false;
  return (
    <section id="telegram" className="card p-4 sm:p-5 scroll-mt-24">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><Send size={18} /> Informe diario por Telegram</h2>
      <p className="text-xs text-muted mt-0.5">Cada día llega solo al grupo: ventas, metas, cambios y qué mejorar. Un mensaje por empresa.</p>
      {!estado ? !aviso && <p className="mt-3 text-sm text-muted">Revisando…</p> : (
        <div className="mt-4 space-y-5 text-sm">
          <Llave titulo="1. Clave del bot" guardada={estado.clave}
            ayuda={estado.bot ? `Tu bot es @${estado.bot}.` : "La que te dio @BotFather en Telegram. Se guarda cifrada y no se vuelve a mostrar."}
            onGuardar={guardarClave} />

          {estado.clave && (
            <div className="space-y-2">
              <p className="font-medium">2. Grupo de cada empresa</p>
              <p className="text-xs text-muted">Todos los del grupo ven las cifras de esa empresa. Puedes usar el mismo grupo para las dos.</p>
              <button type="button" disabled={ocupado !== null} onClick={buscar} className={BOTON}><Search size={14} /> {ocupado === "buscar" ? "Buscando…" : "Buscar grupos"}</button>
              {estado.cuentas.map((c) => (
                <div key={c.slug} className="rounded-xl border border-line p-3 space-y-2">
                  <label className="block font-medium" htmlFor={`tg-${c.slug}`}>{c.nombre}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <select id={`tg-${c.slug}`} value={c.grupo ?? ""} disabled={ocupado !== null || !estado.grupos.length} className={`${CAMPO} flex-1`}
                      onChange={(e) => guardar("app_config_telegram_destino", { p_cuenta: c.slug, p_grupo: e.target.value }, "Guardado.")}>
                      <option value="">No enviar</option>
                      {estado.grupos.map((g) => <option key={g.id} value={g.id}>{g.titulo}</option>)}
                    </select>
                    {c.grupo && <button type="button" disabled={ocupado !== null} onClick={() => probar(c)} className={BOTON}><Send size={14} /> {ocupado === c.slug ? "Enviando…" : "Enviar prueba"}</button>}
                  </div>
                  {c.ultimo && (
                    <p className={`text-xs ${c.ultimo.ok ? "text-green" : "text-red"}`}>
                      {c.ultimo.ok ? `Último informe enviado: ${c.ultimo.fecha}` : `El informe del ${c.ultimo.fecha} no ha salido: ${c.ultimo.mensaje ?? "sin detalle"}`}
                    </p>
                  )}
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
                <button type="button" disabled={ocupado !== null || (!estado.activo && !hayGrupo)}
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

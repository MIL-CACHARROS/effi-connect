"use client";

import { useCallback, useEffect, useState } from "react";
import { PhoneCall } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { llamar } from "@/components/informe-telegram";

// 📞 Llamadas de alerta por Telegram (solo el dueño). Las hace CallMeBot, un servicio externo: solo recibe los usuarios y una frase sin cifras.

type Persona = { id: string; titulo: string; usuario: string | null };
type Estado = {
  activo: boolean; envios: number; clave: boolean; personas: Persona[];
  ultimas: { cuando: string; prueba: boolean; ok: boolean; mensaje: string | null }[];
};
const CAMPO = "min-w-0 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60 disabled:opacity-50";
const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";

export function LlamadasTelegram() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [envios, setEnvios] = useState("15");
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);

  const cargar = useCallback(async () => {
    const { data, error } = await createClient().rpc("app_config_llamadas");
    if (error) { setAviso({ ok: false, texto: error.message }); return; }
    const e = data as Estado | null;
    setEstado(e);
    if (e) setEnvios(String(e.envios));
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  async function guardar(fn: string, args: Record<string, unknown>, listo: string) {
    setOcupado("guardar"); setAviso(null);
    const { error } = await createClient().rpc(fn, args);
    if (!error) await cargar();
    setOcupado(null);
    setAviso(error ? { ok: false, texto: error.message } : { ok: true, texto: listo });
  }
  const ajustes = (activo: boolean, listo: string) => guardar("app_config_llamadas_guardar", { p_activo: activo, p_envios: Number(envios) || 0 }, listo);
  async function probar(p: Persona) {
    setOcupado(p.id); setAviso(null);
    const r = await llamar({ accion: "llamar", persona: p.id });
    await cargar();
    setOcupado(null);
    setAviso({ ok: r.ok, texto: r.ok ? `Llamada pedida. A «${p.titulo}» le debe timbrar Telegram en un momento.` : `No se pudo llamar: ${r.mensaje ?? "sin detalle"}` });
  }
  const espera = ocupado !== null;

  return (
    <section id="llamadas" className="card p-4 sm:p-5 scroll-mt-24">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><PhoneCall size={18} /> Llamadas de alerta {estado && (estado.activo ? <span className="text-sm text-green">· encendidas ✓</span> : <span className="text-sm text-amber">· apagadas</span>)}</h2>
      <p className="text-xs text-muted mt-0.5">Timbra por Telegram, a ti y a quien elijas, cuando pasa algo serio. Máximo 5 llamadas al día, de 8 a. m. a 8 p. m. No hay que descargar nada.</p>
      {!estado ? !aviso && <p className="mt-3 text-sm text-muted">Revisando…</p> : !estado.clave ? <p className="mt-3 text-sm text-amber">Primero guarda la clave del bot en «Informe diario por Telegram», aquí arriba.</p> : (
        <div className="mt-4 space-y-5 text-sm">
          <div className="space-y-1">
            <p className="font-medium">1. Cada persona da permiso</p>
            <p className="text-xs text-muted">Desde su propio Telegram, cada persona abre <a className="underline" href="https://t.me/CallMeBot_txtbot" target="_blank" rel="noreferrer">@CallMeBot_txtbot</a> y toca Iniciar. CallMeBot es un servicio externo: solo recibe el usuario y una frase corta, sin cifras ni nombres.</p>
          </div>
          <div className="space-y-2">
            <p className="font-medium">2. A quién se llama</p>
            <p className="text-xs text-muted">Pon el usuario de Telegram de cada una: está en Telegram → Ajustes y empieza por @. También les llega el detalle por escrito, con cifras de ventas: elige solo gente de confianza. Máximo 5 personas.</p>
            {!estado.personas.length && <p className="text-xs text-amber">Todavía no hay nadie. Que cada persona abra el bot del informe y toque Iniciar; después pulsa «Buscar» aquí arriba y recarga la página.</p>}
            {estado.personas.map((p) => (
              <Fila key={`${p.id}${p.usuario}`} persona={p} espera={espera} llamando={ocupado === p.id} onProbar={() => probar(p)}
                onGuardar={(u) => guardar("app_config_llamadas_persona", { p_chat: p.id, p_usuario: u }, u ? "Guardado." : `A «${p.titulo}» ya no se le llama.`)} />
            ))}
          </div>
          <div className="space-y-2">
            <p className="font-medium">3. Enciende las llamadas</p>
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); ajustes(estado.activo, "Guardado."); }}>
              <label className="block space-y-1"><span className="block text-xs text-muted">Llamar cuando haya esta cantidad de envíos con novedad o esperando en oficina</span>
                <input type="number" min={1} max={1000} value={envios} disabled={espera} onChange={(e) => setEnvios(e.target.value)} className={`${CAMPO} w-28`} /></label>
              {envios !== String(estado.envios) && <button type="submit" disabled={espera} className={BOTON}>Guardar</button>}
            </form>
            <button type="button" disabled={espera || (!estado.activo && !estado.personas.some((p) => p.usuario))} onClick={() => ajustes(!estado.activo, estado.activo ? "Llamadas apagadas." : "Llamadas encendidas.")}
              className={estado.activo ? BOTON : "btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"}>{estado.activo ? "Apagar" : "Encender llamadas"}</button>
            <p className="text-xs text-muted">Si no timbra, esa persona debe revisar en Telegram → Ajustes → Privacidad → Llamadas que CallMeBot la pueda llamar.</p>
          </div>
          <p className="text-xs text-muted"><b>Llama si:</b> el informe no salió, hay muchos envíos por atender, se agotó algo que se vende mucho o, después de las 5 p. m., las ventas van a menos del 40% del mismo día de la semana pasada.</p>
          {estado.ultimas.length > 0 && (
            <ul className="space-y-1 text-xs">
              {estado.ultimas.map((u) => <li key={u.cuando} className={u.ok ? "text-green" : "text-red"}>{new Date(u.cuando).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })}{u.prueba ? " (prueba)" : ""}: {u.ok ? "llamada pedida" : u.mensaje ?? "sin detalle"}</li>)}
            </ul>
          )}
        </div>
      )}
      {aviso && <p role="status" className={`mt-3 text-sm ${aviso.ok ? "text-green" : "text-red"}`}>{aviso.texto}</p>}
    </section>
  );
}

function Fila({ persona, espera, llamando, onGuardar, onProbar }: { persona: Persona; espera: boolean; llamando: boolean; onGuardar: (usuario: string) => void; onProbar: () => void }) {
  // Telegram ya dijo el usuario al tocar Iniciar: se propone, pero no se llama a nadie hasta guardar.
  const [usuario, setUsuario] = useState(persona.usuario ?? /\((@\w+)\)$/.exec(persona.titulo)?.[1] ?? "");
  return (
    <form className="rounded-xl border border-line p-3 space-y-2" onSubmit={(e) => { e.preventDefault(); onGuardar(usuario.trim()); }}>
      <p className="font-semibold truncate">{persona.titulo} {persona.usuario && <span className="text-xs text-green">· se le llama ✓</span>}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input value={usuario} disabled={espera} placeholder="@usuario" autoCapitalize="none" autoCorrect="off" aria-label={`Usuario de Telegram de ${persona.titulo}`} onChange={(e) => setUsuario(e.target.value)} className={`${CAMPO} w-full sm:w-60`} />
        {usuario.trim() !== (persona.usuario ?? "") && <button type="submit" disabled={espera || !usuario.trim()} className={BOTON}>{persona.usuario ? "Guardar" : "Llamar a esta persona"}</button>}
        {persona.usuario && <button type="button" disabled={espera} onClick={onProbar} className={BOTON}><PhoneCall size={14} /> {llamando ? "Llamando…" : "Llamada de prueba"}</button>}
        {persona.usuario && <button type="button" disabled={espera} onClick={() => onGuardar("")} className={BOTON}>No llamar más</button>}
      </div>
    </form>
  );
}

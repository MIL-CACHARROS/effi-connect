"use client";

import { useCallback, useEffect, useState } from "react";
import { PhoneCall } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { llamar } from "@/components/informe-telegram";

// 📞 Llamadas de alerta por Telegram (solo el dueño). Las hace CallMeBot, un servicio externo: solo recibe los usuarios y una frase sin cifras.

type Persona = { id: string; titulo: string; usuario: string | null; avisos: string[] };
type Estado = {
  activo: boolean; envios: number; clave: boolean; personas: Persona[];
  ultimas: { cuando: string; prueba: boolean; ok: boolean; mensaje: string | null }[];
};
const AVISOS = [
  { id: "ventas", nombre: "Ventas bajitas" }, { id: "envios", nombre: "Envíos por atender" },
  { id: "agotado", nombre: "Agotados que se venden mucho" }, { id: "informe", nombre: "El informe no salió" },
  { id: "pagos", nombre: "Pagos que se vencen" }, { id: "cartera", nombre: "Cartera vencida" }, { id: "cajas", nombre: "Cajas sin cerrar" },
  // Las mismas del informe diario, con los mismos nombres.
  { id: "pauta", nombre: "Pauta, ventas y envíos" }, { id: "anuncios", nombre: "Anuncios" }, { id: "ganancia", nombre: "Ganancia por producto" },
  { id: "devoluciones", nombre: "Devoluciones" }, { id: "wallet", nombre: "Wallet y lo que no cuadra" },
];
// Al marcar a alguien nuevo empiezan solo los avisos sin plata; los que traen cifras los marca el dueño.
const INICIALES = ["envios", "agotado", "informe"];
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
    const voz = r.voz_enviada ? `La nota de voz ya le llegó a «${p.titulo}» por tu bot. ` : r.sin_voz ? `La nota de voz no salió: ${r.sin_voz}. ` : "";
    setAviso({ ok: r.ok && !r.sin_voz, texto: voz + (r.ok ? "CallMeBot recibió el pedido; si no timbra en un minuto, abajo está lo que respondió." : `No timbró: ${r.mensaje ?? "sin detalle"}`) });
  }
  const espera = ocupado !== null;

  return (
    <section id="llamadas" className="card p-4 sm:p-5 scroll-mt-24">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><PhoneCall size={18} /> Llamadas de alerta {estado && (estado.activo ? <span className="text-sm text-green">· encendidas ✓</span> : <span className="text-sm text-amber">· apagadas</span>)}</h2>
      <p className="text-xs text-muted mt-0.5">Timbra por Telegram, a ti y a quien elijas, cuando pasa algo serio, y tu bot manda una nota de voz con el detalle escrito. La llamada es solo un timbre: por ahora CallMeBot no siempre deja contestar. Máximo 5 al día por persona, de 8 a. m. a 8 p. m. No hay que descargar nada.</p>
      {!estado ? !aviso && <p className="mt-3 text-sm text-muted">Revisando…</p> : !estado.clave ? <p className="mt-3 text-sm text-amber">Primero guarda la clave del bot en «Informe diario por Telegram», aquí arriba.</p> : (
        <div className="mt-4 space-y-5 text-sm">
          <div className="space-y-1">
            <p className="font-medium">1. Cada persona da permiso</p>
            <p className="text-xs text-muted">Desde su propio Telegram, cada persona primero pone su nombre de usuario (Ajustes → Editar) y entra a <a className="underline" href="https://api2.callmebot.com/txt/login.php" target="_blank" rel="noreferrer">dar permiso a CallMeBot</a>: toca el botón de Telegram y Aceptar. Después agrega a <a className="underline" href="https://t.me/CallMeBot_API" target="_blank" rel="noreferrer">@CallMeBot_API</a>, la cuenta que llama, a sus contactos y le manda un mensaje. CallMeBot es un servicio externo: solo recibe el usuario y una frase corta, sin cifras ni nombres.</p>
          </div>
          <div className="space-y-2">
            <p className="font-medium">2. A quién se llama</p>
            <p className="text-xs text-muted">Marca a quién se llama y de qué se le avisa. El usuario de cada una está en Telegram → Ajustes y empieza por @. También le llega por escrito el detalle de lo que tenga marcado; «Ventas bajitas», «Pagos que se vencen», «Cartera vencida» y todo lo de internet, desde «Pauta, ventas y envíos», traen cifras. Máximo 15 personas.</p>
            {!estado.personas.length && <p className="text-xs text-amber">Todavía no hay nadie. Que cada persona abra el bot del informe y toque Iniciar; después pulsa «Buscar» aquí arriba y recarga la página.</p>}
            {estado.personas.map((p) => (
              <Fila key={`${p.id}${p.usuario}`} persona={p} espera={espera} llamando={ocupado === p.id} onProbar={() => probar(p)}
                onGuardar={(u, avisos) => guardar("app_config_llamadas_persona", { p_chat: p.id, p_usuario: u, p_avisos: avisos }, avisos.length ? "Guardado." : `A «${p.titulo}» ya no se le llama.`)} />
            ))}
          </div>
          <div className="space-y-2">
            <p className="font-medium">3. Enciende las llamadas</p>
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); ajustes(estado.activo, "Guardado."); }}>
              <label className="block space-y-1"><span className="block text-xs text-muted">Llamar cuando haya esta cantidad de envíos con novedad o esperando en oficina</span>
                <input type="number" min={1} max={1000} value={envios} disabled={espera} onChange={(e) => setEnvios(e.target.value)} className={`${CAMPO} w-28`} /></label>
              {envios !== String(estado.envios) && <button type="submit" disabled={espera} className={BOTON}>Guardar</button>}
            </form>
            <button type="button" disabled={espera || (!estado.activo && !estado.personas.some((p) => p.avisos.length))} onClick={() => ajustes(!estado.activo, estado.activo ? "Llamadas apagadas." : "Llamadas encendidas.")}
              className={estado.activo ? BOTON : "btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"}>{estado.activo ? "Apagar" : "Encender llamadas"}</button>
            <p className="text-xs text-muted">CallMeBot es gratis y a veces está saturado: en ese caso una alerta se intenta hasta 3 veces más durante la hora siguiente. La nota de voz y el detalle no dependen de CallMeBot: salen de tu bot.</p>
            <p className="text-xs text-muted">Si no timbra, esa persona debe revisar en Telegram → Ajustes → Privacidad → Llamadas que CallMeBot la pueda llamar.</p>
          </div>
          <p className="text-xs text-muted"><b>Llama si:</b> el informe no salió, hay muchos envíos por atender, se agotó algo que se vende mucho o, después de las 5 p. m., las ventas van a menos del 40% del mismo día de la semana pasada. Para contabilidad: si esta semana se vencen pagos a proveedores o hay clientes que deben hace más de 90 días (una vez por semana), y si hay cajas abiertas hace más de un día (una vez al día). Los timbres salen de a uno: con varias personas pueden tardar unos minutos.</p>
          <div className="text-xs text-muted">
            <p><b>De ventas por internet llama si:</b></p>
            <ul className="list-disc pl-4">
              <li><b>Pauta, ventas y envíos:</b> a este ritmo no se llega a la meta del mes, ni contando los pedidos en camino (desde el día 7), o la pauta se pasa de lo presupuestado.</li>
              <li><b>Anuncios:</b> hay un anuncio prendido con nota «Apagar».</li>
              <li><b>Ganancia por producto:</b> un producto da pérdida, con al menos 5 pedidos terminados y dos de cada tres ya cerrados.</li>
              <li><b>Devoluciones:</b> devuelven 25% o más de los pedidos terminados, o 30% o más de un producto.</li>
              <li><b>Wallet y lo que no cuadra:</b> hay pedidos de este mes o el pasado que no cuadran.</li>
            </ul>
            <p>Se revisa en la mañana, todo va en una sola llamada y lo mismo no se repite antes de una semana. Hasta el 15, los productos y las devoluciones son los del mes pasado.</p>
          </div>
          {estado.ultimas.length > 0 && (
            <ul className="space-y-1 text-xs">
              {estado.ultimas.map((u) => <li key={u.cuando} className={`break-words ${u.ok ? "text-green" : u.mensaje?.startsWith("En fila") ? "text-muted" : "text-red"}`}>{new Date(u.cuando).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })}{u.prueba ? " (prueba)" : ""}: {u.ok ? "pedido recibido" : ""}{u.mensaje && <span className={u.ok ? "text-muted" : ""}>{u.ok ? ". Respuesta: " : ""}{u.mensaje}</span>}</li>)}
            </ul>
          )}
        </div>
      )}
      {aviso && <p role="status" className={`mt-3 text-sm ${aviso.ok ? "text-green" : "text-red"}`}>{aviso.texto}</p>}
    </section>
  );
}

function Fila({ persona, espera, llamando, onGuardar, onProbar }: { persona: Persona; espera: boolean; llamando: boolean; onGuardar: (usuario: string, avisos: string[]) => void; onProbar: () => void }) {
  // Telegram ya dijo el usuario al tocar Iniciar: se propone, pero no se llama a nadie hasta que el dueño lo marque.
  const [usuario, setUsuario] = useState(persona.usuario ?? /\((@\w+)\)$/.exec(persona.titulo)?.[1] ?? "");
  const activa = persona.avisos.length > 0, u = usuario.trim();
  return (
    <div className="rounded-xl border border-line p-3 space-y-3">
      <label className="flex items-center gap-2 font-semibold">
        <input type="checkbox" className="size-4 shrink-0" checked={activa} disabled={espera || (!activa && !u)} onChange={() => onGuardar(u, activa ? [] : INICIALES)} /> <span className="truncate">Llamar a {persona.titulo}</span>
      </label>
      <form className="flex flex-wrap items-center gap-2 pl-6" onSubmit={(e) => { e.preventDefault(); onGuardar(u, activa ? persona.avisos : INICIALES); }}>
        <input value={usuario} disabled={espera} placeholder="@usuario" autoCapitalize="none" autoCorrect="off" aria-label={`Usuario de Telegram de ${persona.titulo}`} onChange={(e) => setUsuario(e.target.value)} className={`${CAMPO} w-full sm:w-60`} />
        {activa && u !== persona.usuario && <button type="submit" disabled={espera || !u} className={BOTON}>Guardar usuario</button>}
      </form>
      {activa && (
        <div className="space-y-2 pl-6">
          <p className="text-xs text-muted">Avisarle de:</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {AVISOS.map((a) => {
              const va = persona.avisos.includes(a.id);
              return (
                <label key={a.id} className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={va} disabled={espera || (va && persona.avisos.length === 1)}
                    onChange={() => onGuardar(persona.usuario ?? u, va ? persona.avisos.filter((x) => x !== a.id) : [...persona.avisos, a.id])} /> {a.nombre}
                </label>
              );
            })}
          </div>
          <button type="button" disabled={espera} onClick={onProbar} className={BOTON}><PhoneCall size={14} /> {llamando ? "Llamando…" : "Llamada de prueba"}</button>
        </div>
      )}
    </div>
  );
}

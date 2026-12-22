"use client";

import { useEffect, useState } from "react";
import { Bot, Check, Copy } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Llave } from "@/components/llaves-compras";
import { haceCuanto } from "@/lib/formato";

// 🤖 Lucid Bot en Claude (solo el dueño, solo consulta): la llave de Lucid Bot, la dirección del conector y la clave con
// la que entra Claude. La clave se ve una sola vez, al crearla.

type Estado = { llave: boolean; clave_creada_en: string | null; clave_usada_en: string | null };

function Copiable({ titulo, valor }: { titulo: string; valor: string }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    try { await navigator.clipboard.writeText(valor); setCopiado(true); setTimeout(() => setCopiado(false), 1500); } catch { /* sin portapapeles */ }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded-xl bg-panel-2 border border-line px-3 py-2 text-xs">{valor}</code>
      <button type="button" onClick={copiar} aria-label={`Copiar ${titulo}`}
        className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text">
        {copiado ? <Check size={14} /> : <Copy size={14} />} {copiado ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
}

export function LucidBot({ supabaseUrl }: { supabaseUrl: string }) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clave, setClave] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  async function cargar() {
    const { data, error } = await createClient().rpc("app_config_lucid_estado");
    if (error) setError(error.message); else setEstado(data as Estado | null);
  }
  useEffect(() => { cargar(); }, []);

  async function guardar(v: string) {
    const { error } = await createClient().rpc("app_config_guardar_lucid_bot", { p_key: v });
    if (error) return error.message;
    await cargar();
    return null;
  }
  async function crearClave() {
    setOcupado(true); setError(null); setConfirmar(false);
    const { data, error } = await createClient().rpc("app_config_lucid_crear_clave");
    setOcupado(false);
    if (error) { setError(error.message); return; }
    setClave(data as string);
    cargar();
  }

  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><Bot size={18} /> Lucid Bot en Claude</h2>
      <p className="text-xs text-muted mt-0.5">Para preguntarle a Claude por tu Lucid Bot. Solo consulta: no crea, no cambia y no envía mensajes.</p>
      <div className="mt-3 space-y-5 text-sm">
        {error && <p className="text-red">{error}</p>}
        {!estado && !error && <p className="text-muted">Revisando…</p>}
        {estado && (
          <>
            <Llave titulo="1. Llave de Lucid Bot" guardada={estado.llave}
              ayuda="Es la API key de tu cuenta de Lucid Bot. Pégala aquí y pulsa Guardar." onGuardar={guardar} />
            <div className="space-y-1.5">
              <p className="font-medium">2. Dirección del conector</p>
              <p className="text-xs text-muted">Claude te la pide al agregar el conector.</p>
              <Copiable titulo="la dirección" valor={`${supabaseUrl}/functions/v1/lucid-bot`} />
            </div>
            <div className="space-y-1.5">
              <p className="font-medium">3. Clave para Claude {estado.clave_creada_en
                ? <span className="text-green">· creada ✓</span> : <span className="text-amber">· falta</span>}</p>
              {clave ? (
                <>
                  <p className="text-xs text-amber">Cópiala ahora y pégala en Claude: no se vuelve a mostrar. No la compartas con nadie.</p>
                  <Copiable titulo="la clave" valor={clave} />
                </>
              ) : (
                <p className="text-xs text-muted">
                  {estado.clave_creada_en
                    ? estado.clave_usada_en ? `Claude la usó ${haceCuanto(estado.clave_usada_en)}.` : "Claude todavía no la ha usado."
                    : "Con ella solo entra tu Claude. Sin la clave, la dirección no muestra nada."}
                </p>
              )}
              {confirmar ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs">La clave anterior deja de servir. ¿Crear otra?</span>
                  <button type="button" onClick={crearClave} className="btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white">Sí, crear otra</button>
                  <button type="button" onClick={() => setConfirmar(false)} className="rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted">No</button>
                </div>
              ) : (
                <button type="button" disabled={ocupado} onClick={() => (estado.clave_creada_en ? setConfirmar(true) : crearClave())}
                  className="btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  {estado.clave_creada_en ? "Crear otra clave" : "Crear clave"}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

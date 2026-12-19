"use client";

import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

// 🧾 Llaves de la orden de compra por foto (solo el dueño). Se escriben y se guardan cifradas; nunca se vuelven a mostrar.
//   · Gemini: la llave de Google AI Studio que lee las fotos.
//   · Effi: la API key de un usuario de Effi con permiso de CREAR órdenes de compra (si falta, se usa la de la cuenta).

type Estado = { gemini: boolean; cuentas: { slug: string; nombre: string; llave_compras: boolean }[] };
const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";
const CAMPO = "min-w-0 flex-1 rounded-xl bg-panel-2 border border-line px-3 py-2 text-sm outline-none focus:border-blue/60 focus:ring-2 focus:ring-blue/20";

export function Llave({ titulo, guardada, ayuda, onGuardar }: { titulo: string; guardada: boolean; ayuda: string; onGuardar: (v: string) => Promise<string | null> }) {
  const [valor, setValor] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  async function guardar(v: string) {
    setOcupado(true); setAviso(null);
    const error = await onGuardar(v);
    setOcupado(false);
    if (error) setAviso({ ok: false, texto: error });
    else { setValor(""); setAviso({ ok: true, texto: v ? "Guardada." : "Quitada." }); }
  }
  return (
    <div className="space-y-1.5">
      <p className="font-medium">{titulo} {guardada ? <span className="text-green">· guardada ✓</span> : <span className="text-amber">· falta</span>}</p>
      <p className="text-xs text-muted">{ayuda}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (valor.trim()) guardar(valor.trim()); }} className="flex flex-wrap items-center gap-2">
        <input type="password" autoComplete="off" spellCheck={false} value={valor} onChange={(e) => setValor(e.target.value)}
          placeholder={guardada ? "Pega una llave nueva para cambiarla" : "Pega aquí la llave"} className={CAMPO} aria-label={titulo} />
        <button type="submit" disabled={ocupado || !valor.trim()} className="btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Guardar</button>
        {guardada && <button type="button" disabled={ocupado} onClick={() => guardar("")} className={BOTON}>Quitar</button>}
      </form>
      {aviso && <p className={`text-xs ${aviso.ok ? "text-green" : "text-red"}`}>{aviso.texto}</p>}
    </div>
  );
}

export function LlavesCompras() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function cargar() {
    const { data, error } = await createClient().rpc("app_config_compras_estado");
    if (error) setError(error.message); else setEstado(data as Estado);
  }
  useEffect(() => { cargar(); }, []);
  const guardar = async (fn: string, args: Record<string, string>) => {
    const { error } = await createClient().rpc(fn, args);
    if (error) return error.message;
    await cargar();
    return null;
  };
  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><KeyRound size={18} /> Orden de compra por foto</h2>
      <div className="mt-3 space-y-4 text-sm">
        {error && <p className="text-red">{error}</p>}
        {!estado && !error && <p className="text-muted">Revisando…</p>}
        {estado && (
          <>
            <Llave titulo="Llave de Gemini" guardada={estado.gemini}
              ayuda="Lee las fotos. Se crea gratis en Google AI Studio (aistudio.google.com) → «Get API key»."
              onGuardar={(v) => guardar("app_config_guardar_gemini", { p_key: v })} />
            {estado.cuentas.map((c) => (
              <Llave key={c.slug} titulo={`API key de Effi para crear órdenes de compra · ${c.nombre || c.slug}`} guardada={c.llave_compras}
                ayuda="La de un usuario de Effi con permiso de crear órdenes de compra. Si no la pones, se usa la API key de la cuenta."
                onGuardar={(v) => guardar("app_config_guardar_llave_compras", { p_cuenta: c.slug, p_key: v })} />
            ))}
          </>
        )}
      </div>
    </section>
  );
}

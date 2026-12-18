"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

const BOTON = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-muted hover:text-text disabled:opacity-50";
const CAMPO = "w-40 rounded-xl bg-panel-2 border border-line px-3 py-2 text-center text-lg tracking-[0.3em] outline-none focus:border-blue/60 focus:ring-2 focus:ring-blue/20";

type Factor = { id: string; friendly_name?: string | null };

// Doble factor (Google Authenticator u otra app de códigos): después del correo y la clave, el panel pide
// también el código de 6 números que cambia cada 30 segundos. Usa el MFA (TOTP) de Supabase Auth.
export function DobleFactor() {
  const [factores, setFactores] = useState<Factor[] | null>(null);
  const [alta, setAlta] = useState<{ id: string; qr: string; secreto: string } | null>(null);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  async function cargar() {
    const { data, error } = await createClient().auth.mfa.listFactors();
    if (error) return setError(error.message);
    setFactores((data?.totp ?? []) as Factor[]);
  }
  useEffect(() => { cargar(); }, []);

  async function empezar() {
    setOcupado(true); setError(null); setAviso(null);
    const supabase = createClient();
    // Si quedó un alta a medias (sin verificar), se borra para empezar limpio.
    const { data: todos } = await supabase.auth.mfa.listFactors();
    for (const f of todos?.all ?? []) {
      if (f.factor_type === "totp" && f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Mil Cacharros Connect ${Date.now()}` });
    setOcupado(false);
    if (error || !data) return setError(error?.message ?? "No se pudo iniciar.");
    const qr = data.totp.qr_code.startsWith("data:") ? data.totp.qr_code : `data:image/svg+xml;utf-8,${data.totp.qr_code}`;
    setAlta({ id: data.id, qr, secreto: data.totp.secret });
    setCodigo("");
  }

  async function confirmar(e: React.FormEvent) {
    e.preventDefault();
    if (!alta) return;
    setOcupado(true); setError(null);
    const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId: alta.id, code: codigo.trim() });
    setOcupado(false);
    if (error) return setError(error.message.includes("Invalid") ? "Código incorrecto. Prueba con el número que aparece ahora en la app." : error.message);
    setAlta(null); setCodigo("");
    setAviso("Listo. Desde ahora el panel te pedirá el código de la app cada vez que entres.");
    cargar();
  }

  async function quitar(id: string) {
    setOcupado(true); setError(null); setAviso(null);
    const { error } = await createClient().auth.mfa.unenroll({ factorId: id });
    setOcupado(false);
    if (error) return setError(error.message);
    cargar();
  }

  const activo = (factores?.length ?? 0) > 0;

  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold">Código de Google Authenticator</h2>
      <div className="mt-2 space-y-3 text-sm">
        {factores === null ? (
          <p className="text-muted">Revisando…</p>
        ) : activo ? (
          <>
            <p className="flex items-center gap-1.5"><ShieldCheck size={16} className="text-green" /><b>Activado.</b> Al entrar, después de tu clave, el panel pide el código de la app.</p>
            {factores.map((f) => (
              <button key={f.id} disabled={ocupado} onClick={() => quitar(f.id)} className={BOTON}><Trash2 size={14} /> Quitar el código de la app</button>
            ))}
          </>
        ) : alta ? (
          <form onSubmit={confirmar} className="space-y-3">
            <p>1. Abre <b>Google Authenticator</b> en tu celular, pulsa <b>+</b> y luego <b>Escanear un código QR</b>.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={alta.qr} alt="Código QR para Google Authenticator" className="size-48 rounded-lg bg-white p-2" />
            <p className="text-xs text-muted">¿No puedes escanear? En la app elige “Ingresar una clave de configuración” y escribe: <code className="break-all">{alta.secreto}</code></p>
            <p>2. Escribe aquí los 6 números que muestra la app para “Mil Cacharros Connect”.</p>
            <div className="flex flex-wrap items-center gap-2">
              <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={codigo}
                onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))} className={CAMPO} aria-label="Código de 6 números" />
              <button type="submit" disabled={ocupado || codigo.length !== 6} className="btn-primary rounded-full px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">Activar</button>
              <button type="button" onClick={() => setAlta(null)} className={BOTON}>Cancelar</button>
            </div>
          </form>
        ) : (
          <>
            <p><b>Desactivado.</b> Hoy basta con correo y clave para entrar. Actívalo para pedir también un código de 6 números de tu celular.</p>
            <button disabled={ocupado} onClick={empezar} className={BOTON}><ShieldCheck size={14} /> Activar Google Authenticator</button>
          </>
        )}
        {aviso && <p className="text-sm text-green">{aviso}</p>}
        {error && <p className="text-sm text-red">{error}</p>}
      </div>
    </section>
  );
}

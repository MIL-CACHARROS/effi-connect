"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export function VerificarForm() {
  const router = useRouter();
  const [codigo, setCodigo] = useState("");
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setCargando(true);
    setError(null);
    const supabase = createClient();
    const { data, error: errFactores } = await supabase.auth.mfa.listFactors();
    const factor = data?.totp?.[0];
    if (errFactores || !factor) {
      setCargando(false);
      return setError(errFactores?.message ?? "No hay un código de app activado para esta cuenta.");
    }
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: codigo.trim() });
    if (error) {
      setCargando(false);
      setCodigo("");
      return setError(error.message.includes("Invalid") ? "Código incorrecto. Prueba con el número que aparece ahora en la app." : error.message);
    }
    router.replace("/");
    router.refresh();
  }

  async function salir() {
    await createClient().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <form onSubmit={enviar} className="mt-6 space-y-4">
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        autoFocus
        value={codigo}
        onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
        aria-label="Código de 6 números"
        className="w-full rounded-xl bg-panel-2 border border-line px-3.5 py-2.5 text-center text-2xl tracking-[0.4em] outline-none focus:border-blue/60 focus:ring-2 focus:ring-blue/20"
      />
      {error && <p className="text-sm text-red" role="status">{error}</p>}
      <button
        type="submit"
        disabled={cargando || codigo.length !== 6}
        className="btn-primary w-full rounded-full py-2.5 text-sm font-medium text-white disabled:opacity-60 transition-opacity"
      >
        {cargando ? "Un momento…" : "Entrar"}
      </button>
      <button type="button" onClick={salir} className="w-full text-xs text-muted hover:text-text transition-colors">
        Salir y entrar con otra cuenta
      </button>
    </form>
  );
}

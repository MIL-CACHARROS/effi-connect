"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Megaphone } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { Llave } from "@/components/llaves-compras";
import { haceCuanto } from "@/lib/formato";

// 📢 Pauta de Facebook e Instagram (solo el dueño): la llave de Meta, si está llegando el gasto y qué empresa paga la pauta.

type Estado = {
  token: boolean; revisado_en: string | null; error: string | null;
  cuentas: { nombre: string; ultima_sync: string | null; error: string | null }[];
  tiendas: { slug: string; nombre: string; pais: string; recibe: boolean }[];
};

export function MetaPauta() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  async function cargar() {
    const { data, error } = await createClient().rpc("app_config_meta_estado");
    if (error) setError(error.message); else setEstado(data as Estado | null);
  }
  useEffect(() => { cargar(); }, []);

  // Recién pegada la llave, se espera a que la primera revisión diga si sirvió.
  const esperando = !!estado?.token && !estado.revisado_en;
  useEffect(() => {
    if (!esperando) return;
    const t = setInterval(cargar, 5000);
    return () => clearInterval(t);
  }, [esperando]);

  async function guardar(v: string) {
    const { error } = await createClient().rpc("app_config_guardar_meta", { p_token: v });
    if (error) return error.message;
    await cargar();
    return null;
  }
  async function elegir(slug: string) {
    setOcupado(true); setError(null);
    const { error } = await createClient().rpc("app_config_meta_tienda", { p_slug: slug });
    setOcupado(false);
    if (error) setError(error.message); else cargar();
  }

  return (
    <section className="card p-4 sm:p-5">
      <h2 className="font-display text-lg font-semibold flex items-center gap-2"><Megaphone size={18} /> Pauta de Facebook e Instagram</h2>
      <p className="text-xs text-muted mt-0.5">
        Trae solo, cada hora, lo que gastas en anuncios y lo compara con lo entregado en <Link href="/publicidad" className="underline">Publicidad</Link>. Solo consulta: no puede cambiar tus anuncios.
      </p>
      <div className="mt-3 space-y-5 text-sm">
        {error && <p className="text-red">{error}</p>}
        {!estado && !error && <p className="text-muted">Revisando…</p>}
        {estado && (
          <>
            <Llave titulo="Llave de Meta" guardada={estado.token}
              ayuda="Se crea en tu Meta Business, con permiso solo de ver anuncios (ads_read). Empieza por EA." onGuardar={guardar} />
            {estado.token && (
              <div className="text-xs space-y-1" aria-live="polite">
                {esperando ? <p className="text-muted">Probando la llave con Meta. Puede tardar un par de minutos…</p>
                  : estado.error ? <p className="text-red">Meta no dejó leer el gasto: {estado.error}</p>
                    : <p className="text-green">● Conectada · revisada {haceCuanto(estado.revisado_en)}</p>}
                {estado.cuentas.map((c) => (
                  <p key={c.nombre} className={c.error ? "text-red" : "text-muted"}>{c.nombre}: {c.error ?? `gasto al día ${haceCuanto(c.ultima_sync)}`}</p>
                ))}
              </div>
            )}
            {estado.tiendas.length > 0 && (
              <fieldset disabled={ocupado} className="space-y-1.5">
                <legend className="font-medium">¿Qué empresa paga la pauta?</legend>
                <p className="text-xs text-muted">El gasto se compara con las guías de esa empresa.</p>
                {estado.tiendas.map((t) => (
                  <label key={t.slug} className="flex items-center gap-2">
                    <input type="radio" name={`pauta-${t.pais}`} checked={t.recibe} onChange={() => elegir(t.slug)} /> {t.nombre || t.slug}
                  </label>
                ))}
              </fieldset>
            )}
          </>
        )}
      </div>
    </section>
  );
}

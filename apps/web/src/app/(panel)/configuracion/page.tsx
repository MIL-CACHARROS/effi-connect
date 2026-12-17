import { redirect } from "next/navigation";
import { createClient, getUsuario } from "@/lib/supabase/server";
import { primeraRuta } from "@/lib/modulos";
import { Configuracion, type DatosConfig } from "@/components/configuracion";
import { DobleFactor } from "@/components/doble-factor";
import { LlavesCompras } from "@/components/llaves-compras";

// ⚙️ Configuración (solo el dueño): conectar cuentas de Effi con su API key y activar los avisos en vivo (webhooks).
export default async function ConfiguracionPage() {
  const u = await getUsuario();
  if (!u) redirect("/login");
  if (u.rol !== "owner") redirect(primeraRuta(u));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("app_config_lista");
  const { data: libre } = await supabase.rpc("app_entrada_libre");
  return (
    <>
      <div className="pt-8 mb-6">
        <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">⚙️ Configuración</h1>
        <p className="text-sm text-muted mt-1.5">
          Conecta tus cuentas de Effi y activa los avisos en vivo. Las llaves se guardan cifradas y no se vuelven a mostrar.
        </p>
      </div>
      {error && <p className="text-sm text-red mb-4">{error.message}</p>}
      {data && <Configuracion datos={data as DatosConfig} supabaseUrl={process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""} entradaLibre={libre === true} fide={u.fide} />}
      <div className="mt-4"><LlavesCompras /></div>
      <div className="mt-4"><DobleFactor /></div>
    </>
  );
}

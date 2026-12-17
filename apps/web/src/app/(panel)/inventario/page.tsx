import { createClient, exigirModulo } from "@/lib/supabase/server";
import { tieneModulo } from "@/lib/modulos";
import { Inventario } from "@/components/inventario";

// 📦 Inventario: para el dueño, los socios y quien tenga el módulo "Inventario".
export default async function InventarioPage() {
  const u = await exigirModulo("inventario");
  const supabase = await createClient();
  const [{ data: visibles }, { data }] = await Promise.all([
    supabase.rpc("app_cuentas_visibles", { p_modulo: "inventario" }),
    supabase.from("effi_accounts").select("slug,nombre,activa").order("slug"),
  ]);
  const permitidas = new Set((visibles as string[] | null) ?? []);
  const cuentas = (data ?? [])
    .filter((c) => c.activa && permitidas.has(c.slug as string) && !String(c.slug).startsWith("DEMO_"))
    .map((c) => ({ slug: c.slug as string, nombre: (c.nombre as string) || (c.slug as string) }));
  return <Inventario cuentas={cuentas} conCompras={tieneModulo(u, "compras")} />;
}

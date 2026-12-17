import { createClient, exigirModulo } from "@/lib/supabase/server";
import { OrdenPorFoto } from "@/components/orden-por-foto";

// 🧾 Orden de compra por foto: para el dueño, los socios y quien tenga el módulo "Compras".
// ?modo=estante abre directo la reposición con foto del estante o la bodega.
export default async function ComprasPage({ searchParams }: { searchParams: Promise<{ modo?: string }> }) {
  const u = await exigirModulo("compras");
  const { modo } = await searchParams;
  const supabase = await createClient();
  const [{ data: visibles }, { data }] = await Promise.all([
    supabase.rpc("app_cuentas_visibles", { p_modulo: "compras" }),
    supabase.from("effi_accounts").select("slug,nombre,activa").order("slug"),
  ]);
  const permitidas = new Set((visibles as string[] | null) ?? []);
  const cuentas = (data ?? [])
    .filter((c) => c.activa && permitidas.has(c.slug as string) && !String(c.slug).startsWith("DEMO_"))
    .map((c) => ({ slug: c.slug as string, nombre: (c.nombre as string) || (c.slug as string) }));
  return <OrdenPorFoto cuentas={cuentas} esDueno={u.rol === "owner"} modoInicial={modo === "estante" ? "estante" : "documento"} />;
}

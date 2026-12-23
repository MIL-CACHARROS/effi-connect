import { redirect } from "next/navigation";
import { createClient, getUsuario } from "@/lib/supabase/server";
import { leerFiltros } from "@/lib/filtros";
import { Encabezado } from "@/components/encabezado";
import { VentasInternet, type DatosInternet } from "@/components/ventas-internet";

// 🛍️ Ventas por internet: anuncios, productos, clientes y devoluciones. Solo el dueño (trae datos de clientes).
export default async function VentasInternetPage({ searchParams }: PageProps<"/ventas-internet">) {
  const u = await getUsuario();
  if (u?.rol !== "owner" || u.fide === "solo") redirect("/");
  const f = leerFiltros(await searchParams);
  const { data, error } = await (await createClient()).rpc("app_ventas_internet", { p_desde: f.desde, p_hasta: f.hasta });
  return (
    <>
      <Encabezado
        titulo="🛍️ Ventas por internet"
        subtitulo="Qué anuncio trajo cada pedido, cuánto deja cada producto, tus clientes y tus devoluciones. Se cuenta por el día en que se hizo la guía."
        f={{ ...f, cuentas: null }} varios tipos={[]}
      />
      {error && <p className="text-sm text-red mb-4">{error.message}</p>}
      {data && <VentasInternet datos={data as DatosInternet} />}
    </>
  );
}

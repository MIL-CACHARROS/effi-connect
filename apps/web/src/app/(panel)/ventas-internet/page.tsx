import { redirect } from "next/navigation";
import { createClient, getUsuario } from "@/lib/supabase/server";
import { leerFiltros } from "@/lib/filtros";
import { Encabezado } from "@/components/encabezado";
import { VentasInternet, type DatosInternet } from "@/components/ventas-internet";
import { MetaInternet, type DatosMeta } from "@/components/meta-internet";
import { MetaDevoluciones } from "@/components/meta-devoluciones";
import type { DatosDevoluciones } from "@/lib/devoluciones";
import type { DatosPedidos } from "@/components/pedidos-ganancia";

// 🛍️ Ventas por internet: anuncios, productos, clientes y devoluciones. Solo el dueño (trae datos de clientes).
export default async function VentasInternetPage({ searchParams }: PageProps<"/ventas-internet">) {
  const u = await getUsuario();
  if (u?.rol !== "owner" || u.fide === "solo") redirect("/");
  const f = leerFiltros(await searchParams);
  const sb = await createClient(), rango = { p_desde: f.desde, p_hasta: f.hasta };
  const [{ data, error }, pedidos, meta, devoluciones] = await Promise.all([sb.rpc("app_ventas_internet", rango), sb.rpc("app_pedidos_ganancia", rango), sb.rpc("app_internet_meta"), sb.rpc("app_devoluciones_internet")]);
  return (
    <>
      <Encabezado
        titulo="🛍️ Ventas por internet"
        subtitulo="Cuánto te queda de cada pedido, qué anuncio lo trajo, cuánto deja cada producto, tus clientes y tus devoluciones. Se cuenta por el día en que se hizo la guía."
        f={{ ...f, cuentas: null }} varios tipos={[]}
      />
      {(error ?? pedidos.error) && <p className="text-sm text-red mb-4">{(error ?? pedidos.error)!.message}</p>}
      {meta.data && data && <MetaInternet datos={meta.data as DatosMeta} cuenta={(data as DatosInternet).cuenta} />}
      {devoluciones.error && <p className="text-sm text-red mb-4">No pude cargar la meta de devoluciones: {devoluciones.error.message}</p>}
      {devoluciones.data && <MetaDevoluciones datos={devoluciones.data as DatosDevoluciones} />}
      {data && <VentasInternet key={`${f.desde}${f.hasta}`} datos={data as DatosInternet} pedidos={pedidos.data as DatosPedidos | null} desde={f.desde} hasta={f.hasta} />}
    </>
  );
}

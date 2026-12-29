import { createClient, exigirSocio } from "@/lib/supabase/server";
import { hoyBogota } from "@/lib/filtros";
import { GananciaArticulos, type DatosGanancia } from "@/components/ganancia-articulos";
import { PrecioInternet } from "@/components/precio-internet";
import { cuentaProducto, type ProductoInternet } from "@/lib/ganancia";
import { Vacio } from "@/components/ui";

// 💵 Ganancia: qué artículos dejan plata y cuáles no, por sucursal (dueño y socios). La parte de internet es solo del dueño.
const restar = (dia: string, n: number) => new Date(Date.parse(`${dia}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);

export default async function GananciaPage({ searchParams }: PageProps<"/ganancia">) {
  const u = await exigirSocio(), sp = await searchParams, sb = await createClient();
  const hoy = hoyBogota(), esteMes = `${hoy.slice(0, 7)}-01`, anterior = `${restar(esteMes, 1).slice(0, 7)}-01`;
  const { data } = await sb.from("effi_accounts").select("slug,nombre,activa,tipo").order("slug");
  const cuentas = (data ?? []).filter((c) => c.activa && c.tipo === "tienda" && !String(c.slug).startsWith("DEMO_"))
    .map((c) => ({ slug: c.slug as string, nombre: (c.nombre as string) || (c.slug as string) }));
  const cuenta = cuentas.find((c) => c.slug === sp.cuenta)?.slug ?? cuentas[0]?.slug;
  const mes = sp.mes === anterior ? anterior : esteMes;
  // Pedidos de hace 30 a 90 días: los más nuevos todavía no han tenido tiempo de devolverse y se verían mejor de lo que son.
  const desde = restar(hoy, 90), hasta = restar(hoy, 30);
  const [fisicas, internet] = await Promise.all([
    cuenta ? sb.rpc("app_ganancia_articulos", { p_cuenta: cuenta, p_mes: mes }) : null,
    u.rol === "owner" ? sb.rpc("app_ventas_internet", { p_desde: desde, p_hasta: hasta }) : null,
  ]);
  const productos = ((internet?.data as { productos?: ProductoInternet[] } | null)?.productos ?? []).map(cuentaProducto).filter((x) => x !== null);
  return (
    <>
      <header className="pt-8 mb-5">
        <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">💵 Ganancia por artículo</h1>
        <p className="text-sm text-muted mt-1.5 max-w-[80ch]">Lo que pagó el cliente con IVA, menos el costo de Effi con IVA. En la página web también se restan el flete, las devoluciones y la pauta. No incluye arriendo, nómina ni comisiones.</p>
      </header>
      {fisicas?.error && <p className="card mb-4 border-l-4 border-l-red p-3 text-sm">{fisicas.error.message}</p>}
      {fisicas?.data ? <GananciaArticulos key={`${cuenta}${mes}`} datos={fisicas.data as DatosGanancia} cuentas={cuentas} cuenta={cuenta!} mes={mes} meses={[esteMes, anterior]} />
        : !fisicas?.error && <Vacio>No hay ninguna empresa para mostrar.</Vacio>}
      {internet && (internet.error
        ? <p className="card mt-4 border-l-4 border-l-amber p-3 text-sm">La parte de internet no respondió a tiempo. Recarga la página en un momento.</p>
        : <PrecioInternet productos={productos} desde={desde} hasta={hasta} />)}
    </>
  );
}

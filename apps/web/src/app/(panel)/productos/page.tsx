import { Proximamente } from "@/components/proximamente";
import { exigirModulo, fueraDeSoloFidelizacion } from "@/lib/supabase/server";

export default async function Page() {
  await fueraDeSoloFidelizacion();
  await exigirModulo("resumen");
  return <Proximamente titulo="Productos" emoji="📦" fuentes={["effi", "archivo"]} secciones={["Resumen diario por estados y producto", "Filtro por Producto y Proveedor", "Desempeño por producto (venta, costo, fletes, fulfillment)"]} />;
}

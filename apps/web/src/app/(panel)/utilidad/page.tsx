import { Proximamente } from "@/components/proximamente";
import { exigirModulo, fueraDeSoloFidelizacion } from "@/lib/supabase/server";

export default async function Page() {
  await fueraDeSoloFidelizacion();
  await exigirModulo("resumen");
  return <Proximamente titulo="Utilidad" emoji="📈" fuentes={["effi", "archivo", "manual"]} secciones={["Utilidad neta por mes y país", "Gastos por aplicaciones, administrativos y operativos", "Reserva del 10 % para imprevistos", "Reparto de utilidades entre las sociedades"]} />;
}

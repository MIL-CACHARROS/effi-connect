import { Proximamente } from "@/components/proximamente";
import { exigirModulo, fueraDeSoloFidelizacion } from "@/lib/supabase/server";

export default async function Page() {
  await fueraDeSoloFidelizacion();
  await exigirModulo("dinero");
  return <Proximamente titulo="Pagos de publicidad" emoji="💳" fuentes={["manual"]} secciones={["Pagado por tarjeta", "Meta Ads por cuenta", "WhatsApp API (WP)", "Extractos de tarjeta: cobros sin conciliar, intereses y otros cargos"]} />;
}

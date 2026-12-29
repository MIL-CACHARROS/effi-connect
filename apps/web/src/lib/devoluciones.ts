import { infoCuenta } from "./paises";

// 🎯 La meta de devoluciones. El porcentaje sale solo de lo terminado; los abiertos dicen cuánto puede moverse todavía.
export type Cuenta = { entregados: number; devueltos: number; abiertos: number };
export type Rescate = { guia: string; paso: "oficina" | "novedad" | "riesgo"; dias: number; nombre: string | null; telefono: string | null; ciudad: string; transportadora: string | null;
  contenido: string | null; valor: number; estado: string | null; ya_devolvio: boolean; ciudad_mala: boolean; incompleta: boolean };
export type DatosDevoluciones = {
  cuenta: string; meta: number; meses: (Cuenta & { mes: string })[]; productos: { producto: string; meses: (Cuenta & { mes: string })[] }[];
  causas: (Cuenta & { causa: string })[]; ciudades: { ciudad: string; entregados: number; devueltos: number }[]; rescate: Rescate[];
};
export type Estado = "cumple" | "va_bien" | "por_encima" | "pocos" | "nada";

export const tasa = (c: Pick<Cuenta, "entregados" | "devueltos">) => (c.entregados + c.devueltos ? c.devueltos / (c.entregados + c.devueltos) : null);

// "Cumple" solo cuando ya no puede dañarse: aunque se devolviera todo lo abierto, seguiría por debajo de la meta.
export function estadoMeta(c: Cuenta, meta: number): Estado {
  const t = tasa(c), total = c.entregados + c.devueltos;
  if (t == null) return "nada";
  if (total < 10) return "pocos";
  if (t >= meta / 100) return "por_encima";
  return (c.devueltos + c.abiertos) / (total + c.abiertos) < meta / 100 ? "cumple" : "va_bien";
}

export function whatsapp(tel: string | null, cuenta: string) {
  const d = (tel ?? "").replace(/\D/g, ""), ind = infoCuenta(cuenta).indicativo;
  return d.length < 7 ? null : `https://wa.me/${d.startsWith(ind) && d.length > 10 ? d : ind + d.replace(/^0+/, "")}`;
}

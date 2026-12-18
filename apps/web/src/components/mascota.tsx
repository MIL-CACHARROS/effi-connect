// 🐶 El perrito de Mil Cacharros: la mascota del panel. Cada estado usa una pose y una animación suave
// (se quedan quietas si el equipo pide menos movimiento).

export type EstadoMascota = "reposo" | "saludando" | "corriendo" | "saltando" | "triste";

const POSE: Record<EstadoMascota, string> = {
  reposo: "/mascota/reposo.png",
  saludando: "/mascota/saludando.png",
  corriendo: "/mascota/corriendo.png",
  saltando: "/mascota/saltando.png",
  triste: "/mascota/reposo.png",
};

export function Mascota({ estado = "reposo", alto = 40, className = "", titulo }: { estado?: EstadoMascota; alto?: number; className?: string; titulo?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={POSE[estado]} alt={titulo ?? ""} aria-hidden={titulo ? undefined : true} height={alto} style={{ height: alto, width: "auto" }}
      className={`mascota mascota-${estado} inline-block select-none ${className}`} draggable={false} />
  );
}

// Carita redonda (logo del panel).
export function CaraMascota({ tam = 28, className = "" }: { tam?: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={tam > 64 ? "/mascota/cara.png" : "/mascota/cara-64.png"} alt="" aria-hidden width={tam} height={tam}
      className={`inline-block shrink-0 rounded-full bg-[#fdf3f1] ring-1 ring-tint/10 ${className}`} style={{ width: tam, height: tam }} draggable={false} />
  );
}

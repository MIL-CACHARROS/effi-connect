// 🐶 Cacharrito, la mascota de Mil Cacharros. Cada estado es una animación suave sacada del video de la marca
// (WebP animado con fondo transparente). Si el equipo pide menos movimiento, se muestra quieto.

export type EstadoMascota = "reposo" | "saludando" | "corriendo" | "saltando" | "triste" | "esperando";

export function Mascota({ estado = "reposo", alto = 40, className = "", titulo }: { estado?: EstadoMascota; alto?: number; className?: string; titulo?: string }) {
  return (
    <picture className={`inline-block shrink-0 ${className}`}>
      <source srcSet={`/mascota/${estado}-quieto.png`} media="(prefers-reduced-motion: reduce)" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/mascota/${estado}.webp`} alt={titulo ?? "Cacharrito"} height={alto}
        style={{ height: alto, width: "auto", filter: "drop-shadow(0 2px 3px rgb(0 0 0 / 0.18))" }} className="select-none" draggable={false} />
    </picture>
  );
}

// Carita redonda de Cacharrito (logo del panel).
export function CaraMascota({ tam = 28, className = "" }: { tam?: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={tam > 64 ? "/mascota/cara.png" : "/mascota/cara-64.png"} alt="" aria-hidden width={tam} height={tam}
      className={`inline-block shrink-0 rounded-full bg-[#fdf3f1] ring-1 ring-tint/10 ${className}`} style={{ width: tam, height: tam }} draggable={false} />
  );
}

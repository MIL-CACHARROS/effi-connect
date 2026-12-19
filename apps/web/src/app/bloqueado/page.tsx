import { headers } from "next/headers";
import { CambiarTema } from "@/components/tema";
import { Logo } from "@/components/ui";
import { Salir } from "@/components/salir";
import { ipDe } from "@/lib/ip";

export const dynamic = "force-dynamic";

// Se muestra a un usuario con «Restringir acceso por dirección IP» cuando entra desde otra red.
export default async function BloqueadoPage() {
  const ip = ipDe(await headers());
  return (
    <main className="min-h-dvh flex items-center justify-center px-4 py-12">
      <CambiarTema className="fixed right-4 top-4" />
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-2.5 justify-center mb-6">
          <Logo />
          <span className="font-display text-lg font-semibold tracking-tight">Mil Cacharros Connect</span>
        </div>
        <div className="card border-t-4 border-t-red p-6 sm:p-7 space-y-3">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Solo puedes entrar desde el internet de la tienda</h1>
          <p className="text-sm text-muted">Conéctate al wifi o al cable de la tienda y vuelve a abrir el panel. Con datos del celular u otro internet no se puede entrar.</p>
          <p className="text-xs text-muted">Si ya estás en el internet de la tienda, pídele al administrador que actualice la IP autorizada. Tu IP ahora es: <b className="font-mono text-text">{ip || "desconocida"}</b></p>
          <div className="flex gap-2 pt-1">
            <a href="/" className="btn-primary rounded-full px-4 py-1.5 text-xs font-semibold">Intentar de nuevo</a>
            <Salir email="" />
          </div>
        </div>
      </div>
    </main>
  );
}

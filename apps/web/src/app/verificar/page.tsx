import { CambiarTema } from "@/components/tema";
import { Logo } from "@/components/ui";
import { VerificarForm } from "./verificar-form";

export const dynamic = "force-dynamic";

// Segundo paso del login: el código de 6 números de Google Authenticator (solo si el usuario lo activó).
export default function VerificarPage() {
  return (
    <main className="min-h-dvh flex items-center justify-center px-4 py-12">
      <CambiarTema className="fixed right-4 top-4" />
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-2.5 justify-center mb-6">
          <Logo />
          <span className="font-display text-lg font-semibold tracking-tight">Mil Cacharros Connect</span>
        </div>
        <div className="card border-t-4 border-t-blue p-6 sm:p-7">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Código de seguridad</h1>
          <p className="text-sm text-muted mt-1">Abre Google Authenticator y escribe los 6 números de “Mil Cacharros Connect” (o “Effi Connect”, si lo agregaste antes).</p>
          <VerificarForm />
        </div>
      </div>
    </main>
  );
}

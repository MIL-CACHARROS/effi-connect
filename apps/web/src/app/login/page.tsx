import { CambiarTema } from "@/components/tema";
import { Logo } from "@/components/ui";
import { EntradaLibre } from "@/components/entrada-libre";
import { createClient } from "@/lib/supabase/server";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

// Con la entrada libre encendida (valor por defecto) no hay login: la página abre el panel sola.
// Si el dueño la apagó en Configuración, vuelve el formulario de correo y clave.
export default async function LoginPage() {
  let libre = false;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("app_entrada_libre");
    libre = !error && data === true;
  } catch {
    libre = false;
  }
  return (
    <main className="min-h-dvh flex items-center justify-center px-4 py-12">
      <CambiarTema className="fixed right-4 top-4" />
      <div className="w-full max-w-sm">
        <div className="mb-3 flex flex-col items-center">
          <span className="mb-2 rounded-2xl rounded-b-sm bg-white px-3 py-1.5 text-sm font-medium text-[#2b2b2b] shadow-md ring-1 ring-black/5">¡Hola! Soy Cacharrito 🐾</span>
          <div className="flex size-[156px] items-end justify-center overflow-hidden rounded-full bg-gradient-to-b from-[#fdf3f1] to-[#f6c9c5] shadow-lg ring-4 ring-blue/25">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/mascota/saludando.webp" alt="Cacharrito te saluda" style={{ height: 146, width: "auto", filter: "drop-shadow(0 3px 4px rgb(0 0 0 / 0.18))" }} />
          </div>
        </div>
        <div className="flex items-center gap-2.5 justify-center mb-6">
          <Logo />
          <span className="font-display text-lg font-semibold tracking-tight">Mil Cacharros Connect</span>
        </div>
        <div className="card border-t-4 border-t-blue p-6 sm:p-7">
          <h1 className="font-display text-2xl font-semibold tracking-tight">{libre ? "Mil Cacharros Connect" : "Entrar"}</h1>
          {!libre && <p className="text-sm text-muted mt-1">Innovación y servicio al alcance de su bolsillo</p>}
          {libre ? <EntradaLibre /> : <LoginForm />}
        </div>
      </div>
    </main>
  );
}

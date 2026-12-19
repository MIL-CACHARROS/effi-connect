import { redirect } from "next/navigation";
import { createClient, getUsuario } from "@/lib/supabase/server";
import { primeraRuta } from "@/lib/modulos";
import { AdminUsuarios, type DatosAdmin } from "@/components/admin-usuarios";

// 👥 Usuarios y permisos (solo el dueño): link de registro, solicitudes por aprobar y usuarios con su acceso.
export default async function UsuariosPage() {
  const u = await getUsuario();
  if (!u) redirect("/login");
  if (u.rol !== "owner" || u.fide === "solo") redirect(primeraRuta(u));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("app_admin_lista");
  return (
    <>
      <div className="pt-8 mb-6">
        <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-tight">👥 Usuarios y permisos</h1>
        <p className="text-sm text-muted mt-1.5">
          Crea aquí a las personas de tu equipo con su perfil, su empresa y su sucursal. Cada una solo ve lo que le des.
        </p>
      </div>
      {error && <p className="text-sm text-red mb-4">{error.message}</p>}
      {data && <AdminUsuarios datos={data as DatosAdmin} yo={u.id} />}
    </>
  );
}

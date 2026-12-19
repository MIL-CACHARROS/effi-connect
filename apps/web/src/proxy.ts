import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { ipDe, ipPermitida } from "@/lib/ip";

// Refresca la sesión de Supabase en cada request y manda al login a quien no la tenga.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet, headers) => {
        toSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers).forEach(([k, v]) => response.headers.set(k, v));
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const ruta = request.nextUrl.pathname;
  // El enlace de "Olvidé mi clave" trae ?code=…; si Supabase lo manda a otra ruta, se lleva a /nueva-clave.
  if (ruta === "/nueva-clave") return response;
  if (request.nextUrl.searchParams.has("code")) {
    const url = request.nextUrl.clone();
    url.pathname = "/nueva-clave";
    return NextResponse.redirect(url);
  }
  const enLogin = ruta.startsWith("/login") || ruta.startsWith("/registro");
  // Doble factor: si el usuario activó Google Authenticator y esta sesión aún no puso el código, solo ve /verificar.
  let faltaCodigo = false;
  if (data?.claims) {
    const { data: nivel } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    faltaCodigo = nivel?.currentLevel === "aal1" && nivel?.nextLevel === "aal2";
  }
  if (ruta.startsWith("/verificar")) {
    if (faltaCodigo) return response;
    const url = request.nextUrl.clone();
    url.pathname = data?.claims ? "/" : "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  if (faltaCodigo) {
    const url = request.nextUrl.clone();
    url.pathname = "/verificar";
    url.search = "";
    return NextResponse.redirect(url);
  }
  if (!data?.claims && !enLogin) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  // Restricción por IP (la pone el dueño en Usuarios): fuera de la red autorizada solo ve /bloqueado.
  if (data?.claims && !enLogin && !ruta.startsWith("/api/")) {
    const { data: ips } = await supabase.rpc("app_mis_ips");
    const ok = ipPermitida(ipDe(request.headers), Array.isArray(ips) ? (ips as string[]) : []);
    if (ruta.startsWith("/bloqueado")) {
      if (!ok) return response;
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    if (!ok) {
      const url = request.nextUrl.clone();
      url.pathname = "/bloqueado";
      url.search = "";
      return NextResponse.redirect(url);
    }
  }
  if (data?.claims && enLogin) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)"],
};

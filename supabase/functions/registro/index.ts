// registro: alta de usuarios desde el link /registro de la Torre (pública, sin sesión).
// POST { nombre, cedula, email, clave } → crea la cuenta YA confirmada (el correo de confirmación de Supabase no le
// llega a gente externa) con nombre y cédula en sus datos; el trigger app_nuevo_usuario la deja como 'pendiente',
// sin acceso a nada, hasta que el dueño la apruebe en /usuarios.
// Freno contra abuso: un campo trampa (`sitio`) y un máximo de solicitudes pendientes nuevas por hora.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_ENV = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const MAX_POR_HORA = 30;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  const b = await req.json().catch(() => ({}));
  if (b.accion === 'crear') return crearDesdePanel(req, b);
  if (b.sitio) return json(200, { ok: true }); // trampa para robots: se ignora en silencio

  const nombre = String(b.nombre ?? '').trim().replace(/\s+/g, ' ');
  const cedula = String(b.cedula ?? '').trim().replace(/[\s.]/g, '');
  const email = String(b.email ?? '').trim().toLowerCase();
  const clave = String(b.clave ?? '');
  if (nombre.length < 3 || nombre.length > 120) return json(400, { ok: false, mensaje: 'Escribe tu nombre completo.' });
  if (!/^[A-Za-z0-9-]{5,20}$/.test(cedula)) return json(400, { ok: false, mensaje: 'Escribe tu número de cédula o documento (solo números y letras).' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json(400, { ok: false, mensaje: 'Escribe un correo válido.' });
  if (clave.length < 8) return json(400, { ok: false, mensaje: 'La clave debe tener mínimo 8 caracteres.' });

  const cab = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const desde = new Date(Date.now() - 3600_000).toISOString();
  const r = await fetch(`${SUPABASE_URL}/rest/v1/app_usuarios?rol=eq.pendiente&creado_en=gte.${desde}&select=user_id`, { headers: { ...cab, Prefer: 'count=exact', Range: '0-0' } });
  const total = Number(r.headers.get('content-range')?.split('/')[1] ?? 0);
  if (total >= MAX_POR_HORA) return json(429, { ok: false, mensaje: 'Hay muchas solicitudes en este momento. Intenta de nuevo en una hora.' });

  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: cab,
    body: JSON.stringify({ email, password: clave, email_confirm: true, user_metadata: { nombre, cedula } }),
  });
  if (!res.ok) {
    const t = await res.text();
    if (res.status === 422 || /already|registered|exists/i.test(t)) {
      return json(409, { ok: false, mensaje: 'Ese correo ya está registrado. Si olvidaste la clave, usa “Olvidé mi clave” en la entrada.' });
    }
    if (/password/i.test(t)) return json(400, { ok: false, mensaje: 'La clave es muy débil: usa letras y números.' });
    console.error('registro', res.status, t.slice(0, 300));
    return json(500, { ok: false, mensaje: 'No se pudo crear la cuenta. Intenta de nuevo.' });
  }
  return json(200, { ok: true });
});

// El dueño crea a la persona desde Usuarios (ficha como la de Effi). Se comprueba con su sesión que de verdad es el dueño;
// la cuenta queda confirmada y 'pendiente', y el panel le da enseguida el acceso con app_admin_guardar.
// POST { accion: 'crear', email, clave, nombres, apellidos, tipo_doc, cedula, celular } → { ok, user_id }
async function crearDesdePanel(req: Request, b: Record<string, unknown>) {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const anon = req.headers.get('apikey') || ANON_ENV;
  if (!token) return json(401, { ok: false, mensaje: 'Vuelve a entrar al panel.' });
  const o = await fetch(`${SUPABASE_URL}/rest/v1/rpc/app_es_owner`, {
    method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  if (!o.ok || (await o.json().catch(() => false)) !== true) return json(403, { ok: false, mensaje: 'Solo el dueño puede crear usuarios.' });

  const limpio = (v: unknown, max: number) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  const nombres = limpio(b.nombres, 80);
  const apellidos = limpio(b.apellidos, 80);
  const tipo_doc = limpio(b.tipo_doc, 10);
  const cedula = String(b.cedula ?? '').trim().replace(/[\s.]/g, '');
  const celular = String(b.celular ?? '').replace(/[^0-9+]/g, '');
  const email = String(b.email ?? '').trim().toLowerCase();
  const clave = String(b.clave ?? '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json(400, { ok: false, mensaje: 'Escribe un correo válido.' });
  if (nombres.length < 2 || apellidos.length < 2) return json(400, { ok: false, mensaje: 'Escribe nombres y apellidos.' });
  if (!/^[A-Za-z0-9-]{3,20}$/.test(cedula)) return json(400, { ok: false, mensaje: 'Escribe el número de documento (solo números y letras).' });
  const digitos = celular.replace(/\D/g, '').length;
  if (digitos < 10 || digitos > 15) return json(400, { ok: false, mensaje: 'El celular debe tener entre 10 y 15 números.' });
  if (clave.length < 8 || /\s/.test(clave)) return json(400, { ok: false, mensaje: 'La clave debe tener mínimo 8 caracteres y sin espacios.' });

  const cab = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST', headers: cab,
    body: JSON.stringify({
      email, password: clave, email_confirm: true,
      user_metadata: { nombre: `${nombres} ${apellidos}`, nombres, apellidos, tipo_doc, cedula, celular },
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    if (res.status === 422 || /already|registered|exists/i.test(t)) {
      return json(409, { ok: false, mensaje: 'Ese correo ya tiene usuario en el panel. Búscalo en la lista y usa Modificar.' });
    }
    if (/password/i.test(t)) return json(400, { ok: false, mensaje: 'La clave es muy débil: usa letras y números.' });
    console.error('crear usuario', res.status, t.slice(0, 300));
    return json(500, { ok: false, mensaje: 'No se pudo crear el usuario. Intenta de nuevo.' });
  }
  const u = await res.json().catch(() => ({}));
  return json(200, { ok: true, user_id: u.id ?? u.user?.id });
}

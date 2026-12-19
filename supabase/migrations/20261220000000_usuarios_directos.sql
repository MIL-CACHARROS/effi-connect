-- Usuarios creados directo por el dueño en el panel (sin link de registro), con una ficha como la de Effi:
--   · Datos de la persona: tipo y número de documento, nombres, apellidos y celular.
--   · Perfiles del panel: un nombre con sus módulos ya marcados (el dueño los crea, cambia o borra).
--   · Sucursal principal de Effi por cada cuenta que tiene asignada.
-- La cuenta de acceso (correo y clave) la crea la función `registro` cuando la llama el dueño con su sesión.

alter table public.app_usuarios add column nombres text;
alter table public.app_usuarios add column apellidos text;
alter table public.app_usuarios add column tipo_doc text;
alter table public.app_usuarios add column celular text;
alter table public.app_usuarios add column perfil text;
alter table public.app_permisos add column sucursal_principal int;

create table public.app_perfiles (
  nombre text primary key check (length(nombre) between 2 and 60),
  detalle text,
  modulos text[] not null default array[]::text[],
  creado_en timestamptz not null default now()
);
alter table public.app_perfiles enable row level security;
-- Sin políticas: solo se leen y cambian con las funciones del dueño.

insert into public.app_perfiles (nombre, detalle, modulos) values
  ('Administrador de sucursal', 'Compras, inventario, metas del mes y datos de ventas', array['resumen', 'compras', 'inventario', 'asistente']),
  ('Asistente administrativo', 'Órdenes de compra por foto, inventario y metas', array['compras', 'inventario', 'asistente']),
  ('Compras', 'Órdenes de compra por foto e inventario', array['compras', 'inventario']),
  ('Contabilidad', 'Datos de ventas, dinero y lo que se debe a proveedores', array['resumen', 'dinero', 'asistente'])
on conflict do nothing;

-- El registro guarda también los datos nuevos si vienen (la función `registro` los manda al crear desde el panel).
create or replace function public.app_nuevo_usuario() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.app_usuarios (user_id, email, nombre, cedula, nombres, apellidos, tipo_doc, celular, rol)
  values (new.id, new.email, new.raw_user_meta_data->>'nombre', new.raw_user_meta_data->>'cedula',
    new.raw_user_meta_data->>'nombres', new.raw_user_meta_data->>'apellidos', new.raw_user_meta_data->>'tipo_doc',
    new.raw_user_meta_data->>'celular',
    case when exists (select 1 from public.app_usuarios where rol = 'owner') then 'pendiente' else 'owner' end);
  return new;
end $$;

-- Datos de la persona y su perfil (solo el dueño; el dueño no se cambia a sí mismo por aquí).
create function public.app_admin_datos(p_user_id uuid, p_nombres text, p_apellidos text, p_tipo_doc text, p_cedula text,
  p_celular text, p_perfil text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_nombres text := nullif(btrim(regexp_replace(coalesce(p_nombres, ''), '\s+', ' ', 'g')), '');
  v_apellidos text := nullif(btrim(regexp_replace(coalesce(p_apellidos, ''), '\s+', ' ', 'g')), '');
  v_cel text := nullif(regexp_replace(coalesce(p_celular, ''), '[^0-9+]', '', 'g'), '');
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño administra usuarios'; end if;
  if p_user_id = auth.uid() then raise exception 'Tus propios datos no se cambian aquí'; end if;
  if v_nombres is null or v_apellidos is null then raise exception 'Escribe nombres y apellidos'; end if;
  if length(v_nombres) > 80 or length(v_apellidos) > 80 then raise exception 'Nombre demasiado largo'; end if;
  if p_cedula is not null and p_cedula !~ '^[A-Za-z0-9-]{3,20}$' then raise exception 'Número de documento no válido'; end if;
  if v_cel is not null and length(regexp_replace(v_cel, '\D', '', 'g')) not between 10 and 15 then
    raise exception 'El celular debe tener entre 10 y 15 números';
  end if;
  update public.app_usuarios
  set nombres = v_nombres, apellidos = v_apellidos, nombre = v_nombres || ' ' || v_apellidos,
      tipo_doc = nullif(left(btrim(coalesce(p_tipo_doc, '')), 10), ''), cedula = p_cedula, celular = v_cel,
      perfil = nullif(left(btrim(coalesce(p_perfil, '')), 60), '')
  where user_id = p_user_id and rol <> 'owner';
end $$;
revoke all on function public.app_admin_datos(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.app_admin_datos(uuid, text, text, text, text, text, text) to authenticated;

-- Sucursal principal de una cuenta (null = sin definir). Si tiene sucursales limitadas, la principal queda entre ellas.
create function public.app_admin_sucursal_principal(p_user_id uuid, p_cuenta text, p_sucursal int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño administra usuarios'; end if;
  update public.app_permisos
  set sucursal_principal = case when p_sucursal > 0 then p_sucursal end,
      sucursales = case when p_sucursal > 0 and cardinality(sucursales) > 0 and not p_sucursal = any (sucursales)
                        then array(select distinct s from unnest(sucursales || p_sucursal) s order by s) else sucursales end
  where user_id = p_user_id and cuenta = p_cuenta;
end $$;
revoke all on function public.app_admin_sucursal_principal(uuid, text, int) from public, anon;
grant execute on function public.app_admin_sucursal_principal(uuid, text, int) to authenticated;

-- Perfiles: crear o cambiar (p_anterior = nombre que tenía, para renombrar) y borrar.
create function public.app_perfil_guardar(p_nombre text, p_anterior text, p_detalle text, p_modulos text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_nombre text := btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño administra perfiles'; end if;
  if length(v_nombre) < 2 or length(v_nombre) > 60 then raise exception 'Escribe el nombre del perfil'; end if;
  if coalesce(array_length(p_modulos, 1), 0) = 0 then raise exception 'Marca al menos un módulo'; end if;
  if coalesce(array_length(p_modulos, 1), 0) > 30 then raise exception 'Demasiados módulos'; end if;
  if p_anterior is not null and p_anterior <> v_nombre then
    if exists (select 1 from public.app_perfiles where nombre = v_nombre) then raise exception 'Ya hay un perfil con ese nombre'; end if;
    update public.app_perfiles set nombre = v_nombre where nombre = p_anterior;
    update public.app_usuarios set perfil = v_nombre where perfil = p_anterior;
  end if;
  insert into public.app_perfiles (nombre, detalle, modulos)
  values (v_nombre, nullif(left(btrim(coalesce(p_detalle, '')), 200), ''), p_modulos)
  on conflict (nombre) do update set detalle = excluded.detalle, modulos = excluded.modulos;
end $$;
revoke all on function public.app_perfil_guardar(text, text, text, text[]) from public, anon;
grant execute on function public.app_perfil_guardar(text, text, text, text[]) to authenticated;

create function public.app_perfil_borrar(p_nombre text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño administra perfiles'; end if;
  delete from public.app_perfiles where nombre = p_nombre;
end $$;
revoke all on function public.app_perfil_borrar(text) from public, anon;
grant execute on function public.app_perfil_borrar(text) to authenticated;

-- La lista de administración trae los datos nuevos, la sucursal principal, los perfiles y el ID de Effi de cada cuenta.
create or replace function public.app_admin_lista() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'usuarios', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', u.user_id, 'email', u.email, 'nombre', u.nombre, 'cedula', u.cedula, 'rol', u.rol, 'activo', u.activo,
        'nombres', u.nombres, 'apellidos', u.apellidos, 'tipo_doc', u.tipo_doc, 'celular', u.celular, 'perfil', u.perfil,
        'sociedades', u.sociedades, 'creado_en', u.creado_en, 'aprobado_por', u.aprobado_por, 'aprobado_en', u.aprobado_en,
        'ultimo_ingreso', (select last_sign_in_at from auth.users a where a.id = u.user_id),
        'permisos', coalesce((select jsonb_agg(jsonb_build_object('cuenta', p.cuenta, 'modulos', p.modulos, 'sucursales', p.sucursales,
                                'sucursal_principal', p.sucursal_principal) order by p.cuenta)
                              from public.app_permisos p where p.user_id = u.user_id), '[]'::jsonb)
      ) order by (u.rol = 'pendiente') desc, u.creado_en desc) from public.app_usuarios u), '[]'::jsonb),
    'cuentas', coalesce((select jsonb_agg(jsonb_build_object('slug', a.slug, 'nombre', a.nombre, 'tipo', a.tipo, 'pais', a.pais,
                           'sociedad', a.sociedad, 'empresa_id', e.empresa_id)
                         order by a.sociedad, a.tipo, a.slug)
                         from public.effi_accounts a left join public.effi_empresa e on e.cuenta = a.slug where a.activa), '[]'::jsonb),
    'sociedades', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'tipo', tipo) order by orden)
                            from public.app_sociedades), '[]'::jsonb),
    'perfiles', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'detalle', detalle, 'modulos', modulos) order by nombre)
                          from public.app_perfiles), '[]'::jsonb)
  ) end;
$$;

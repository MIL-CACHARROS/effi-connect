-- Restringir la entrada por dirección IP (como en Effi): el dueño pone a cada usuario una o varias IP autorizadas
-- (por ejemplo, el internet de la tienda). Fuera de ellas, el panel no lo deja entrar. Vacío = sin restricción.
-- El dueño nunca queda restringido. Solo el dueño las pone y las cambia.

alter table public.app_usuarios add column ips_permitidas text[] not null default array[]::text[];

create function public.app_admin_ips(p_user_id uuid, p_ips text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v text[];
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño pone las IP autorizadas'; end if;
  if p_user_id = auth.uid() then raise exception 'El dueño no se restringe a sí mismo'; end if;
  if coalesce(array_length(p_ips, 1), 0) > 20 then raise exception 'Máximo 20 direcciones IP'; end if;
  begin
    v := coalesce(array(select distinct host(btrim(x)::inet) from unnest(p_ips) x where btrim(x) <> '' order by 1), array[]::text[]);
  exception when others then
    raise exception 'Hay una dirección IP mal escrita (ejemplo de IP: 181.50.120.33)';
  end;
  update public.app_usuarios set ips_permitidas = v where user_id = p_user_id and rol <> 'owner';
end $$;
revoke all on function public.app_admin_ips(uuid, text[]) from public, anon;
grant execute on function public.app_admin_ips(uuid, text[]) to authenticated;

-- IP autorizadas del usuario que entra (vacío = puede entrar desde cualquier red). El panel lo consulta en cada página.
create function public.app_mis_ips() returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when u.rol = 'owner' then array[]::text[] else u.ips_permitidas end
                   from public.app_usuarios u where u.user_id = (select auth.uid())), array[]::text[]);
$$;
revoke all on function public.app_mis_ips() from public, anon;
grant execute on function public.app_mis_ips() to authenticated;

create or replace function public.app_admin_lista() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'usuarios', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', u.user_id, 'email', u.email, 'nombre', u.nombre, 'cedula', u.cedula, 'rol', u.rol, 'activo', u.activo,
        'nombres', u.nombres, 'apellidos', u.apellidos, 'tipo_doc', u.tipo_doc, 'celular', u.celular, 'perfil', u.perfil, 'ips', u.ips_permitidas,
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

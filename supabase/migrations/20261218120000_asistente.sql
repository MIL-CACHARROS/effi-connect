-- 🤖 Asistente del negocio (pestaña flotante de la derecha): meta de ventas del mes, lo que se debe a proveedores y avisos
-- del día. Las cifras salen de los indicadores que Effi ya calcula; la función asistente las trae cada 30 min.
-- Lo ven el dueño, los socios de la tienda y los empleados con el módulo "asistente".

create table public.asis_indicadores (
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  bloque text not null check (bloque in ('ventas', 'cartera', 'inventario', 'alertas')),
  desde date not null,
  hasta date not null,
  datos jsonb not null,
  actualizado_en timestamptz not null default now(),
  primary key (cuenta, bloque)
);
alter table public.asis_indicadores enable row level security;

-- Meta de ventas de cada mes (mes = día 1 del mes, en la hora de la empresa).
create table public.asis_metas (
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  mes date not null check (extract(day from mes) = 1),
  meta numeric not null check (meta > 0),
  actualizado_por text,
  actualizado_en timestamptz not null default now(),
  primary key (cuenta, mes)
);
alter table public.asis_metas enable row level security;

-- Pone la meta: dueño o socio de la tienda.
create or replace function public.asis_puede_meta(p_cuenta text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.app_es_owner() or exists (
    select 1 from public.app_usuarios u join public.effi_accounts a on a.slug = p_cuenta
    where u.user_id = (select auth.uid()) and u.activo and u.rol = 'socio' and a.sociedad = any (u.sociedades));
$$;
revoke all on function public.asis_puede_meta(text) from public, anon;
grant execute on function public.asis_puede_meta(text) to authenticated;

-- Tiendas en las que el usuario ve el asistente.
create or replace function public.asis_cuentas() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('cuenta', a.slug, 'nombre', a.nombre) order by a.slug), '[]'::jsonb)
  from public.effi_accounts a
  where a.tipo = 'tienda' and a.activa and a.slug = any (public.app_cuentas_visibles('asistente'));
$$;
revoke all on function public.asis_cuentas() from public, anon;
grant execute on function public.asis_cuentas() to authenticated;

create or replace function public.asis_resumen(p_cuenta text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with a as (
    select a.slug, (now() + make_interval(mins => a.tz_offset_min))::date as hoy
    from public.effi_accounts a where a.slug = p_cuenta
  )
  select case when not public.app_puede_ver(p_cuenta, 'asistente') then null else jsonb_build_object(
    'cuenta', a.slug,
    'hoy', a.hoy,
    'mes', date_trunc('month', a.hoy)::date,
    'meta', (select m.meta from public.asis_metas m where m.cuenta = a.slug and m.mes = date_trunc('month', a.hoy)::date),
    'puede_meta', public.asis_puede_meta(p_cuenta),
    'bloques', coalesce((select jsonb_object_agg(i.bloque, i.datos || jsonb_build_object('_desde', i.desde, '_hasta', i.hasta, '_actualizado', i.actualizado_en))
                         from public.asis_indicadores i where i.cuenta = a.slug), '{}'::jsonb)
  ) end
  from a;
$$;
revoke all on function public.asis_resumen(text) from public, anon;
grant execute on function public.asis_resumen(text) to authenticated;

create or replace function public.asis_guardar_meta(p_cuenta text, p_meta numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare v_mes date;
begin
  if not public.asis_puede_meta(p_cuenta) then raise exception 'Solo el dueño o un socio pone la meta'; end if;
  if p_meta is null or p_meta <= 0 then raise exception 'La meta debe ser mayor que cero'; end if;
  select date_trunc('month', (now() + make_interval(mins => a.tz_offset_min))::date)::date into v_mes
  from public.effi_accounts a where a.slug = p_cuenta;
  if v_mes is null then raise exception 'Cuenta desconocida'; end if;
  insert into public.asis_metas (cuenta, mes, meta, actualizado_por)
  values (p_cuenta, v_mes, round(p_meta), (select email from public.app_usuarios where user_id = (select auth.uid())))
  on conflict (cuenta, mes) do update set meta = excluded.meta, actualizado_por = excluded.actualizado_por, actualizado_en = now();
end;
$$;
revoke all on function public.asis_guardar_meta(text, numeric) from public, anon;
grant execute on function public.asis_guardar_meta(text, numeric) to authenticated;

create or replace function public.asis_refrescar() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'asistente',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 150000);
$$;
revoke all on function public.asis_refrescar() from public, anon, authenticated;
select cron.schedule('asistente-30min', '10,40 * * * *', $$ select public.asis_refrescar(); $$);

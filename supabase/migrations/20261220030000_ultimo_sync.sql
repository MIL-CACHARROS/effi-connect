-- El pie del menú dice "Actualizado hace …": última sincronización correcta con Effi de las cuentas que el usuario ve.
-- La web ya la pedía (app_ultimo_sync) pero la función no existía, así que siempre salía "Sin datos aún".
create or replace function public.app_ultimo_sync() returns timestamptz
language sql stable security definer set search_path = '' as $$
  select max(s.ultimo_ok) from public.effi_sync_state s
  where public.app_puede_ver(s.cuenta);
$$;
revoke all on function public.app_ultimo_sync() from public, anon;
grant execute on function public.app_ultimo_sync() to authenticated;

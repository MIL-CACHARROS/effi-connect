-- Doble factor en la API de datos, igual que en la página.
-- PostgREST corre esta función antes de CADA consulta (tablas y funciones). Si la persona tiene un código activado y
-- su sesión todavía no lo puso (aal1), la consulta no se atiende. Quien no tiene código activado sigue igual, y las
-- funciones del servidor (service_role) y las consultas sin sesión (anon) no se tocan.
create function public.app_exigir_codigo() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or coalesce(auth.jwt()->>'aal', 'aal1') = 'aal2' then return; end if;
  if exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified') then
    raise sqlstate 'PT403' using message = 'Falta el código de seguridad. Vuelve a entrar al panel.';
  end if;
end $$;
-- La llama PostgREST ya con el rol de quien consulta: los tres roles necesitan permiso. No devuelve ningún dato.
revoke all on function public.app_exigir_codigo() from public;
grant execute on function public.app_exigir_codigo() to anon, authenticated, service_role;

-- Para apagarla de emergencia (SQL Editor):
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
do $$
declare v_actual text;
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then return; end if;
  select split_part(c, '=', 2) into v_actual
  from pg_db_role_setting s cross join unnest(s.setconfig) c
  where s.setrole = 'authenticator'::regrole and c like 'pgrst.db_pre_request=%' limit 1;
  if coalesce(v_actual, '') not in ('', 'public.app_exigir_codigo') then
    raise exception 'La API ya tiene otra función previa (%): hay que unirlas a mano', v_actual;
  end if;
  alter role authenticator set pgrst.db_pre_request = 'public.app_exigir_codigo';
end $$;
notify pgrst, 'reload config';

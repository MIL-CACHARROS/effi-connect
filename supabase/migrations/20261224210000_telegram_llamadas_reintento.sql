-- 📞 Llamadas de alerta: si CallMeBot está saturado se vuelve a intentar cada 10 minutos, máximo 3 veces y solo durante la hora siguiente.
alter table public.tg_llamadas
  add column texto text,                              -- lo que se dice, para repetirlo igual
  add column pendientes text[] not null default '{}', -- usuarios a los que la saturación no dejó llamar
  add column intentos int not null default 1;

create function public.tg_llamadas_reintentar() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'informe-telegram',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"reintentar"}'::jsonb, timeout_milliseconds := 150000)
  where public.effi_functions_url() is not null
    and exists (select 1 from public.tg_llamadas_ajustes where activo)
    and exists (select 1 from public.tg_llamadas where cuenta is not null and cardinality(pendientes) > 0 and intentos < 4 and creado_en > now() - interval '1 hour');
$$;
revoke all on function public.tg_llamadas_reintentar() from public, anon, authenticated;
select cron.schedule('llamadas-telegram-reintento', '*/10 * * * *', $$ select public.tg_llamadas_reintentar(); $$);

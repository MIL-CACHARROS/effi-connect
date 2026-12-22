-- 📨 Informe por Telegram: también a personas (chat privado con el bot) y con una nota de voz que saluda antes del informe.
--   · Una persona aparece cuando abre el bot y toca Iniciar; no recibe nada hasta que el dueño le marque algo.
--   · La voz la hace Gemini con la llave que ya usa Compras. Solo se le manda la frase, nunca cifras. Se genera una vez:
--     después se reutiliza el audio que ya quedó en Telegram (voz_archivo).

alter table public.tg_grupos
  add column tipo text not null default 'grupo' check (tipo in ('grupo', 'persona')),
  add column voz boolean not null default true,
  add column voz_texto text not null default 'Hola equipo, les envío el informe diario. ¡Que tengan un buen día!',
  add column voz_archivo text;

create or replace function public.app_config_telegram() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else (
    select jsonb_build_object(
      'clave', exists (select 1 from vault.secrets where name = 'telegram_bot_token'),
      'gemini', exists (select 1 from vault.secrets where name = 'gemini_api_key'),
      'bot', a.bot, 'activo', a.activo, 'hora', a.hora,
      'grupos', coalesce((select jsonb_agg(jsonb_build_object('id', g.chat_id::text, 'titulo', g.titulo, 'tipo', g.tipo, 'voz', g.voz, 'voz_texto', g.voz_texto)
          order by g.tipo, g.titulo) from public.tg_grupos g), '[]'::jsonb),
      'cuentas', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'nombre', c.nombre) order by c.slug)
        from public.effi_accounts c where c.tipo = 'tienda' and c.activa and c.slug not like 'DEMO\_%'), '[]'::jsonb),
      'destinos', coalesce((select jsonb_agg(jsonb_build_object('grupo', d.chat_id::text, 'cuenta', d.cuenta, 'secciones', d.secciones,
          'ultimo', (select jsonb_build_object('fecha', e.fecha, 'ok', e.ok, 'mensaje', e.mensaje) from public.tg_envios e
                     where e.chat_id = d.chat_id and e.cuenta = d.cuenta order by e.fecha desc limit 1)))
        from public.tg_destinos d), '[]'::jsonb))
    from public.tg_ajustes a) end;
$$;

create function public.app_config_telegram_voz(p_grupo text, p_voz boolean, p_texto text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_texto text := btrim(regexp_replace(coalesce(p_texto, ''), '\s+', ' ', 'g'));
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño cambia la nota de voz'; end if;
  if v_texto = '' then raise exception 'Escribe lo que dice la nota de voz'; end if;
  if length(v_texto) > 200 then raise exception 'La frase es muy larga: máximo 200 letras'; end if;
  update public.tg_grupos set voz = coalesce(p_voz, false), voz_texto = v_texto,
    voz_archivo = case when voz_texto = v_texto then voz_archivo end
  where chat_id = p_grupo::bigint;
end $$;

-- Saca a una persona o un grupo de la lista (con lo que recibía).
create function public.app_config_telegram_quitar(p_grupo text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño quita personas o grupos'; end if;
  delete from public.tg_grupos where chat_id = p_grupo::bigint;
end $$;

revoke all on function public.app_config_telegram_voz(text, boolean, text) from public, anon;
revoke all on function public.app_config_telegram_quitar(text) from public, anon;
grant execute on function public.app_config_telegram_voz(text, boolean, text) to authenticated;
grant execute on function public.app_config_telegram_quitar(text) to authenticated;

create function public.tg_gemini() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'gemini_api_key';
$$;
revoke all on function public.tg_gemini() from public, anon, authenticated;
grant execute on function public.tg_gemini() to service_role;

-- Telegram solo guarda 24 horas quién tocó Iniciar: con clave guardada se revisa cada hora, aunque el envío esté apagado.
create or replace function public.tg_enviar_programado() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'informe-telegram',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"cron"}'::jsonb, timeout_milliseconds := 150000)
  where exists (select 1 from vault.secrets where name = 'telegram_bot_token') and public.effi_functions_url() is not null;
$$;

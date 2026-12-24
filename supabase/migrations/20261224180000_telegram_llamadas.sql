-- 📞 Llamadas de alerta por Telegram (CallMeBot): timbran a quien elija el dueño cuando pasa algo serio. Máximo 5 al día, de 8 a. m. a 8 p. m.
--   · CallMeBot es un servicio externo: solo recibe el usuario de Telegram y una frase sin cifras ni nombres. El detalle va por el bot propio.
--   · Apagadas hasta que el dueño marque a alguien y las encienda. Un aviso a varias personas cuenta como una sola llamada del día.
create table public.tg_llamadas_ajustes (
  id boolean primary key default true check (id),
  activo boolean not null default false,
  envios int not null default 15 check (envios between 1 and 1000),                         -- desde cuántos envíos por atender se llama
  actualizado_en timestamptz not null default now()
);
insert into public.tg_llamadas_ajustes default values;

-- Personas elegidas por el dueño: Telegram les timbra y el bot les manda el detalle.
create table public.tg_llamadas_personas (
  chat_id bigint primary key references public.tg_grupos (chat_id) on update cascade on delete cascade,
  usuario text not null -- @usuario de Telegram
);

create table public.tg_llamadas (
  id uuid primary key default gen_random_uuid(), -- también abre el audio: no se puede adivinar
  cuenta text references public.effi_accounts (slug) on delete cascade, -- null = prueba
  fecha date not null,
  claves text[] not null default '{}',
  audio text,                                     -- MP3 en base64; se borra al otro día
  ok boolean not null default false,
  mensaje text,
  creado_en timestamptz not null default now()
);
create index on public.tg_llamadas (fecha);
alter table public.tg_llamadas_ajustes enable row level security;
alter table public.tg_llamadas_personas enable row level security;
alter table public.tg_llamadas enable row level security;

create function public.app_config_llamadas() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else (
    select jsonb_build_object('activo', a.activo, 'envios', a.envios,
      'clave', exists (select 1 from vault.secrets where name = 'telegram_bot_token'),
      'personas', coalesce((select jsonb_agg(jsonb_build_object('id', g.chat_id::text, 'titulo', g.titulo, 'usuario', p.usuario) order by g.titulo)
        from public.tg_grupos g left join public.tg_llamadas_personas p on p.chat_id = g.chat_id where g.tipo = 'persona'), '[]'::jsonb),
      'ultimas', coalesce((select jsonb_agg(jsonb_build_object('cuando', l.creado_en, 'prueba', l.cuenta is null, 'ok', l.ok, 'mensaje', l.mensaje) order by l.creado_en desc)
        from (select * from public.tg_llamadas order by creado_en desc limit 5) l), '[]'::jsonb))
    from public.tg_llamadas_ajustes a) end;
$$;

-- A quién se llama. Sin usuario = no se le llama más.
create function public.app_config_llamadas_persona(p_chat text, p_usuario text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_usuario text := '@' || ltrim(btrim(coalesce(p_usuario, '')), '@'); v_chat bigint := p_chat::bigint;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño elige a quién se llama'; end if;
  if v_usuario = '@' then
    delete from public.tg_llamadas_personas where chat_id = v_chat;
    update public.tg_llamadas_ajustes set activo = false where id and not exists (select 1 from public.tg_llamadas_personas);
    return;
  end if;
  if v_usuario !~ '^@[A-Za-z][A-Za-z0-9_]{3,31}$' then raise exception 'Ese usuario de Telegram no es válido. Es el que empieza por @, no el nombre ni el número'; end if;
  if not exists (select 1 from public.tg_grupos where chat_id = v_chat and tipo = 'persona') then raise exception 'Esa persona ya no está en la lista'; end if;
  if (select count(*) from public.tg_llamadas_personas where chat_id <> v_chat) >= 5 then raise exception 'Máximo 5 personas'; end if;
  insert into public.tg_llamadas_personas (chat_id, usuario) values (v_chat, v_usuario)
  on conflict (chat_id) do update set usuario = excluded.usuario;
end $$;

create function public.app_config_llamadas_guardar(p_activo boolean, p_envios int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño cambia las llamadas'; end if;
  if p_envios is null or p_envios not between 1 and 1000 then raise exception 'Pon un número de envíos entre 1 y 1000'; end if;
  if p_activo and not exists (select 1 from public.tg_llamadas_personas) then raise exception 'Primero marca al menos a una persona'; end if;
  update public.tg_llamadas_ajustes set activo = coalesce(p_activo, false), envios = p_envios, actualizado_en = now() where id;
end $$;
revoke all on function public.app_config_llamadas() from public, anon;
revoke all on function public.app_config_llamadas_persona(text, text) from public, anon;
revoke all on function public.app_config_llamadas_guardar(boolean, int) from public, anon;
grant execute on function public.app_config_llamadas() to authenticated;
grant execute on function public.app_config_llamadas_persona(text, text) to authenticated;
grant execute on function public.app_config_llamadas_guardar(boolean, int) to authenticated;

-- Cada hora, al minuto 35 (el informe sale al 5).
create function public.tg_llamadas_programado() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'informe-telegram',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"llamadas"}'::jsonb, timeout_milliseconds := 150000)
  where exists (select 1 from public.tg_llamadas_ajustes where activo) and public.effi_functions_url() is not null;
$$;
revoke all on function public.tg_llamadas_programado() from public, anon, authenticated;
select cron.schedule('llamadas-telegram', '35 * * * *', $$ select public.tg_llamadas_programado(); $$);

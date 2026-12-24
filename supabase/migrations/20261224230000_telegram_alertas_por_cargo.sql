-- 📞 Alertas por cargo: tres avisos de contabilidad, hasta 15 personas y timbres de a uno.
alter table public.tg_llamadas_personas drop constraint tg_llamadas_personas_avisos_check;
alter table public.tg_llamadas_personas add constraint tg_llamadas_personas_avisos_check
  check (cardinality(avisos) > 0 and avisos <@ array['informe', 'envios', 'agotado', 'ventas', 'pagos', 'cartera', 'cajas']);
alter table public.tg_llamadas_personas add column llamado_en timestamptz; -- CallMeBot rechaza dos llamadas al mismo usuario en menos de 65 segundos
alter table public.tg_llamadas_ajustes add column llamando_desde timestamptz; -- hay un timbre en curso: los demás esperan
alter table public.tg_llamadas
  add column usuarios text[] not null default '{}',   -- quién recibió el aviso (vacío en los de antes: contaba para todos)
  add column por_llamar text[] not null default '{}', -- fila de timbres
  add column resultados jsonb not null default '{}';  -- usuario → cómo terminó su timbre

create or replace function public.app_config_llamadas_persona(p_chat text, p_usuario text, p_avisos text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_usuario text := '@' || ltrim(btrim(coalesce(p_usuario, '')), '@'); v_chat bigint := p_chat::bigint;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño elige a quién se llama'; end if;
  if coalesce(cardinality(p_avisos), 0) = 0 then
    delete from public.tg_llamadas_personas where chat_id = v_chat;
    update public.tg_llamadas_ajustes set activo = false where id and not exists (select 1 from public.tg_llamadas_personas);
    return;
  end if;
  if v_usuario !~ '^@[A-Za-z][A-Za-z0-9_]{3,31}$' then raise exception 'Primero pon el usuario de Telegram de esa persona. Es el que empieza por @, no el nombre ni el número'; end if;
  if not exists (select 1 from public.tg_grupos where chat_id = v_chat and tipo = 'persona') then raise exception 'Esa persona ya no está en la lista'; end if;
  if (select count(*) from public.tg_llamadas_personas where chat_id <> v_chat) >= 15 then raise exception 'Máximo 15 personas'; end if;
  insert into public.tg_llamadas_personas (chat_id, usuario, avisos) values (v_chat, v_usuario, p_avisos)
  on conflict (chat_id) do update set usuario = excluded.usuario, avisos = excluded.avisos;
end $$;

-- Timbres que ya se pueden hacer: encendidas, en horario y sin haber llamado a esa persona hace un momento.
create function public.tg_llamadas_listas() returns table (id uuid, usuario text, creado_en timestamptz)
language sql stable security definer set search_path = '' as $$
  select l.id, u.usuario, l.creado_en
  from public.tg_llamadas l
  cross join lateral unnest(l.por_llamar) as u(usuario)
  join public.tg_llamadas_personas p on p.usuario = u.usuario
  join public.effi_accounts c on c.slug = l.cuenta
  where l.creado_en > now() - interval '2 hours' and (p.llamado_en is null or p.llamado_en < now() - interval '70 seconds')
    and extract(hour from (now() at time zone 'utc') + make_interval(mins => c.tz_offset_min)) between 8 and 19
    and exists (select 1 from public.tg_llamadas_ajustes a where a.activo and (a.llamando_desde is null or a.llamando_desde < now() - interval '60 seconds'));
$$;

-- Aparta el siguiente timbre. Uno a la vez entre todos, para no saturar a CallMeBot.
create function public.tg_llamada_tomar() returns table (id uuid, usuario text, texto text, tiene_audio boolean)
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_usuario text;
begin
  perform 1 from public.tg_llamadas_ajustes for update;
  select x.id, x.usuario into v_id, v_usuario from public.tg_llamadas_listas() x order by x.creado_en, x.usuario limit 1;
  if v_id is null then return; end if;
  update public.tg_llamadas_ajustes a set llamando_desde = now() where a.id;
  update public.tg_llamadas_personas p set llamado_en = now() where p.usuario = v_usuario;
  return query update public.tg_llamadas l set por_llamar = array_remove(l.por_llamar, v_usuario) where l.id = v_id
    returning l.id, v_usuario, l.texto, l.audio is not null;
end $$;

create function public.tg_llamada_resultado(p_id uuid, p_usuario text, p_ok boolean, p_saturado boolean, p_mensaje text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.tg_llamadas_ajustes a set llamando_desde = null where a.id;
  update public.tg_llamadas_personas p set llamado_en = now() where p.usuario = p_usuario;
  update public.tg_llamadas l set resultados = l.resultados || jsonb_build_object(p_usuario, jsonb_build_object('ok', p_ok, 'mensaje', p_mensaje)),
    pendientes = array_remove(l.pendientes, p_usuario) || case when p_saturado then array[p_usuario] else '{}'::text[] end
  where l.id = p_id;
  update public.tg_llamadas l set ok = r.ok, mensaje = r.mensaje
  from (select bool_and((x.value->>'ok')::boolean) as ok,
          string_agg(x.key || ': ' || (x.value->>'mensaje'), ' · ' order by (x.value->>'ok')::boolean, x.key) as mensaje
        from public.tg_llamadas t cross join lateral jsonb_each(t.resultados) x where t.id = p_id) r
  where l.id = p_id;
end $$;

-- Los que se saltó la saturación vuelven a la fila: cada 10 minutos, máximo 3 veces, durante la hora siguiente.
create or replace function public.tg_llamadas_reintentar() returns bigint
language sql security definer set search_path = '' as $$
  with x as (
    update public.tg_llamadas set por_llamar = pendientes, pendientes = '{}', intentos = intentos + 1
    where cuenta is not null and cardinality(pendientes) > 0 and cardinality(por_llamar) = 0 and intentos < 4 and creado_en > now() - interval '1 hour'
    returning 1)
  select count(*) from x;
$$;

create function public.tg_llamadas_fila() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'informe-telegram',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"fila"}'::jsonb, timeout_milliseconds := 150000)
  where public.effi_functions_url() is not null and exists (select 1 from public.tg_llamadas_listas());
$$;

revoke all on function public.tg_llamadas_listas() from public, anon, authenticated;
revoke all on function public.tg_llamada_tomar() from public, anon, authenticated;
revoke all on function public.tg_llamada_resultado(uuid, text, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.tg_llamadas_fila() from public, anon, authenticated;
grant execute on function public.tg_llamada_tomar() to service_role;
grant execute on function public.tg_llamada_resultado(uuid, text, boolean, boolean, text) to service_role;
select cron.schedule('llamadas-telegram-fila', '* * * * *', $$ select public.tg_llamadas_fila(); $$);

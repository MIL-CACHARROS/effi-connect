-- 📞 Llamadas de alerta: el dueño marca de qué se le avisa a cada persona.
alter table public.tg_llamadas_personas add column avisos text[] not null default array['informe', 'envios', 'agotado', 'ventas']
  check (cardinality(avisos) > 0 and avisos <@ array['informe', 'envios', 'agotado', 'ventas']);
-- Un mismo aviso puede salir con frases distintas (una fila por frase); la tanda las junta para contar el tope del día.
alter table public.tg_llamadas add column tanda uuid not null default gen_random_uuid();

create or replace function public.app_config_llamadas() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else (
    select jsonb_build_object('activo', a.activo, 'envios', a.envios,
      'clave', exists (select 1 from vault.secrets where name = 'telegram_bot_token'),
      'personas', coalesce((select jsonb_agg(jsonb_build_object('id', g.chat_id::text, 'titulo', g.titulo, 'usuario', p.usuario, 'avisos', coalesce(to_jsonb(p.avisos), '[]'::jsonb)) order by g.titulo)
        from public.tg_grupos g left join public.tg_llamadas_personas p on p.chat_id = g.chat_id where g.tipo = 'persona'), '[]'::jsonb),
      'ultimas', coalesce((select jsonb_agg(jsonb_build_object('cuando', l.creado_en, 'prueba', l.cuenta is null, 'ok', l.ok, 'mensaje', l.mensaje) order by l.creado_en desc)
        from (select * from public.tg_llamadas order by creado_en desc limit 5) l), '[]'::jsonb))
    from public.tg_llamadas_ajustes a) end;
$$;

drop function public.app_config_llamadas_persona(text, text);
-- A quién se llama y de qué. Sin avisos = no se le llama más.
create function public.app_config_llamadas_persona(p_chat text, p_usuario text, p_avisos text[]) returns void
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
  if (select count(*) from public.tg_llamadas_personas where chat_id <> v_chat) >= 5 then raise exception 'Máximo 5 personas'; end if;
  insert into public.tg_llamadas_personas (chat_id, usuario, avisos) values (v_chat, v_usuario, p_avisos)
  on conflict (chat_id) do update set usuario = excluded.usuario, avisos = excluded.avisos;
end $$;
revoke all on function public.app_config_llamadas_persona(text, text, text[]) from public, anon;
grant execute on function public.app_config_llamadas_persona(text, text, text[]) to authenticated;

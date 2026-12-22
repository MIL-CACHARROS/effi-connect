-- Conector de Lucid Bot para Claude (función `lucid-bot`, solo consulta).
--   · La API key de Lucid Bot se guarda cifrada en Vault y nunca se devuelve al navegador.
--   · Claude entra con una clave propia: se crea en Configuración, se muestra una sola vez y aquí queda solo su huella.

create table public.conector_claves (
  servicio text primary key check (servicio in ('lucid_bot')),
  huella text not null,
  creada_en timestamptz not null default now(),
  usada_en timestamptz
);
alter table public.conector_claves enable row level security;
revoke all on public.conector_claves from public, anon, authenticated;

create function public.app_config_lucid_estado() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'llave', exists (select 1 from vault.secrets where name = 'lucid_bot_api_key'),
    'clave_creada_en', (select creada_en from public.conector_claves where servicio = 'lucid_bot'),
    'clave_usada_en', (select usada_en from public.conector_claves where servicio = 'lucid_bot')) end;
$$;

create function public.app_config_guardar_lucid_bot(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := btrim(coalesce(p_key, '')); v_id uuid;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar llaves'; end if;
  if v_key = '' then
    delete from vault.secrets where name = 'lucid_bot_api_key';
    return;
  end if;
  if length(v_key) < 10 or length(v_key) > 500 or v_key ~ '[^!-~]' then
    raise exception 'La llave de Lucid Bot parece incompleta: cópiala entera, sin espacios';
  end if;
  select id into v_id from vault.secrets where name = 'lucid_bot_api_key';
  if v_id is null then perform vault.create_secret(v_key, 'lucid_bot_api_key', 'API key de Lucid Bot (conector de consulta)');
  else perform vault.update_secret(v_id, v_key); end if;
end $$;

-- Crea (o cambia) la clave con la que entra Claude. Es la única vez que se ve; la anterior deja de servir.
create function public.app_config_lucid_crear_clave() returns text
language plpgsql security definer set search_path = '' as $$
declare v_clave text := 'mc_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede crear la clave'; end if;
  insert into public.conector_claves (servicio, huella) values ('lucid_bot', encode(sha256(convert_to(v_clave, 'UTF8')), 'hex'))
  on conflict (servicio) do update set huella = excluded.huella, creada_en = now(), usada_en = null;
  return v_clave;
end $$;

-- Para la función `lucid-bot`: sin fila = clave de entrada equivocada; api_key nula = falta pegar la llave de Lucid Bot.
create function public.lucid_bot_entrar(p_clave text) returns table (api_key text)
language plpgsql security definer set search_path = '' as $$
begin
  update public.conector_claves set usada_en = now()
   where servicio = 'lucid_bot' and huella = encode(sha256(convert_to(coalesce(p_clave, ''), 'UTF8')), 'hex');
  if not found then return; end if;
  return query select (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'lucid_bot_api_key')::text;
end $$;

revoke all on function public.app_config_lucid_estado() from public, anon;
revoke all on function public.app_config_guardar_lucid_bot(text) from public, anon;
revoke all on function public.app_config_lucid_crear_clave() from public, anon;
revoke all on function public.lucid_bot_entrar(text) from public, anon, authenticated;
grant execute on function public.app_config_lucid_estado() to authenticated;
grant execute on function public.app_config_guardar_lucid_bot(text) to authenticated;
grant execute on function public.app_config_lucid_crear_clave() to authenticated;
grant execute on function public.lucid_bot_entrar(text) to service_role;

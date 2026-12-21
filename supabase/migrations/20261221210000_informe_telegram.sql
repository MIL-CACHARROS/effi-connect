-- 📨 Informe diario por Telegram: un mensaje por empresa a cada grupo que elija el dueño.
-- Lo arma y lo envía la función informe-telegram con un bot de Telegram (gratis). Todo se configura en Configuración.
--   · telegram_bot_token (Vault) → clave del bot que da @BotFather. Solo se escribe; nunca se devuelve.
--   · Un solo bot sirve para todos los grupos. Cada grupo recibe las empresas y las partes del informe que se le marquen.

create table public.tg_ajustes (
  id boolean primary key default true check (id),
  activo boolean not null default false,
  hora int not null default 7 check (hora between 0 and 23), -- hora local de cada empresa; antes de mediodía se informa el día anterior
  bot text,                                                  -- @usuario del bot (lo dice Telegram)
  actualizado_en timestamptz not null default now()
);
insert into public.tg_ajustes default values;

-- Grupos en los que está el bot (los descubre la función al pulsar "Buscar grupos").
create table public.tg_grupos (
  chat_id bigint primary key,
  titulo text not null,
  visto_en timestamptz not null default now()
);

create table public.tg_destinos (
  chat_id bigint not null references public.tg_grupos (chat_id) on update cascade on delete cascade,
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  secciones text[] not null check (cardinality(secciones) > 0 and secciones <@ array['ventas', 'metas', 'cambios', 'agotados', 'quietos', 'enlinea', 'cartera']),
  primary key (chat_id, cuenta)
);

-- Un envío por grupo, empresa y día: evita repetir el informe y deja ver si algo falló.
create table public.tg_envios (
  chat_id bigint not null references public.tg_grupos (chat_id) on update cascade on delete cascade,
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  fecha date not null,
  ok boolean not null default false,
  mensaje text,
  intento_en timestamptz not null default now(),
  primary key (chat_id, cuenta, fecha)
);

-- Sin políticas: con RLS nadie las lee directo; solo las funciones de abajo (dueño) y el servidor.
alter table public.tg_ajustes enable row level security;
alter table public.tg_grupos enable row level security;
alter table public.tg_destinos enable row level security;
alter table public.tg_envios enable row level security;

-- ───────── Configuración (solo el dueño) ─────────
create function public.app_config_telegram() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else (
    select jsonb_build_object(
      'clave', exists (select 1 from vault.secrets where name = 'telegram_bot_token'),
      'bot', a.bot, 'activo', a.activo, 'hora', a.hora,
      'grupos', coalesce((select jsonb_agg(jsonb_build_object('id', g.chat_id::text, 'titulo', g.titulo) order by g.titulo) from public.tg_grupos g), '[]'::jsonb),
      'cuentas', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'nombre', c.nombre) order by c.slug)
        from public.effi_accounts c where c.tipo = 'tienda' and c.activa and c.slug not like 'DEMO\_%'), '[]'::jsonb),
      'destinos', coalesce((select jsonb_agg(jsonb_build_object('grupo', d.chat_id::text, 'cuenta', d.cuenta, 'secciones', d.secciones,
          'ultimo', (select jsonb_build_object('fecha', e.fecha, 'ok', e.ok, 'mensaje', e.mensaje) from public.tg_envios e
                     where e.chat_id = d.chat_id and e.cuenta = d.cuenta order by e.fecha desc limit 1)))
        from public.tg_destinos d), '[]'::jsonb))
    from public.tg_ajustes a) end;
$$;

create function public.app_config_guardar_telegram_clave(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := btrim(coalesce(p_key, '')); v_id uuid; v_antes text;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar llaves'; end if;
  select id, decrypted_secret into v_id, v_antes from vault.decrypted_secrets where name = 'telegram_bot_token';
  if v_key = '' then
    delete from vault.secrets where name = 'telegram_bot_token';
    delete from public.tg_grupos where true;
    update public.tg_ajustes set activo = false, bot = null, actualizado_en = now() where id;
    return;
  end if;
  if v_key !~ '^\d{6,}:[A-Za-z0-9_-]{30,}$' then
    raise exception 'Esa no parece la clave del bot. Es la que empieza por números y dos puntos: cópiala entera desde BotFather';
  end if;
  -- Otro bot: los grupos del anterior ya no sirven. Si es el mismo bot con clave nueva, se conservan.
  if v_antes is not null and split_part(v_antes, ':', 1) <> split_part(v_key, ':', 1) then
    delete from public.tg_grupos where true;
    update public.tg_ajustes set bot = null where id;
  end if;
  if v_id is null then perform vault.create_secret(v_key, 'telegram_bot_token', 'Clave del bot de Telegram (informe diario)');
  else perform vault.update_secret(v_id, v_key); end if;
end $$;

-- Qué partes del informe de una empresa recibe un grupo. Sin partes = no se le envía.
create function public.app_config_telegram_destino(p_grupo text, p_cuenta text, p_secciones text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño elige los grupos'; end if;
  if coalesce(cardinality(p_secciones), 0) = 0 then
    delete from public.tg_destinos where chat_id = p_grupo::bigint and cuenta = p_cuenta;
    return;
  end if;
  if not exists (select 1 from public.effi_accounts where slug = p_cuenta) then raise exception 'Cuenta desconocida'; end if;
  if not exists (select 1 from public.tg_grupos where chat_id = p_grupo::bigint) then raise exception 'Ese grupo ya no está: pulsa «Buscar grupos»'; end if;
  insert into public.tg_destinos (chat_id, cuenta, secciones) values (p_grupo::bigint, p_cuenta, p_secciones)
  on conflict (chat_id, cuenta) do update set secciones = excluded.secciones;
end $$;

create function public.app_config_telegram_horario(p_activo boolean, p_hora int) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño cambia el horario'; end if;
  if p_hora is null or p_hora not between 0 and 23 then raise exception 'Hora no válida'; end if;
  if p_activo and not exists (select 1 from vault.secrets where name = 'telegram_bot_token') then raise exception 'Primero guarda la clave del bot'; end if;
  if p_activo and not exists (select 1 from public.tg_destinos) then raise exception 'Primero marca qué recibe al menos un grupo'; end if;
  update public.tg_ajustes set activo = coalesce(p_activo, false), hora = p_hora, actualizado_en = now() where id;
end $$;

revoke all on function public.app_config_telegram() from public, anon;
revoke all on function public.app_config_guardar_telegram_clave(text) from public, anon;
revoke all on function public.app_config_telegram_destino(text, text, text[]) from public, anon;
revoke all on function public.app_config_telegram_horario(boolean, int) from public, anon;
grant execute on function public.app_config_telegram() to authenticated;
grant execute on function public.app_config_guardar_telegram_clave(text) to authenticated;
grant execute on function public.app_config_telegram_destino(text, text, text[]) to authenticated;
grant execute on function public.app_config_telegram_horario(boolean, int) to authenticated;

-- ───────── Servidor (función informe-telegram) ─────────
create function public.tg_clave() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'telegram_bot_token';
$$;

-- Aparta el envío de hoy: true solo si todavía no salió bien.
create function public.tg_reclamar(p_chat bigint, p_cuenta text, p_fecha date) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.tg_envios (chat_id, cuenta, fecha, mensaje) values (p_chat, p_cuenta, p_fecha, 'Enviando…')
  on conflict (chat_id, cuenta, fecha) do update set intento_en = now(), mensaje = 'Enviando…'
    where not public.tg_envios.ok and public.tg_envios.intento_en < now() - interval '10 minutes';
  return found;
end $$;

-- Lo que el informe toma de la base: metas del mes, cambios por categoría contra el mismo día de la semana pasada e inventario.
create function public.tg_datos(p_cuenta text, p_dia date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with mes as (select date_trunc('month', p_dia)::date as ini),
  cat as (
    select coalesce(a.nombre_categoria, 'Sin categoría') as nombre,
      sum(d.total) filter (where d.dia = p_dia) as ahora, sum(d.total) filter (where d.dia = p_dia - 7) as antes
    from public.asis_ventas_dia d join public.inv_articulos a on a.cuenta = d.cuenta and a.id = d.articulo
    where d.cuenta = p_cuenta and d.dia in (p_dia, p_dia - 7)
    group by 1
  ),
  inv as (
    select x.descripcion, coalesce(v30.unidades, 0) as u30, coalesce(v90.unidades, 0) as u90, coalesce(x.stock_en_compras, 0) as en_compras,
      coalesce(x.stock_empresa, (select sum((b->>'stock')::numeric) from jsonb_array_elements(x.stock_bodegas) b), 0) as stock,
      coalesce(x.costo_promedio, x.costo_ultimo, 0) as costo
    from public.inv_articulos x
    left join public.inv_ventas v30 on v30.cuenta = x.cuenta and v30.dias = 30 and v30.articulo = x.id
    left join public.inv_ventas v90 on v90.cuenta = x.cuenta and v90.dias = 90 and v90.articulo = x.id
    where x.cuenta = p_cuenta and coalesce(x.gestion_stock, 1) > 0
  )
  select jsonb_build_object(
    -- vendido = null cuando la meta es de la empresa o de una sucursal: esas cifras las da Effi con IVA.
    'metas', coalesce((select jsonb_agg(jsonb_build_object('meta', m.meta, 'sucursal', m.sucursal,
        'nombre', nullif(concat_ws(' · ',
          (select max(a.nombre_categoria) from public.inv_articulos a where a.cuenta = p_cuenta and a.categoria = m.categoria),
          (select max(a.nombre_marca) from public.inv_articulos a where a.cuenta = p_cuenta and a.marca = m.marca)), ''),
        'vendido', case when m.categoria is null and m.marca is null then null else (
          select coalesce(sum(d.total), 0) from public.asis_ventas_dia d
          join public.inv_articulos a on a.cuenta = d.cuenta and a.id = d.articulo
          where d.cuenta = p_cuenta and d.dia between mes.ini and p_dia
            and (m.sucursal is null or d.sucursal = m.sucursal)
            and (m.categoria is null or a.categoria = m.categoria) and (m.marca is null or a.marca = m.marca)) end)
        order by (m.sucursal is null and m.categoria is null and m.marca is null) desc, m.id)
      from public.asis_metas m where m.cuenta = p_cuenta and m.mes = mes.ini), '[]'::jsonb),
    -- Solo si los dos días están contados (si no, la comparación engaña).
    'categorias', case when (select count(*) from public.asis_dias d where d.cuenta = p_cuenta and d.dia in (p_dia, p_dia - 7)) < 2 then null
      else coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'ahora', coalesce(ahora, 0), 'antes', coalesce(antes, 0))) from cat), '[]'::jsonb) end,
    'agotados', jsonb_build_object('n', (select count(*) from inv where stock <= 0 and u30 > 0 and en_compras <= 0),
      'top', coalesce((select jsonb_agg(jsonb_build_object('nombre', descripcion, 'u30', u30) order by u30 desc)
        from (select * from inv where stock <= 0 and u30 > 0 and en_compras <= 0 order by u30 desc limit 3) x), '[]'::jsonb)),
    'por_agotarse', jsonb_build_object('n', (select count(*) from inv where stock > 0 and u30 > 0 and en_compras <= 0 and stock / (u30 / 30.0) <= 7),
      'top', coalesce((select jsonb_agg(jsonb_build_object('nombre', descripcion, 'stock', stock, 'dias', floor(stock / (u30 / 30.0))) order by u30 desc)
        from (select * from inv where stock > 0 and u30 > 0 and en_compras <= 0 and stock / (u30 / 30.0) <= 7 order by u30 desc limit 3) x), '[]'::jsonb)),
    -- Sin ventas en 90 días cargadas no se puede decir que algo está quieto.
    'quietos', case when not exists (select 1 from public.inv_ventas where cuenta = p_cuenta and dias = 90) then null
      else (select jsonb_build_object('n', count(*), 'valor', round(coalesce(sum(stock * costo), 0))) from inv where stock > 0 and u90 = 0) end)
  from mes;
$$;

revoke all on function public.tg_clave() from public, anon, authenticated;
revoke all on function public.tg_reclamar(bigint, text, date) from public, anon, authenticated;
revoke all on function public.tg_datos(text, date) from public, anon, authenticated;
grant execute on function public.tg_clave() to service_role;
grant execute on function public.tg_reclamar(bigint, text, date) to service_role;
grant execute on function public.tg_datos(text, date) to service_role;

-- Cada hora, al minuto 5: la función revisa qué empresas están en su hora de envío (y reintenta si algo falló).
create function public.tg_enviar_programado() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'informe-telegram',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"cron"}'::jsonb, timeout_milliseconds := 150000)
  where exists (select 1 from public.tg_ajustes where activo) and public.effi_functions_url() is not null;
$$;
revoke all on function public.tg_enviar_programado() from public, anon, authenticated;
select cron.schedule('informe-telegram', '5 * * * *', $$ select public.tg_enviar_programado(); $$);

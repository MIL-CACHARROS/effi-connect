-- La pauta de Meta contra la venta neta (sin devoluciones), sin depender de un navegador abierto:
--   · El dueño pega el token de Meta en Configuración (antes solo se podía con scripts/push-meta.mjs) y se trae el historial.
--   · El gasto de un país va a UNA sola tienda: con dos tiendas en el mismo país antes se contaba doble.
--   · Gasto y chats por anuncio, y el resumen por mes de pauta contra guías, para el panel y para el conector de Claude.

-- ───────── Una sola tienda por país paga la pauta ─────────
create function public.app_tienda_pauta(p_pais text) returns text
language sql stable security definer set search_path = '' as $$
  select slug from public.effi_accounts where tipo = 'tienda' and pais = p_pais and recibe_meta order by created_at, slug limit 1;
$$;
revoke all on function public.app_tienda_pauta(text) from public, anon, authenticated;
grant execute on function public.app_tienda_pauta(text) to service_role;

do $$
declare f text; v text;
begin
  foreach f in array array['public.meta_guardar(jsonb, text[], date, date)', 'public.app_cargar(text, text, text, jsonb, bigint, jsonb)'] loop
    v := pg_get_functiondef(f::regprocedure);
    if position('and a.recibe_meta' in v) = 0 then raise exception 'No se encontró recibe_meta en %', f; end if;
    execute replace(v, 'and a.recibe_meta', 'and a.slug = public.app_tienda_pauta(a.pais)');
  end loop;
end $$;

-- ───────── Gasto y chats por anuncio ─────────
create table public.meta_anuncios_dia (
  cuenta_id text not null,
  fecha date not null,
  anuncio_id text not null,
  anuncio text not null,
  conjunto text,
  campana text,
  gasto_cop numeric not null default 0,
  chats integer not null default 0,
  primary key (cuenta_id, fecha, anuncio_id)
);
create index meta_anuncios_dia_fecha on public.meta_anuncios_dia (fecha);
alter table public.meta_anuncios_dia enable row level security;

create function public.meta_guardar_anuncios(p_filas jsonb, p_cuenta_id text, p_desde date, p_hasta date) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  delete from public.meta_anuncios_dia where cuenta_id = p_cuenta_id and fecha between p_desde and p_hasta;
  insert into public.meta_anuncios_dia (cuenta_id, fecha, anuncio_id, anuncio, conjunto, campana, gasto_cop, chats)
  select p_cuenta_id, r.fecha, r.anuncio_id, r.anuncio, r.conjunto, r.campana, r.gasto_cop, coalesce(r.chats, 0)
  from jsonb_to_recordset(p_filas) as r(fecha date, anuncio_id text, anuncio text, conjunto text, campana text, gasto_cop numeric, chats integer)
  where r.fecha between p_desde and p_hasta
  on conflict (cuenta_id, fecha, anuncio_id) do update set gasto_cop = excluded.gasto_cop, chats = excluded.chats;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.meta_guardar_anuncios(jsonb, text, date, date) from public, anon, authenticated;
grant execute on function public.meta_guardar_anuncios(jsonb, text, date, date) to service_role;

-- ───────── Última revisión (para decirle al dueño si el token sirvió) ─────────
create table public.meta_estado (
  id boolean primary key default true check (id),
  revisado_en timestamptz,
  error text
);
alter table public.meta_estado enable row level security;

create function public.meta_anotar(p_error text) returns void
language sql security definer set search_path = '' as $$
  insert into public.meta_estado (id, revisado_en, error) values (true, now(), left(p_error, 300))
  on conflict (id) do update set revisado_en = excluded.revisado_en, error = excluded.error;
$$;
revoke all on function public.meta_anotar(text) from public, anon, authenticated;
grant execute on function public.meta_anotar(text) to service_role;

-- ───────── Configuración (solo el dueño) ─────────
-- Pide el gasto de los últimos 6 meses (desde julio de 2026), de a 30 días por llamada.
create function public.meta_historial() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_hoy date := (now() at time zone 'America/Bogota')::date; v_ini date; v_n integer := 0;
begin
  for v_ini in select d::date from generate_series(greatest(date '2026-07-01', v_hoy - 180)::timestamp, v_hoy::timestamp, interval '30 days') d loop
    perform net.http_post(
      url := public.effi_functions_url() || 'meta-gasto?desde=' || v_ini || '&hasta=' || least(v_ini + 29, v_hoy),
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
      body := '{}'::jsonb, timeout_milliseconds := 150000);
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.meta_historial() from public, anon, authenticated;

create function public.app_config_meta_estado() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'token', exists (select 1 from vault.secrets where name = 'meta_access_token'),
    'revisado_en', (select revisado_en from public.meta_estado),
    'error', (select error from public.meta_estado),
    'cuentas', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'ultima_sync', ultima_sync, 'error', ultimo_error) order by nombre)
      from public.meta_cuentas_ads where not excluir), '[]'::jsonb),
    'tiendas', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'nombre', nombre, 'pais', pais,
        'recibe', slug = public.app_tienda_pauta(pais)) order by pais, created_at)
      from public.effi_accounts a where tipo = 'tienda'
        and (select count(*) from public.effi_accounts b where b.tipo = 'tienda' and b.pais = a.pais) > 1), '[]'::jsonb)) end;
$$;

create function public.app_config_guardar_meta(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_token text := regexp_replace(coalesce(p_token, ''), '\s', '', 'g'); v_id uuid;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar llaves'; end if;
  if v_token = '' then
    delete from vault.secrets where name = 'meta_access_token';
    delete from public.meta_estado where id;
    return;
  end if;
  if v_token !~ '^EA[A-Za-z0-9]{50,}$' then
    raise exception 'Esa no parece la llave de Meta: empieza por EA y es muy larga. Cópiala entera';
  end if;
  select id into v_id from vault.secrets where name = 'meta_access_token';
  if v_id is null then perform vault.create_secret(v_token, 'meta_access_token', 'Token de Meta (solo lectura de anuncios)');
  else perform vault.update_secret(v_id, v_token); end if;
  delete from public.meta_estado where id;
  perform public.meta_historial();
end $$;

-- Cambia la tienda que paga la pauta de su país y le pasa el gasto que ya estaba guardado en las otras.
create function public.app_config_meta_tienda(p_slug text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_pais text; v_otras text[];
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede cambiarla'; end if;
  select pais into v_pais from public.effi_accounts where slug = p_slug and tipo = 'tienda';
  if v_pais is null then raise exception 'Esa empresa no existe'; end if;
  select coalesce(array_agg(slug), '{}') into v_otras from public.effi_accounts where tipo = 'tienda' and pais = v_pais and slug <> p_slug;
  update public.effi_accounts set recibe_meta = (slug = p_slug) where tipo = 'tienda' and pais = v_pais;
  insert into public.app_publicidad_campanas (cuenta, fecha, cuenta_ads, campana, monto_cop, carga_id)
  select distinct on (fecha, cuenta_ads, campana) p_slug, fecha, cuenta_ads, campana, monto_cop, carga_id
  from public.app_publicidad_campanas where cuenta = any (v_otras) on conflict do nothing;
  insert into public.app_publicidad_diaria (cuenta, fecha, cuenta_ads, monto_cop)
  select distinct on (fecha, cuenta_ads) p_slug, fecha, cuenta_ads, monto_cop
  from public.app_publicidad_diaria where cuenta = any (v_otras) on conflict do nothing;
  delete from public.app_publicidad_campanas where cuenta = any (v_otras);
  delete from public.app_publicidad_diaria where cuenta = any (v_otras);
end $$;

-- ───────── Pauta contra venta neta ─────────
-- Por tienda y mes de la guía: despachadas, entregadas, devueltas, sin resultado, venta entregada, cobros de la
-- transportadora (wallet) y pauta. "queda" = venta entregada − cobros − pauta, ANTES del costo del producto.
-- Los montos van en la moneda de la tienda. Interna: quien la llama decide las tiendas.
create function public.pauta_neta(p_cuentas text[], p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as (
    select v.cuenta, date_trunc('month', v.fecha_local)::date as mes,
      count(*) as despachadas,
      count(*) filter (where v.estado_u = 'ENTREGADO') as entregadas,
      count(*) filter (where v.estado_u = 'DEVOLUCION') as devueltas,
      count(*) filter (where v.estado_u in ('PENDIENTE', 'EN_TRANSITO', 'NOVEDAD', 'EN_OFICINA')) as abiertas,
      coalesce(sum(coalesce(nullif(v.valor_recaudo, 0), v.valor_declarado, 0)) filter (where v.estado_u = 'ENTREGADO'), 0) as venta_neta,
      coalesce(sum(coalesce(w.flete, 0) + coalesce(w.flete_dev, 0) + coalesce(w.fulfillment, 0) + coalesce(w.x4, 0)), 0) as cobros
    from public.v_guias v
    left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    where v.cuenta = any (p_cuentas) and not v.anulada and v.estado_u <> 'EXCLUIDA'
      and v.fecha_trans >= p_desde::timestamptz - interval '1 day' and v.fecha_trans < p_hasta::timestamptz + interval '2 days'
      and v.fecha_local between p_desde and p_hasta
    group by 1, 2
  ),
  a as (
    select cuenta, date_trunc('month', fecha)::date as mes, sum(public.app_cop_a_local_dia(cuenta, monto_cop, fecha)) as pauta,
      count(distinct fecha) as dias_pauta
    from public.app_publicidad_diaria where cuenta = any (p_cuentas) and fecha between p_desde and p_hasta group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'cuenta', cuenta, 'mes', to_char(mes, 'YYYY-MM'),
      'despachadas', coalesce(g.despachadas, 0), 'entregadas', coalesce(g.entregadas, 0), 'devueltas', coalesce(g.devueltas, 0), 'abiertas', coalesce(g.abiertas, 0),
      'pct_devolucion', round(g.devueltas::numeric / nullif(g.entregadas + g.devueltas, 0), 4),
      'venta_neta', coalesce(g.venta_neta, 0), 'cobros', coalesce(g.cobros, 0),
      'pauta', a.pauta, 'dias_pauta', coalesce(a.dias_pauta, 0),
      'pauta_por_entregado', round(a.pauta / nullif(g.entregadas, 0)),
      'queda', case when a.pauta is not null then coalesce(g.venta_neta, 0) - coalesce(g.cobros, 0) - a.pauta end
    ) order by cuenta, mes desc), '[]'::jsonb)
  from g full join a using (cuenta, mes);
$$;
revoke all on function public.pauta_neta(text[], date, date) from public, anon, authenticated;

create function public.pauta_anuncios(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.gasto desc), '[]'::jsonb) from (
    select m.anuncio_id, max(m.anuncio) as anuncio, max(m.campana) as campana, max(c.nombre) as cuenta_ads,
      round(sum(m.gasto_cop)) as gasto, sum(m.chats) as chats, round(sum(m.gasto_cop) / nullif(sum(m.chats), 0)) as por_chat, max(m.fecha) as ultimo
    from public.meta_anuncios_dia m join public.meta_cuentas_ads c on c.id = m.cuenta_id and not c.excluir
    where m.fecha between p_desde and p_hasta group by m.anuncio_id order by 5 desc limit 200) x;
$$;
revoke all on function public.pauta_anuncios(date, date) from public, anon, authenticated;

-- Pantalla Publicidad (dueño y socios): los meses de sus tiendas que pagan pauta y los anuncios del periodo.
create function public.publicidad_neta(p_cuentas text[], p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from public.app_usuarios u where u.user_id = (select auth.uid()) and u.activo and u.rol in ('owner', 'socio'))
    then jsonb_build_object(
      'meses', public.pauta_neta(
        (select coalesce(array_agg(a.slug), '{}') from public.effi_accounts a
          where a.tipo = 'tienda' and a.slug = public.app_tienda_pauta(a.pais) and a.slug = any (public.app_cuentas_visibles('resumen'))
            and (p_cuentas is null or a.slug = any (p_cuentas))),
        greatest(date '2026-07-01', (date_trunc('month', p_hasta) - interval '5 months')::date), p_hasta),
      'anuncios', case when public.app_es_owner() then public.pauta_anuncios(p_desde, p_hasta) else '[]'::jsonb end) end;
$$;
revoke all on function public.publicidad_neta(text[], date, date) from public, anon;
grant execute on function public.publicidad_neta(text[], date, date) to authenticated;

-- Conector de Claude (lucid-bot): lo mismo, solo consulta y sin datos de clientes.
create function public.pauta_para_conector(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'conexion_meta', (select jsonb_build_object('revisado_en', revisado_en, 'error', error) from public.meta_estado),
    'por_mes', public.pauta_neta((select coalesce(array_agg(a.slug), '{}') from public.effi_accounts a
      where a.tipo = 'tienda' and a.slug = public.app_tienda_pauta(a.pais)), p_desde, p_hasta),
    'por_anuncio', public.pauta_anuncios(p_desde, p_hasta));
$$;
revoke all on function public.pauta_para_conector(date, date) from public, anon, authenticated;
grant execute on function public.pauta_para_conector(date, date) to service_role;

revoke all on function public.app_config_meta_estado() from public, anon;
revoke all on function public.app_config_guardar_meta(text) from public, anon;
revoke all on function public.app_config_meta_tienda(text) from public, anon;
grant execute on function public.app_config_meta_estado() to authenticated;
grant execute on function public.app_config_guardar_meta(text) to authenticated;
grant execute on function public.app_config_meta_tienda(text) to authenticated;

-- ───────── Informe por Telegram: sección "pauta" ─────────
-- null = esta empresa no paga pauta o Meta todavía no está conectada: la sección no sale.
create function public.tg_pauta(p_cuenta text, p_dia date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from vault.secrets where name ~ '^meta_access_token(_[a-z0-9]+)?$')
      and p_cuenta = (select public.app_tienda_pauta(a.pais) from public.effi_accounts a where a.slug = p_cuenta) then jsonb_build_object(
    'falla', coalesce((select error is not null or revisado_en < now() - interval '12 hours' from public.meta_estado), true),
    'gasto_dia', coalesce((select sum(public.app_cop_a_local_dia(cuenta, monto_cop, fecha)) from public.app_publicidad_diaria where cuenta = p_cuenta and fecha = p_dia), 0),
    'meses', public.pauta_neta(array[p_cuenta], (date_trunc('month', p_dia) - interval '1 month')::date, p_dia)) end;
$$;
revoke all on function public.tg_pauta(text, date) from public, anon, authenticated;
grant execute on function public.tg_pauta(text, date) to service_role;

-- La recibe de una vez quien ya recibe Contabilidad (los demás, cuando el dueño la marque).
update public.tg_destinos d set secciones = d.secciones || array['pauta']
where 'contabilidad' = any (d.secciones) and not 'pauta' = any (d.secciones);

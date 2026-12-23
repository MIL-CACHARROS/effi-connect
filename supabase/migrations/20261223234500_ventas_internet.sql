-- 🛍️ Ventas por internet: qué anuncio trajo cada pedido (Lucid Bot), si se entregó o se devolvió (guías de Effi), cuánto
-- deja cada producto, los clientes y las devoluciones. Solo el dueño (trae clientes).
-- La función pedidos-anuncio copia de Lucid Bot, cada 10 minutos, la guía y el anuncio de cada pedido.

create table public.lucid_contactos (
  contacto_id text primary key,
  pedido_en timestamptz,          -- último movimiento de su pedido en los embudos de Lucid Bot
  revisado_en timestamptz,
  con_guia boolean not null default false
);
alter table public.lucid_contactos enable row level security;

-- Un renglón por guía: si el cliente vuelve a comprar, Lucid Bot pisa los datos del contacto pero aquí queda lo anterior.
create table public.lucid_pedidos (
  guia text primary key,
  contacto_id text not null,
  anuncio_id text,
  visto_en timestamptz not null default now()
);
create index lucid_pedidos_anuncio on public.lucid_pedidos (anuncio_id);
alter table public.lucid_pedidos enable row level security;

create table public.app_costos_producto (
  cuenta text not null references public.effi_accounts (slug) on delete cascade on update cascade,
  producto text not null,
  costo numeric not null check (costo > 0),   -- con IVA, por unidad, en la moneda de la tienda
  actualizado_en timestamptz not null default now(),
  primary key (cuenta, producto)
);
alter table public.app_costos_producto enable row level security;

-- ───────── Copia desde Lucid Bot (solo el servidor) ─────────
create function public.lucid_llave() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'lucid_bot_api_key';
$$;

create function public.lucid_anotar_contactos(p_filas jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.lucid_contactos (contacto_id, pedido_en)
  select r.contacto_id, max(r.pedido_en) from jsonb_to_recordset(p_filas) as r(contacto_id text, pedido_en timestamptz)
  where r.contacto_id ~ '^\d+$' group by 1
  on conflict (contacto_id) do update set pedido_en = greatest(public.lucid_contactos.pedido_en, excluded.pedido_en);
$$;

-- A quién revisar: los nuevos, los que se movieron y, por 20 días, los que aún no tienen guía (cada 6 horas).
create function public.lucid_por_revisar(p_max integer) returns setof text
language sql stable security definer set search_path = '' as $$
  select contacto_id from public.lucid_contactos
  where revisado_en is null or pedido_en > revisado_en
    or (not con_guia and pedido_en > now() - interval '20 days' and revisado_en < now() - interval '6 hours')
  order by revisado_en nulls first, pedido_en desc nulls last limit least(p_max, 500);
$$;

create function public.lucid_guardar_pedidos(p_filas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.lucid_pedidos (guia, contacto_id, anuncio_id)
  select distinct on (r.guia) r.guia, r.contacto_id, nullif(r.anuncio_id, '')
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text, anuncio_id text) where coalesce(r.guia, '') <> ''
  order by r.guia, r.anuncio_id desc nulls last
  on conflict (guia) do update set anuncio_id = coalesce(excluded.anuncio_id, public.lucid_pedidos.anuncio_id), visto_en = now();
  get diagnostics v_n = row_count;
  update public.lucid_contactos c set revisado_en = now(), con_guia = coalesce(r.guia, '') <> ''
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text) where c.contacto_id = r.contacto_id;
  return v_n;
end $$;

create function public.lucid_refrescar() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'pedidos-anuncio',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 150000)
  where exists (select 1 from vault.secrets where name = 'lucid_bot_api_key');
$$;
select cron.schedule('pedidos-anuncio-10min', '5-59/10 * * * *', $$ select public.lucid_refrescar(); $$);

-- ───────── Las cifras ─────────
-- "queda" = venta entregada − cobros de la transportadora − costo del producto entregado − pauta.
-- La pauta de un anuncio se reparte por igual entre los pedidos que trajo; la que no trajo pedidos sale aparte.
create function public.ventas_internet(p_cuenta text, p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as materialized (
    select v.sucursal, v.id, v.estado_u as estado, v.fecha_local, v.contenido, l.anuncio_id, l.guia is not null as en_lucid,
      coalesce(nullif(btrim(v.nombre_ciudad_destinatario), ''), 'Sin ciudad') as ciudad,
      coalesce(v.nombre_transportadora_efficommerce, v.nombre_transportadora, 'Sin transportadora') as transportadora,
      case when v.estado_u = 'ENTREGADO' then coalesce(nullif(v.valor_recaudo, 0), v.valor_declarado, 0) else 0 end as venta,
      coalesce(w.flete, 0) + coalesce(w.flete_dev, 0) + coalesce(w.fulfillment, 0) + coalesce(w.x4, 0) as cobros,
      case when v.estado_u = 'DEVOLUCION' then coalesce(w.flete, 0) + coalesce(w.flete_dev, 0) else 0 end as costo_dev
    from public.v_guias v
    left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    left join public.lucid_pedidos l on l.guia = v.guia
    where v.cuenta = p_cuenta and not v.anulada and v.estado_u <> 'EXCLUIDA'
      and v.fecha_trans >= p_desde::timestamptz - interval '1 day' and v.fecha_trans < p_hasta::timestamptz + interval '2 days'
      and v.fecha_local between p_desde and p_hasta
  ),
  gasto as (
    select m.anuncio_id, max(m.anuncio) as anuncio, max(m.campana) as campana, sum(m.gasto_cop) as gasto, sum(m.chats) as chats
    from public.meta_anuncios_dia m join public.meta_cuentas_ads c on c.id = m.cuenta_id and not c.excluir
    where m.fecha between p_desde and p_hasta group by 1
  ),
  por_pedido as (
    select a.anuncio_id, a.gasto / n.n as pauta from gasto a join (select anuncio_id, count(*) as n from g where anuncio_id is not null group by 1) n using (anuncio_id)
  ),
  lineas as (
    select g.sucursal, g.id, least(m[1]::numeric, 100000) as unidades, upper(btrim(regexp_replace(m[2], '\s+', ' ', 'g'))) as producto
    from g cross join lateral regexp_matches(coalesce(g.contenido, ''), '(\d{1,6})\s*\*\s*([^.*]+)', 'g') as m
    where btrim(m[2]) <> '' and m[1]::numeric > 0
  ),
  items as (
    select * from lineas union all
    select g.sucursal, g.id, 1, upper(coalesce(nullif(btrim(regexp_replace(g.contenido, '\.\s*$', '')), ''), 'Sin contenido'))
    from g where not exists (select 1 from lineas l where l.sucursal = g.sucursal and l.id = g.id)
  ),
  rep as (
    select i.producto, i.unidades, i.unidades / sum(i.unidades) over (partition by i.sucursal, i.id) as peso, g.*, k.costo, coalesce(p.pauta, 0) as pauta
    from items i join g using (sucursal, id)
    left join public.app_costos_producto k on k.cuenta = p_cuenta and k.producto = i.producto
    left join por_pedido p on p.anuncio_id = g.anuncio_id
  ),
  costo_guia as (
    select sucursal, id, sum(unidades * costo) as costo, bool_or(costo is null) as falta from rep where estado = 'ENTREGADO' group by 1, 2
  ),
  anuncios as (
    select x.anuncio_id, max(a.anuncio) as anuncio, max(a.campana) as campana, max(a.gasto) as gasto, max(a.chats) as chats,
      count(g.id) as pedidos, count(g.id) filter (where estado = 'ENTREGADO') as entregados, count(g.id) filter (where estado = 'DEVOLUCION') as devueltos,
      coalesce(sum(g.venta), 0) as venta, coalesce(sum(g.cobros), 0) as cobros, coalesce(sum(c.costo), 0) as costo, coalesce(bool_or(c.falta), false) as falta
    from (select anuncio_id from gasto where gasto > 0 union select anuncio_id from g where anuncio_id is not null) x
    left join gasto a using (anuncio_id) left join g using (anuncio_id) left join costo_guia c using (sucursal, id)
    group by 1
  ),
  productos as (
    select producto, max(costo) as costo_unidad, count(distinct (sucursal, id)) as pedidos,
      count(distinct (sucursal, id)) filter (where estado = 'ENTREGADO') as entregados,
      count(distinct (sucursal, id)) filter (where estado = 'DEVOLUCION') as devueltos,
      coalesce(sum(unidades) filter (where estado = 'ENTREGADO'), 0) as unidades,
      sum(peso * venta) as venta, sum(peso * cobros) as cobros, sum(peso * pauta) as pauta, sum(peso * costo_dev) as costo_dev
    from rep group by 1
  ),
  dev as (
    select 'ciudad' as corte, ciudad as nombre, count(*) as pedidos, count(*) filter (where estado = 'ENTREGADO') as entregados,
      count(*) filter (where estado = 'DEVOLUCION') as devueltos, sum(costo_dev) as costo from g group by 2
    union all
    select 'transportadora', transportadora, count(*), count(*) filter (where estado = 'ENTREGADO'), count(*) filter (where estado = 'DEVOLUCION'), sum(costo_dev) from g group by 2
    union all
    select 'mes', to_char(fecha_local, 'YYYY-MM'), count(*), count(*) filter (where estado = 'ENTREGADO'), count(*) filter (where estado = 'DEVOLUCION'), sum(costo_dev) from g group by 2
    union all
    select 'producto', producto, pedidos, entregados, devueltos, costo_dev from productos
  )
  select jsonb_build_object(
    'cuenta', p_cuenta,
    'resumen', (select jsonb_build_object('pedidos', count(*), 'entregados', count(*) filter (where estado = 'ENTREGADO'), 'devueltos', count(*) filter (where estado = 'DEVOLUCION'),
        'venta', coalesce(sum(venta), 0), 'costo_devoluciones', coalesce(sum(costo_dev), 0),
        'con_anuncio', count(*) filter (where anuncio_id is not null), 'sin_anuncio', count(*) filter (where en_lucid and anuncio_id is null), 'fuera_de_lucid', count(*) filter (where not en_lucid),
        'pauta', (select sum(gasto) from gasto), 'pauta_sin_pedidos', (select coalesce(sum(gasto), 0) from gasto a where not exists (select 1 from g x where x.anuncio_id = a.anuncio_id)))
      from g),
    'anuncios', coalesce((select jsonb_agg(jsonb_build_object('anuncio_id', anuncio_id, 'anuncio', anuncio, 'campana', campana, 'gasto', round(gasto), 'chats', chats,
        'pedidos', pedidos, 'entregados', entregados, 'devueltos', devueltos, 'venta', venta,
        'queda', case when gasto is not null and not falta then round(venta - cobros - costo - gasto) end, 'falta_costo', falta) order by gasto desc nulls last, pedidos desc)
      from (select * from anuncios order by gasto desc nulls last, pedidos desc limit 200) a), '[]'::jsonb),
    'productos', coalesce((select jsonb_agg(jsonb_build_object('producto', producto, 'costo_unidad', costo_unidad, 'pedidos', pedidos, 'entregados', entregados, 'devueltos', devueltos,
        'unidades', unidades, 'venta', round(venta), 'cobros', round(cobros), 'costo', round(unidades * costo_unidad), 'pauta', round(pauta),
        'queda', case when costo_unidad is not null or unidades = 0 then round(venta - cobros - pauta - unidades * coalesce(costo_unidad, 0)) end) order by pedidos desc, producto)
      from (select * from productos order by pedidos desc, producto limit 100) p), '[]'::jsonb),
    'devoluciones', coalesce((select jsonb_agg(jsonb_build_object('corte', corte, 'nombre', nombre, 'pedidos', pedidos, 'entregados', entregados, 'devueltos', devueltos,
        'pct', round(devueltos::numeric / nullif(entregados + devueltos, 0), 4), 'costo', round(costo)) order by corte, devueltos desc, nombre)
      from (select *, row_number() over (partition by corte order by devueltos desc, pedidos desc) as n from dev) d where n <= 30), '[]'::jsonb));
$$;

create function public.app_tienda_internet() returns text
language sql stable security definer set search_path = '' as $$
  select slug from public.effi_accounts a where tipo = 'tienda' and slug = public.app_tienda_pauta(pais)
  order by (select count(*) from public.effi_guias g where g.cuenta = a.slug and g.fecha_trans > now() - interval '60 days') desc, created_at limit 1;
$$;

create function public.app_ventas_internet(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.ventas_internet(public.app_tienda_internet(), p_desde, p_hasta) || jsonb_build_object(
    'copia', jsonb_build_object('llave', exists (select 1 from vault.secrets where name = 'lucid_bot_api_key'),
      'pendientes', (select count(*) from public.lucid_contactos where revisado_en is null), 'revisado_en', (select max(revisado_en) from public.lucid_contactos))) end;
$$;

-- Clientes con guía en Effi, unidos por los últimos 10 números de su teléfono. Toda la historia, no solo el periodo.
create function public.app_clientes_internet(p_buscar text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  with c as (
    select coalesce(nullif(right(regexp_replace(split_part(coalesce(telefonos_destinatario, ''), ',', 1), '\D', '', 'g'), 10), ''), lower(btrim(nombre_destinatario))) as clave,
      (array_agg(nombre_destinatario order by fecha_trans desc))[1] as nombre, (array_agg(nombre_ciudad_destinatario order by fecha_trans desc))[1] as ciudad,
      count(*) as pedidos, count(*) filter (where estado_u = 'ENTREGADO') as entregados, count(*) filter (where estado_u = 'DEVOLUCION') as devueltos,
      coalesce(sum(coalesce(nullif(valor_recaudo, 0), valor_declarado, 0)) filter (where estado_u = 'ENTREGADO'), 0) as compras, max(fecha_local) as ultimo
    from public.v_guias where cuenta = public.app_tienda_internet() and public.app_es_owner() and not anulada and estado_u <> 'EXCLUIDA'
      and coalesce(nombre_destinatario, '') <> ''
    group by 1
  )
  select case when public.app_es_owner() then jsonb_build_object(
    'total', (select count(*) from c), 'repiten', (select count(*) from c where entregados > 1), 'devolvieron', (select count(*) from c where devueltos > 0),
    'filas', coalesce((select jsonb_agg(jsonb_build_object('telefono', case when clave ~ '^\d{7,}$' then clave end, 'nombre', nombre, 'ciudad', ciudad, 'pedidos', pedidos,
        'entregados', entregados, 'devueltos', devueltos, 'compras', compras, 'ultimo', ultimo) order by compras desc, ultimo desc)
      from (select * from c where coalesce(btrim(p_buscar), '') = '' or position(lower(btrim(p_buscar)) in lower(coalesce(nombre, '') || ' ' || clave || ' ' || coalesce(ciudad, ''))) > 0
        order by compras desc, ultimo desc limit 200) x), '[]'::jsonb)) end;
$$;

create function public.app_guardar_costo_producto(p_producto text, p_costo numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare v_producto text := upper(btrim(regexp_replace(coalesce(p_producto, ''), '\s+', ' ', 'g'))); v_cuenta text := public.app_tienda_internet();
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar costos'; end if;
  if v_producto = '' or v_cuenta is null then raise exception 'Falta el producto'; end if;
  if coalesce(p_costo, 0) <= 0 then delete from public.app_costos_producto where cuenta = v_cuenta and producto = v_producto; return; end if;
  insert into public.app_costos_producto (cuenta, producto, costo) values (v_cuenta, v_producto, p_costo)
  on conflict (cuenta, producto) do update set costo = excluded.costo, actualizado_en = now();
end $$;

-- El artículo de compra más parecido y su costo en Effi (que viene sin IVA) con 19 % sumado. Es una pista: el dueño confirma.
create function public.app_costo_sugerido(p_producto text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not public.app_es_owner() then return null; end if;
  return (select jsonb_agg(x) from (
    select a.descripcion as nombre, round(coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) * 1.19) as costo
    from public.inv_articulos a join public.effi_accounts e on e.slug = a.cuenta and e.pais = 'CO'
    where a.cuenta = public.app_tienda_internet() and a.compras and coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) > 0
    order by p_producto <<-> a.descripcion limit 4) x);
end $$;

-- El conector de Claude también ve anuncios, productos y devoluciones (sin clientes).
create or replace function public.pauta_para_conector(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'conexion_meta', (select jsonb_build_object('revisado_en', revisado_en, 'error', error) from public.meta_estado),
    'por_mes', public.pauta_neta((select coalesce(array_agg(a.slug), '{}') from public.effi_accounts a
      where a.tipo = 'tienda' and a.slug = public.app_tienda_pauta(a.pais)), p_desde, p_hasta),
    'ventas_internet', public.ventas_internet(public.app_tienda_internet(), p_desde, p_hasta));
$$;

do $$
declare f text;
begin
  foreach f in array array['lucid_llave()', 'lucid_anotar_contactos(jsonb)', 'lucid_por_revisar(integer)', 'lucid_guardar_pedidos(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['lucid_refrescar()', 'ventas_internet(text, date, date)', 'app_tienda_internet()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['app_ventas_internet(date, date)', 'app_clientes_internet(text)', 'app_guardar_costo_producto(text, numeric)', 'app_costo_sugerido(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

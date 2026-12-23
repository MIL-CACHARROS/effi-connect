-- 🧾 La ganancia real de cada pedido, con Effi como la verdad: la guía, su factura (o remisión), la nota crédito si se
-- devolvió, el comprobante de ingreso y la wallet. A eso se le une el anuncio (Lucid Bot), el número del pedido en Lucid Sales
-- y la pauta. Un renglón por pedido, un solo resultado. Todo va con IVA incluido: venta, compra y costo.
--
-- queda = lo que entró a la wallet por esa guía, ya con todos sus cobros − costo del producto entregado − su parte de la pauta.
-- El dinero se cuenta una sola vez (wallet): el comprobante de ingreso es el soporte y no se suma.

-- ───────── Documentos de Effi (los copia la función pedidos-documentos; sin nombres ni direcciones) ─────────
create table public.effi_ventas_doc (
  cuenta text not null references public.effi_accounts (slug) on delete cascade on update cascade,
  t int not null,                 -- 1 factura, 4 remisión (igual que effi_guias.t_trans_ref)
  sucursal int not null,
  id bigint not null,
  numero text,
  fecha timestamptz,
  total numeric,
  pdte numeric,                   -- saldo por cobrar
  vigente boolean not null default true,
  visto_en timestamptz not null default now(),
  primary key (cuenta, t, sucursal, id)
);
create table public.effi_ajustes_doc (
  cuenta text not null references public.effi_accounts (slug) on delete cascade on update cascade,
  tipo text not null check (tipo in ('nota_credito', 'devolucion', 'ingreso')),
  sucursal int not null,
  id bigint not null,
  numero text,
  fecha timestamptz,
  vigente boolean not null default true,
  t_ref int not null, sucursal_ref int not null, id_ref bigint not null,   -- la venta a la que apunta
  valor numeric,
  visto_en timestamptz not null default now(),
  primary key (cuenta, tipo, sucursal, id, t_ref, sucursal_ref, id_ref)
);
create index effi_ajustes_doc_venta on public.effi_ajustes_doc (cuenta, t_ref, sucursal_ref, id_ref);
-- Hasta dónde va la copia de cada documento y si la llave de Effi no deja leerlo.
create table public.effi_documentos_estado (
  cuenta text not null references public.effi_accounts (slug) on delete cascade on update cascade,
  recurso text not null,
  desde date,                     -- la copia está completa desde este día
  negado boolean not null default false,
  error text,
  revisado_en timestamptz not null default now(),
  primary key (cuenta, recurso)
);
alter table public.effi_ventas_doc enable row level security;
alter table public.effi_ajustes_doc enable row level security;
alter table public.effi_documentos_estado enable row level security;

-- Qué leer: solo la tienda que vende por internet y las sucursales que hacen guías. La primera vez, desde la guía más
-- antigua (máximo 400 días); después, los últimos 75 días, porque una factura vieja se paga o se devuelve semanas después.
create function public.documentos_por_leer() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('cuenta', t.c,
    'sucursales', (select coalesce(jsonb_agg(distinct coalesce(g.sucursal_ref, g.sucursal)), '[]'::jsonb) from public.effi_guias g where g.cuenta = t.c and g.fecha_trans > now() - interval '400 days'),
    'inicio', (select greatest(min(g.fecha_trans)::date - 5, current_date - 400) from public.effi_guias g where g.cuenta = t.c),
    'listos', (select coalesce(jsonb_object_agg(e.recurso, e.desde), '{}'::jsonb) from public.effi_documentos_estado e where e.cuenta = t.c and e.desde is not null),
    'reciente', current_date - 75)
  from (select public.app_tienda_internet() as c) t where t.c is not null;
$$;

create function public.documentos_guardar(p_cuenta text, p_ventas jsonb, p_ajustes jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.effi_ventas_doc (cuenta, t, sucursal, id, numero, fecha, total, pdte, vigente)
  select distinct on (r.t, r.sucursal, r.id) p_cuenta, r.t, r.sucursal, r.id, r.numero, r.fecha, r.total, r.pdte, coalesce(r.vigente, true)
  from jsonb_to_recordset(p_ventas) as r(t int, sucursal int, id bigint, numero text, fecha timestamptz, total numeric, pdte numeric, vigente boolean)
  on conflict (cuenta, t, sucursal, id) do update set numero = excluded.numero, fecha = excluded.fecha, total = excluded.total,
    pdte = excluded.pdte, vigente = excluded.vigente, visto_en = now();
  insert into public.effi_ajustes_doc (cuenta, tipo, sucursal, id, numero, fecha, vigente, t_ref, sucursal_ref, id_ref, valor)
  select distinct on (r.tipo, r.sucursal, r.id, r.t_ref, r.sucursal_ref, r.id_ref) p_cuenta, r.tipo, r.sucursal, r.id, r.numero, r.fecha, coalesce(r.vigente, true), r.t_ref, r.sucursal_ref, r.id_ref, r.valor
  from jsonb_to_recordset(p_ajustes) as r(tipo text, sucursal int, id bigint, numero text, fecha timestamptz, vigente boolean, t_ref int, sucursal_ref int, id_ref bigint, valor numeric)
  where r.t_ref is not null and r.sucursal_ref is not null and r.id_ref is not null
  on conflict (cuenta, tipo, sucursal, id, t_ref, sucursal_ref, id_ref) do update set numero = excluded.numero, fecha = excluded.fecha,
    vigente = excluded.vigente, valor = excluded.valor, visto_en = now();
end $$;

create function public.documentos_anotar(p_cuenta text, p_recurso text, p_desde date, p_negado boolean, p_error text) returns void
language sql security definer set search_path = '' as $$
  insert into public.effi_documentos_estado (cuenta, recurso, desde, negado, error) values (p_cuenta, p_recurso, p_desde, p_negado, left(p_error, 300))
  on conflict (cuenta, recurso) do update set desde = least(public.effi_documentos_estado.desde, excluded.desde), negado = excluded.negado,
    error = excluded.error, revisado_en = now();
$$;

create function public.documentos_refrescar() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'pedidos-documentos',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 150000);
$$;
select cron.schedule('pedidos-documentos-30min', '12,42 * * * *', $$ select public.documentos_refrescar(); $$);

-- ───────── El número del pedido en Lucid Sales (viene en el contacto de Lucid Bot) ─────────
alter table public.lucid_pedidos add column lucid_sales_id text;
create or replace function public.lucid_guardar_pedidos(p_filas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.lucid_pedidos (guia, contacto_id, anuncio_id, lucid_sales_id)
  select distinct on (r.guia) r.guia, r.contacto_id, nullif(r.anuncio_id, ''), nullif(r.lucid_sales_id, '')
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text, anuncio_id text, lucid_sales_id text) where coalesce(r.guia, '') <> ''
  order by r.guia, r.anuncio_id desc nulls last
  on conflict (guia) do update set anuncio_id = coalesce(excluded.anuncio_id, public.lucid_pedidos.anuncio_id),
    lucid_sales_id = coalesce(excluded.lucid_sales_id, public.lucid_pedidos.lucid_sales_id), visto_en = now();
  get diagnostics v_n = row_count;
  update public.lucid_contactos c set revisado_en = now(), con_guia = coalesce(r.guia, '') <> ''
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text) where c.contacto_id = r.contacto_id;
  return v_n;
end $$;
-- Los ya revisados se vuelven a leer una vez, para traer ese número.
update public.lucid_contactos set revisado_en = null where con_guia;

-- ───────── Productos y costos ─────────
-- Los productos de una guía. El contenido viene como «2 * OLLA 1.8L. 1 * FLETE. .»: el punto de «1.8L» no separa y el
-- renglón FLETE no es un producto.
create function public.guia_lineas(p_contenido text) returns table (unidades numeric, producto text)
language sql immutable set search_path = '' as $$
  select least(m[1]::numeric, 100000), upper(btrim(regexp_replace(m[2], '\s+', ' ', 'g'), ' .'))
  from regexp_split_to_table(coalesce(p_contenido, ''), '\.\s+(?=\d{1,6}\s*\*)') as parte
  cross join lateral regexp_match(parte, '^\s*(\d{1,6})\s*\*\s*(.+)$') as m
  where m is not null and m[1]::numeric > 0 and btrim(m[2], ' .') <> '' and upper(btrim(m[2], ' .')) !~ '^FLETE( |$)';
$$;

-- Costo por unidad con IVA: el que escribió el dueño y, si no hay, el último costo de compra del artículo de Effi que se llama
-- igual (Effi lo guarda sin IVA: se suma 19 %, solo Colombia). Los «combo» que no se compran no cuentan.
create function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' as $$
  with e as (
    select distinct on (n.producto) n.producto, round(coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) * 1.19) as costo
    from public.inv_articulos a join public.effi_accounts c on c.slug = a.cuenta and c.pais = 'CO'
    cross join lateral (select upper(btrim(regexp_replace(a.descripcion, '\s+', ' ', 'g'), ' .')) as producto) n
    where a.cuenta = p_cuenta and a.compras and coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) > 0
    order by n.producto, a.id desc
  )
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;

-- ventas_internet usa los mismos productos y costos, y suma los otros cobros de la wallet (reliquidación de flete, retenciones).
do $$
declare v text := pg_get_functiondef('public.ventas_internet(text, date, date)'::regprocedure); c record;
begin
  for c in select * from (values
    ('select g.sucursal, g.id, least(m[1]::numeric, 100000) as unidades, upper(btrim(regexp_replace(m[2], ''\s+'', '' '', ''g''))) as producto
    from g cross join lateral regexp_matches(coalesce(g.contenido, ''''), ''(\d{1,6})\s*\*\s*([^.*]+)'', ''g'') as m
    where btrim(m[2]) <> '''' and m[1]::numeric > 0',
     'select g.sucursal, g.id, m.unidades, m.producto from g cross join lateral public.guia_lineas(g.contenido) m'),
    ('left join public.app_costos_producto k on k.cuenta = p_cuenta and k.producto = i.producto', 'left join public.costos_internet(p_cuenta) k on k.producto = i.producto'),
    ('coalesce(w.x4, 0) as cobros', 'coalesce(w.x4, 0) - coalesce(w.otros, 0) as cobros')) as x(antes, despues)
  loop
    if position(c.antes in v) = 0 then raise exception 'No se encontró en ventas_internet: %', c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v;
end $$;

-- ───────── La cuenta, pedido por pedido ─────────
create function public.pedidos_ganancia(p_cuenta text, p_desde date, p_hasta date, p_ver text default 'todos', p_buscar text default null) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as materialized (
    select v.sucursal, v.id, v.guia, v.estado_u as estado, v.fecha_local, v.fecha_trans, v.contenido, v.t_trans_ref, v.sucursal_ref, v.id_ref,
      v.nombre_destinatario as cliente, v.nombre_ciudad_destinatario as ciudad, coalesce(v.nombre_transportadora_efficommerce, v.nombre_transportadora) as transportadora,
      coalesce(v.recaudo, false) as contraentrega, v.valor_recaudo, v.valor_declarado, coalesce(v.fecha_estado_final, v.ultimo_cambio_estado, v.fecha_trans) as fin,
      l.anuncio_id, l.lucid_sales_id, l.guia is not null as en_lucid
    from public.v_guias v left join public.lucid_pedidos l on l.guia = v.guia
    where v.cuenta = p_cuenta and not v.anulada and v.estado_u <> 'EXCLUIDA'
      and v.fecha_trans >= p_desde::timestamptz - interval '1 day' and v.fecha_trans < p_hasta::timestamptz + interval '2 days'
      and v.fecha_local between p_desde and p_hasta
  ),
  w as (  -- todo lo que movió la wallet por cada guía; retiros, transferencias y recargas no son de un pedido
    select m.guia_inicial as guia, sum(m.valor) as neto, coalesce(sum(m.valor) filter (where m.t_movimiento = 1), 0) as recaudo,
      -coalesce(sum(m.valor) filter (where m.t_movimiento in (7, 8, 9)), 0) as flete, -coalesce(sum(m.valor) filter (where m.t_movimiento = 15), 0) as x4
    from public.effi_wallet m
    where m.cuenta = p_cuenta and m.vigente is not false and m.guia_inicial in (select guia from g) and m.t_movimiento not in (17, 18, 31, 36, 40, 41)
    group by 1
  ),
  est as (select recurso, desde is not null and not negado as listo, desde from public.effi_documentos_estado where cuenta = p_cuenta),
  doc as (
    select g.sucursal, g.id, d.numero, d.total, d.pdte, coalesce(d.vigente, false) as vigente,
      (select min(a.numero) from public.effi_ajustes_doc a where a.cuenta = p_cuenta and a.t_ref = g.t_trans_ref and a.sucursal_ref = g.sucursal_ref and a.id_ref = g.id_ref and a.vigente and a.tipo in ('nota_credito', 'devolucion')) as nota,
      (select min(a.numero) from public.effi_ajustes_doc a where a.cuenta = p_cuenta and a.t_ref = g.t_trans_ref and a.sucursal_ref = g.sucursal_ref and a.id_ref = g.id_ref and a.vigente and a.tipo = 'ingreso') as ingreso,
      -- Solo se opina de un documento si su copia está completa para la fecha de esta guía.
      coalesce((select e.listo and e.desde <= g.fecha_local from est e where e.recurso = case when g.t_trans_ref = 4 then 'remision_v' else 'factura_v' end), false) as ventas_listas,
      coalesce((select e.listo and e.desde <= g.fecha_local from est e where e.recurso = case when g.t_trans_ref = 4 then 'devolucion_v' else 'nota_credito_v' end), false) as notas_listas
    from g left join public.effi_ventas_doc d on d.cuenta = p_cuenta and d.t = g.t_trans_ref and d.sucursal = g.sucursal_ref and d.id = g.id_ref
  ),
  k as materialized (select * from public.costos_internet(p_cuenta)),
  prod as (
    select g.sucursal, g.id, string_agg(trim_scale(l.unidades) || ' × ' || l.producto, ' + ') as productos, sum(l.unidades * k.costo) as costo, bool_or(k.costo is null) as falta
    from g cross join lateral public.guia_lineas(g.contenido) l left join k on k.producto = l.producto group by 1, 2
  ),
  gasto as (
    select m.anuncio_id, max(m.anuncio) as anuncio, sum(m.gasto_cop) as gasto, max(c.red) as red
    from public.meta_anuncios_dia m join public.meta_cuentas_ads c on c.id = m.cuenta_id and not c.excluir
    where m.fecha between p_desde and p_hasta group by 1
  ),
  cuantos as (select anuncio_id, count(*) as n from g where anuncio_id is not null group by 1),
  r as (
    select g.*, w.neto, coalesce(w.recaudo, 0) as recaudo, coalesce(w.flete, 0) as flete, coalesce(w.x4, 0) as x4, w.guia is not null as en_wallet,
      d.numero as factura, d.total as total_factura, d.nota, d.ingreso, d.pdte, d.vigente, d.ventas_listas, d.notas_listas,
      p.productos, coalesce(p.falta, true) as falta_costo, a.anuncio, a.red, a.gasto / c.n as pauta,
      -- Pagado por fuera (sin contra entrega): el dinero no pasa por la wallet; cuenta lo que dice la factura.
      case when g.estado = 'ENTREGADO' and not g.contraentrega then coalesce(d.total, g.valor_declarado, 0) else 0 end as por_fuera,
      case when g.estado in ('ENTREGADO', 'INDEMNIZACION') then p.costo when g.estado = 'DEVOLUCION' then 0 end as costo,
      case when g.estado = 'ENTREGADO' then coalesce(w.recaudo, 0) <> 0 or not g.contraentrega when g.estado in ('DEVOLUCION', 'INDEMNIZACION') then w.guia is not null else false end as cerrado
    from g left join w using (guia) join doc d using (sucursal, id) left join prod p using (sucursal, id) left join gasto a using (anuncio_id) left join cuantos c using (anuncio_id)
  ),
  s as (
    select r.*,
      case when cerrado and not (estado <> 'DEVOLUCION' and falta_costo) then round(coalesce(neto, 0) + por_fuera - coalesce(costo, 0)) end as deja,
      array_remove(array[
        case when estado = 'ENTREGADO' and contraentrega and recaudo = 0 and fin < now() - interval '5 days' then 'sin_dinero' end,
        case when recaudo > 0 and abs(recaudo - coalesce(valor_recaudo, recaudo)) > 1000 then 'dinero_distinto' end,
        case when ventas_listas and factura is null then 'sin_factura' end,
        case when factura is not null and not vigente then 'factura_anulada' end,
        case when vigente and contraentrega and abs(coalesce(valor_recaudo, 0) - total_factura) > 1000 then 'valor_distinto' end,
        case when estado = 'DEVOLUCION' and vigente and nota is null and notas_listas and fin < now() - interval '7 days' then 'sin_nota' end,
        case when estado = 'ENTREGADO' and nota is not null then 'nota_en_entregado' end,
        case when estado = 'ENTREGADO' and vigente and nota is null and pdte > 1 and fin < now() - interval '15 days' then 'sin_comprobante' end], null) as avisos
    from r
  ),
  f as (
    select * from s
    where case p_ver when 'entregados' then estado = 'ENTREGADO' when 'devueltos' then estado = 'DEVOLUCION'
        when 'camino' then estado not in ('ENTREGADO', 'DEVOLUCION', 'INDEMNIZACION') when 'no_cuadran' then cardinality(avisos) > 0 else true end
      and (coalesce(btrim(p_buscar), '') = '' or position(lower(btrim(p_buscar)) in lower(concat_ws(' ', guia, factura, nota, ingreso, cliente, ciudad, productos, anuncio, lucid_sales_id))) > 0)
  ),
  perdidos as (  -- pedidos de Lucid con número de guía que Effi no tiene
    select l.guia, l.lucid_sales_id, c.pedido_en from public.lucid_pedidos l join public.lucid_contactos c using (contacto_id)
    where c.pedido_en >= p_desde and c.pedido_en < p_hasta + 1 and l.visto_en < now() - interval '1 day'
      and not exists (select 1 from public.effi_guias e where e.guia = l.guia or e.guia_adicional = l.guia)
  )
  select jsonb_build_object(
    'cuenta', p_cuenta,
    'resumen', (select jsonb_build_object('pedidos', count(*), 'entregados', count(*) filter (where estado = 'ENTREGADO'), 'devueltos', count(*) filter (where estado = 'DEVOLUCION'),
        'en_camino', count(*) filter (where estado not in ('ENTREGADO', 'DEVOLUCION', 'INDEMNIZACION')), 'no_cuadran', count(*) filter (where cardinality(avisos) > 0),
        'contados', count(deja), 'entro', coalesce(sum(recaudo + por_fuera) filter (where deja is not null), 0),
        'cobros', coalesce(sum(recaudo - coalesce(neto, 0)) filter (where deja is not null), 0), 'costo', coalesce(sum(costo) filter (where deja is not null), 0),
        'costo_devueltos', coalesce(-sum(neto) filter (where estado = 'DEVOLUCION' and cerrado), 0),
        'pauta', (select sum(gasto) from gasto), 'queda', coalesce(sum(deja), 0) - coalesce((select sum(gasto) from gasto), 0),
        'sin_costo', count(*) filter (where estado <> 'DEVOLUCION' and cerrado and falta_costo),
        'por_entrar', coalesce(sum(valor_recaudo) filter (where estado = 'ENTREGADO' and contraentrega and recaudo = 0), 0)) from s),
    'total_filas', (select count(*) from f),
    'filas', coalesce((select jsonb_agg(jsonb_build_object('guia', guia, 'fecha', fecha_local, 'estado', estado, 'cliente', cliente, 'ciudad', ciudad, 'transportadora', transportadora,
        'productos', coalesce(productos, contenido), 'factura', factura, 'nota', nota, 'ingreso', ingreso, 'pagada', vigente and nota is null and pdte <= 1,
        'lucid_sales_id', lucid_sales_id, 'en_lucid', en_lucid, 'anuncio_id', anuncio_id, 'anuncio', anuncio, 'red', red, 'valor', coalesce(nullif(valor_recaudo, 0), total_factura, valor_declarado),
        'entro', recaudo + por_fuera, 'flete', flete, 'x4', x4, 'otros', recaudo - flete - x4 - coalesce(neto, 0), 'costo', costo, 'falta_costo', falta_costo and cerrado and estado <> 'DEVOLUCION',
        'pauta', round(pauta), 'cerrado', cerrado, 'queda', deja - coalesce(round(pauta), 0), 'avisos', to_jsonb(avisos)) order by fecha_trans desc, guia)
      from (select * from f order by fecha_trans desc, guia limit 300) x), '[]'::jsonb),
    'solo_lucid', (select jsonb_build_object('total', count(*), 'filas', coalesce(jsonb_agg(jsonb_build_object('guia', guia, 'lucid_sales_id', lucid_sales_id, 'fecha', pedido_en::date) order by pedido_en desc) filter (where n <= 50), '[]'::jsonb))
      from (select *, row_number() over (order by pedido_en desc) as n from perdidos) z),
    'documentos', coalesce((select jsonb_agg(jsonb_build_object('recurso', recurso, 'negado', negado, 'desde', desde, 'revisado_en', revisado_en)) from public.effi_documentos_estado where cuenta = p_cuenta), '[]'::jsonb));
$$;

-- De cuándo es cada fuente. Lucid Sales no llega sola: alguien la trae.
create function public.fuentes_internet(p_cuenta text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_array(
    jsonb_build_object('fuente', 'effi', 'en', (select min(ultimo_ok) from public.effi_sync_state where cuenta = p_cuenta and recurso in ('guias', 'wallet'))),
    jsonb_build_object('fuente', 'documentos', 'en', (select min(revisado_en) filter (where not negado and error is null) from public.effi_documentos_estado where cuenta = p_cuenta)),
    jsonb_build_object('fuente', 'lucid_bot', 'en', (select max(revisado_en) from public.lucid_contactos)),
    jsonb_build_object('fuente', 'lucid_sales', 'en', (select max(leido_en) from public.lucid_sales_meses)),
    jsonb_build_object('fuente', 'pauta', 'en', (select revisado_en from public.meta_estado where error is null)));
$$;

create function public.app_pedidos_ganancia(p_desde date, p_hasta date, p_ver text default 'todos', p_buscar text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.pedidos_ganancia(public.app_tienda_internet(), p_desde, p_hasta, p_ver, p_buscar)
    || jsonb_build_object('fuentes', public.fuentes_internet(public.app_tienda_internet())) end;
$$;

do $$
declare f text;
begin
  foreach f in array array['documentos_por_leer()', 'documentos_guardar(text, jsonb, jsonb)', 'documentos_anotar(text, text, date, boolean, text)', 'lucid_guardar_pedidos(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['documentos_refrescar()', 'guia_lineas(text)', 'costos_internet(text)', 'pedidos_ganancia(text, date, date, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
revoke all on function public.app_pedidos_ganancia(date, date, text, text) from public, anon;
grant execute on function public.app_pedidos_ganancia(date, date, text, text) to authenticated;

-- ───────── Siempre listo al abrir el panel (y el asistente Cacharrito) ─────────
-- Cada 10 minutos se deja calculado este mes y el anterior: abrir solo lee. Las horas de cada fuente se leen en el momento.
create table public.ganancia_lista (
  mes date primary key,
  cuenta text not null,
  datos jsonb not null,
  calculado_en timestamptz not null default now()
);
alter table public.ganancia_lista enable row level security;

create function public.ganancia_precalcular() returns void
language sql security definer set search_path = '' as $$
  insert into public.ganancia_lista (mes, cuenta, datos)
  select m.d, t.c, x.d -> 'resumen' || jsonb_build_object('solo_lucid', x.d #> '{solo_lucid,total}')
  from (select public.app_tienda_internet() as c) t
  cross join (select (now() at time zone 'America/Bogota')::date as hoy) h
  cross join lateral (values (date_trunc('month', h.hoy)::date, h.hoy), ((date_trunc('month', h.hoy) - interval '1 month')::date, date_trunc('month', h.hoy)::date - 1)) as m(d, hasta)
  cross join lateral (select public.pedidos_ganancia(t.c, m.d, m.hasta, 'no_cuadran') as d) x
  where t.c is not null
  on conflict (mes) do update set cuenta = excluded.cuenta, datos = excluded.datos, calculado_en = now();
$$;
select cron.schedule('ganancia-lista-10min', '8-59/10 * * * *', $$ select public.ganancia_precalcular(); $$);

create function public.app_ganancia_lista() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then jsonb_build_object('fuentes', public.fuentes_internet(public.app_tienda_internet()),
    'meses', coalesce((select jsonb_agg(datos || jsonb_build_object('mes', to_char(mes, 'YYYY-MM'), 'cuenta', cuenta, 'calculado_en', calculado_en) order by mes desc)
      from (select * from public.ganancia_lista order by mes desc limit 2) x), '[]'::jsonb)) end;
$$;
revoke all on function public.ganancia_precalcular(), public.fuentes_internet(text) from public, anon, authenticated;
revoke all on function public.app_ganancia_lista() from public, anon;
grant execute on function public.app_ganancia_lista() to authenticated;

-- El conector de Claude ve la misma cuenta, sin nombres de clientes.
do $$
declare v text := pg_get_functiondef('public.pauta_para_conector(date, date)'::regprocedure); c text := '''calificacion'', public.calificacion_actual()';
begin
  if position(c in v) = 0 then raise exception 'No se encontró calificacion en pauta_para_conector'; end if;
  execute replace(v, c, c || ',
    ''ganancia_por_pedido'', (select jsonb_build_object(''resumen'', d -> ''resumen'', ''solo_lucid'', d #> ''{solo_lucid,total}'', ''fuentes'', public.fuentes_internet(public.app_tienda_internet()),
      ''no_cuadran'', (select coalesce(jsonb_agg(f - ''cliente'' - ''ciudad''), ''[]''::jsonb) from jsonb_array_elements(d -> ''filas'') f))
      from (select public.pedidos_ganancia(public.app_tienda_internet(), p_desde, p_hasta, ''no_cuadran'') as d) x)');
end $$;

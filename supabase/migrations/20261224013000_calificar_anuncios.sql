-- 🎯 Calificación de cada anuncio con la ganancia neta (ya sin devoluciones), y las redes juntas (Meta, TikTok, Google).
-- Solo recomienda: nada de aquí toca campañas.

-- Cada cuenta publicitaria dice de qué red es. TikTok y Google usarán estas mismas tablas cuando se conecten.
alter table public.meta_cuentas_ads add column red text not null default 'meta' check (red in ('meta', 'tiktok', 'google'));

-- ventas_internet entrega también, por anuncio, los cobros y el costo de los pedidos que ya terminaron.
do $$
declare v text := pg_get_functiondef('public.ventas_internet(text, date, date)'::regprocedure); c record;
begin
  for c in select * from (values
    ('coalesce(sum(g.cobros), 0) as cobros, coalesce(sum(c.costo), 0) as costo,',
     'coalesce(sum(g.cobros), 0) as cobros, coalesce(sum(g.cobros) filter (where estado in (''ENTREGADO'', ''DEVOLUCION'')), 0) as cobros_cerrados, coalesce(sum(c.costo), 0) as costo,'),
    ('''devueltos'', devueltos, ''venta'', venta,
        ''queda'', case when gasto', '''devueltos'', devueltos, ''venta'', venta, ''cobros_cerrados'', cobros_cerrados, ''costo'', costo,
        ''queda'', case when gasto')) as x(antes, despues)
  loop
    if position(c.antes in v) = 0 then raise exception 'No se encontró en ventas_internet: %', c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v;
end $$;

-- tope = lo que deja cada pedido terminado ANTES de la pauta (entregados y devueltos juntos): pagar más que eso es perder.
-- pauta_pedido = gasto ÷ pedidos. Con pocos pedidos terminados, muchos en camino, sin costo o sin gasto: faltan datos.
create function public.calificar_anuncios(p_cuenta text, p_desde date, p_hasta date, p_llenando boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  with a as (
    select x.*, x.entregados + x.devueltos as cerrados, x.venta - x.cobros_cerrados - x.costo as margen
    from jsonb_to_recordset(public.ventas_internet(p_cuenta, p_desde, p_hasta) -> 'anuncios') as x(anuncio_id text, anuncio text, campana text,
      gasto numeric, pedidos int, entregados int, devueltos int, venta numeric, cobros_cerrados numeric, costo numeric, falta_costo boolean)
  ),
  red as (
    select m.anuncio_id, max(c.red) as red, coalesce(sum(m.gasto_cop) filter (where m.fecha > (now() at time zone 'America/Bogota')::date - 3), 0) > 0 as activo
    from public.meta_anuncios_dia m join public.meta_cuentas_ads c on c.id = m.cuenta_id and not c.excluir group by 1
  ),
  t as (select sum(margen) / nullif(sum(cerrados), 0) as tope from a where not falta_costo),
  m as (
    select a.*, coalesce(r.red, 'meta') as red, coalesce(r.activo, false) as activo, t.tope as tope_tienda,
      case when not falta_costo then margen / nullif(cerrados, 0) end as tope, gasto / nullif(pedidos, 0) as pauta_pedido,
      devueltos::numeric / nullif(cerrados, 0) as pct
    from a cross join t left join red r using (anuncio_id)
  ),
  n as (
    select *, case
      when p_llenando then 'llenando'
      when coalesce(gasto, 0) <= 0 then 'sin_gasto'
      when pedidos = 0 then case when tope_tienda is null then 'pocos' when gasto >= greatest(3 * tope_tienda, 50000) then 'sin_pedidos' else 'pocos' end
      when falta_costo then 'sin_costo'
      when cerrados < 10 then 'pocos'
      when cerrados < 0.7 * pedidos then 'en_camino'
      when tope <= 0 then 'pierde_antes'
      when pauta_pedido <= 0.7 * tope then 'gana_bien'
      when pauta_pedido <= tope then 'gana_poco'
      when pct > 0.25 then 'devoluciones'
      else 'pauta_cara' end as motivo from m
  ),
  k as (
    select *, case
      when motivo in ('llenando', 'sin_gasto', 'sin_costo', 'pocos', 'en_camino') then 'faltan_datos'
      when motivo = 'gana_bien' then 'subir' when motivo = 'gana_poco' then 'dejar'
      when motivo in ('sin_pedidos', 'pierde_antes') or pauta_pedido > 1.5 * tope then 'apagar' else 'mejorar' end as nota from n
  )
  select jsonb_build_object('desde', p_desde, 'hasta', p_hasta,
    'anuncios', coalesce((select jsonb_agg(jsonb_build_object('anuncio_id', anuncio_id, 'anuncio', anuncio, 'campana', campana, 'red', red, 'activo', activo, 'nota', nota, 'motivo', motivo,
        'gasto', gasto, 'pedidos', pedidos, 'entregados', entregados, 'devueltos', devueltos, 'pct_devolucion', round(pct, 4),
        'pauta_pedido', round(pauta_pedido), 'tope', round(tope), 'gana_pedido', round(tope - pauta_pedido))
      order by array_position(array['apagar', 'mejorar', 'subir', 'dejar', 'faltan_datos'], nota), gasto desc nulls last) from k), '[]'::jsonb),
    'redes', (select jsonb_agg(jsonb_build_object('red', r.red, 'conectada', exists (select 1 from public.meta_cuentas_ads c where c.red = r.red and not c.excluir),
        'gasto', x.gasto, 'pedidos', x.pedidos, 'entregados', x.entregados, 'devueltos', x.devueltos, 'venta', x.venta) order by r.n)
      from (values ('meta', 1), ('tiktok', 2), ('google', 3)) as r(red, n)
      cross join lateral (select sum(gasto) as gasto, coalesce(sum(pedidos), 0) as pedidos, coalesce(sum(entregados), 0) as entregados,
        coalesce(sum(devueltos), 0) as devueltos, coalesce(sum(venta), 0) as venta from k where k.red = r.red) x));
$$;

-- Siempre los pedidos de hace 10 a 60 días: los más nuevos siguen en camino y harían ver bien a un anuncio malo.
create function public.calificacion_actual() returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.calificar_anuncios(public.app_tienda_internet(), h - 60, h - 10,
    (select count(*) > 20 from public.lucid_contactos where revisado_en is null))
  from (select (now() at time zone 'America/Bogota')::date as h) d;
$$;

create function public.app_calificar_anuncios() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.calificacion_actual() end;
$$;

create or replace function public.pauta_para_conector(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'conexion_meta', (select jsonb_build_object('revisado_en', revisado_en, 'error', error) from public.meta_estado),
    'por_mes', public.pauta_neta((select coalesce(array_agg(a.slug), '{}') from public.effi_accounts a
      where a.tipo = 'tienda' and a.slug = public.app_tienda_pauta(a.pais)), p_desde, p_hasta),
    'ventas_internet', public.ventas_internet(public.app_tienda_internet(), p_desde, p_hasta),
    'calificacion', public.calificacion_actual());
$$;

revoke all on function public.calificar_anuncios(text, date, date, boolean) from public, anon, authenticated;
revoke all on function public.calificacion_actual() from public, anon, authenticated;
revoke all on function public.app_calificar_anuncios() from public, anon;
grant execute on function public.app_calificar_anuncios() to authenticated;

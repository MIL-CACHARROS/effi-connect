-- Un anuncio que ya gastó más de 50.000 por cada pedido va mal aunque sus pedidos sigan en camino: antes salía «todavía no se sabe».
create or replace function public.paso_internet(p_gasto numeric, p_pedidos bigint, p_entregados bigint, p_devueltos bigint, p_venta numeric, p_cobros_cerrados numeric, p_costo numeric, p_falta_costo boolean)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_pedidos = 0 then case when coalesce(p_gasto, 0) >= 50000 then 'no_vende' else 'esperar' end
    when p_gasto is null then 'falta_pauta'
    when p_entregados + p_devueltos < 5 and p_gasto / p_pedidos >= 50000 then 'pauta_cara'
    when p_falta_costo then 'falta_costo'
    when p_entregados + p_devueltos < 5 then 'esperar'
    when margen > p_gasto / p_pedidos then case when devuelve then 'gana_devuelve' else 'gana' end
    when devuelve then 'devoluciones'
    when margen <= 0 then 'precio'
    else 'pauta_cara' end
  from (select (p_venta - p_cobros_cerrados - coalesce(p_costo, 0)) / nullif(p_entregados + p_devueltos, 0) as margen,
    p_devueltos > 0.25 * (p_entregados + p_devueltos) as devuelve) x;
$$;

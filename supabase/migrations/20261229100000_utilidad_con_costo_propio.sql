-- Utilidad = lo que pagó el cliente (con IVA) − costo del producto con IVA − fletes y cobros. Panel de operación y Datos solo
-- restaban el costo que cobra la wallet, que existe cuando el producto es de una proveeduría. Quien vende su propia mercancía
-- no tiene ese cobro y veía una utilidad sin restar el producto. Ahora, si la wallet no lo cobró, sale de `costos_internet`.

-- Costo de la mercancía propia de cada guía. falta = algún producto no tiene costo conocido (costo trae la parte conocida).
create function public.guias_costo_propio(p_cuenta text, p_desde date, p_hasta date)
returns table (sucursal int, id bigint, costo numeric, falta boolean)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as materialized (
    select v.sucursal, v.id, v.contenido
    from public.v_guias v join public.effi_accounts a on a.slug = v.cuenta and a.pais = 'CO'
    left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    where v.cuenta = p_cuenta and not v.anulada and v.estado_u not in ('EXCLUIDA', 'DEVOLUCION') and coalesce(w.costo, 0) = 0
      and v.fecha_trans >= p_desde::timestamptz - interval '1 day' and v.fecha_trans < p_hasta::timestamptz + interval '2 days'
      and v.fecha_local between p_desde and p_hasta
  ),
  -- El catálogo completo solo se lee si hay alguna guía que lo necesite.
  k as materialized (select c.producto, c.costo from public.costos_internet(p_cuenta) c where exists (select 1 from g))
  select g.sucursal::int, g.id::bigint, coalesce(sum(l.unidades * k.costo), 0), count(*) <> count(k.costo)
  from g left join lateral public.guia_lineas(g.contenido) l on true left join k on k.producto = l.producto
  group by g.sucursal, g.id;
$$;
revoke all on function public.guias_costo_propio(text, date, date) from public, anon, authenticated;

do $$
declare f record; v text; i int;
begin
  for f in select * from (values
    ('public.kpi_utilidad(text, date, date, text)', array[
      ['select v.guia, v.estado_u, w.recaudo, w.costo,',
       'select v.guia, v.estado_u, w.recaudo, case when c.id is not null and (w.recaudo > 0 or w.indemnizacion > 0) then c.costo else w.costo end as costo,
      coalesce(c.falta and (w.recaudo > 0 or w.indemnizacion > 0), false) as falta_costo,'],
      ['left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    where v.cuenta = p_cuenta and (select ok from permitido)
      and v.fecha_trans',
       'left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    left join public.guias_costo_propio(p_cuenta, p_desde, p_hasta) c on c.sucursal = v.sucursal and c.id = v.id
    where v.cuenta = p_cuenta and (select ok from permitido)
      and v.fecha_trans'],
      ['''pyg_total'', r.pyg_total,', '''pyg_total'', r.pyg_total,
    ''sin_costo'', (select count(*) from g where falta_costo),']]),
    ('public.kpi_despacho(text, date, date, text)', array[
      ['w.costo, w.flete_dev, w.fulfillment, w.x4', 'coalesce(nullif(w.costo, 0), case when not c.falta then c.costo end) as costo, w.flete_dev, w.fulfillment, w.x4'],
      ['left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia',
       'left join public.effi_mv_guia_wallet w on w.cuenta = v.cuenta and w.guia = v.guia
    left join public.guias_costo_propio(p_cuenta, p_desde, p_hasta) c on c.sucursal = v.sucursal and c.id = v.id']]),
    -- Entregadas sin pagar: hasta un año atrás.
    ('public.kpi_pendientes(text, date, date, text)', array[
      ['coalesce(nullif(w.costo, 0), cc.costo, 0) as costo', 'coalesce(nullif(w.costo, 0), case when not c.falta then c.costo end, cc.costo, 0) as costo'],
      ['left join costo_contenido cc on cc.contenido = g.contenido', 'left join costo_contenido cc on cc.contenido = g.contenido
    left join public.guias_costo_propio(p_cuenta, p_hasta - 365, p_hasta) c on c.sucursal = g.sucursal and c.id = g.id']]),
    ('public.operacion_panel(text, date, date)', array[
      -- Los mismos productos de Ventas por internet: «1.8L» no se parte y el renglón FLETE no es un producto.
      ['select g.sucursal, g.id, least(m[1]::numeric, 100000) as unidades, btrim(m[2]) as producto
    from g cross join lateral regexp_matches(coalesce(g.contenido, ''''), ''(\d{1,6})\s*\*\s*([^.*]+)'', ''g'') as m
    where btrim(m[2]) <> '''' and m[1]::numeric > 0',
       'select g.sucursal, g.id, m.unidades, m.producto from g cross join lateral public.guia_lineas(g.contenido) m'],
      ['coalesce(nullif(btrim(regexp_replace(g.contenido, ''\.\s*$'', '''')), ''''), ''Sin contenido'')',
       'coalesce(nullif(upper(btrim(regexp_replace(g.contenido, ''\s+'', '' '', ''g''), '' .'')), ''''), ''Sin contenido'')'],
      ['repartido as (', 'k as materialized (
    select c.producto, c.costo from public.costos_internet(p_cuenta) c
    where exists (select 1 from g join public.effi_accounts a on a.slug = p_cuenta and a.pais = ''CO'' where g.costo = 0 and g.w_recaudo > 0)
  ),
  repartido as ('],
      ['g.w_recaudo, g.costo, g.flete,', 'g.w_recaudo, g.flete,
      case when g.costo = 0 and g.w_recaudo > 0 then coalesce(i.unidades * k.costo, 0)
        else g.costo * i.unidades / sum(i.unidades) over (partition by i.sucursal, i.id) end as costo_item,
      (g.costo = 0 and g.w_recaudo > 0 and k.costo is null and exists (select 1 from public.effi_accounts a where a.slug = p_cuenta and a.pais = ''CO'')) as falta,'],
      ['from items i join g on g.sucursal = i.sucursal and g.id = i.id', 'from items i join g on g.sucursal = i.sucursal and g.id = i.id left join k on k.producto = i.producto'],
      ['round(sum(peso * costo), 2) as costo,', 'round(sum(costo_item), 2) as costo, bool_or(falta) as falta_costo,'],
      ['''utilidad'', recaudo - costo - flete - flete_dev - fulfillment', '''falta_costo'', falta_costo,
        ''utilidad'', case when not falta_costo then recaudo - costo - flete - flete_dev - fulfillment end']])
  ) as x(firma, cambios)
  loop
    v := pg_get_functiondef(f.firma::regprocedure);
    for i in 1 .. array_length(f.cambios, 1) loop
      if position(f.cambios[i][1] in v) = 0 then raise exception 'No se encontró en %: %', f.firma, f.cambios[i][1]; end if;
      v := replace(v, f.cambios[i][1], f.cambios[i][2]);
    end loop;
    execute v;
  end loop;
end $$;

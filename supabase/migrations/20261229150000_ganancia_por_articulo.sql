-- Ganancia por artículo y sucursal en las tiendas físicas: lo que pagó el cliente (con IVA) − costo de Effi + el IVA del artículo.
-- Usa las ventas por día que ya se copian de Effi (este mes y el anterior). La sucursal de internet se muestra, pero no se calcula
-- aquí: a ella hay que restarle fletes, devoluciones y pauta, y eso lo hace Ventas por internet, pedido por pedido.
--
-- Estados: sin_costo = Effi no tiene ningún costo mayor que cero (no es ganancia del 100 %: no se sabe);
-- dudoso = el costo es más de 3 veces el precio o menos del 3 %, casi siempre un costo mal escrito o de la caja completa;
-- pierde = se vendió por igual o menos de lo que cuesta; gana = lo demás. Lo que no se sabe nunca entra en la ganancia.
create function public.ganancia_articulos(p_cuenta text, p_mes date, p_limite int default 100) returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as materialized (
    select (i.datos->'sucursal'->'ids'->>(n.o::int - 1))::int as id, n.nombre
    from public.asis_indicadores i cross join lateral jsonb_array_elements_text(i.datos->'sucursal'->'categorias') with ordinality n(nombre, o)
    where i.cuenta = p_cuenta and i.bloque = 'ventas' and jsonb_typeof(i.datos->'sucursal'->'categorias') = 'array'
  ),
  v as materialized (
    select d.sucursal, d.articulo, sum(d.unidades) as unidades, sum(d.total) as venta
    from public.asis_ventas_dia d
    where d.cuenta = p_cuenta and d.dia >= date_trunc('month', p_mes)::date and d.dia < (date_trunc('month', p_mes) + interval '1 month')::date
    group by d.sucursal, d.articulo having sum(d.unidades) > 0
  ),
  c as materialized (
    select v.*, coalesce(s.nombre, 'Sucursal ' || v.sucursal) as nombre_sucursal, coalesce(s.nombre ~* 'internet|p[aá]gina|web', false) as internet,
      a.descripcion, a.referencia, public.costo_con_iva(a.costo_ultimo, a.costo_promedio, a.costo_manual, a.iva, e.pais) as costo_unidad
    from v join public.effi_accounts e on e.slug = p_cuenta
    left join s on s.id = v.sucursal
    left join public.inv_articulos a on a.cuenta = p_cuenta and a.id = v.articulo
  ),
  f as materialized (
    select c.*, c.costo_unidad * c.unidades as costo, c.venta - c.costo_unidad * c.unidades as ganancia,
      case when c.internet then 'internet' when c.costo_unidad is null then 'sin_costo'
        when c.venta > 0 and (c.costo_unidad * c.unidades > c.venta * 3 or c.costo_unidad * c.unidades < c.venta * 0.03) then 'dudoso'
        when c.venta <= c.costo_unidad * c.unidades then 'pierde' else 'gana' end as estado
    from c
  ),
  r as (
    select f.*, row_number() over (partition by f.estado order by case when f.estado = 'pierde' then f.ganancia else -f.venta end, f.articulo, f.sucursal) as puesto
    from f where f.estado in ('sin_costo', 'dudoso', 'pierde')
  )
  select jsonb_build_object(
    'cuenta', p_cuenta, 'mes', date_trunc('month', p_mes)::date,
    'dias', (select count(*) from public.asis_dias d where d.cuenta = p_cuenta and d.dia >= date_trunc('month', p_mes)::date and d.dia < (date_trunc('month', p_mes) + interval '1 month')::date),
    -- De toda la empresa: Effi no dice de qué artículo son. Solo si el indicador guardado es de ese mes.
    'devoluciones', (select (i.datos->'kpis'->>'devoluciones')::numeric from public.asis_indicadores i
      where i.cuenta = p_cuenta and i.bloque = 'ventas' and date_trunc('month', i.desde) = date_trunc('month', p_mes) and date_trunc('month', i.hasta) = date_trunc('month', p_mes)),
    'sucursales', coalesce((select jsonb_agg(to_jsonb(t) order by t.internet, t.venta desc) from (
      select f.sucursal, f.nombre_sucursal as nombre, f.internet, round(sum(f.venta)) as venta,
        round(coalesce(sum(f.venta) filter (where f.estado in ('gana', 'pierde')), 0)) as venta_con_costo,
        round(sum(f.costo) filter (where f.estado in ('gana', 'pierde'))) as costo,
        round(sum(f.ganancia) filter (where f.estado in ('gana', 'pierde'))) as ganancia,
        round(coalesce(sum(f.venta) filter (where f.estado = 'sin_costo'), 0)) as venta_sin_costo,
        round(coalesce(sum(f.venta) filter (where f.estado = 'dudoso'), 0)) as venta_dudosa,
        round(coalesce(-sum(f.ganancia) filter (where f.estado = 'pierde'), 0)) as perdida
      from f group by f.sucursal, f.nombre_sucursal, f.internet) t), '[]'::jsonb),
    'conteos', (select jsonb_build_object('gana', count(*) filter (where estado = 'gana'), 'pierde', count(*) filter (where estado = 'pierde'),
      'sin_costo', count(*) filter (where estado = 'sin_costo'), 'dudoso', count(*) filter (where estado = 'dudoso')) from f),
    'articulos', coalesce((select jsonb_agg(jsonb_build_object('estado', r.estado, 'id', r.articulo, 'nombre', coalesce(r.descripcion, 'Artículo ' || r.articulo),
        'referencia', nullif(r.referencia, ''), 'sucursal', r.nombre_sucursal, 'unidades', r.unidades, 'venta', round(r.venta),
        'precio', round(r.venta / r.unidades), 'costo_unidad', round(r.costo_unidad), 'ganancia', round(r.ganancia)) order by r.estado, r.puesto)
      from r where r.puesto <= p_limite), '[]'::jsonb));
$$;

-- Los costos y la ganancia son del dueño y de los socios de esa tienda.
create function public.app_ganancia_articulos(p_cuenta text, p_mes date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.asis_puede_meta(p_cuenta) then public.ganancia_articulos(p_cuenta, p_mes, 100) end;
$$;

create function public.ganancia_para_conector(p_mes date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(public.ganancia_articulos(a.slug, p_mes, 25) || jsonb_build_object('nombre', a.nombre) order by a.slug), '[]'::jsonb)
  from public.effi_accounts a where a.tipo = 'tienda' and a.activa and a.slug !~ '^DEMO_';
$$;

revoke all on function public.ganancia_articulos(text, date, int), public.ganancia_para_conector(date) from public, anon, authenticated;
grant execute on function public.ganancia_para_conector(date) to service_role;
revoke all on function public.app_ganancia_articulos(text, date) from public, anon;
grant execute on function public.app_ganancia_articulos(text, date) to authenticated;

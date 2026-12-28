-- Cobros y abonos de la wallet que ningún pedido de la lista tiene (reliquidación de flete, retención en la fuente a favor…).
-- Por guía ya entraban; faltaban los que vienen sin guía o con una guía que el panel no copió. Van por la fecha del movimiento:
--   · sin guía: no son de un pedido, pero sí se pagaron: restan (o suman) en el total de esas fechas.
--   · con una guía que el panel no tiene: son de pedidos más viejos que la copia: se muestran y no cambian el total.
-- Fletes, recaudos y retiros no entran aquí.
create function public.wallet_sin_pedido(p_cuenta text, p_desde date, p_hasta date) returns table (tipo text, valor numeric, n bigint, cuenta_en_total boolean)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select coalesce(max(m.tipo_movimiento), 'Otro movimiento ' || m.t_movimiento), sum(m.valor), count(*), coalesce(btrim(m.guia_inicial), '') = ''
  from public.effi_wallet m join public.effi_accounts a on a.slug = m.cuenta
  where m.cuenta = p_cuenta and m.vigente is not false and m.t_movimiento not in (1, 7, 8, 9, 12, 13, 15, 20, 21, 34, 35, 17, 18, 31, 36, 40, 41)
    and m.fecha_trans >= p_desde::timestamptz - interval '1 day' and m.fecha_trans < p_hasta::timestamptz + interval '2 days'
    and (m.fecha_trans + make_interval(mins => a.tz_offset_min))::date between p_desde and p_hasta
    and (coalesce(btrim(m.guia_inicial), '') = '' or not exists (select 1 from public.effi_guias g where g.cuenta = p_cuenta and g.guia = m.guia_inicial))
  group by m.t_movimiento, 4;
$$;
revoke all on function public.wallet_sin_pedido(text, date, date) from public, anon, authenticated;

do $$
declare v text := pg_get_functiondef('public.pedidos_ganancia(text, date, date, text, text)'::regprocedure); c record;
begin
  for c in select * from (values
    ('''queda'', coalesce(sum(deja), 0) - coalesce((select sum(gasto) from gasto), 0),',
     '''queda'', coalesce(sum(deja), 0) - coalesce((select sum(gasto) from gasto), 0) + (select coalesce(sum(valor) filter (where cuenta_en_total), 0) from sueltos),
        ''sin_pedido'', (select coalesce(sum(valor) filter (where cuenta_en_total), 0) from sueltos),
        ''sueltos'', (select coalesce(jsonb_agg(jsonb_build_object(''tipo'', tipo, ''valor'', valor, ''n'', n, ''cuenta_en_total'', cuenta_en_total) order by valor), ''[]''::jsonb) from sueltos),'),
    ('perdidos as (', 'sueltos as materialized (select * from public.wallet_sin_pedido(p_cuenta, p_desde, p_hasta)),
  perdidos as (')) as x(antes, despues)
  loop
    if position(c.antes in v) = 0 then raise exception 'No se encontró en pedidos_ganancia: %', c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v;
end $$;

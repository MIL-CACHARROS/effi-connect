-- Toda venta de los informes va con IVA, como la paga el cliente. Effi entrega las ventas por artículo SIN impuestos, así que
-- las metas por categoría o marca, «lo que más salió» y las ventas del inventario salían más bajitas que la factura.
-- Una sucursal que factura sin impuestos (su precio ya es el del cliente, como la página web) no lleva IVA sumado.

-- false = ese día se contó sin los impuestos de Effi: la función `asistente` lo vuelve a contar solo.
alter table public.asis_dias add column con_iva boolean not null default false;

drop function public.asis_guardar_dia(text, date, jsonb);
-- p_filas: [{sucursal, articulo, unidades, total}] con total sin impuestos. p_impuestos: [{sucursal, impuestos}], lo que
-- Effi cobró de impuestos ese día. El IVA propio de cada artículo se ajusta para que la suma dé igual a lo facturado.
create function public.asis_guardar_dia(p_cuenta text, p_dia date, p_filas jsonb, p_impuestos jsonb default null) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.asis_ventas_dia where cuenta = p_cuenta and dia = p_dia;
  insert into public.asis_ventas_dia (cuenta, dia, sucursal, articulo, unidades, total)
  with f as (
    select (x->>'sucursal')::int as sucursal, (x->>'articulo')::bigint as articulo,
      sum(coalesce((x->>'unidades')::numeric, 0)) as unidades, sum(coalesce((x->>'total')::numeric, 0)) as neto
    from jsonb_array_elements(p_filas) x group by 1, 2
  ), g as (
    select f.*, f.neto * coalesce(a.iva, case when e.pais = 'CO' then 19 else 0 end) / 100 as iva
    from f join public.effi_accounts e on e.slug = p_cuenta
    left join public.inv_articulos a on a.cuenta = p_cuenta and a.id = f.articulo
  ), i as (
    select (x->>'sucursal')::int as sucursal, sum(coalesce((x->>'impuestos')::numeric, 0)) as impuestos
    from jsonb_array_elements(coalesce(p_impuestos, '[]'::jsonb)) x group by 1
  ), k as (
    select g.sucursal, case when p_impuestos is null then 1
      else least(greatest(coalesce(max(i.impuestos), 0) / nullif(sum(g.iva), 0), 0), 2) end as factor
    from g left join i on i.sucursal = g.sucursal group by g.sucursal
  )
  select p_cuenta, p_dia, g.sucursal, g.articulo, g.unidades, round(g.neto + g.iva * coalesce(k.factor, 0), 2)
  from g join k on k.sucursal = g.sucursal;
  get diagnostics n = row_count;
  insert into public.asis_dias (cuenta, dia, con_iva) values (p_cuenta, p_dia, p_impuestos is not null)
  on conflict (cuenta, dia) do update set cargado_en = now(), con_iva = excluded.con_iva;
  -- Solo este mes y el anterior.
  delete from public.asis_ventas_dia where cuenta = p_cuenta and dia < (date_trunc('month', p_dia) - interval '1 month')::date;
  delete from public.asis_dias where cuenta = p_cuenta and dia < (date_trunc('month', p_dia) - interval '1 month')::date;
  return n;
end;
$$;
revoke all on function public.asis_guardar_dia(text, date, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.asis_guardar_dia(text, date, jsonb, jsonb) to service_role;

-- Inventario: total llega sin impuestos; sin_iva es la parte que vendieron las sucursales que facturan sin impuestos.
create or replace function public.inv_guardar_ventas(p_cuenta text, p_dias int, p_filas jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_iva numeric;
begin
  select case when pais = 'CO' then 19 else 0 end into v_iva from public.effi_accounts where slug = p_cuenta;
  if v_iva is null then raise exception 'Cuenta desconocida'; end if;
  if p_dias not in (30, 90) then raise exception 'Periodo no válido'; end if;
  delete from public.inv_ventas where cuenta = p_cuenta and dias = p_dias;
  insert into public.inv_ventas (cuenta, dias, articulo, unidades, total)
  select p_cuenta, p_dias, x.articulo, x.unidades, round(x.sin_iva + (x.total - x.sin_iva) * (1 + coalesce(a.iva, v_iva) / 100), 2)
  from (select (f->>'articulo')::bigint as articulo, coalesce((f->>'unidades')::numeric, 0) as unidades,
          coalesce((f->>'total')::numeric, 0) as total, coalesce((f->>'sin_iva')::numeric, 0) as sin_iva
        from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f where f->>'articulo' ~ '^\d+$') x
  left join public.inv_articulos a on a.cuenta = p_cuenta and a.id = x.articulo
  on conflict (cuenta, dias, articulo) do update set unidades = excluded.unidades, total = excluded.total;
end $$;

-- Lo ya guardado queda con IVA desde ya; las funciones lo vuelven a contar exacto en sus próximas pasadas.
update public.asis_ventas_dia d set total = round(d.total * (1 + coalesce(
    (select a.iva from public.inv_articulos a where a.cuenta = d.cuenta and a.id = d.articulo), case when e.pais = 'CO' then 19 else 0 end) / 100), 2)
from public.effi_accounts e where e.slug = d.cuenta;
update public.inv_ventas v set total = round(v.total * (1 + coalesce(
    (select a.iva from public.inv_articulos a where a.cuenta = v.cuenta and a.id = v.articulo), case when e.pais = 'CO' then 19 else 0 end) / 100), 2)
from public.effi_accounts e where e.slug = v.cuenta;
comment on column public.asis_ventas_dia.total is 'Con IVA, como lo paga el cliente';
comment on column public.inv_ventas.total is 'Con IVA, como lo paga el cliente';

-- Todas las metas se miden con IVA.
do $$
declare v text := pg_get_functiondef('public.asis_resumen(text)'::regprocedure);
begin
  if position('''con_iva'', m.categoria is null and m.marca is null' in v) = 0 then raise exception 'asis_resumen cambió'; end if;
  execute replace(v, '''con_iva'', m.categoria is null and m.marca is null', '''con_iva'', true');
end $$;

-- 📨 Informe por Telegram: sección de proveedores y lo más vendido del día.

-- Las secciones las define el código (mensaje.ts y el panel): para agregar otra ya no hace falta una migración.
alter table public.tg_destinos drop constraint tg_destinos_secciones_check;
alter table public.tg_destinos add constraint tg_destinos_secciones_check
  check (cardinality(secciones) between 1 and 40 and array_to_string(secciones, ',', '?') ~ '^[a-z_]{3,30}(,[a-z_]{3,30})*$');

create function public.tg_mas_vendidos(p_cuenta text, p_dia date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('nombre', x.descripcion, 'unidades', x.unidades, 'total', x.total) order by x.total desc), '[]'::jsonb)
  from (
    select a.descripcion, sum(d.unidades) as unidades, sum(d.total) as total
    from public.asis_ventas_dia d join public.inv_articulos a on a.cuenta = d.cuenta and a.id = d.articulo
    where d.cuenta = p_cuenta and d.dia = p_dia
    group by a.id, a.descripcion having sum(d.total) > 0 order by 3 desc limit 5) x;
$$;
revoke all on function public.tg_mas_vendidos(text, date) from public, anon, authenticated;
grant execute on function public.tg_mas_vendidos(text, date) to service_role;

-- Un combo no se compra, así que no tiene costo de compra: se toma el del artículo que sí se compra y se llama igual. En Effi
-- los dos nombres a veces solo cambian en espacios o signos («RF 100» y «RF100»): se comparan solo letras y números, y tiene
-- que ser idéntico, porque otra referencia es otro color u otro producto. Si dos artículos coinciden con costos distintos, no
-- se adivina: queda sin costo.
create or replace function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' as $$
  with a as materialized (
    select x.id, x.compras, upper(btrim(regexp_replace(x.descripcion, '\s+', ' ', 'g'), ' .')) as producto,
      upper(regexp_replace(x.descripcion, '[^[:alnum:]]+', '', 'g')) as clave,
      round(public.costo_con_iva(x.costo_ultimo, x.costo_promedio, x.costo_manual, x.iva, c.pais)) as costo
    from public.inv_articulos x join public.effi_accounts c on c.slug = x.cuenta and c.pais = 'CO'
    where x.cuenta = p_cuenta
  ),
  exacto as (select distinct on (producto) producto, costo from a where compras and costo > 0 order by producto, id desc),
  parecido as (select clave, max(costo) as costo from a where compras and costo > 0 and length(clave) >= 6 group by clave having min(costo) = max(costo)),
  e as (
    select producto, costo from exacto
    union all
    select distinct a.producto, p.costo from a join parecido p using (clave)
    where not a.compras and not exists (select 1 from exacto x where x.producto = a.producto)
  )
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;
revoke all on function public.costos_internet(text) from public, anon, authenticated;

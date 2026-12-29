-- Hay combos que no se llaman igual que el artículo que se compra: cambia el orden de las palabras o falta alguna. Si no hubo
-- coincidencia por nombre, se une por código de barras, y además todas las palabras del combo tienen que estar en el nombre del
-- artículo: un mismo código puede estar en otra referencia, y «X2» o «KIT» llevan más de una unidad. Si dos artículos coinciden
-- con costos distintos, no se adivina: queda sin costo.
create or replace function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' as $$
  with a as materialized (
    select x.id, x.compras, x.codigos, upper(btrim(regexp_replace(x.descripcion, '\s+', ' ', 'g'), ' .')) as producto,
      upper(regexp_replace(x.descripcion, '[^[:alnum:]]+', '', 'g')) as clave,
      round(public.costo_con_iva(x.costo_ultimo, x.costo_promedio, x.costo_manual, x.iva, c.pais)) as costo
    from public.inv_articulos x join public.effi_accounts c on c.slug = x.cuenta and c.pais = 'CO'
    where x.cuenta = p_cuenta
  ),
  exacto as (select distinct on (producto) producto, costo from a where compras and costo > 0 order by producto, id desc),
  parecido as (select clave, max(costo) as costo from a where compras and costo > 0 and length(clave) >= 6 group by clave having min(costo) = max(costo)),
  por_nombre as (
    select producto, costo from exacto
    union all
    select distinct a.producto, p.costo from a join parecido p using (clave)
    where not a.compras and not exists (select 1 from exacto x where x.producto = a.producto)
  ),
  combo as materialized (
    select a.producto, b.codigo from a cross join lateral unnest(a.codigos) b(codigo)
    where not a.compras and length(b.codigo) >= 8 and not exists (select 1 from por_nombre n where n.producto = a.producto)
  ),
  compra as materialized (
    select a.producto, a.costo, b.codigo from a cross join lateral unnest(a.codigos) b(codigo)
    where a.compras and a.costo > 0 and length(b.codigo) >= 8
  ),
  por_codigo as (
    select k.producto, max(m.costo) as costo from combo k join compra m using (codigo)
    where array_remove(regexp_split_to_array(k.producto, '[^[:alnum:]]+'), '') <@ regexp_split_to_array(m.producto, '[^[:alnum:]]+')
    group by k.producto having min(m.costo) = max(m.costo)
  ),
  e as (select producto, costo from por_nombre union all select producto, costo from por_codigo)
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;
revoke all on function public.costos_internet(text) from public, anon, authenticated;

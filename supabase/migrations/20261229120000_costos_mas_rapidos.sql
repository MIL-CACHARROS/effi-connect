-- El costo de cada producto se calcula varias veces por consulta sobre todo el catálogo. El nombre ya limpio se guarda con el
-- artículo (lo calcula la base sola) en vez de limpiarlo cada vez.
alter table public.inv_articulos
  add column producto text generated always as (upper(btrim(regexp_replace(descripcion, '\s+', ' ', 'g'), ' .'))) stored,
  add column clave text generated always as (upper(regexp_replace(descripcion, '[^[:alnum:]]+', '', 'g'))) stored;

create or replace function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' rows 40000 as $$
  with a as materialized (
    select x.id, x.compras, x.codigos, x.producto, x.clave,
      round(public.costo_con_iva(x.costo_ultimo, x.costo_promedio, x.costo_manual, x.iva, 'CO')) as costo
    from public.inv_articulos x
    where x.cuenta = p_cuenta and exists (select 1 from public.effi_accounts c where c.slug = p_cuenta and c.pais = 'CO')
  ),
  exacto as (select distinct on (producto) producto, costo from a where compras and costo > 0 order by producto, id desc),
  -- Lo que no se compra (combos) es poco: solo eso se busca por nombre parecido y por código.
  falta as materialized (select distinct a.producto, a.clave, a.codigos from a where not a.compras and not exists (select 1 from exacto x where x.producto = a.producto)),
  parecido as (
    select a.clave, max(a.costo) as costo from a
    where a.compras and a.costo > 0 and length(a.clave) >= 6 and a.clave in (select f.clave from falta f) group by 1 having min(a.costo) = max(a.costo)
  ),
  por_clave as materialized (select distinct f.producto, p.costo from falta f join parecido p using (clave)),
  combo as (
    select f.producto, b.codigo from falta f cross join lateral unnest(f.codigos) b(codigo)
    where length(b.codigo) >= 8 and not exists (select 1 from por_clave n where n.producto = f.producto)
  ),
  compra as (
    select a.producto, a.costo, b.codigo from a cross join lateral unnest(a.codigos) b(codigo)
    where a.compras and a.costo > 0 and length(b.codigo) >= 8
  ),
  por_codigo as (
    select k.producto, max(m.costo) as costo from combo k join compra m using (codigo)
    where array_remove(regexp_split_to_array(k.producto, '[^[:alnum:]]+'), '') <@ regexp_split_to_array(m.producto, '[^[:alnum:]]+')
    group by k.producto having min(m.costo) = max(m.costo)
  ),
  e as (select producto, costo from exacto union all select producto, costo from por_clave union all select producto, costo from por_codigo)
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;
revoke all on function public.costos_internet(text) from public, anon, authenticated;

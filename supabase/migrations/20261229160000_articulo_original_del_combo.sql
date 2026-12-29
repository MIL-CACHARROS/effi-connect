-- Effi muestra abajo en cada combo el artículo original (el que descuenta inventario y da el costo), pero su API no lo entrega.
-- Claude lo lee en el navegador del dueño y lo guarda con el conector (guardar_combos). Solo números: sin datos de clientes.
create table public.inv_combos (
  cuenta text not null references public.effi_accounts(slug) on delete cascade,
  combo bigint not null,
  articulos jsonb not null check (jsonb_typeof(articulos) = 'array' and jsonb_array_length(articulos) between 1 and 20),
  leido_en timestamptz not null default now(),
  primary key (cuenta, combo)
);
alter table public.inv_combos enable row level security;

create or replace function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' rows 40000 as $$
  with a as materialized (
    select x.id, x.compras, x.codigos, x.producto, x.clave,
      round(public.costo_con_iva(x.costo_ultimo, x.costo_promedio, x.costo_manual, x.iva, 'CO')) as costo
    from public.inv_articulos x
    where x.cuenta = p_cuenta and exists (select 1 from public.effi_accounts c where c.slug = p_cuenta and c.pais = 'CO')
  ),
  exacto as (select distinct on (producto) producto, costo from a where compras and costo > 0 order by producto, id desc),
  -- El artículo original que muestra Effi abajo en el combo manda sobre el parecido. Si a uno le falta el costo, no se inventa.
  original as (
    select distinct on (c.producto) c.producto, t.costo from public.inv_combos k join a c on c.id = k.combo
    cross join lateral (
      select round(sum(public.costo_con_iva(x.costo_ultimo, x.costo_promedio, x.costo_manual, x.iva, 'CO') * r.cantidad)) as costo, count(*) filter (where o.costo > 0) = count(*) as completo
      from jsonb_to_recordset(k.articulos) as r(articulo bigint, cantidad numeric)
      left join a o on o.id = r.articulo left join public.inv_articulos x on x.cuenta = p_cuenta and x.id = r.articulo) t
    where k.cuenta = p_cuenta and t.completo order by c.producto, c.id desc
  ),
  -- Lo que no se compra (combos) es poco: solo eso se busca por nombre parecido y por código.
  falta as materialized (select distinct a.producto, a.clave, a.codigos from a where not a.compras and not exists (select 1 from exacto x where x.producto = a.producto)
    and not exists (select 1 from original o where o.producto = a.producto)),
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
  e as (select producto, costo from original union all select x.producto, x.costo from exacto x where not exists (select 1 from original o where o.producto = x.producto) union all
    select producto, costo from por_clave union all select producto, costo from por_codigo)
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;
revoke all on function public.costos_internet(text) from public, anon, authenticated;

-- Los combos de la tienda de internet con su artículo original y el costo que usa el panel (con IVA). Sin `articulos` = falta leerlo en Effi.
create function public.combos_ver() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('combo', c.id, 'nombre', c.descripcion, 'costo_con_iva', i.costo, 'leido_en', k.leido_en,
    'articulos', (select jsonb_agg(jsonb_build_object('articulo', r.articulo, 'cantidad', r.cantidad, 'nombre', o.descripcion,
        'costo_con_iva', round(public.costo_con_iva(o.costo_ultimo, o.costo_promedio, o.costo_manual, o.iva, 'CO'))))
      from jsonb_to_recordset(k.articulos) as r(articulo bigint, cantidad numeric) left join public.inv_articulos o on o.cuenta = c.cuenta and o.id = r.articulo)
    ) order by k.combo is null, c.id desc), '[]'::jsonb)
  from (select * from public.inv_articulos where cuenta = public.app_tienda_internet() and not compras order by id desc limit 200) c
  left join public.inv_combos k on k.cuenta = c.cuenta and k.combo = c.id
  left join public.costos_internet(public.app_tienda_internet()) i on i.producto = c.producto;
$$;

-- Todo o nada: si un combo o un artículo no está en el panel, no se guarda ninguno. Los combos que no vengan se quedan como estaban.
create function public.combos_guardar(p_combos jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_cuenta text := public.app_tienda_internet(); v_n integer;
begin
  if exists (select 1 from jsonb_to_recordset(p_combos) as r(combo bigint, articulos jsonb)
      where not exists (select 1 from public.inv_articulos a where a.cuenta = v_cuenta and a.id = r.combo and not a.compras)
        or exists (select 1 from jsonb_to_recordset(r.articulos) as t(articulo bigint) where not exists (
          select 1 from public.inv_articulos a where a.cuenta = v_cuenta and a.id = t.articulo and a.compras))) then
    raise exception 'Hay un combo o un artículo que no está en el panel.';
  end if;
  insert into public.inv_combos (cuenta, combo, articulos)
  select v_cuenta, r.combo, r.articulos from jsonb_to_recordset(p_combos) as r(combo bigint, articulos jsonb)
  on conflict (cuenta, combo) do update set articulos = excluded.articulos, leido_en = now();
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.combos_ver(), public.combos_guardar(jsonb) from public, anon, authenticated;
grant execute on function public.combos_ver(), public.combos_guardar(jsonb) to service_role;

-- Varios meses juntos pasan de los 8 segundos que da la base por consulta. Estos informes, que solo ve el dueño, tienen más tiempo.
-- Ojo: un `create or replace` de estas funciones pierde el ajuste; hay que volver a ponerlo.
alter function public.pauta_para_conector(date, date) set statement_timeout = '45s';
alter function public.app_ventas_internet(date, date) set statement_timeout = '45s';
alter function public.app_pedidos_ganancia(date, date, text, text) set statement_timeout = '45s';

-- Octubre a diciembre juntos no alcanzaba ni en 45 segundos. La base calcula mal cuántos pedidos vienen y repite listas enteras por
-- cada pedido (se nota cuando son varios meses). Cada lista se arma una sola vez y se junta de golpe. Las cuentas no cambian.
create or replace function public.costos_internet(p_cuenta text) returns table (producto text, costo numeric, de_effi boolean)
language sql stable security definer set search_path = '' rows 40000 set enable_nestloop = off as $$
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
  -- Primero se junta por código y solo entre esas parejas se comparan las palabras: al revés compara miles por miles.
  pares as materialized (select distinct k.producto, m.producto as comprado, m.costo from combo k join compra m using (codigo)),
  por_codigo as (
    select producto, max(costo) as costo from pares
    where array_remove(regexp_split_to_array(producto, '[^[:alnum:]]+'), '') <@ regexp_split_to_array(comprado, '[^[:alnum:]]+')
    group by producto having min(costo) = max(costo)
  ),
  e as (select producto, costo from original union all select x.producto, x.costo from exacto x where not exists (select 1 from original o where o.producto = x.producto) union all
    select producto, costo from por_clave union all select producto, costo from por_codigo)
  select k.producto, k.costo, false from public.app_costos_producto k where k.cuenta = p_cuenta
  union all
  select e.producto, e.costo, true from e where not exists (select 1 from public.app_costos_producto k where k.cuenta = p_cuenta and k.producto = e.producto);
$$;

do $$
declare c record; v text;
begin
  for c in select * from (values
    ('public.pedidos_ganancia(text, date, date, text, text)', '  w as (  --', '  w as materialized (  --'),
    ('public.pedidos_ganancia(text, date, date, text, text)', '  doc as (', '  doc as materialized ('),
    ('public.pedidos_ganancia(text, date, date, text, text)', '  prod as (', '  prod as materialized ('),
    ('public.ventas_internet(text, date, date)', '  items as (', '  k as materialized (select * from public.costos_internet(p_cuenta)),' || chr(10) || '  items as materialized ('),
    ('public.ventas_internet(text, date, date)', 'left join public.costos_internet(p_cuenta) k on', 'left join k on')) as x(fn, antes, despues)
  loop
    v := pg_get_functiondef(c.fn::regprocedure);
    if (length(v) - length(replace(v, c.antes, ''))) / length(c.antes) <> 1 then raise exception 'No se encontró una sola vez en %: %', c.fn, c.antes; end if;
    execute replace(v, c.antes, c.despues);
  end loop;
end $$;

-- Un `create or replace` conserva solo lo que diga su propia definición: quien reescriba estas funciones debe repetir el ajuste.
alter function public.pedidos_ganancia(text, date, date, text, text) set enable_nestloop = off;
alter function public.ventas_internet(text, date, date) set enable_nestloop = off;

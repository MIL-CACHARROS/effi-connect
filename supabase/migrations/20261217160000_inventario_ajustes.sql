-- Ajustes de Inventario:
--   · La fecha de la última copia completa del catálogo se conserva mientras corre la siguiente vuelta.
--   · "Agotados por bodega" cuenta solo artículos que se vendieron en los últimos 90 días (los demás son ruido).

create or replace function public.inv_guardar_articulos(p_cuenta text, p_filas jsonb, p_pagina int, p_total_paginas int, p_fin boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_inicio timestamptz;
begin
  if not exists (select 1 from public.effi_accounts where slug = p_cuenta) then raise exception 'Cuenta desconocida'; end if;
  insert into public.inv_sync (cuenta, pagina, total_paginas, iniciado_en, terminado_en)
  values (p_cuenta, 1, p_total_paginas, now(), null)
  on conflict (cuenta) do nothing;
  if p_pagina = 1 then
    update public.inv_sync set iniciado_en = now() where cuenta = p_cuenta;
  end if;
  insert into public.inv_articulos (cuenta, id, referencia, descripcion, categoria, nombre_categoria, marca, nombre_marca,
    compras, ventas, gestion_stock, stock_empresa, stock_minimo, stock_en_compras, costo_promedio, costo_ultimo, impuestos,
    codigos, stock_bodegas, visto_en)
  select p_cuenta, (f->>'id')::bigint, nullif(f->>'referencia', ''), coalesce(f->>'descripcion', ''),
    (f->>'categoria')::bigint, nullif(f->>'nombre_categoria', ''), (f->>'marca')::bigint, nullif(f->>'nombre_marca', ''),
    coalesce((f->>'compras')::boolean, true), coalesce((f->>'ventas')::boolean, true), (f->>'gestion_stock')::int,
    (f->>'stock_empresa')::numeric, (f->>'stock_minimo')::numeric, (f->>'stock_en_compras')::numeric,
    (f->>'costo_promedio')::numeric, (f->>'costo_ultimo')::numeric,
    coalesce(array(select jsonb_array_elements_text(f->'impuestos')::bigint), array[]::bigint[]),
    coalesce(array(select jsonb_array_elements_text(f->'codigos')), array[]::text[]),
    coalesce(f->'stock_bodegas', '[]'::jsonb), now()
  from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f
  where f->>'id' ~ '^\d+$'
  on conflict (cuenta, id) do update set
    referencia = excluded.referencia, descripcion = excluded.descripcion, categoria = excluded.categoria,
    nombre_categoria = excluded.nombre_categoria, marca = excluded.marca, nombre_marca = excluded.nombre_marca,
    compras = excluded.compras, ventas = excluded.ventas, gestion_stock = excluded.gestion_stock,
    stock_empresa = excluded.stock_empresa, stock_minimo = excluded.stock_minimo, stock_en_compras = excluded.stock_en_compras,
    costo_promedio = excluded.costo_promedio, costo_ultimo = excluded.costo_ultimo, impuestos = excluded.impuestos,
    codigos = excluded.codigos, stock_bodegas = excluded.stock_bodegas, visto_en = excluded.visto_en;
  if p_fin then
    select iniciado_en into v_inicio from public.inv_sync where cuenta = p_cuenta;
    delete from public.inv_articulos where cuenta = p_cuenta and visto_en < v_inicio;
    update public.inv_sync set pagina = 1, total_paginas = p_total_paginas, terminado_en = now() where cuenta = p_cuenta;
  else
    update public.inv_sync set pagina = p_pagina + 1, total_paginas = p_total_paginas where cuenta = p_cuenta;
  end if;
end $$;

create or replace function public.inv_tablero(p_cuenta text, p_cobertura int default 30) returns jsonb
language sql stable security definer set search_path = '' as $$
  with a as (
    select x.*, coalesce(v30.unidades, 0) u30, coalesce(v30.total, 0) t30, coalesce(v90.unidades, 0) u90, coalesce(v90.total, 0) t90,
      coalesce(x.stock_empresa, (select sum((b->>'stock')::numeric) from jsonb_array_elements(x.stock_bodegas) b), 0) stock
    from public.inv_articulos x
    left join public.inv_ventas v30 on v30.cuenta = x.cuenta and v30.dias = 30 and v30.articulo = x.id
    left join public.inv_ventas v90 on v90.cuenta = x.cuenta and v90.dias = 90 and v90.articulo = x.id
    where x.cuenta = p_cuenta and coalesce(x.gestion_stock, 1) > 0
  ), r as (
    select a.*, greatest(ceil(a.u30 * greatest(least(coalesce(p_cobertura, 30), 180), 1) / 30.0), coalesce(a.stock_minimo, 0))
      - a.stock - coalesce(a.stock_en_compras, 0) sugerido
    from a
  )
  select case when not (public.app_puede_ver(p_cuenta, 'inventario') or public.app_puede_ver(p_cuenta, 'compras')) then null else jsonb_build_object(
    'actualizado', jsonb_build_object(
      'articulos', (select terminado_en from public.inv_sync where cuenta = p_cuenta),
      'ventas', (select max(actualizado_en) from public.inv_ventas where cuenta = p_cuenta)),
    'resumen', (select jsonb_build_object('articulos', count(*), 'agotados', count(*) filter (where stock <= 0),
        'bajo_minimo', count(*) filter (where stock > 0 and stock_minimo > 0 and stock <= stock_minimo),
        'valor_stock', round(sum(greatest(stock, 0) * coalesce(costo_promedio, costo_ultimo, 0))),
        'quietos', count(*) filter (where stock > 0 and u90 = 0)) from a),
    -- Agotados: en 0 o bajo el mínimo en la empresa; primero los que más se venden.
    'agotados', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'referencia', referencia, 'descripcion', descripcion,
        'categoria', nombre_categoria, 'stock', stock, 'minimo', stock_minimo, 'en_compras', stock_en_compras, 'u30', u30,
        'bodegas', (select coalesce(jsonb_agg(b order by (b->>'stock')::numeric), '[]'::jsonb) from jsonb_array_elements(x.stock_bodegas) b))
        order by u30 desc, descripcion) from (select * from a where stock <= 0 or (stock_minimo > 0 and stock <= stock_minimo)
        order by u30 desc, descripcion limit 500) x), '[]'::jsonb),
    -- Agotados por bodega: artículos vendidos en los últimos 90 días con stock en 0 o menos en esa bodega.
    'por_bodega', coalesce((select jsonb_agg(jsonb_build_object('bodega', y.nombre, 'agotados', y.n) order by y.n desc) from (
        select coalesce(nullif(b->>'nombre_bodega', ''), 'Bodega ' || (b->>'bodega')) nombre, count(*) n
        from a, jsonb_array_elements(a.stock_bodegas) b where (b->>'stock')::numeric <= 0 and a.u90 > 0 group by 1) y), '[]'::jsonb),
    -- Reposición: lo que falta para cubrir p_cobertura días de venta (o llegar al mínimo).
    'reposicion', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'referencia', referencia, 'descripcion', descripcion,
        'categoria', nombre_categoria, 'stock', stock, 'minimo', stock_minimo, 'en_compras', stock_en_compras, 'u30', u30,
        'sugerido', sugerido, 'costo', coalesce(costo_ultimo, costo_promedio)) order by u30 desc, sugerido desc)
        from (select * from r where sugerido > 0 and compras order by u30 desc, sugerido desc limit 500) x), '[]'::jsonb),
    -- Ventas y rotación por categoría. Días de inventario = stock / venta diaria de los últimos 30 días.
    'categorias', coalesce((select jsonb_agg(c order by (c->>'t30')::numeric desc) from (
        select jsonb_build_object('categoria', coalesce(nombre_categoria, 'Sin categoría'), 'articulos', count(*),
          'u30', sum(u30), 't30', round(sum(t30)), 'u90', sum(u90), 't90', round(sum(t90)),
          'stock', sum(greatest(stock, 0)), 'valor_stock', round(sum(greatest(stock, 0) * coalesce(costo_promedio, costo_ultimo, 0))),
          'dias_inventario', case when sum(u30) > 0 then round(sum(greatest(stock, 0)) / (sum(u30) / 30.0)) end,
          'quietos', count(*) filter (where stock > 0 and u90 = 0), 'agotados', count(*) filter (where stock <= 0)) c
        from a group by coalesce(nombre_categoria, 'Sin categoría')) z), '[]'::jsonb),
    'rapidos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'descripcion', descripcion, 'categoria', nombre_categoria,
        'u30', u30, 't30', round(t30), 'stock', stock, 'dias', case when u30 > 0 then round(greatest(stock, 0) / (u30 / 30.0)) end) order by u30 desc)
        from (select * from a where u30 > 0 order by u30 desc limit 50) x), '[]'::jsonb),
    'quietos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'descripcion', descripcion, 'categoria', nombre_categoria,
        'stock', stock, 'valor', round(stock * coalesce(costo_promedio, costo_ultimo, 0))) order by stock * coalesce(costo_promedio, costo_ultimo, 0) desc)
        from (select * from a where stock > 0 and u90 = 0 order by stock * coalesce(costo_promedio, costo_ultimo, 0) desc limit 200) x), '[]'::jsonb)
  ) end;
$$;

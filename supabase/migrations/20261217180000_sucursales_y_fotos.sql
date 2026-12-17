-- Compras e Inventario:
--   · Foto de cada artículo (la de Effi) para elegir el artículo correcto al revisar la orden.
--   · Sucursales por usuario: a un empleado o a un proveedor se le pueden limitar las sucursales de Effi de cada cuenta.
--     Sin sucursales marcadas ve todas (como antes). Dueño y socios ven siempre todas.

/* ---------- foto de los artículos ---------- */
-- null = todavía no se sabe; '' = el artículo no tiene foto en Effi.
alter table public.inv_articulos add column foto text;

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
    codigos, stock_bodegas, foto, visto_en)
  select p_cuenta, (f->>'id')::bigint, nullif(f->>'referencia', ''), coalesce(f->>'descripcion', ''),
    (f->>'categoria')::bigint, nullif(f->>'nombre_categoria', ''), (f->>'marca')::bigint, nullif(f->>'nombre_marca', ''),
    coalesce((f->>'compras')::boolean, true), coalesce((f->>'ventas')::boolean, true), (f->>'gestion_stock')::int,
    (f->>'stock_empresa')::numeric, (f->>'stock_minimo')::numeric, (f->>'stock_en_compras')::numeric,
    (f->>'costo_promedio')::numeric, (f->>'costo_ultimo')::numeric,
    coalesce(array(select jsonb_array_elements_text(f->'impuestos')::bigint), array[]::bigint[]),
    coalesce(array(select jsonb_array_elements_text(f->'codigos')), array[]::text[]),
    coalesce(f->'stock_bodegas', '[]'::jsonb), left(f->>'foto', 1000), now()
  from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f
  where f->>'id' ~ '^\d+$'
  on conflict (cuenta, id) do update set
    referencia = excluded.referencia, descripcion = excluded.descripcion, categoria = excluded.categoria,
    nombre_categoria = excluded.nombre_categoria, marca = excluded.marca, nombre_marca = excluded.nombre_marca,
    compras = excluded.compras, ventas = excluded.ventas, gestion_stock = excluded.gestion_stock,
    stock_empresa = excluded.stock_empresa, stock_minimo = excluded.stock_minimo, stock_en_compras = excluded.stock_en_compras,
    costo_promedio = excluded.costo_promedio, costo_ultimo = excluded.costo_ultimo, impuestos = excluded.impuestos,
    codigos = excluded.codigos, stock_bodegas = excluded.stock_bodegas,
    foto = coalesce(excluded.foto, public.inv_articulos.foto), visto_en = excluded.visto_en;
  if p_fin then
    select iniciado_en into v_inicio from public.inv_sync where cuenta = p_cuenta;
    delete from public.inv_articulos where cuenta = p_cuenta and visto_en < v_inicio;
    update public.inv_sync set pagina = 1, total_paginas = p_total_paginas, terminado_en = now() where cuenta = p_cuenta;
  else
    update public.inv_sync set pagina = p_pagina + 1, total_paginas = p_total_paginas where cuenta = p_cuenta;
  end if;
end $$;

-- Fotos consultadas una a una en Effi (mientras la copia del catálogo no las ha traído todas).
create or replace function public.inv_guardar_fotos(p_cuenta text, p_filas jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.inv_articulos a set foto = left(coalesce(f->>'foto', ''), 1000)
  from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f
  where a.cuenta = p_cuenta and f->>'id' ~ '^\d+$' and a.id = (f->>'id')::bigint;
$$;
revoke all on function public.inv_guardar_fotos(text, jsonb) from public, anon, authenticated;
grant execute on function public.inv_guardar_fotos(text, jsonb) to service_role;

/* ---------- sucursales por usuario ---------- */
alter table public.app_permisos add column sucursales int[] not null default array[]::int[];

-- Sucursales de Effi que el usuario que llama puede usar en una cuenta; null = todas.
create or replace function public.app_sucursales_permitidas(p_cuenta text) returns int[]
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from public.app_usuarios u where u.user_id = auth.uid() and u.rol in ('empleado', 'proveedor'))
    then (select nullif(p.sucursales, array[]::int[]) from public.app_permisos p where p.user_id = auth.uid() and p.cuenta = p_cuenta)
  end;
$$;
revoke all on function public.app_sucursales_permitidas(text) from public, anon;
grant execute on function public.app_sucursales_permitidas(text) to authenticated, service_role;

-- El dueño marca las sucursales de un usuario en una cuenta (vacío = todas).
create or replace function public.app_admin_sucursales(p_user_id uuid, p_cuenta text, p_sucursales int[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño administra usuarios'; end if;
  if coalesce(array_length(p_sucursales, 1), 0) > 200 then raise exception 'Demasiadas sucursales'; end if;
  update public.app_permisos set sucursales = coalesce(array(select distinct s from unnest(p_sucursales) s where s > 0 order by s), array[]::int[])
  where user_id = p_user_id and cuenta = p_cuenta;
end $$;
revoke all on function public.app_admin_sucursales(uuid, text, int[]) from public, anon;
grant execute on function public.app_admin_sucursales(uuid, text, int[]) to authenticated;

-- La lista de administración trae también las sucursales de cada permiso.
create or replace function public.app_admin_lista() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'usuarios', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', u.user_id, 'email', u.email, 'nombre', u.nombre, 'cedula', u.cedula, 'rol', u.rol, 'activo', u.activo,
        'sociedades', u.sociedades, 'creado_en', u.creado_en, 'aprobado_por', u.aprobado_por, 'aprobado_en', u.aprobado_en,
        'ultimo_ingreso', (select last_sign_in_at from auth.users a where a.id = u.user_id),
        'permisos', coalesce((select jsonb_agg(jsonb_build_object('cuenta', p.cuenta, 'modulos', p.modulos, 'sucursales', p.sucursales) order by p.cuenta)
                              from public.app_permisos p where p.user_id = u.user_id), '[]'::jsonb)
      ) order by (u.rol = 'pendiente') desc, u.creado_en desc) from public.app_usuarios u), '[]'::jsonb),
    'cuentas', coalesce((select jsonb_agg(jsonb_build_object('slug', slug, 'nombre', nombre, 'tipo', tipo, 'pais', pais, 'sociedad', sociedad)
                         order by sociedad, tipo, slug) from public.effi_accounts where activa), '[]'::jsonb),
    'sociedades', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'tipo', tipo) order by orden)
                            from public.app_sociedades), '[]'::jsonb)
  ) end;
$$;

-- Inventario con sucursales limitadas: el stock y las bodegas son solo los de esas sucursales.
create or replace function public.inv_tablero(p_cuenta text, p_cobertura int default 30) returns jsonb
language sql stable security definer set search_path = '' as $$
  with p as (select public.app_sucursales_permitidas(p_cuenta) s
  ), x as (
    select i.*, case when p.s is null then i.stock_bodegas else coalesce((select jsonb_agg(b) from jsonb_array_elements(i.stock_bodegas) b
      where (b->>'sucursal') ~ '^\d+$' and (b->>'sucursal')::int = any (p.s)), '[]'::jsonb) end sb, p.s is not null limitado
    from p, public.inv_articulos i
    where i.cuenta = p_cuenta and coalesce(i.gestion_stock, 1) > 0
  ), a as (
    select x.*, coalesce(v30.unidades, 0) u30, coalesce(v30.total, 0) t30, coalesce(v90.unidades, 0) u90, coalesce(v90.total, 0) t90,
      case when x.limitado then (select coalesce(sum((b->>'stock')::numeric), 0) from jsonb_array_elements(x.sb) b)
        else coalesce(x.stock_empresa, (select sum((b->>'stock')::numeric) from jsonb_array_elements(x.sb) b), 0) end stock
    from x
    left join public.inv_ventas v30 on v30.cuenta = x.cuenta and v30.dias = 30 and v30.articulo = x.id
    left join public.inv_ventas v90 on v90.cuenta = x.cuenta and v90.dias = 90 and v90.articulo = x.id
  ), r as (
    select a.*, greatest(ceil(a.u30 * greatest(least(coalesce(p_cobertura, 30), 180), 1) / 30.0), coalesce(a.stock_minimo, 0))
      - a.stock - coalesce(a.stock_en_compras, 0) sugerido
    from a
  )
  select case when not (public.app_puede_ver(p_cuenta, 'inventario') or public.app_puede_ver(p_cuenta, 'compras')) then null else jsonb_build_object(
    'actualizado', jsonb_build_object(
      'articulos', (select terminado_en from public.inv_sync where cuenta = p_cuenta),
      'ventas', (select max(actualizado_en) from public.inv_ventas where cuenta = p_cuenta)),
    'sucursales', (select s from p),
    'resumen', (select jsonb_build_object('articulos', count(*), 'agotados', count(*) filter (where stock <= 0),
        'bajo_minimo', count(*) filter (where stock > 0 and stock_minimo > 0 and stock <= stock_minimo),
        'valor_stock', round(sum(greatest(stock, 0) * coalesce(costo_promedio, costo_ultimo, 0))),
        'quietos', count(*) filter (where stock > 0 and u90 = 0)) from a),
    'agotados', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'referencia', referencia, 'descripcion', descripcion,
        'categoria', nombre_categoria, 'stock', stock, 'minimo', stock_minimo, 'en_compras', stock_en_compras, 'u30', u30, 'foto', nullif(foto, ''),
        'bodegas', (select coalesce(jsonb_agg(b order by (b->>'stock')::numeric), '[]'::jsonb) from jsonb_array_elements(y.sb) b))
        order by u30 desc, descripcion) from (select * from a where stock <= 0 or (stock_minimo > 0 and stock <= stock_minimo)
        order by u30 desc, descripcion limit 500) y), '[]'::jsonb),
    'por_bodega', coalesce((select jsonb_agg(jsonb_build_object('bodega', y.nombre, 'agotados', y.n) order by y.n desc) from (
        select coalesce(nullif(b->>'nombre_bodega', ''), 'Bodega ' || (b->>'bodega')) nombre, count(*) n
        from a, jsonb_array_elements(a.sb) b where (b->>'stock')::numeric <= 0 and a.u90 > 0 group by 1) y), '[]'::jsonb),
    'reposicion', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'referencia', referencia, 'descripcion', descripcion,
        'categoria', nombre_categoria, 'stock', stock, 'minimo', stock_minimo, 'en_compras', stock_en_compras, 'u30', u30,
        'sugerido', sugerido, 'costo', coalesce(costo_ultimo, costo_promedio), 'foto', nullif(foto, '')) order by u30 desc, sugerido desc)
        from (select * from r where sugerido > 0 and compras order by u30 desc, sugerido desc limit 500) y), '[]'::jsonb),
    'categorias', coalesce((select jsonb_agg(c order by (c->>'t30')::numeric desc) from (
        select jsonb_build_object('categoria', coalesce(nombre_categoria, 'Sin categoría'), 'articulos', count(*),
          'u30', sum(u30), 't30', round(sum(t30)), 'u90', sum(u90), 't90', round(sum(t90)),
          'stock', sum(greatest(stock, 0)), 'valor_stock', round(sum(greatest(stock, 0) * coalesce(costo_promedio, costo_ultimo, 0))),
          'dias_inventario', case when sum(u30) > 0 then round(sum(greatest(stock, 0)) / (sum(u30) / 30.0)) end,
          'quietos', count(*) filter (where stock > 0 and u90 = 0), 'agotados', count(*) filter (where stock <= 0)) c
        from a group by coalesce(nombre_categoria, 'Sin categoría')) z), '[]'::jsonb),
    'rapidos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'descripcion', descripcion, 'categoria', nombre_categoria,
        'u30', u30, 't30', round(t30), 'stock', stock, 'dias', case when u30 > 0 then round(greatest(stock, 0) / (u30 / 30.0)) end) order by u30 desc)
        from (select * from a where u30 > 0 order by u30 desc limit 50) y), '[]'::jsonb),
    'quietos', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'descripcion', descripcion, 'categoria', nombre_categoria,
        'stock', stock, 'valor', round(stock * coalesce(costo_promedio, costo_ultimo, 0))) order by stock * coalesce(costo_promedio, costo_ultimo, 0) desc)
        from (select * from a where stock > 0 and u90 = 0 order by stock * coalesce(costo_promedio, costo_ultimo, 0) desc limit 200) y), '[]'::jsonb)
  ) end;
$$;

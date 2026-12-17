-- 📦 Inventario (módulo "inventario"): agotados por bodega, reposición sugerida y ventas y rotación por categoría.
-- Sale del catálogo de artículos (inv_articulos, con stock por bodega) y de las unidades vendidas por artículo en los
-- últimos 30 y 90 días (inv_ventas). Los dos los llena la función `compras`: cuando alguien pulsa "Actualizar" y,
-- por tramos, cada 5 minutos con el cron.

-- El catálogo lo ve quien tiene Compras o Inventario.
drop policy inv_articulos_ver on public.inv_articulos;
create policy inv_articulos_ver on public.inv_articulos for select to authenticated
  using (public.app_puede_ver(cuenta, 'compras') or public.app_puede_ver(cuenta, 'inventario'));
drop policy inv_sync_ver on public.inv_sync;
create policy inv_sync_ver on public.inv_sync for select to authenticated
  using (public.app_puede_ver(cuenta, 'compras') or public.app_puede_ver(cuenta, 'inventario'));

-- Unidades y valor vendidos por artículo (remisiones sin facturar + facturas, para no contar dos veces lo facturado
-- desde una remisión). dias = 30 o 90.
create table public.inv_ventas (
  cuenta text not null references public.effi_accounts(slug) on delete cascade,
  dias int not null check (dias in (30, 90)),
  articulo bigint not null,
  unidades numeric not null default 0,
  total numeric not null default 0,
  actualizado_en timestamptz not null default now(),
  primary key (cuenta, dias, articulo)
);
alter table public.inv_ventas enable row level security;
revoke all on public.inv_ventas from anon;
revoke insert, update, delete, truncate on public.inv_ventas from authenticated;
create policy inv_ventas_ver on public.inv_ventas for select to authenticated
  using (public.app_puede_ver(cuenta, 'compras') or public.app_puede_ver(cuenta, 'inventario'));

create function public.inv_guardar_ventas(p_cuenta text, p_dias int, p_filas jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.effi_accounts where slug = p_cuenta) then raise exception 'Cuenta desconocida'; end if;
  if p_dias not in (30, 90) then raise exception 'Periodo no válido'; end if;
  delete from public.inv_ventas where cuenta = p_cuenta and dias = p_dias;
  insert into public.inv_ventas (cuenta, dias, articulo, unidades, total)
  select p_cuenta, p_dias, (f->>'articulo')::bigint, coalesce((f->>'unidades')::numeric, 0), coalesce((f->>'total')::numeric, 0)
  from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f
  where f->>'articulo' ~ '^\d+$'
  on conflict (cuenta, dias, articulo) do update set unidades = excluded.unidades, total = excluded.total;
end $$;
revoke all on function public.inv_guardar_ventas(text, int, jsonb) from public, anon, authenticated;
grant execute on function public.inv_guardar_ventas(text, int, jsonb) to service_role;

-- Cuentas a refrescar por el cron (la función `compras` las recorre con el token del cron).
create function public.inv_cuentas_activas() returns setof text
language sql stable security definer set search_path = '' as $$
  select slug from public.effi_accounts where activa and slug not like 'DEMO\_%' order by slug;
$$;
revoke all on function public.inv_cuentas_activas() from public, anon, authenticated;
grant execute on function public.inv_cuentas_activas() to service_role;

-- Lo que muestra la pantalla de Inventario. p_cobertura = días de venta que debe alcanzar el stock (reposición).
create function public.inv_tablero(p_cuenta text, p_cobertura int default 30) returns jsonb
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
    -- Agotados por bodega: artículos con stock en 0 o menos en una bodega (aunque haya en otra).
    'por_bodega', coalesce((select jsonb_agg(jsonb_build_object('bodega', y.nombre, 'agotados', y.n) order by y.n desc) from (
        select coalesce(nullif(b->>'nombre_bodega', ''), 'Bodega ' || (b->>'bodega')) nombre, count(*) n
        from a, jsonb_array_elements(a.stock_bodegas) b where (b->>'stock')::numeric <= 0 group by 1) y), '[]'::jsonb),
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
revoke all on function public.inv_tablero(text, int) from public, anon;
grant execute on function public.inv_tablero(text, int) to authenticated;

-- Cron: cada 5 minutos un tramo del catálogo y, si tienen más de 3 horas, las ventas.
create function public.inv_refrescar() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'compras',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{"accion":"cron"}'::jsonb, timeout_milliseconds := 150000);
$$;
revoke all on function public.inv_refrescar() from public, anon, authenticated;
select cron.schedule('inventario-5min', '*/5 * * * *', $$ select public.inv_refrescar(); $$);

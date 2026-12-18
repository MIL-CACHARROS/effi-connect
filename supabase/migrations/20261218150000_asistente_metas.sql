-- 🎯 Metas del mes por empresa, sucursal, categoría y marca (y sus mezclas, p. ej. "Navidad en una sucursal").
-- Las ventas por artículo se cuentan completas: la función asistente le pide a Effi el resumen por artículo de cada día y
-- cada sucursal (partiendo el día si pasa de 1.000 artículos) y lo guarda aquí. Solo se guardan este mes y el anterior.

create table public.asis_ventas_dia (
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  dia date not null,
  sucursal int not null,
  articulo bigint not null,
  unidades numeric not null default 0,
  total numeric not null default 0, -- valor sin impuestos (lo que Effi da por artículo)
  primary key (cuenta, dia, sucursal, articulo)
);
alter table public.asis_ventas_dia enable row level security;

-- Días ya contados (el de hoy se vuelve a contar en cada pasada; el de ayer una vez más después de medianoche).
create table public.asis_dias (
  cuenta text not null references public.effi_accounts (slug) on delete cascade,
  dia date not null,
  cargado_en timestamptz not null default now(),
  primary key (cuenta, dia)
);
alter table public.asis_dias enable row level security;

create or replace function public.asis_guardar_dia(p_cuenta text, p_dia date, p_filas jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.asis_ventas_dia where cuenta = p_cuenta and dia = p_dia;
  insert into public.asis_ventas_dia (cuenta, dia, sucursal, articulo, unidades, total)
  select p_cuenta, p_dia, (f->>'sucursal')::int, (f->>'articulo')::bigint, sum(coalesce((f->>'unidades')::numeric, 0)), sum(coalesce((f->>'total')::numeric, 0))
  from jsonb_array_elements(p_filas) f
  group by (f->>'sucursal')::int, (f->>'articulo')::bigint;
  get diagnostics n = row_count;
  insert into public.asis_dias (cuenta, dia) values (p_cuenta, p_dia)
  on conflict (cuenta, dia) do update set cargado_en = now();
  -- Solo este mes y el anterior.
  delete from public.asis_ventas_dia where cuenta = p_cuenta and dia < (date_trunc('month', p_dia) - interval '1 month')::date;
  delete from public.asis_dias where cuenta = p_cuenta and dia < (date_trunc('month', p_dia) - interval '1 month')::date;
  return n;
end;
$$;
revoke all on function public.asis_guardar_dia(text, date, jsonb) from public, anon, authenticated;
grant execute on function public.asis_guardar_dia(text, date, jsonb) to service_role;

-- Metas: cualquier mezcla de sucursal, categoría y marca (vacío = todas). Las que ya había son de toda la empresa.
alter table public.asis_metas drop constraint asis_metas_pkey;
alter table public.asis_metas add column id bigserial primary key;
alter table public.asis_metas add column sucursal int, add column categoria bigint, add column marca bigint;
create unique index asis_metas_unica on public.asis_metas (cuenta, mes, coalesce(sucursal, -1), coalesce(categoria, -1), coalesce(marca, -1));

drop function public.asis_guardar_meta(text, numeric);
create or replace function public.asis_guardar_meta(p_cuenta text, p_meta numeric, p_sucursal int default null, p_categoria bigint default null, p_marca bigint default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_mes date; v_id bigint;
begin
  if not public.asis_puede_meta(p_cuenta) then raise exception 'Solo el dueño o un socio pone la meta'; end if;
  if p_meta is null or p_meta <= 0 then raise exception 'La meta debe ser mayor que cero'; end if;
  select date_trunc('month', (now() + make_interval(mins => a.tz_offset_min))::date)::date into v_mes
  from public.effi_accounts a where a.slug = p_cuenta;
  if v_mes is null then raise exception 'Cuenta desconocida'; end if;
  select id into v_id from public.asis_metas
  where cuenta = p_cuenta and mes = v_mes and coalesce(sucursal, -1) = coalesce(p_sucursal, -1)
    and coalesce(categoria, -1) = coalesce(p_categoria, -1) and coalesce(marca, -1) = coalesce(p_marca, -1);
  if v_id is null then
    insert into public.asis_metas (cuenta, mes, meta, sucursal, categoria, marca, actualizado_por)
    values (p_cuenta, v_mes, round(p_meta), p_sucursal, p_categoria, p_marca, (select email from public.app_usuarios where user_id = (select auth.uid())));
  else
    update public.asis_metas set meta = round(p_meta), actualizado_por = (select email from public.app_usuarios where user_id = (select auth.uid())), actualizado_en = now()
    where id = v_id;
  end if;
end;
$$;
revoke all on function public.asis_guardar_meta(text, numeric, int, bigint, bigint) from public, anon;
grant execute on function public.asis_guardar_meta(text, numeric, int, bigint, bigint) to authenticated;

create or replace function public.asis_borrar_meta(p_id bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare v_cuenta text;
begin
  select cuenta into v_cuenta from public.asis_metas where id = p_id;
  if v_cuenta is null then return; end if;
  if not public.asis_puede_meta(v_cuenta) then raise exception 'Solo el dueño o un socio borra metas'; end if;
  delete from public.asis_metas where id = p_id;
end;
$$;
revoke all on function public.asis_borrar_meta(bigint) from public, anon;
grant execute on function public.asis_borrar_meta(bigint) to authenticated;

-- Resumen del asistente con las metas del mes y lo vendido en cada una.
--   Empresa o solo sucursal: cifras de Effi con IVA (indicador de ventas).
--   Con categoría o marca: suma de las ventas por artículo, sin IVA.
-- Un empleado con sucursales asignadas solo ve las metas de sus sucursales.
create or replace function public.asis_resumen(p_cuenta text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_hoy date; v_mes date; v_permitidas int[]; v_bloques jsonb; v_metas jsonb; v_opciones jsonb := null;
begin
  if not public.app_puede_ver(p_cuenta, 'asistente') then return null; end if;
  select (now() + make_interval(mins => a.tz_offset_min))::date into v_hoy from public.effi_accounts a where a.slug = p_cuenta;
  if v_hoy is null then return null; end if;
  v_mes := date_trunc('month', v_hoy)::date;
  v_permitidas := public.app_sucursales_permitidas(p_cuenta);

  select coalesce(jsonb_object_agg(i.bloque, i.datos || jsonb_build_object('_desde', i.desde, '_hasta', i.hasta, '_actualizado', i.actualizado_en)), '{}'::jsonb)
  into v_bloques from public.asis_indicadores i where i.cuenta = p_cuenta;

  with suc as (
    select (s.id)::int as id, c.nombre, (v.valor)::numeric as valor
    from jsonb_array_elements_text(coalesce(v_bloques #> '{ventas,sucursal,ids}', '[]')) with ordinality s(id, n)
    join jsonb_array_elements_text(coalesce(v_bloques #> '{ventas,sucursal,categorias}', '[]')) with ordinality c(nombre, n2) on c.n2 = s.n
    join jsonb_array_elements_text(coalesce(v_bloques #> '{ventas,sucursal,valores}', '[]')) with ordinality v(valor, n3) on v.n3 = s.n
  ), m as (
    select m.*,
      (select max(a.nombre_categoria) from public.inv_articulos a where a.cuenta = p_cuenta and a.categoria = m.categoria) as nombre_categoria,
      (select max(a.nombre_marca) from public.inv_articulos a where a.cuenta = p_cuenta and a.marca = m.marca) as nombre_marca,
      (select s.nombre from suc s where s.id = m.sucursal) as nombre_sucursal,
      case
        when m.categoria is not null or m.marca is not null then (
          select coalesce(sum(d.total), 0) from public.asis_ventas_dia d
          join public.inv_articulos a on a.cuenta = d.cuenta and a.id = d.articulo
          where d.cuenta = p_cuenta and d.dia >= v_mes and d.dia <= v_hoy
            and (m.sucursal is null or d.sucursal = m.sucursal)
            and (m.categoria is null or a.categoria = m.categoria)
            and (m.marca is null or a.marca = m.marca))
        when m.sucursal is not null then coalesce((select s.valor from suc s where s.id = m.sucursal), 0)
        else coalesce((v_bloques #>> '{ventas,kpis,ventas}')::numeric, 0)
      end as vendido
    from public.asis_metas m
    where m.cuenta = p_cuenta and m.mes = v_mes
      and (v_permitidas is null or m.sucursal = any (v_permitidas))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'meta', m.meta, 'vendido', m.vendido,
      'sucursal', m.sucursal, 'nombre_sucursal', m.nombre_sucursal,
      'categoria', m.categoria, 'nombre_categoria', m.nombre_categoria,
      'marca', m.marca, 'nombre_marca', m.nombre_marca,
      'con_iva', m.categoria is null and m.marca is null)
    order by (m.sucursal is null and m.categoria is null and m.marca is null) desc, m.vendido / m.meta), '[]'::jsonb)
  into v_metas from m;

  if public.asis_puede_meta(p_cuenta) then
    v_opciones := jsonb_build_object(
      'sucursales', coalesce((select jsonb_agg(jsonb_build_object('id', (s.id)::int, 'nombre', c.nombre) order by c.nombre)
        from jsonb_array_elements_text(coalesce(v_bloques #> '{ventas,sucursal,ids}', '[]')) with ordinality s(id, n)
        join jsonb_array_elements_text(coalesce(v_bloques #> '{ventas,sucursal,categorias}', '[]')) with ordinality c(nombre, n2) on c.n2 = s.n), '[]'::jsonb),
      'categorias', coalesce((select jsonb_agg(jsonb_build_object('id', x.categoria, 'nombre', x.nombre) order by x.nombre) from (
        select categoria, max(nombre_categoria) as nombre from public.inv_articulos
        where cuenta = p_cuenta and categoria is not null group by categoria) x), '[]'::jsonb),
      'marcas', coalesce((select jsonb_agg(jsonb_build_object('id', x.marca, 'nombre', x.nombre) order by x.nombre) from (
        select marca, max(nombre_marca) as nombre from public.inv_articulos
        where cuenta = p_cuenta and marca is not null group by marca) x), '[]'::jsonb));
  end if;

  return jsonb_build_object(
    'cuenta', p_cuenta, 'hoy', v_hoy, 'mes', v_mes,
    'limitado', v_permitidas is not null,
    'puede_meta', public.asis_puede_meta(p_cuenta),
    'metas', v_metas,
    'opciones', v_opciones,
    'dias_contados', (select count(*) from public.asis_dias d where d.cuenta = p_cuenta and d.dia >= v_mes and d.dia <= v_hoy),
    'bloques', v_bloques);
end;
$$;
revoke all on function public.asis_resumen(text) from public, anon;
grant execute on function public.asis_resumen(text) to authenticated;

-- Cada 10 minutos (los indicadores se piden cada 30; las ventas por artículo de hoy, en cada pasada).
select cron.unschedule('asistente-30min');
select cron.schedule('asistente-10min', '*/10 * * * *', $$ select public.asis_refrescar(); $$);

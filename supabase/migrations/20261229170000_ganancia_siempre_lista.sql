-- La ganancia por artículo y la real de la página web se dejan calculadas cada hora: abrir la pantalla solo lee.
-- Calcularlas al abrir pasaba a veces de los 8 segundos que da la base y la pantalla salía sin datos.
create table public.ganancia_guardada (
  cuenta text not null references public.effi_accounts(slug) on delete cascade,
  tipo text not null check (tipo in ('articulos', 'internet')),
  mes date not null,
  datos jsonb not null,
  calculado_en timestamptz not null default now(),
  primary key (cuenta, tipo, mes)
);
alter table public.ganancia_guardada enable row level security;

-- Lo que cobró la transportadora por los pedidos devueltos, aparte del flete de los entregados.
do $$
declare v text := pg_get_functiondef('public.ventas_internet(text, date, date)'::regprocedure); c record;
begin
  for c in select * from (values
    ('sum(peso * pauta) as pauta, sum(peso * chats) as chats,', 'sum(peso * pauta) as pauta, sum(peso * chats) as chats, coalesce(sum(peso * cobros) filter (where estado = ''DEVOLUCION''), 0) as cobros_devueltos,'),
    ('''chats'', round(chats), ''cobros_cerrados'', round(cobros_cerrados),', '''chats'', round(chats), ''cobros_cerrados'', round(cobros_cerrados), ''cobros_devueltos'', round(cobros_devueltos),')) as x(antes, despues)
  loop
    if (length(v) - length(replace(v, c.antes, ''))) / length(c.antes) <> 1 then raise exception 'No se encontró una sola vez en ventas_internet: %', c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v;
end $$;

-- Los dos últimos meses completos que cerraron hace 28 días o más: los pedidos nuevos todavía se pueden devolver.
create function public.ganancia_internet_real(p_cuenta text, p_hoy date default (now() at time zone 'America/Bogota')::date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('desde', f.desde, 'hasta', f.hasta, 'productos', (select coalesce(jsonb_agg(p - 'chats' - 'paso' - 'cobros' - 'costo_unidad'), '[]'::jsonb)
    from jsonb_array_elements(public.ventas_internet(p_cuenta, f.desde, f.hasta) -> 'productos') p where (p ->> 'entregados')::int > 0))
  from (select (date_trunc('month', p_hoy - 27) - interval '2 months')::date as desde, date_trunc('month', p_hoy - 27)::date - 1 as hasta) f;
$$;

create function public.ganancia_guardar_articulos() returns void
language sql security definer set search_path = '' as $$
  insert into public.ganancia_guardada (cuenta, tipo, mes, datos)
  select a.slug, 'articulos', m.d, public.ganancia_articulos(a.slug, m.d, 100)
  from public.effi_accounts a
  cross join (select date_trunc('month', now() at time zone 'America/Bogota') as h) x
  cross join lateral (values (x.h::date), ((x.h - interval '1 month')::date)) as m(d)
  where a.tipo = 'tienda' and a.activa and a.slug !~ '^DEMO_'
  on conflict (cuenta, tipo, mes) do update set datos = excluded.datos, calculado_en = now();
$$;
create function public.ganancia_guardar_internet() returns void
language sql security definer set search_path = '' as $$
  insert into public.ganancia_guardada (cuenta, tipo, mes, datos)
  select t.c, 'internet', (d.r ->> 'desde')::date, d.r from (select public.app_tienda_internet() as c) t cross join lateral (select public.ganancia_internet_real(t.c) as r) d
  where t.c is not null
  on conflict (cuenta, tipo, mes) do update set datos = excluded.datos, calculado_en = now();
$$;
select cron.schedule('ganancia-articulos-hora', '24 * * * *', $$ select public.ganancia_guardar_articulos(); $$);
select cron.schedule('ganancia-internet-hora', '34 * * * *', $$ select public.ganancia_guardar_internet(); $$);

-- Si todavía no está guardada, se calcula en el momento, con más tiempo que una consulta normal.
create or replace function public.app_ganancia_articulos(p_cuenta text, p_mes date) returns jsonb
language sql stable security definer set search_path = '' set statement_timeout = '45s' as $$
  select case when public.asis_puede_meta(p_cuenta) then coalesce(
    (select g.datos || jsonb_build_object('calculado_en', g.calculado_en) from public.ganancia_guardada g
      where g.cuenta = p_cuenta and g.tipo = 'articulos' and g.mes = date_trunc('month', p_mes)::date),
    public.ganancia_articulos(p_cuenta, p_mes, 100)) end;
$$;
create function public.app_ganancia_internet() returns jsonb
language sql stable security definer set search_path = '' set statement_timeout = '45s' as $$
  select case when public.app_es_owner() then coalesce(
    (select g.datos || jsonb_build_object('calculado_en', g.calculado_en) from public.ganancia_guardada g
      where g.cuenta = public.app_tienda_internet() and g.tipo = 'internet' order by g.mes desc limit 1),
    public.ganancia_internet_real(public.app_tienda_internet())) end;
$$;
alter function public.ganancia_para_conector(date) set statement_timeout = '45s';

-- El informe por Telegram recibe la misma cuenta guardada.
create or replace function public.tg_ventas_internet(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select jsonb_build_object('resumen', d -> 'resumen', 'productos', d -> 'productos', 'devoluciones', d -> 'devoluciones',
      'real', (select g.datos from public.ganancia_guardada g where g.cuenta = p_cuenta and g.tipo = 'internet' order by g.mes desc limit 1))
    from (select public.ventas_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta) as d) z) end;
$$;

revoke all on function public.ganancia_internet_real(text, date), public.ganancia_guardar_articulos(), public.ganancia_guardar_internet() from public, anon, authenticated;
revoke all on function public.app_ganancia_internet() from public, anon;
grant execute on function public.app_ganancia_internet() to authenticated;

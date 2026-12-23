-- Lo que muestra Lucid Sales cada mes (ventas, estados y gasto por anuncio). Lucid Sales no tiene API de consulta: Claude lo
-- lee en el navegador del dueño y lo guarda con el conector (guardar_lucid_sales). Es una foto para comparar: no se suma con
-- Effi, Lucid Bot ni Meta, porque son los mismos pedidos. Sin datos de clientes. Cada lectura queda guardada: no se borra ni
-- se pisa la anterior; se muestra la última de cada mes.
create table public.lucid_sales_meses (
  id bigint generated always as identity primary key,
  mes date not null check (extract(day from mes) = 1),
  datos jsonb not null,
  leido_en timestamptz not null default now()
);
create index lucid_sales_meses_mes on public.lucid_sales_meses (mes desc, id desc);
alter table public.lucid_sales_meses enable row level security;

create function public.lucid_sales_guardar(p_mes date, p_datos jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.lucid_sales_meses (mes, datos) values (p_mes, p_datos);
$$;

create function public.lucid_sales_ver() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(datos || jsonb_build_object('mes', to_char(mes, 'YYYY-MM'), 'leido_en', leido_en) order by mes desc), '[]'::jsonb)
  from (select distinct on (mes) mes, datos, leido_en from public.lucid_sales_meses order by mes desc, id desc limit 24) m;
$$;

create function public.app_lucid_sales() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.lucid_sales_ver() end;
$$;

revoke all on function public.lucid_sales_guardar(date, jsonb), public.lucid_sales_ver() from public, anon, authenticated;
grant execute on function public.lucid_sales_guardar(date, jsonb), public.lucid_sales_ver() to service_role;
revoke all on function public.app_lucid_sales() from public, anon;
grant execute on function public.app_lucid_sales() to authenticated;

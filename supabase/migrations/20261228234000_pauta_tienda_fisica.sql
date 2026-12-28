-- Campañas que se pagan para la tienda física: su gasto no se le resta a las ventas por internet, se muestra aparte.
-- El gasto no se toca: solo se marca la campaña, y se puede desmarcar. El PyG de la empresa sigue contando toda la pauta.
create table public.pauta_tienda_campanas (
  campana text primary key,
  activa boolean not null default true,
  cambiada_en timestamptz not null default now()
);
alter table public.pauta_tienda_campanas enable row level security;

create function public.es_pauta_tienda(p_campana text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pauta_tienda_campanas where campana = p_campana and activa);
$$;

create function public.pauta_tienda(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('campana', campana, 'gasto', gasto) order by gasto desc), '[]'::jsonb) from (
    select m.campana, round(sum(m.gasto_cop)) as gasto
    from public.meta_anuncios_dia m join public.meta_cuentas_ads c on c.id = m.cuenta_id and not c.excluir
    where m.fecha between p_desde and p_hasta and public.es_pauta_tienda(m.campana) group by 1 having sum(m.gasto_cop) > 0) x;
$$;
revoke all on function public.es_pauta_tienda(text), public.pauta_tienda(date, date) from public, anon, authenticated;

create function public.app_marcar_pauta_tienda(p_campana text, p_es_tienda boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede cambiarla'; end if;
  if not exists (select 1 from public.meta_anuncios_dia where campana = p_campana) then raise exception 'Esa campaña no existe'; end if;
  insert into public.pauta_tienda_campanas (campana, activa) values (p_campana, coalesce(p_es_tienda, false))
  on conflict (campana) do update set activa = excluded.activa, cambiada_en = now();
end $$;
revoke all on function public.app_marcar_pauta_tienda(text, boolean) from public, anon;
grant execute on function public.app_marcar_pauta_tienda(text, boolean) to authenticated;

-- El dueño confirmó que estas campañas eran para la tienda física.
insert into public.pauta_tienda_campanas (campana)
select distinct campana from public.meta_anuncios_dia where campana ilike 'destape%' on conflict do nothing;

do $$
declare
  v text; c record; previa text;
  sin_tienda constant text := 'c.id = m.cuenta_id and not c.excluir';
  pauta constant text := '''pauta'', (select sum(gasto) from gasto),';
  -- Si lo único que hubo fue pauta de la tienda, la de internet es 0 y no "sin datos".
  pauta_nueva constant text := '''pauta'', coalesce((select sum(gasto) from gasto), case when public.pauta_tienda(p_desde, p_hasta) <> ''[]''::jsonb then 0 end), ''pauta_tienda'', public.pauta_tienda(p_desde, p_hasta),';
begin
  for c in select * from (values
    ('public.ventas_internet(text, date, date)', sin_tienda, sin_tienda || ' and not public.es_pauta_tienda(m.campana)'),
    ('public.ventas_internet(text, date, date)', pauta, pauta_nueva),
    ('public.pedidos_ganancia(text, date, date, text, text)', sin_tienda, sin_tienda || ' and not public.es_pauta_tienda(m.campana)'),
    ('public.pedidos_ganancia(text, date, date, text, text)', pauta, pauta_nueva),
    ('public.pauta_neta(text[], date, date)', '  a as (
    select cuenta, date_trunc', '  b as (
    select cuenta, date_trunc'),
    ('public.pauta_neta(text[], date, date)', 'group by 1, 2
  )
  select coalesce(jsonb_agg(', 'group by 1, 2
  ),
  t as (
    select cuenta, date_trunc(''month'', fecha)::date as mes, sum(public.app_cop_a_local_dia(cuenta, monto_cop, fecha)) as pauta_tienda
    from public.app_publicidad_campanas where cuenta = any (p_cuentas) and fecha between p_desde and p_hasta and public.es_pauta_tienda(campana) group by 1, 2
  ),
  a as (select b.cuenta, b.mes, b.pauta - coalesce(t.pauta_tienda, 0) as pauta, t.pauta_tienda, b.dias_pauta from b left join t using (cuenta, mes))
  select coalesce(jsonb_agg('),
    ('public.pauta_neta(text[], date, date)', '''pauta'', a.pauta,', '''pauta'', a.pauta, ''pauta_tienda'', coalesce(a.pauta_tienda, 0),'),
    ('public.tg_pauta(text, date)', 'where cuenta = p_cuenta and fecha = p_dia), 0),', 'where cuenta = p_cuenta and fecha = p_dia), 0)
      - coalesce((select sum(public.app_cop_a_local_dia(cuenta, monto_cop, fecha)) from public.app_publicidad_campanas where cuenta = p_cuenta and fecha = p_dia and public.es_pauta_tienda(campana)), 0),')
  ) as x(f, antes, despues)
  loop
    if c.f is distinct from previa then
      if previa is not null then execute v; end if;
      v := pg_get_functiondef(c.f::regprocedure); previa := c.f;
    end if;
    if (length(v) - length(replace(v, c.antes, ''))) / length(c.antes) <> 1 then raise exception 'No se encontró una sola vez en %: %', c.f, c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v; -- cada función se cambia una vez, con todos sus reemplazos juntos
end $$;

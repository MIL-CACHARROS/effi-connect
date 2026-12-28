-- Informe por Telegram: pauta contra ventas contra envíos con la ganancia real, y los demás informes de Ventas por internet
-- (anuncios, ganancia por producto, devoluciones, wallet y pedidos que no cuadran).
-- Aquí no se calcula ninguna ganancia: se leen las mismas funciones que usa el panel, para que las cifras sean iguales.
-- Cada función responde null si la empresa no es la que vende por internet: esas partes no salen.

-- ───────── La meta del mes: venta entregada menos fletes y cobros (ya sin devoluciones), con un tope de pauta ─────────
-- El costo del producto no se resta aquí: eso es la ganancia y va aparte. La escribe el dueño en Ventas por internet.
create table public.internet_meta (
  id boolean primary key default true check (id),
  venta_neta numeric not null check (venta_neta > 0),
  pauta numeric not null check (pauta > 0),
  actualizado_en timestamptz not null default now()
);
alter table public.internet_meta enable row level security;

create function public.internet_meta_avance(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('meta', m.venta_neta, 'meta_pauta', m.pauta, 'hasta', p_hasta, 'dia', extract(day from p_hasta)::int,
    'dias', extract(day from date_trunc('month', p_hasta) + interval '1 month' - interval '1 day')::int,
    'neto', coalesce((x.d ->> 'venta_neta')::numeric - (x.d ->> 'cobros')::numeric, 0), 'pauta', (x.d ->> 'pauta')::numeric,
    'entregados', coalesce((x.d ->> 'entregadas')::int, 0), 'en_camino', coalesce((x.d ->> 'abiertas')::int, 0))
  from (select 1) uno left join public.internet_meta m on true
  cross join lateral (select public.pauta_neta(array[p_cuenta], date_trunc('month', p_hasta)::date, p_hasta) -> 0 as d) x;
$$;
revoke all on function public.internet_meta_avance(text, date) from public, anon, authenticated;

create function public.app_internet_meta() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.internet_meta_avance(public.app_tienda_internet(), (now() at time zone 'America/Bogota')::date) end;
$$;
create function public.app_guardar_internet_meta(p_venta_neta numeric, p_pauta numeric) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede cambiar la meta'; end if;
  if coalesce(p_venta_neta, 0) <= 0 or coalesce(p_pauta, 0) <= 0 then raise exception 'Escribe la meta y la pauta en pesos'; end if;
  insert into public.internet_meta (id, venta_neta, pauta) values (true, round(p_venta_neta), round(p_pauta))
  on conflict (id) do update set venta_neta = excluded.venta_neta, pauta = excluded.pauta, actualizado_en = now();
end $$;
revoke all on function public.app_internet_meta(), public.app_guardar_internet_meta(numeric, numeric) from public, anon;
grant execute on function public.app_internet_meta(), public.app_guardar_internet_meta(numeric, numeric) to authenticated;

-- ───────── Informe por Telegram ─────────
-- Lo que pasó ese día, más el estado de cada fuente.
create function public.tg_internet_dia(p_cuenta text, p_dia date) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as (
    select v.estado_u, v.fecha_local, coalesce(nullif(v.valor_recaudo, 0), v.valor_declarado, 0) as valor,
      (coalesce(v.fecha_estado_final, v.ultimo_cambio_estado) + make_interval(mins => a.tz_offset_min))::date as fin
    from public.v_guias v join public.effi_accounts a on a.slug = v.cuenta
    where v.cuenta = p_cuenta and not v.anulada and v.estado_u <> 'EXCLUIDA' and v.fecha_trans > p_dia::timestamptz - interval '120 days'
  ),
  w as (
    select m.valor, m.t_movimiento in (17, 18, 31, 36, 40, 41) as traslado  -- retiros, recargas y transferencias
    from public.effi_wallet m join public.effi_accounts a on a.slug = m.cuenta
    where m.cuenta = p_cuenta and m.vigente is not false
      and m.fecha_trans >= p_dia::timestamptz - interval '1 day' and m.fecha_trans < p_dia::timestamptz + interval '2 days'
      and (m.fecha_trans + make_interval(mins => a.tz_offset_min))::date = p_dia
  )
  select case when p_cuenta = public.app_tienda_internet() then jsonb_build_object(
    'despachados', (select count(*) from g where fecha_local = p_dia), 'valor', (select coalesce(sum(valor), 0) from g where fecha_local = p_dia),
    'entregados', (select count(*) from g where fin = p_dia and estado_u = 'ENTREGADO'), 'devueltos', (select count(*) from g where fin = p_dia and estado_u = 'DEVOLUCION'),
    'wallet', (select jsonb_build_object('movimientos', count(*), 'entro', coalesce(sum(valor) filter (where not traslado and valor > 0), 0),
      'cobros', coalesce(-sum(valor) filter (where not traslado and valor < 0), 0), 'traslados', coalesce(sum(valor) filter (where traslado), 0)) from w),
    'fuentes', public.fuentes_internet(p_cuenta)) end;
$$;

-- La cuenta de un mes, del día 1 a p_hasta: pedidos_ganancia (la que manda), en qué van los envíos y qué no cuadra.
create function public.tg_ganancia_mes(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select (d -> 'resumen') || jsonb_build_object('mes', to_char(p_hasta, 'YYYY-MM'), 'meta', public.internet_meta_avance(p_cuenta, p_hasta),
      'estados', (select coalesce(jsonb_object_agg(estado_u, n), '{}'::jsonb) from (select v.estado_u, count(*) as n from public.v_guias v
        where v.cuenta = p_cuenta and not v.anulada and v.estado_u <> 'EXCLUIDA' and v.fecha_local between date_trunc('month', p_hasta)::date and p_hasta
          and v.fecha_trans >= date_trunc('month', p_hasta)::timestamptz - interval '1 day' and v.fecha_trans < p_hasta::timestamptz + interval '2 days' group by 1) e),
      'avisos', (select coalesce(jsonb_object_agg(aviso, n), '{}'::jsonb) from (select a.aviso, count(*) as n
        from jsonb_array_elements(d -> 'filas') f cross join lateral jsonb_array_elements_text(f -> 'avisos') as a(aviso) group by 1) x))
    from (select public.pedidos_ganancia(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta, 'no_cuadran') as d) z) end;
$$;

-- Ganancia por producto y devoluciones del mes.
create function public.tg_ventas_internet(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select jsonb_build_object('resumen', d -> 'resumen', 'productos', d -> 'productos', 'devoluciones', d -> 'devoluciones')
    from (select public.ventas_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta) as d) z) end;
$$;

create function public.tg_anuncios(p_cuenta text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then public.calificacion_actual() end;
$$;

revoke all on function public.tg_internet_dia(text, date), public.tg_ganancia_mes(text, date), public.tg_ventas_internet(text, date), public.tg_anuncios(text) from public, anon, authenticated;
grant execute on function public.tg_internet_dia(text, date), public.tg_ganancia_mes(text, date), public.tg_ventas_internet(text, date), public.tg_anuncios(text) to service_role;

-- Las recibe de una vez quien ya tiene marcado todo lo de esa empresa; los demás, cuando el dueño las marque.
update public.tg_destinos d set secciones = d.secciones || array['anuncios', 'ganancia', 'devoluciones', 'wallet']
where d.cuenta = public.app_tienda_internet()
  and d.secciones @> array['ventas', 'metas', 'cambios', 'agotados', 'quietos', 'enlinea', 'logistica', 'contabilidad', 'proveedores', 'cartera', 'pauta']
  and not d.secciones && array['anuncios', 'ganancia', 'devoluciones', 'wallet'];

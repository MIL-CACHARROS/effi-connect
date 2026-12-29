-- 🎯 Devoluciones de internet por debajo del 20 %: la meta por mes y por producto, por qué se devuelven y qué pedidos se
-- pueden rescatar hoy. Va en Ventas por internet y, sin clientes, en el informe por Telegram.

-- ───────── 1. Volver a leer las guías abiertas ─────────
-- El sync por minuto solo trae las guías recién creadas: si una guía se entrega o se devuelve días después, su estado no se
-- volvía a leer. Además Effi puede anotar un cambio de estado con fecha del día anterior y el historial lo perdía.
-- Se repasan las guías de los últimos 75 días cada hora y el historial de 15 días cada 6 horas.
-- Hay un solo trabajo de repaso por cuenta y recurso, que se vuelve a usar: así no se llena la lista de cargas.
alter table public.effi_sync_jobs add column repaso boolean not null default false;
create unique index effi_sync_jobs_repaso on public.effi_sync_jobs (cuenta, recurso) where repaso;

create function public.effi_sync_repasar(p_recurso text, p_desde timestamptz) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.effi_sync_jobs as j (cuenta, recurso, desde_utc, hasta_utc, avance_utc, repaso)
  select a.slug, p_recurso, p_desde, now(), p_desde, true from public.effi_accounts a where a.activa and a.slug not like 'DEMO\_%'
  on conflict (cuenta, recurso) where repaso do update
    set desde_utc = excluded.desde_utc, hasta_utc = excluded.hasta_utc, avance_utc = excluded.avance_utc, estado = 'pendiente',
        filas = 0, error = null, terminado_en = null
    where j.estado <> 'pendiente';  -- si el anterior no ha terminado, sigue por donde iba
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.effi_sync_repasar(text, timestamptz) from public, anon, authenticated;
grant execute on function public.effi_sync_repasar(text, timestamptz) to service_role;

select cron.schedule('effi-repaso-guias', '7 * * * *', $$ select public.effi_sync_repasar('guias', now() - interval '75 days'); $$);
select cron.schedule('effi-repaso-estados', '22 */6 * * *', $$ select public.effi_sync_repasar('hist', now() - interval '15 days'); $$);
-- La primera vez, desde octubre: ahí empieza la historia del panel.
select public.effi_sync_repasar('guias', '2026-10-01 05:00Z');
select public.effi_sync_repasar('hist', now() - interval '30 days');

-- ───────── 2. A dónde va el pedido ─────────
create function public.tipo_entrega(p_direccion text) returns text
language sql immutable set search_path = '' as $$
  select case
    when coalesce(p_direccion, '') ~* '(inter ?r|oficin|servientrega|coordinadora|\yenvia\y|reclam)' then 'oficina'
    when p_direccion ~* '\y(cll?|calle|cra?|crr|carrera|kra?|transv\w*|tv|diag\w*|dg|av\w*|mz|manzana)(\y|(?=\d))' and p_direccion ~ '\d' then 'domicilio'
    else 'incompleta' end;
$$;

-- ───────── 3. La meta ─────────
-- El porcentaje sale solo de lo terminado (entregados y devueltos). Por eso cada mes dice cuántos faltan por terminar:
-- mientras falten, el número todavía se mueve. La mensajería propia sin cerrar no cuenta: Effi no recibe su resultado.
create function public.devoluciones_internet(p_cuenta text, p_hasta date, p_clientes boolean) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  with g as materialized (
    select v.empresa, v.sucursal, v.id, v.guia, v.fecha_trans, v.fecha_local, date_trunc('month', v.fecha_local)::date as mes, v.contenido, v.ultimo_cambio_estado,
      case v.estado_u when 'ENTREGADO' then 'E' when 'DEVOLUCION' then 'D' else 'A' end as r, v.estado_u, v.estado, v.fecha_estado_final,
      coalesce(nullif(btrim(v.nombre_ciudad_destinatario), ''), 'Sin ciudad') as ciudad, public.tipo_entrega(v.direccion_destinatario) as entrega,
      coalesce(v.nombre_transportadora_efficommerce, v.nombre_transportadora) as transportadora, v.nombre_destinatario as nombre,
      nullif(right(regexp_replace(split_part(coalesce(v.telefonos_destinatario, ''), ',', 1), '\D', '', 'g'), 10), '') as telefono,
      coalesce(nullif(v.valor_recaudo, 0), v.valor_declarado, 0) as valor
    from public.v_guias v
    where v.cuenta = p_cuenta and not v.anulada and v.estado_u not in ('EXCLUIDA', 'CANCELADA', 'INDEMNIZACION')
      and v.fecha_trans >= date_trunc('month', p_hasta)::timestamptz - interval '3 months 1 day'
      and v.fecha_local >= (date_trunc('month', p_hasta) - interval '3 months')::date
      and not (v.estado_u not in ('ENTREGADO', 'DEVOLUCION') and coalesce(v.nombre_transportadora_efficommerce, v.nombre_transportadora, '') ~* 'mensajer.a propia')
  ),
  marcada as (
    select g.*, exists (select 1 from g o where o.telefono = g.telefono and length(g.telefono) >= 7 and o.r = 'D' and o.fecha_trans < g.fecha_trans
      and coalesce(o.fecha_estado_final, o.ultimo_cambio_estado) < g.fecha_trans) as ya_devolvio from g
  ),
  meses as (
    select mes, count(*) filter (where r = 'E') as e, count(*) filter (where r = 'D') as d, count(*) filter (where r = 'A') as a from g where fecha_local <= p_hasta group by 1
  ),
  prod as (
    select l.producto, g.mes, count(distinct (g.sucursal, g.id)) filter (where r = 'E') as e, count(distinct (g.sucursal, g.id)) filter (where r = 'D') as d,
      count(distinct (g.sucursal, g.id)) filter (where r = 'A') as a
    from g cross join lateral public.guia_lineas(g.contenido) l
    where g.fecha_local between (date_trunc('month', p_hasta) - interval '2 months')::date and p_hasta group by 1, 2
  ),
  productos as (
    select producto, sum(e + d + a) as n, jsonb_agg(jsonb_build_object('mes', to_char(mes, 'YYYY-MM'), 'entregados', e, 'devueltos', d, 'abiertos', a) order by mes) as meses
    from prod group by 1 order by 2 desc, 1 limit 12
  ),
  causas as (
    select x.causa, count(*) filter (where r = 'E') as e, count(*) filter (where r = 'D') as d, count(*) filter (where r = 'A') as a
    from marcada cross join lateral (select entrega as causa union all select 'ya_devolvio' where ya_devolvio) x where fecha_local <= p_hasta group by 1
  ),
  -- Ciudades donde casi todo se devuelve: al menos 3 terminados y 6 de cada 10 devueltos.
  malas as (
    select ciudad, count(*) filter (where r = 'E') as e, count(*) filter (where r = 'D') as d from g where r <> 'A' group by 1
    having count(*) >= 3 and count(*) filter (where r = 'D') >= count(*) * 0.6
  ),
  abiertas as (
    select m.*, coalesce((select max(h.fecha_hist_est) from public.effi_guia_estados h where h.cuenta = p_cuenta and h.empresa = m.empresa and h.sucursal = m.sucursal
        and h.id_guia = m.id and h.est_guia_new_efficommerce = 9), m.ultimo_cambio_estado, m.fecha_trans) as en_oficina_desde,
      m.ciudad in (select ciudad from malas) as ciudad_mala
    from marcada m where r = 'A'
  ),
  rescate as (
    select *, case when estado_u = 'EN_OFICINA' then 'oficina' when estado_u = 'NOVEDAD' or estado ~* 'intento' then 'novedad' else 'riesgo' end as paso,
      extract(day from now() - case when estado_u = 'EN_OFICINA' then en_oficina_desde else fecha_trans end)::int as dias
    from abiertas where estado_u in ('EN_OFICINA', 'NOVEDAD') or estado ~* 'intento' or ya_devolvio or ciudad_mala or entrega = 'incompleta'
  )
  select jsonb_build_object('cuenta', p_cuenta, 'meta', 20,
    'meses', (select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(mes, 'YYYY-MM'), 'entregados', e, 'devueltos', d, 'abiertos', a) order by mes), '[]'::jsonb) from meses),
    'productos', (select coalesce(jsonb_agg(jsonb_build_object('producto', producto, 'meses', meses) order by n desc, producto), '[]'::jsonb) from productos),
    'causas', (select coalesce(jsonb_agg(jsonb_build_object('causa', causa, 'entregados', e, 'devueltos', d, 'abiertos', a) order by d desc, causa), '[]'::jsonb) from causas),
    'ciudades', (select coalesce(jsonb_agg(jsonb_build_object('ciudad', ciudad, 'entregados', e, 'devueltos', d) order by d desc, ciudad), '[]'::jsonb) from malas),
    'por_rescatar', (select jsonb_build_object('oficina', count(*) filter (where paso = 'oficina'), 'novedad', count(*) filter (where paso = 'novedad'),
      'riesgo', count(*) filter (where paso = 'riesgo'), 'valor', coalesce(sum(valor) filter (where paso <> 'riesgo'), 0)) from rescate),
    'rescate', case when p_clientes then (select coalesce(jsonb_agg(jsonb_build_object('guia', guia, 'paso', paso, 'dias', dias, 'nombre', nombre, 'telefono', telefono, 'ciudad', ciudad,
      'transportadora', transportadora, 'contenido', contenido, 'valor', valor, 'estado', estado, 'ya_devolvio', ya_devolvio, 'ciudad_mala', ciudad_mala, 'incompleta', entrega = 'incompleta')
      order by array_position(array['oficina', 'novedad', 'riesgo'], paso), dias desc, guia), '[]'::jsonb) from rescate) end);
$$;

create function public.app_devoluciones_internet() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.devoluciones_internet(public.app_tienda_internet(), (now() at time zone 'America/Bogota')::date, true) end;
$$;

-- El informe por Telegram trae la misma meta, sin clientes.
create or replace function public.tg_ventas_internet(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select jsonb_build_object('resumen', d -> 'resumen', 'productos', d -> 'productos', 'devoluciones', d -> 'devoluciones',
      'meta_devoluciones', public.devoluciones_internet(p_cuenta, (now() at time zone 'America/Bogota')::date, false) - 'rescate',
      'real', (select g.datos from public.ganancia_guardada g where g.cuenta = p_cuenta and g.tipo = 'internet' order by g.mes desc limit 1))
    from (select public.ventas_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta) as d) z) end;
$$;

revoke all on function public.tipo_entrega(text), public.devoluciones_internet(text, date, boolean) from public, anon, authenticated;
revoke all on function public.app_devoluciones_internet() from public, anon;
grant execute on function public.app_devoluciones_internet() to authenticated;

-- Lo que recomienda la Consola de Lucid Sales (su agente de IA), para cruzarlo con Effi, Lucid Bot y Meta. La Consola no tiene
-- API: Claude la lee en el navegador del dueño y lo guarda con el conector (guardar_consejos_consola). Es texto de otra IA:
-- se muestra como consejo y nunca cambia nada por sí solo. Sin datos de clientes.
create table public.consola_consejos (
  clave text primary key check (clave ~ '^[a-z0-9-]{3,60}$'),
  titulo text not null,
  detalle text,
  hacer text not null,
  anuncios text[] not null default '{}',
  -- 'descartado' solo lo pone el dueño, y una lectura nueva no lo revive.
  estado text not null default 'pendiente' check (estado in ('pendiente', 'resuelto', 'descartado')),
  creado_en timestamptz not null default now(),
  visto_en timestamptz not null default now()
);
alter table public.consola_consejos enable row level security;

-- Lo que ya no venga en la lectura se queda como estaba: no se borra nada.
create function public.consola_guardar(p_consejos jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.consola_consejos (clave, titulo, detalle, hacer, anuncios, estado)
  select distinct on (r.clave) r.clave, r.titulo, r.detalle, r.hacer, coalesce(r.anuncios, '{}'), case when r.resuelto then 'resuelto' else 'pendiente' end
  from jsonb_to_recordset(p_consejos) as r(clave text, titulo text, detalle text, hacer text, anuncios text[], resuelto boolean)
  order by r.clave
  on conflict (clave) do update set titulo = excluded.titulo, detalle = excluded.detalle, hacer = excluded.hacer, anuncios = excluded.anuncios, visto_en = now(),
    estado = case when public.consola_consejos.estado = 'descartado' then 'descartado' else excluded.estado end;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function public.consola_ver() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(c) order by c.creado_en desc, c.clave), '[]'::jsonb) from public.consola_consejos c;
$$;

create function public.app_consola_ver() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.consola_ver() end;
$$;

create function public.app_consola_marcar(p_clave text, p_estado text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.app_es_owner(), false) then raise exception 'Solo el dueño puede marcar los consejos.'; end if;
  update public.consola_consejos set estado = p_estado where clave = p_clave;
  if not found then raise exception 'Ese consejo ya no existe.'; end if;
end $$;

-- La cadena de Telegram lleva también los consejos pendientes, con lo que gastaron este mes los anuncios de cada uno.
create or replace function public.tg_cadena_internet(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select jsonb_build_object('resumen', d -> 'resumen',
      'anuncios', (select coalesce(jsonb_agg(jsonb_build_object('anuncio_id', a -> 'anuncio_id', 'anuncio', a -> 'anuncio', 'gasto', a -> 'gasto', 'chats', a -> 'chats', 'pedidos', a -> 'pedidos', 'paso', a -> 'paso', 'queda', a -> 'queda')), '[]'::jsonb)
        from jsonb_array_elements(d -> 'anuncios') a where a ->> 'paso' in ('no_vende', 'pauta_cara', 'devoluciones', 'precio')),
      'consejos', (select coalesce(jsonb_agg(jsonb_build_object('titulo', c.titulo, 'hacer', c.hacer, 'anuncios', c.anuncios, 'gasto', g.gasto, 'chats', g.chats, 'pedidos', g.pedidos) order by g.gasto desc nulls last, c.clave), '[]'::jsonb)
        from public.consola_consejos c cross join lateral (
          select sum((a ->> 'gasto')::numeric) as gasto, sum((a ->> 'chats')::numeric) as chats, sum((a ->> 'pedidos')::numeric) as pedidos
          from jsonb_array_elements(d -> 'anuncios') a where a ->> 'anuncio_id' = any (c.anuncios)) g
        where c.estado = 'pendiente'),
      'sin_cerrar', (select jsonb_build_object('sin_confirmar', count(*) filter (where s ->> 'motivo' = 'sin_confirmar'), 'no_subieron', count(*) filter (where s ->> 'motivo' <> 'sin_confirmar'),
          'valor', coalesce(sum((s ->> 'valor')::numeric), 0), 'sin_valor', count(*) filter (where s ->> 'valor' is null))
        from jsonb_array_elements(public.sin_cerrar_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta)) s))
    from (select public.ventas_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta) as d) z) end;
$$;

revoke all on function public.consola_guardar(jsonb), public.consola_ver() from public, anon, authenticated;
grant execute on function public.consola_guardar(jsonb), public.consola_ver() to service_role;
revoke all on function public.app_consola_ver(), public.app_consola_marcar(text, text) from public, anon;
grant execute on function public.app_consola_ver(), public.app_consola_marcar(text, text) to authenticated;

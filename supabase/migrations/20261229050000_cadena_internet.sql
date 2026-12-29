-- 🔗 La cadena de internet: pauta → chats → pedidos → entregados → devueltos → lo que queda, por anuncio y por producto,
-- y los pedidos de Lucid Bot que se quedaron en el camino (sin confirmar o que no subieron). Solo lee Lucid Bot.

alter table public.lucid_contactos add column anuncio_id text;

-- Pedidos de Lucid Bot sin cerrar. Del texto del pedido solo se guarda qué pidió y cuánto vale: ni nombre ni dirección.
-- El que ya no sale en Lucid Bot no se borra: queda con abierto = false.
create table public.lucid_sin_cerrar (
  oportunidad_id text primary key,
  contacto_id text not null,
  motivo text not null check (motivo in ('sin_confirmar', 'telefono', 'ciudad', 'faltan_datos', 'por_subir', 'otro')),
  producto text,
  valor numeric check (valor > 0),
  creado_en timestamptz not null,
  abierto boolean not null default true,
  visto_en timestamptz not null default now()
);
create index lucid_sin_cerrar_abiertos on public.lucid_sin_cerrar (creado_en) where abierto;
alter table public.lucid_sin_cerrar enable row level security;

-- p_filas trae TODOS los que siguen sin cerrar: solo se llama cuando los embudos se leyeron completos.
create function public.lucid_guardar_sin_cerrar(p_filas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.lucid_sin_cerrar (oportunidad_id, contacto_id, motivo, producto, valor, creado_en)
  select distinct on (r.oportunidad_id) r.oportunidad_id, r.contacto_id, r.motivo, left(nullif(r.producto, ''), 200), nullif(greatest(r.valor, 0), 0), r.creado_en
  from jsonb_to_recordset(p_filas) as r(oportunidad_id text, contacto_id text, motivo text, producto text, valor numeric, creado_en timestamptz)
  where r.oportunidad_id ~ '^\d+$' and r.contacto_id ~ '^\d+$' and r.creado_en is not null
  order by r.oportunidad_id
  on conflict (oportunidad_id) do update set contacto_id = excluded.contacto_id, motivo = excluded.motivo, producto = excluded.producto,
    valor = excluded.valor, creado_en = excluded.creado_en, abierto = true, visto_en = now();
  get diagnostics v_n = row_count;
  update public.lucid_sin_cerrar s set abierto = false
  where s.abierto and not exists (select 1 from jsonb_to_recordset(p_filas) as r(oportunidad_id text) where r.oportunidad_id = s.oportunidad_id);
  return v_n;
end $$;

-- También recuerda qué anuncio trajo a cada contacto, aunque su pedido no tenga guía todavía.
create or replace function public.lucid_guardar_pedidos(p_filas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  insert into public.lucid_pedidos (guia, contacto_id, anuncio_id, lucid_sales_id)
  select distinct on (r.guia) r.guia, r.contacto_id, nullif(r.anuncio_id, ''), nullif(r.lucid_sales_id, '')
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text, anuncio_id text, lucid_sales_id text) where coalesce(r.guia, '') <> ''
  order by r.guia, r.anuncio_id desc nulls last
  on conflict (guia) do update set anuncio_id = coalesce(excluded.anuncio_id, public.lucid_pedidos.anuncio_id),
    lucid_sales_id = coalesce(excluded.lucid_sales_id, public.lucid_pedidos.lucid_sales_id), visto_en = now();
  get diagnostics v_n = row_count;
  update public.lucid_contactos c set revisado_en = now(), con_guia = coalesce(r.guia, '') <> '', anuncio_id = coalesce(nullif(r.anuncio_id, ''), c.anuncio_id)
  from jsonb_to_recordset(p_filas) as r(contacto_id text, guia text, anuncio_id text) where c.contacto_id = r.contacto_id;
  return v_n;
end $$;

-- Un renglón por cliente (el último). Si ese cliente ya tiene una guía hecha después, el pedido sí se despachó y no sale.
create function public.sin_cerrar_internet(p_cuenta text, p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('contacto_id', contacto_id, 'motivo', motivo, 'producto', producto, 'valor', valor, 'dia', dia, 'anuncio_id', anuncio_id)
    order by dia desc, contacto_id), '[]'::jsonb)
  from (
    select distinct on (s.contacto_id) s.*, (s.creado_en at time zone 'America/Bogota')::date as dia, c.anuncio_id
    from public.lucid_sin_cerrar s left join public.lucid_contactos c on c.contacto_id = s.contacto_id
    where s.abierto and (s.creado_en at time zone 'America/Bogota')::date between p_desde and p_hasta
      and not exists (select 1 from public.lucid_pedidos l join public.effi_guias g on g.guia = l.guia and g.cuenta = p_cuenta
        where l.contacto_id = s.contacto_id and g.vigente is not false and g.fecha_trans >= s.creado_en)
    order by s.contacto_id, s.creado_en desc) x;
$$;

-- En qué paso se va la plata. Usa las mismas cuentas de la calificación: lo que deja cada pedido terminado contra lo que cuesta traerlo.
create function public.paso_internet(p_gasto numeric, p_pedidos bigint, p_entregados bigint, p_devueltos bigint, p_venta numeric, p_cobros_cerrados numeric, p_costo numeric, p_falta_costo boolean)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_pedidos = 0 then case when coalesce(p_gasto, 0) >= 50000 then 'no_vende' else 'esperar' end
    when p_gasto is null then 'falta_pauta'
    when p_falta_costo then 'falta_costo'
    when p_entregados + p_devueltos < 5 then 'esperar'
    when margen > p_gasto / p_pedidos then case when devuelve then 'gana_devuelve' else 'gana' end
    when devuelve then 'devoluciones'
    when margen <= 0 then 'precio'
    else 'pauta_cara' end
  from (select (p_venta - p_cobros_cerrados - coalesce(p_costo, 0)) / nullif(p_entregados + p_devueltos, 0) as margen,
    p_devueltos > 0.25 * (p_entregados + p_devueltos) as devuelve) x;
$$;

-- ventas_internet entrega lo que faltaba para la cadena: chats por producto, cobros de lo que va en camino y el paso.
do $$
declare v text := pg_get_functiondef('public.ventas_internet(text, date, date)'::regprocedure); c record;
  cerrado constant text := 'filter (where estado in (''ENTREGADO'', ''DEVOLUCION''))';
begin
  for c in select * from (values
    ('a.gasto / n.n as pauta from gasto a', 'a.gasto / n.n as pauta, a.chats::numeric / n.n as chats from gasto a'),
    ('coalesce(p.pauta, 0) as pauta', 'coalesce(p.pauta, 0) as pauta, coalesce(p.chats, 0) as chats'),
    ('sum(peso * pauta) as pauta,', 'sum(peso * pauta) as pauta, sum(peso * chats) as chats, coalesce(sum(peso * cobros) ' || cerrado || ', 0) as cobros_cerrados,'),
    ('''pauta'', round(pauta),', '''pauta'', round(pauta), ''chats'', round(chats), ''cobros_cerrados'', round(cobros_cerrados),
        ''paso'', public.paso_internet(pauta, pedidos, entregados, devueltos, venta, cobros_cerrados, unidades * costo_unidad, costo_unidad is null and unidades > 0),'),
    ('''cobros_cerrados'', cobros_cerrados, ''costo'', costo,', '''cobros'', cobros, ''cobros_cerrados'', cobros_cerrados, ''costo'', costo,
        ''paso'', public.paso_internet(gasto, pedidos, entregados, devueltos, venta, cobros_cerrados, costo, falta),'),
    ('''con_anuncio'', count(*)', '''cobros'', coalesce(sum(cobros), 0), ''cobros_cerrados'', coalesce(sum(cobros) ' || cerrado || ', 0),
        ''costo'', (select coalesce(sum(costo), 0) from costo_guia), ''sin_costo'', (select count(*) from costo_guia where falta), ''chats'', (select sum(chats) from gasto),
        ''con_anuncio'', count(*)')) as x(antes, despues)
  loop
    if (length(v) - length(replace(v, c.antes, ''))) / length(c.antes) <> 1 then raise exception 'No se encontró una sola vez en ventas_internet: %', c.antes; end if;
    v := replace(v, c.antes, c.despues);
  end loop;
  execute v;
end $$;

create or replace function public.app_ventas_internet(p_desde date, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.app_es_owner() then public.ventas_internet(public.app_tienda_internet(), p_desde, p_hasta) || jsonb_build_object(
    'sin_cerrar', public.sin_cerrar_internet(public.app_tienda_internet(), p_desde, p_hasta),
    'copia', jsonb_build_object('llave', exists (select 1 from vault.secrets where name = 'lucid_bot_api_key'),
      'pendientes', (select count(*) from public.lucid_contactos where revisado_en is null), 'revisado_en', (select max(revisado_en) from public.lucid_contactos))) end;
$$;

-- La cadena del mes para el informe por Telegram: solo cifras, sin clientes.
create function public.tg_cadena_internet(p_cuenta text, p_hasta date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_cuenta = public.app_tienda_internet() then (
    select jsonb_build_object('resumen', d -> 'resumen',
      'anuncios', (select coalesce(jsonb_agg(jsonb_build_object('anuncio', a -> 'anuncio', 'gasto', a -> 'gasto', 'chats', a -> 'chats', 'pedidos', a -> 'pedidos', 'paso', a -> 'paso', 'queda', a -> 'queda')), '[]'::jsonb)
        from jsonb_array_elements(d -> 'anuncios') a where a ->> 'paso' in ('no_vende', 'pauta_cara', 'devoluciones', 'precio')),
      'sin_cerrar', (select jsonb_build_object('sin_confirmar', count(*) filter (where s ->> 'motivo' = 'sin_confirmar'), 'no_subieron', count(*) filter (where s ->> 'motivo' <> 'sin_confirmar'),
          'valor', coalesce(sum((s ->> 'valor')::numeric), 0), 'sin_valor', count(*) filter (where s ->> 'valor' is null))
        from jsonb_array_elements(public.sin_cerrar_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta)) s))
    from (select public.ventas_internet(p_cuenta, date_trunc('month', p_hasta)::date, p_hasta) as d) z) end;
$$;

revoke all on function public.lucid_guardar_sin_cerrar(jsonb), public.sin_cerrar_internet(text, date, date), public.tg_cadena_internet(text, date),
  public.paso_internet(numeric, bigint, bigint, bigint, numeric, numeric, numeric, boolean) from public, anon, authenticated;
grant execute on function public.lucid_guardar_sin_cerrar(jsonb), public.tg_cadena_internet(text, date) to service_role;

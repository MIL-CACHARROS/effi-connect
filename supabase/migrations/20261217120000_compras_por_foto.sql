-- 🧾 Orden de compra por foto (módulo "compras").
-- Quien tiene el módulo sube la foto de una factura de proveedor o de una lista a mano; la IA (Gemini) la lee, el
-- panel la cruza con los artículos de Effi y, después de revisarla, se crea la orden de compra en Effi.
--
-- Llaves (solo se escriben desde Configuración, nunca se devuelven):
--   · gemini_api_key                  → llave de Google AI Studio (una para todo el panel).
--   · effi_api_key_compras_<SLUG>     → API key de un usuario de Effi con permiso de CREAR órdenes de compra. Si no
--                                       está, se usa la API key normal de la cuenta.

-- 1) Catálogo de artículos de cada cuenta (copia de Effi). Lo llena la función `compras`; sirve para cruzar los
--    renglones de la foto y, más adelante, para inventario.
create table public.inv_articulos (
  cuenta text not null references public.effi_accounts(slug) on delete cascade,
  id bigint not null,
  referencia text,
  descripcion text not null default '',
  categoria bigint,
  nombre_categoria text,
  marca bigint,
  nombre_marca text,
  compras boolean not null default true,
  ventas boolean not null default true,
  gestion_stock int,
  stock_empresa numeric,
  stock_minimo numeric,
  stock_en_compras numeric,
  costo_promedio numeric,
  costo_ultimo numeric,
  impuestos bigint[] not null default array[]::bigint[],
  codigos text[] not null default array[]::text[],
  stock_bodegas jsonb not null default '[]'::jsonb,
  visto_en timestamptz not null default now(),
  primary key (cuenta, id)
);
alter table public.inv_articulos enable row level security;
revoke all on public.inv_articulos from anon;
revoke insert, update, delete, truncate on public.inv_articulos from authenticated;
create policy inv_articulos_ver on public.inv_articulos for select to authenticated
  using (public.app_puede_ver(cuenta, 'compras'));

-- Avance de la copia del catálogo (se hace por tramos de páginas para no pasar el tiempo de una llamada).
create table public.inv_sync (
  cuenta text primary key references public.effi_accounts(slug) on delete cascade,
  pagina int not null default 1,          -- siguiente página por leer
  total_paginas int,
  iniciado_en timestamptz not null default now(),
  terminado_en timestamptz
);
alter table public.inv_sync enable row level security;
revoke all on public.inv_sync from anon;
revoke insert, update, delete, truncate on public.inv_sync from authenticated;
create policy inv_sync_ver on public.inv_sync for select to authenticated using (public.app_puede_ver(cuenta, 'compras'));

-- 2) Bitácora de lo que se crea en Effi desde la foto. La escribe el servidor; la ve el dueño.
create table public.compras_registro (
  id bigint generated always as identity primary key,
  cuenta text not null references public.effi_accounts(slug) on delete cascade,
  usuario text,
  proveedor text,
  ok boolean not null,
  numero text,
  total numeric,
  mensaje text,
  detalle jsonb,
  creado_en timestamptz not null default now()
);
alter table public.compras_registro enable row level security;
revoke all on public.compras_registro from anon;
revoke insert, update, delete, truncate on public.compras_registro from authenticated;
create policy compras_registro_ver on public.compras_registro for select to authenticated using (public.app_es_owner());

-- 3) Funciones del servidor (solo service_role).
create function public.compras_registrar(p_cuenta text, p_usuario text, p_proveedor text, p_ok boolean, p_numero text,
  p_total numeric, p_mensaje text, p_detalle jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.compras_registro (cuenta, usuario, proveedor, ok, numero, total, mensaje, detalle)
  values (p_cuenta, p_usuario, left(p_proveedor, 120), p_ok, left(p_numero, 40), p_total, left(p_mensaje, 400), p_detalle);
$$;

-- Llaves para la función `compras`: la de Gemini y la de Effi con permiso de crear (o la normal si no hay).
create function public.compras_llaves(p_cuenta text) returns table (gemini text, effi text, effi_compras boolean)
language sql stable security definer set search_path = '' as $$
  select
    (select decrypted_secret from vault.decrypted_secrets where name = 'gemini_api_key'),
    coalesce(
      (select decrypted_secret from vault.decrypted_secrets where name = 'effi_api_key_compras_' || p_cuenta),
      (select decrypted_secret from vault.decrypted_secrets where name = 'effi_api_key_' || p_cuenta)),
    exists (select 1 from vault.secrets where name = 'effi_api_key_compras_' || p_cuenta)
  from public.effi_accounts a where a.slug = p_cuenta and a.activa;
$$;

-- Guarda un tramo del catálogo. p_inicio = true en la primera página de una vuelta completa; p_fin = true en la
-- última: entonces se borran los artículos que ya no vinieron (anulados en Effi).
create function public.inv_guardar_articulos(p_cuenta text, p_filas jsonb, p_pagina int, p_total_paginas int, p_fin boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_inicio timestamptz;
begin
  if not exists (select 1 from public.effi_accounts where slug = p_cuenta) then raise exception 'Cuenta desconocida'; end if;
  insert into public.inv_sync (cuenta, pagina, total_paginas, iniciado_en, terminado_en)
  values (p_cuenta, 1, p_total_paginas, now(), null)
  on conflict (cuenta) do nothing;
  if p_pagina = 1 then
    update public.inv_sync set iniciado_en = now(), terminado_en = null where cuenta = p_cuenta;
  end if;
  insert into public.inv_articulos (cuenta, id, referencia, descripcion, categoria, nombre_categoria, marca, nombre_marca,
    compras, ventas, gestion_stock, stock_empresa, stock_minimo, stock_en_compras, costo_promedio, costo_ultimo, impuestos,
    codigos, stock_bodegas, visto_en)
  select p_cuenta, (f->>'id')::bigint, nullif(f->>'referencia', ''), coalesce(f->>'descripcion', ''),
    (f->>'categoria')::bigint, nullif(f->>'nombre_categoria', ''), (f->>'marca')::bigint, nullif(f->>'nombre_marca', ''),
    coalesce((f->>'compras')::boolean, true), coalesce((f->>'ventas')::boolean, true), (f->>'gestion_stock')::int,
    (f->>'stock_empresa')::numeric, (f->>'stock_minimo')::numeric, (f->>'stock_en_compras')::numeric,
    (f->>'costo_promedio')::numeric, (f->>'costo_ultimo')::numeric,
    coalesce(array(select jsonb_array_elements_text(f->'impuestos')::bigint), array[]::bigint[]),
    coalesce(array(select jsonb_array_elements_text(f->'codigos')), array[]::text[]),
    coalesce(f->'stock_bodegas', '[]'::jsonb), now()
  from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) f
  where f->>'id' ~ '^\d+$'
  on conflict (cuenta, id) do update set
    referencia = excluded.referencia, descripcion = excluded.descripcion, categoria = excluded.categoria,
    nombre_categoria = excluded.nombre_categoria, marca = excluded.marca, nombre_marca = excluded.nombre_marca,
    compras = excluded.compras, ventas = excluded.ventas, gestion_stock = excluded.gestion_stock,
    stock_empresa = excluded.stock_empresa, stock_minimo = excluded.stock_minimo, stock_en_compras = excluded.stock_en_compras,
    costo_promedio = excluded.costo_promedio, costo_ultimo = excluded.costo_ultimo, impuestos = excluded.impuestos,
    codigos = excluded.codigos, stock_bodegas = excluded.stock_bodegas, visto_en = excluded.visto_en;
  if p_fin then
    select iniciado_en into v_inicio from public.inv_sync where cuenta = p_cuenta;
    delete from public.inv_articulos where cuenta = p_cuenta and visto_en < v_inicio;
    update public.inv_sync set pagina = 1, total_paginas = p_total_paginas, terminado_en = now() where cuenta = p_cuenta;
  else
    update public.inv_sync set pagina = p_pagina + 1, total_paginas = p_total_paginas where cuenta = p_cuenta;
  end if;
end $$;

revoke all on function public.compras_registrar(text, text, text, boolean, text, numeric, text, jsonb) from public, anon, authenticated;
revoke all on function public.compras_llaves(text) from public, anon, authenticated;
revoke all on function public.inv_guardar_articulos(text, jsonb, int, int, boolean) from public, anon, authenticated;
grant execute on function public.compras_registrar(text, text, text, boolean, text, numeric, text, jsonb) to service_role;
grant execute on function public.compras_llaves(text) to service_role;
grant execute on function public.inv_guardar_articulos(text, jsonb, int, int, boolean) to service_role;

-- 4) Configuración (solo el dueño): guardar las dos llaves y ver si ya están. Nunca devuelven la llave.
create function public.app_config_compras_estado() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else jsonb_build_object(
    'gemini', exists (select 1 from vault.secrets where name = 'gemini_api_key'),
    'cuentas', coalesce((select jsonb_agg(jsonb_build_object('slug', a.slug, 'nombre', a.nombre,
        'llave_compras', exists (select 1 from vault.secrets v where v.name = 'effi_api_key_compras_' || a.slug)) order by a.slug)
      from public.effi_accounts a where a.slug not like 'DEMO\_%'), '[]'::jsonb)
  ) end;
$$;

create function public.app_config_guardar_gemini(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := btrim(coalesce(p_key, '')); v_id uuid;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar llaves'; end if;
  if v_key = '' then
    delete from vault.secrets where name = 'gemini_api_key';
    return;
  end if;
  if length(v_key) < 20 or length(v_key) > 200 or v_key ~ '\s' then
    raise exception 'La llave de Gemini parece incompleta: cópiala entera desde Google AI Studio';
  end if;
  select id into v_id from vault.secrets where name = 'gemini_api_key';
  if v_id is null then perform vault.create_secret(v_key, 'gemini_api_key', 'Llave de Gemini (orden de compra por foto)');
  else perform vault.update_secret(v_id, v_key); end if;
end $$;

create function public.app_config_guardar_llave_compras(p_cuenta text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := btrim(coalesce(p_key, '')); v_nombre text := 'effi_api_key_compras_' || coalesce(p_cuenta, ''); v_id uuid;
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede guardar llaves'; end if;
  if not exists (select 1 from public.effi_accounts where slug = p_cuenta) or p_cuenta like 'DEMO\_%' then
    raise exception 'Cuenta desconocida';
  end if;
  if v_key = '' then
    delete from vault.secrets where name = v_nombre;
    return;
  end if;
  if length(v_key) < 20 or length(v_key) > 400 or v_key ~ '\s' then
    raise exception 'La API key parece incompleta: cópiala entera desde Effi';
  end if;
  select id into v_id from vault.secrets where name = v_nombre;
  if v_id is null then perform vault.create_secret(v_key, v_nombre, 'API key Effi para crear órdenes de compra de ' || p_cuenta);
  else perform vault.update_secret(v_id, v_key); end if;
end $$;

revoke all on function public.app_config_compras_estado() from public, anon;
revoke all on function public.app_config_guardar_gemini(text) from public, anon;
revoke all on function public.app_config_guardar_llave_compras(text, text) from public, anon;
grant execute on function public.app_config_compras_estado() to authenticated;
grant execute on function public.app_config_guardar_gemini(text) to authenticated;
grant execute on function public.app_config_guardar_llave_compras(text, text) to authenticated;

-- 5) Al eliminar una cuenta también se borra su llave de compras.
create function public.compras_borrar_llave() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where name = 'effi_api_key_compras_' || old.slug;
  return old;
end $$;
revoke all on function public.compras_borrar_llave() from public, anon, authenticated;
create trigger compras_borrar_llave after delete on public.effi_accounts
  for each row execute function public.compras_borrar_llave();

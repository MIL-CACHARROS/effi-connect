-- Qué empresa y qué usuario de Effi hay detrás de cada cuenta del panel (lo dice el MCP de Effi con la API key).
-- Sirve para que en Configuración se vea claro "ID Effi 22201 · usuario X" y no se confundan dos empresas.
create table public.effi_empresa (
  cuenta text primary key references public.effi_accounts(slug) on delete cascade,
  empresa_id bigint,
  empresa_nombre text,
  usuario_nombre text,
  perfil text,
  actualizado_en timestamptz not null default now()
);
alter table public.effi_empresa enable row level security;
-- Sin políticas: con RLS nadie la lee directo; solo app_config_empresas (dueño) y el asistente (service_role).

-- Solo el dueño: { slug: { empresa_id, empresa_nombre, usuario_nombre, perfil } }.
create function public.app_config_empresas() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when not public.app_es_owner() then null else coalesce((
    select jsonb_object_agg(e.cuenta, jsonb_build_object('empresa_id', e.empresa_id, 'empresa_nombre', e.empresa_nombre,
      'usuario_nombre', e.usuario_nombre, 'perfil', e.perfil))
    from public.effi_empresa e), '{}'::jsonb) end;
$$;
revoke all on function public.app_config_empresas() from public, anon;
grant execute on function public.app_config_empresas() to authenticated;

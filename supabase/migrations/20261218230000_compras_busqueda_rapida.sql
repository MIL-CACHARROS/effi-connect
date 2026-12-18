-- Búsqueda más rápida de artículos parecidos al leer la foto de una factura (descripcion ilike '%palabra%').
-- Índice de trigramas; si la extensión no está disponible (pruebas), se sigue sin él.
do $$
begin
  create extension if not exists pg_trgm with schema extensions;
  create index if not exists inv_articulos_descripcion_trgm
    on public.inv_articulos using gin (descripcion extensions.gin_trgm_ops) where compras;
exception when others then
  raise notice 'Sin índice de trigramas: %', sqlerrm;
end $$;

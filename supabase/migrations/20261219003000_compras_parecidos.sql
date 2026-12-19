-- Artículos parecidos a TODOS los renglones de una lectura en una sola consulta (antes era una consulta por
-- renglón y 60 renglones tardaban ~11 s). Por cada renglón: misma referencia, mismo código de barras y los 40
-- de descripción más parecida (trigramas, con índice). Solo la usa la función `compras` (service_role).
create or replace function public.compras_parecidos(p_cuenta text, p_filas jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('fila', c.fila, 'ids', c.ids)), '[]'::jsonb)
    from (
      select f.i as fila, array(
        select distinct x.id from (
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.ref, '') <> '' and a.referencia ilike f.ref limit 5)
          union all
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.cod, '') <> '' and a.codigos @> array[f.cod] limit 5)
          union all
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.texto, '') <> ''
            order by f.texto <<-> a.descripcion limit 40)
        ) x
      ) as ids
      from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as f(i int, ref text, cod text, texto text)
    ) c
  );
end $$;
revoke all on function public.compras_parecidos(text, jsonb) from public, anon, authenticated;
grant execute on function public.compras_parecidos(text, jsonb) to service_role;

-- Índice para "los más parecidos" (orden por distancia de trigramas). Sin la extensión (pruebas) se sigue sin él.
do $$
begin
  create extension if not exists pg_trgm with schema extensions;
  create index if not exists inv_articulos_descripcion_trgm_gist
    on public.inv_articulos using gist (descripcion extensions.gist_trgm_ops) where compras;
exception when others then
  raise notice 'Sin índice gist de trigramas: %', sqlerrm;
end $$;

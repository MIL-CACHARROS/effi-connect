-- Menos candidatos por renglón (20 en vez de 40): con 60 renglones se traían ~2.300 artículos y tardaba 2,4 s.
create or replace function public.compras_parecidos(p_cuenta text, p_filas jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('fila', c.fila, 'ids', c.ids)), '[]'::jsonb)
    from (
      select f.i as fila, array(
        select distinct x.id from (
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.ref, '') <> '' and lower(a.referencia) = lower(f.ref) limit 5)
          union all
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.cod, '') <> '' and a.codigos @> array[f.cod] limit 5)
          union all
          (select a.id from public.inv_articulos a
            where a.cuenta = p_cuenta and a.compras and coalesce(f.texto, '') <> ''
            order by f.texto <<-> a.descripcion limit 20)
        ) x
      ) as ids
      from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as f(i int, ref text, cod text, texto text)
    ) c
  );
end $$;

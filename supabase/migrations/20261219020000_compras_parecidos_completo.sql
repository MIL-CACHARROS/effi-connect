-- Igual que compras_parecidos, pero devuelve de una vez los datos de cada artículo y sus ventas de 30 días
-- (antes se pedían aparte con listas largas de ids y podía tardar 2-4 s).
create or replace function public.compras_parecidos_datos(p_cuenta text, p_filas jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('fila', f.i, 'arts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'referencia', a.referencia, 'descripcion', a.descripcion, 'codigos', a.codigos, 'impuestos', a.impuestos,
        'costo_ultimo', a.costo_ultimo, 'costo_promedio', a.costo_promedio, 'stock_empresa', a.stock_empresa,
        'stock_minimo', a.stock_minimo, 'stock_en_compras', a.stock_en_compras, 'foto', a.foto,
        'u30', coalesce(v.unidades, 0)))
      from (
        select distinct x.id from (
          (select a1.id from public.inv_articulos a1
            where a1.cuenta = p_cuenta and a1.compras and coalesce(f.ref, '') <> '' and lower(a1.referencia) = lower(f.ref) limit 5)
          union all
          (select a1.id from public.inv_articulos a1
            where a1.cuenta = p_cuenta and a1.compras and coalesce(f.cod, '') <> '' and a1.codigos @> array[f.cod] limit 5)
          union all
          (select a1.id from public.inv_articulos a1
            where a1.cuenta = p_cuenta and a1.compras and coalesce(f.texto, '') <> ''
            order by f.texto <<-> a1.descripcion limit 20)
        ) x
      ) ids
      join public.inv_articulos a on a.cuenta = p_cuenta and a.id = ids.id
      left join public.inv_ventas v on v.cuenta = p_cuenta and v.dias = 30 and v.articulo = a.id
    ), '[]'::jsonb))), '[]'::jsonb)
    from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as f(i int, ref text, cod text, texto text)
  );
end $$;
revoke all on function public.compras_parecidos_datos(text, jsonb) from public, anon, authenticated;
grant execute on function public.compras_parecidos_datos(text, jsonb) to service_role;

-- Todo costo de Effi (último, promedio o manual) viene sin IVA: en cualquier informe de costo o ganancia se le suma el IVA propio
-- del artículo (19 % o 5 %), no un 19 % fijo. Un costo en $0 no es un costo: se toma el primero que tenga valor.
alter table public.inv_articulos
  add column costo_manual numeric,
  add column iva numeric check (iva between 0 and 100),  -- null = Effi no dice cuál, o la copia todavía no lo trajo
  add column t_articulo int;

-- Sin «set search_path» a propósito: así Postgres la mete dentro de la consulta y no se vuelve lenta con todo el catálogo.
create function public.costo_con_iva(p_1 numeric, p_2 numeric, p_3 numeric, p_iva numeric, p_pais text) returns numeric
language sql immutable as $$
  select case when p_1 > 0 then p_1 when p_2 > 0 then p_2 when p_3 > 0 then p_3 end
    * (1 + coalesce(p_iva, case when p_pais = 'CO' then 19 else 0 end) / 100)
$$;
revoke all on function public.costo_con_iva(numeric, numeric, numeric, numeric, text) from public, anon;
grant execute on function public.costo_con_iva(numeric, numeric, numeric, numeric, text) to authenticated, service_role;

do $$
declare f record; v text;
begin
  for f in select * from (values
    ('public.inv_guardar_articulos(text, jsonb, int, int, boolean)', array[
      ['costo_promedio, costo_ultimo, impuestos,', 'costo_promedio, costo_ultimo, costo_manual, iva, t_articulo, impuestos,'],
      ['(f->>''costo_ultimo'')::numeric,', '(f->>''costo_ultimo'')::numeric, (f->>''costo_manual'')::numeric, (f->>''iva'')::numeric, (f->>''t_articulo'')::int,'],
      ['costo_ultimo = excluded.costo_ultimo,', 'costo_ultimo = excluded.costo_ultimo, costo_manual = excluded.costo_manual, iva = excluded.iva, t_articulo = excluded.t_articulo,']]),
    ('public.costos_internet(text)', array[
      ['round(coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) * 1.19)', 'round(public.costo_con_iva(a.costo_ultimo, a.costo_promedio, a.costo_manual, a.iva, c.pais))'],
      ['coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) > 0', 'public.costo_con_iva(a.costo_ultimo, a.costo_promedio, a.costo_manual, a.iva, c.pais) > 0']]),
    ('public.app_costo_sugerido(text)', array[
      ['round(coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) * 1.19)', 'round(public.costo_con_iva(a.costo_ultimo, a.costo_promedio, a.costo_manual, a.iva, e.pais))'],
      ['coalesce(nullif(a.costo_ultimo, 0), a.costo_promedio) > 0', 'public.costo_con_iva(a.costo_ultimo, a.costo_promedio, a.costo_manual, a.iva, e.pais) > 0']]),
    ('public.inv_tablero(text, int)', array[
      ['p.s is not null limitado', 'p.s is not null limitado,
      public.costo_con_iva(i.costo_promedio, i.costo_ultimo, i.costo_manual, i.iva, (select e.pais from public.effi_accounts e where e.slug = p_cuenta)) costo_inv,
      public.costo_con_iva(i.costo_ultimo, i.costo_promedio, i.costo_manual, i.iva, (select e.pais from public.effi_accounts e where e.slug = p_cuenta)) costo_compra'],
      ['coalesce(costo_promedio, costo_ultimo, 0)', 'coalesce(costo_inv, 0)'],
      ['coalesce(costo_ultimo, costo_promedio)', 'costo_compra']]),
    ('public.tg_datos(text, date)', array[
      ['coalesce(x.costo_promedio, x.costo_ultimo, 0) as costo', 'coalesce(public.costo_con_iva(x.costo_promedio, x.costo_ultimo, x.costo_manual, x.iva, (select e.pais from public.effi_accounts e where e.slug = p_cuenta)), 0) as costo']])
    ) as t(firma, cambios)
  loop
    v := pg_get_functiondef(f.firma::regprocedure);
    for i in 1 .. array_length(f.cambios, 1) loop
      if position(f.cambios[i][1] in v) = 0 then raise exception 'No se encontró en %: %', f.firma, f.cambios[i][1]; end if;
      v := replace(v, f.cambios[i][1], f.cambios[i][2]);
    end loop;
    execute v;
  end loop;
end $$;

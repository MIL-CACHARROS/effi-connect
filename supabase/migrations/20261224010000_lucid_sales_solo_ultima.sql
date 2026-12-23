-- La persona dueña pidió guardar solo la última lectura de cada mes de Lucid Sales. Se guarda la nueva, se comprueba y solo
-- entonces se quitan las anteriores de ESE mes; todo en una transacción: si algo falla, queda la que había.
-- Una lectura en cero no reemplaza a una con pedidos: es una pantalla que no cargó.
create or replace function public.lucid_sales_guardar(p_mes date, p_datos jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('lucid_sales_meses'), extract(epoch from p_mes)::bigint::int);
  if coalesce((p_datos ->> 'pedidos')::numeric, 0) = 0 and exists (
    select 1 from public.lucid_sales_meses where mes = p_mes and (datos ->> 'pedidos')::numeric > 0
  ) then
    raise exception 'La lectura vino en cero y ya había una con pedidos: no se reemplaza.';
  end if;
  insert into public.lucid_sales_meses (mes, datos) values (p_mes, p_datos) returning id into v_id;
  if not exists (select 1 from public.lucid_sales_meses where id = v_id and mes = p_mes and datos = p_datos) then
    raise exception 'La lectura nueva no quedó guardada: no se reemplaza la anterior.';
  end if;
  delete from public.lucid_sales_meses where mes = p_mes and id < v_id;
end $$;

-- El grupo de empresas se llama "Mil Cacharros" en lugar de "Principal" (lo pidió el dueño).
-- Las cuentas y la sociedad que mira el dueño cambian solas (on update cascade); los socios guardan el nombre en un arreglo.
do $$
begin
  if exists (select 1 from public.app_sociedades where nombre = 'Principal')
     and not exists (select 1 from public.app_sociedades where nombre = 'Mil Cacharros') then
    update public.app_sociedades set nombre = 'Mil Cacharros' where nombre = 'Principal';
    update public.app_usuarios set sociedades = array_replace(sociedades, 'Principal', 'Mil Cacharros')
    where 'Principal' = any (sociedades);
    alter table public.effi_accounts alter column sociedad set default 'Mil Cacharros';
  end if;
end $$;

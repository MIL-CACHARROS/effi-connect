-- 📨 Informe por Telegram: secciones de logística y contabilidad (con lo que hay en Effi), y nota de voz más natural y personal.

alter table public.tg_destinos drop constraint tg_destinos_secciones_check;
alter table public.tg_destinos add constraint tg_destinos_secciones_check check (cardinality(secciones) > 0
  and secciones <@ array['ventas', 'metas', 'cambios', 'agotados', 'quietos', 'enlinea', 'logistica', 'contabilidad', 'cartera']);

-- La frase nueva solo reemplaza a la que venía puesta: lo que el dueño escribió no se toca.
update public.tg_grupos set voz_texto = replace(voz_texto, 'te envío el informe diario. ¡Que tengas un buen día!',
    'te envío este informe para que lo analices, nos puedas orientar y tomemos las mejores decisiones.')
where tipo = 'persona' and voz_texto like '%, te envío el informe diario. ¡Que tengas un buen día!';
alter table public.tg_grupos alter column voz_texto
  set default 'Hola equipo, les envío este informe para que lo analicen y tomemos juntos las mejores decisiones.';
update public.tg_grupos set voz_texto = default
where tipo = 'grupo' and voz_texto = 'Hola equipo, les envío el informe diario. ¡Que tengan un buen día!';
-- Se borra el audio guardado para que todos se vuelvan a grabar con la voz nueva.
update public.tg_grupos set voz_archivo = null;

create or replace function public.app_config_telegram_voz(p_grupo text, p_voz boolean, p_texto text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_texto text := btrim(regexp_replace(coalesce(p_texto, ''), '\s+', ' ', 'g'));
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño cambia la nota de voz'; end if;
  if v_texto = '' then raise exception 'Escribe lo que dice la nota de voz'; end if;
  if length(v_texto) > 300 then raise exception 'La frase es muy larga: máximo 300 letras'; end if;
  update public.tg_grupos set voz = coalesce(p_voz, false), voz_texto = v_texto,
    voz_archivo = case when voz_texto = v_texto then voz_archivo end
  where chat_id = p_grupo::bigint;
end $$;

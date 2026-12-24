-- El informe de Telegram habla más natural: voz nueva (ver voz.ts) y saludos menos formales.
alter table public.tg_grupos alter column voz_texto set default 'Hola, ¿qué más pues? Ahí les mando cómo va el negocio. Échenle una miradita, ¿sí? ¡Que les rinda!';
-- Solo cambian las frases automáticas; las que escribió el dueño se respetan.
update public.tg_grupos set voz_texto = 'Hola, ¿qué más pues? Ahí les mando cómo va el negocio. Échenle una miradita, ¿sí? ¡Que les rinda!'
  where voz_texto = 'Hola equipo, les envío el informe diario. ¡Que tengan un buen día!';
update public.tg_grupos set voz_texto = replace(voz_texto, ', te envío este informe para que lo analices, nos puedas orientar y tomemos las mejores decisiones.', ', ¿qué más pues? Ahí te mando cómo va el negocio. Échale una miradita y me cuentas qué ves, ¿sí?')
  where voz_texto like '%, te envío este informe para que lo analices, nos puedas orientar y tomemos las mejores decisiones.';
-- La voz anterior se descarta: se crea la nueva y se vuelve a grabar en el siguiente envío.
update public.tg_ajustes set voz_id = null;
update public.tg_grupos set voz_archivo = null;

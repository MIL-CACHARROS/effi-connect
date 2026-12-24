-- La nota de voz seguía sonando leída: voz nueva, más conversada (ver voz.ts), y saludos como se habla en Medellín.
alter table public.tg_grupos alter column voz_texto set default 'Quiubo pues, ¿cómo van? Vean, ahí les dejo cómo va el negocio. Mírenlo con calmita y cualquier cosa me cuentan, ¿listo?';
-- Solo cambian las frases automáticas; las que escribió el dueño se respetan.
update public.tg_grupos set voz_texto = 'Quiubo pues, ¿cómo van? Vean, ahí les dejo cómo va el negocio. Mírenlo con calmita y cualquier cosa me cuentan, ¿listo?' where voz_texto = 'Hola, ¿qué más pues? Ahí les mando cómo va el negocio. Échenle una miradita, ¿sí? ¡Que les rinda!';
update public.tg_grupos set voz_texto = replace(voz_texto, ', ¿qué más pues? Ahí te mando cómo va el negocio. Échale una miradita y me cuentas qué ves, ¿sí?', ', quiubo, ¿cómo vas? Vea, ahí te dejo cómo va el negocio. Miralo con calmita y cualquier cosa me contás, ¿listo?') where voz_texto like '%, ¿qué más pues? Ahí te mando cómo va el negocio. Échale una miradita y me cuentas qué ves, ¿sí?';
-- La voz y los audios anteriores se descartan: se graban otra vez en el siguiente envío.
update public.tg_ajustes set voz_id = null;
update public.tg_grupos set voz_archivo = null;

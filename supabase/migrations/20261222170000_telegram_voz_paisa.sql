-- La nota de voz pasa a una voz propia diseñada en Google (acento paisa, trato formal).
-- voz_id: la voz ya creada, para no crear otra en cada envío. Si cambia la descripción en voz.ts, ponerla en null en una migración nueva.
alter table public.tg_ajustes add column voz_id text;
-- Los saludos guardados tienen la voz anterior: se vuelven a grabar en el siguiente envío.
update public.tg_grupos set voz_archivo = null;

-- La carga inicial trajo 60 días: octubre de 2026 quedó con las guías de los últimos días y toda la pauta del mes, y su
-- resultado salía peor de lo que fue. Se trae lo que falta desde el 1 de octubre, hasta donde empezó la carga de cada cuenta.
-- Solo agrega: lo que ya está se vuelve a guardar igual. El sync lo recorre solo, y después se leen las facturas de esas guías.
insert into public.effi_sync_jobs (cuenta, recurso, desde_utc, hasta_utc, avance_utc)
select a.slug, r.recurso, d.desde, h.hasta, d.desde
from public.effi_accounts a
cross join unnest(array['guias', 'wallet', 'hist']) with ordinality as r(recurso, orden)
cross join (select '2026-10-01 05:00Z'::timestamptz as desde) d
cross join lateral (select min(j.desde_utc) as hasta from public.effi_sync_jobs j where j.cuenta = a.slug and j.recurso = r.recurso) h
where a.activa and a.slug not like 'DEMO\_%' and h.hasta > d.desde
order by a.slug, r.orden;

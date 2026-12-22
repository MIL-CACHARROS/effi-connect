-- Huella (sha-256) de la API key con la que se leyó la empresa: si el dueño cambia la llave, el usuario de Effi que
-- muestra Configuración se vuelve a leer en la siguiente pasada del asistente (antes esperaba hasta 24 h).
alter table public.effi_empresa add column key_huella text;

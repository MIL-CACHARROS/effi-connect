-- 📞 Llamadas de alerta con las casillas de ventas por internet del informe: pauta (con la meta), anuncios, ganancia, devoluciones y wallet.
alter table public.tg_llamadas_personas drop constraint tg_llamadas_personas_avisos_check;
alter table public.tg_llamadas_personas add constraint tg_llamadas_personas_avisos_check
  check (cardinality(avisos) > 0 and avisos <@ array['informe', 'envios', 'agotado', 'ventas', 'pagos', 'cartera', 'cajas', 'pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet']);

-- Las recibe de una vez quien ya tiene marcado todo; a los demás se las marca el dueño.
update public.tg_llamadas_personas set avisos = avisos || array['pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet']
where avisos @> array['informe', 'envios', 'agotado', 'ventas', 'pagos', 'cartera', 'cajas']
  and not avisos && array['pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet'];

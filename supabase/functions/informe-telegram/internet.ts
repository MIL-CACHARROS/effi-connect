// Ventas por internet en el informe: pauta contra ventas contra envíos, anuncios, ganancia por producto, devoluciones y wallet.
// Solo cifras → texto. Las cifras son las mismas del panel (ver la migración telegram_internet).

export type Dia = {
  despachados: number; valor: number; entregados: number; devueltos: number;
  wallet: { movimientos: number; entro: number; cobros: number; traslados: number };
  fuentes: { fuente: string; en: string | null }[];
};
export type Meta = { meta: number | null; meta_pauta: number | null; dia: number; dias: number; neto: number; pauta: number | null; entregados: number; en_camino: number };
export type Mes = {
  meta?: Meta;
  mes: string; pedidos: number; entregados: number; devueltos: number; en_camino: number; contados: number; entro: number; cobros: number; costo: number;
  pauta: number | null; pauta_tienda?: { gasto: number }[]; sin_pedido?: number; queda: number; sin_costo: number; por_entrar: number; no_cuadran: number;
  estados: Record<string, number>; avisos: Record<string, number>;
};
export type Corte = { corte: string; nombre: string; pedidos: number; entregados: number; devueltos: number; pct: number | null; costo: number };
export type Producto = { producto: string; pedidos: number; entregados: number; devueltos: number; queda: number | null; costo_unidad: number | null };
type Cierre = { entregados: number; devueltos: number; abiertos: number };
export type MetaDevoluciones = { meta: number; meses: (Cierre & { mes: string })[]; productos: { producto: string; meses: (Cierre & { mes: string })[] }[]; por_rescatar: { oficina: number; novedad: number; riesgo: number; valor: number } };
export type VentasMes = { resumen: { entregados: number; devueltos: number; costo_devoluciones: number }; productos: Producto[]; devoluciones: Corte[]; meta_devoluciones?: MetaDevoluciones; real?: Real | null };
// La cuenta guardada de la pantalla «Ganancia por artículo»: los dos últimos meses completos.
export type Real = { desde: string; hasta: string; productos: { producto: string; pedidos: number; entregados: number; devueltos: number; unidades: number; venta: number; costo: number | null; pauta: number | null; cobros_cerrados: number; cobros_devueltos: number }[] };
export type Anuncios = {
  anuncios: { anuncio_id?: string; anuncio: string | null; campana: string | null; activo: boolean; nota: string; motivo: string; gasto: number | null; pedidos: number; devueltos: number; gana_pedido: number | null }[];
};
export type Cadena = {
  resumen: { pedidos: number; con_anuncio: number; entregados: number; devueltos: number; pauta: number | null; chats: number | null };
  consejos?: { titulo: string; hacer: string; anuncios: string[]; gasto: number | null; chats: number | null; pedidos: number | null }[];
  anuncios: { anuncio_id?: string; anuncio: string | null; gasto: number | null; chats: number | null; pedidos: number; paso: string; queda: number | null }[];
  sin_cerrar: { sin_confirmar: number; no_subieron: number; valor: number; sin_valor: number };
};
// undefined = no se pidió; null = se pidió y no se pudo calcular; false = esa empresa no vende por internet.
export type Parte<T> = T | null | false | undefined;
export type Internet = { dia?: Parte<Dia>; meses?: Parte<Mes[]>; ventas?: Parte<VentasMes>; anuncios?: Parte<Anuncios>; cadena?: Parte<Cadena> };

export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const NOTAS: [string, string][] = [['apagar', '🔴 Apagar'], ['mejorar', '🟠 Mejorar'], ['subir', '🟢 Subir'], ['dejar', '🔵 Dejar igual']];
export const AVISOS: Record<string, string> = {
  sin_dinero: 'entregados hace más de 5 días y sin entrar la plata', dinero_distinto: 'entró un valor distinto al de la guía', sin_factura: 'guías sin factura',
  factura_anulada: 'con la factura anulada', valor_distinto: 'con guía y factura por valores distintos', sin_nota: 'devueltos sin nota crédito',
  nota_en_entregado: 'entregados que tienen nota crédito', sin_comprobante: 'entregados sin comprobante de ingreso',
};
const FUENTES: Record<string, [string, number]> = { // nombre y horas que puede tener sin ser viejo
  effi: ['Effi', 12], documentos: ['las facturas de Effi', 24], lucid_bot: ['Lucid Bot', 24], lucid_sales: ['Lucid Sales', 24 * 7], pauta: ['la pauta de Meta', 24],
};
const FALLA = 'El panel no alcanzó a calcularlo hoy. Míralo en Ventas por internet.';

type Formato = { plata: (x: number) => string; num: (x: number) => string; corto: (s: string, n?: number) => string };

// La cuenta de un mes. Cada renglón suma o resta hasta llegar a lo que queda.
function cuenta(m: Mes, titulo: string, { plata, num }: Formato): string[] {
  const pct = m.entregados + m.devueltos > 0 ? ` (${num((m.devueltos / (m.entregados + m.devueltos)) * 100)}% de los terminados)` : '';
  const e = m.estados, tienda = (m.pauta_tienda ?? []).reduce((t, x) => t + Number(x.gasto), 0), sueltos = Number(m.sin_pedido ?? 0);
  const detalle = [[e.EN_TRANSITO, 'viajando'], [e.EN_OFICINA, 'en oficina'], [e.NOVEDAD, 'con novedad'], [e.PENDIENTE, 'sin salir']].filter(([n]) => n).map(([n, t]) => `${num(n as number)} ${t}`);
  const x = [`<b>${titulo}</b>`,
    `📦 Pedidos: ${num(m.pedidos)}`, `✅ Entregados: ${num(m.entregados)}`, `↩️ Devueltos: ${num(m.devueltos)}${pct}`,
    ...(m.en_camino ? [`🚚 Sin terminar: ${num(m.en_camino)}${detalle.length ? ` (${detalle.join(', ')})` : ''}`] : []),
    `Entró por ventas: ${plata(m.entro)}`, `− Transportadora y cobros: ${plata(m.cobros)}`, `− Costo del producto con IVA: ${plata(m.costo)}`,
    m.pauta == null ? '− Pauta: sin datos' : `− Pauta: ${plata(m.pauta)}${m.entregados ? `, o sea ${plata(m.pauta / m.entregados)} por entregado` : ''}`,
    ...(sueltos ? [`${sueltos < 0 ? '−' : '+'} Otros movimientos de la wallet: ${plata(Math.abs(sueltos))}`] : []),
    m.pauta == null ? `<b>Queda ${plata(m.queda)}, sin restar la pauta</b>` : m.queda < 0 ? `🔻 <b>Hasta ahora se pierden ${plata(-m.queda)}</b>` : `💵 <b>Hasta ahora quedan ${plata(m.queda)}</b>`];
  const falta = [...(m.en_camino ? [`${num(m.en_camino)} sin terminar`] : []), ...(m.sin_costo ? [`${num(m.sin_costo)} entregados sin costo en el panel`] : [])];
  if (falta.length) x.push(`<i>Todavía cambia: no suma la plata de ${falta.join(' ni de ')}${m.pauta ? ', y ya tiene restada toda la pauta' : ''}.</i>`);
  if (tienda) x.push(`Aparte, pauta de la tienda física: ${plata(tienda)}`);
  return x;
}

// La meta es venta entregada menos fletes: el costo del producto no va aquí.
export function meta(m: Meta | undefined, mes: string, { plata, num }: Formato): string[] {
  if (!m) return [];
  const titulo = `🎯 <b>Tu meta de ${mes.toLowerCase()} por internet</b>`;
  if (!m.meta || !m.meta_pauta) return [`${titulo}\nTodavía no la has escrito. Se pone en el panel, en Ventas por internet.`];
  const falta = m.meta - m.neto, quedan = m.dias - m.dia, x = [titulo, `${plata(m.meta)}, ya sin devoluciones ni fletes`,
    `Llevas ${plata(m.neto)}, el ${num(m.neto < m.meta ? Math.min(99, (m.neto / m.meta) * 100) : (m.neto / m.meta) * 100)}%`];
  if (falta <= 0) x.push('✅ ¡Cumplida!');
  else {
    x.push(quedan ? `Faltan ${plata(falta)}: ${plata(falta / quedan)} por día` : `Faltaron ${plata(falta)}`);
    if (quedan) { const cierre = (m.neto / m.dia) * m.dias; x.push(`${cierre >= m.meta ? '🟢' : '🟠'} A este ritmo cierras el mes en ${plata(cierre)}`); }
    if (m.entregados && m.neto > 0) x.push(`En pedidos: son unos ${num(Math.ceil(m.meta / (m.neto / m.entregados)))} entregados. Llevas ${num(m.entregados)}${m.en_camino ? ` y ${num(m.en_camino)} sin terminar` : ''}`);
  }
  if (m.pauta == null) x.push('Pauta: sin datos');
  else {
    x.push(`Pauta: ${plata(m.pauta)} de ${plata(m.meta_pauta)}${m.pauta > m.meta_pauta ? `. ⚠️ Vas ${plata(m.pauta - m.meta_pauta)} por encima` : ''}`);
    if (m.pauta > 0) x.push(`Por cada $ 1.000 de pauta te entran ${plata((m.neto / m.pauta) * 1000)}. La meta pide ${plata((m.meta / m.meta_pauta) * 1000)}`);
  }
  x.push('<i>Cuenta todos los entregados y ya resta los fletes cobrados, también los de pedidos sin terminar. La cuenta de abajo resta además el producto y la pauta, y deja por fuera los pedidos sin terminar y los entregados sin costo. Por eso no dan igual.</i>');
  return [x.join('\n')];
}

export function pautaVentasEnvios(i: Internet, gastoDia: number, falla: boolean, dia: string, f: Formato, ahora = Date.now()): string[] {
  const { plata, num } = f;
  if (i.meses === undefined || i.meses === false) return [];
  const x = ['📢 <b>Pauta contra ventas contra envíos</b>'];
  if (falla) x.push('⚠️ El gasto de Facebook e Instagram no se está actualizando. Revisa la llave de Meta en Configuración');
  if (falla && !gastoDia) x.push('Pauta del día: sin datos'); else x.push(`Pauta del día: ${plata(gastoDia)}`);
  if (i.dia) x.push(`Pedidos del día: ${num(i.dia.despachados)}${i.dia.despachados ? ` por ${plata(i.dia.valor)}` : ''}`, `Ese día se entregaron ${num(i.dia.entregados)} y se devolvieron ${num(i.dia.devueltos)}`);
  const partes = [x.join('\n')];
  if (!i.meses) return [`${partes[0]}\n${FALLA}`];
  partes.push(...meta(i.meses[0]?.meta, MESES[Number(dia.slice(5, 7)) - 1]!, f));
  for (const m of i.meses) {
    if (!m.pedidos && !m.pauta) continue;
    const nombre = MESES[Number(m.mes.slice(5, 7)) - 1]!;
    partes.push(cuenta(m, m.mes === dia.slice(0, 7) ? `${nombre}, del 1 al ${Number(dia.slice(8, 10))}` : `${nombre} completo`, f).join('\n'));
  }
  const viejas = i.dia ? i.dia.fuentes.filter((s) => FUENTES[s.fuente] && (!s.en || ahora - Date.parse(s.en) > FUENTES[s.fuente]![1] * 3_600_000)).map((s) => FUENTES[s.fuente]![0]) : [];
  if (viejas.length) partes.push(`⚠️ Datos sin actualizar: ${viejas.join(', ')}.`);
  return partes;
}

const PASOS: Record<string, string> = { no_vende: 'gastó y no vendió', pauta_cara: 'la pauta cuesta más de lo que deja', devoluciones: 'se le va en devoluciones', precio: 'el precio no cubre producto y flete' };

// La cadena del mes: de la pauta a la venta entregada, y en qué paso se pierde. La cuenta de lo que queda va aparte, en «Pauta contra ventas».
export function cadena(c: Parte<Cadena>, mes: string, { plata, num, corto }: Formato): string[] {
  if (c === undefined || c === false) return [];
  const titulo = `🔗 <b>La cadena de internet en ${mes}</b>`;
  if (!c) return [`${titulo}\n${FALLA}`];
  const r = c.resumen, s = c.sin_cerrar, camino = r.pedidos - r.entregados - r.devueltos, n = s.sin_confirmar + s.no_subieron;
  if (!r.pedidos && !r.pauta && !n) return [];
  const x = [titulo, `📢 Pauta: ${r.pauta == null ? 'sin datos' : plata(r.pauta)}`];
  if (r.chats) x.push(`💬 Chats: ${num(r.chats)}`);
  x.push(`📦 Pedidos: ${num(r.pedidos)}${r.con_anuncio ? ` (${num(r.con_anuncio)} de anuncios${r.chats ? `, uno por cada ${num(r.chats / r.con_anuncio)} chats` : ''})` : ''}`,
    `✅ Entregados: ${num(r.entregados)} · ↩️ devueltos: ${num(r.devueltos)} · 🚚 en camino: ${num(camino)}`);
  if (n) x.push(`⏳ <b>Por rescatar: ${num(n)} ${n === 1 ? 'pedido' : 'pedidos'}${s.valor ? ` por ${plata(s.valor)}` : ''}</b>${s.sin_valor && s.valor ? ` (${num(s.sin_valor)} sin valor anotado)` : ''}`,
    `${[s.sin_confirmar ? `${num(s.sin_confirmar)} sin confirmar` : '', s.no_subieron ? `${num(s.no_subieron)} que no subieron` : ''].filter(Boolean).join(' y ')}. Están en el panel, en Ventas por internet, La cadena`);
  const pierde = (a: Cadena['anuncios'][number]) => -(a.queda ?? -(a.gasto ?? 0));
  // Si la Consola ya dijo por qué no vende un anuncio, sale una sola vez, con la causa.
  const consejos = c.consejos ?? [], explicados = new Set(consejos.flatMap((k) => k.anuncios));
  const malos = c.anuncios.filter((a) => pierde(a) > 0 && !explicados.has(a.anuncio_id ?? '')).sort((a, b) => pierde(b) - pierde(a)).slice(0, 4);
  if (malos.length) x.push('Donde más se va la plata:', ...malos.map((a) => `• ${corto(a.anuncio ?? 'Sin nombre')}: gastó ${plata(a.gasto ?? 0)}, ${num(a.pedidos)} ${a.pedidos === 1 ? 'pedido' : 'pedidos'}. ${(PASOS[a.paso] ?? '').replace(/^./, (l) => l.toUpperCase())}`));
  if (consejos.length) x.push('🛠️ <b>Qué cambiar, según la Consola de Lucid Sales:</b>', ...consejos.slice(0, 4).map((k) =>
    `• ${corto(k.titulo, 120)}${k.gasto ? `. Sus anuncios llevan ${plata(k.gasto)}${k.chats == null ? '' : `, ${num(k.chats)} chats`} y ${num(k.pedidos ?? 0)} ${k.pedidos === 1 ? 'pedido' : 'pedidos'}` : ''}. ${corto(k.hacer, 160)}`),
    ...(consejos.length > 4 ? [`Y ${num(consejos.length - 4)} más en el panel, en Ventas por internet, Qué cambiar`] : []));
  return [x.join('\n')];
}

export function anuncios(a: Parte<Anuncios>, { plata, num, corto }: Formato): string[] {
  if (a === undefined || a === false) return [];
  const titulo = '🎯 <b>Tus anuncios</b>';
  if (!a) return [`${titulo}\n${FALLA}`];
  const vivos = a.anuncios.filter((x) => x.activo), x: string[] = [];
  for (const [nota, t] of NOTAS) {
    const suyos = vivos.filter((v) => v.nota === nota).slice(0, 5);
    if (suyos.length) x.push(`${t}:`, ...suyos.map((v) => `• ${corto(v.anuncio ?? 'Sin nombre')}${v.campana ? ` (${corto(v.campana, 30)})` : ''}: gastó ${plata(v.gasto ?? 0)}${v.pedidos === 0 ? ' y no trajo pedidos'
      : `, ${num(v.pedidos)} ${v.pedidos === 1 ? 'pedido' : 'pedidos'}${v.gana_pedido == null ? '' : v.gana_pedido < 0 ? `, pierde ${plata(-v.gana_pedido)} en cada uno` : `, deja ${plata(v.gana_pedido)} en cada uno`}`}`));
  }
  const costo = vivos.filter((v) => v.motivo === 'sin_costo').length, otros = vivos.filter((v) => v.nota === 'faltan_datos').length - costo;
  if (costo) x.push(`⚪ ${num(costo)} sin calificar porque falta el costo de algún producto`);
  if (otros) x.push(`⚪ ${num(otros)} todavía con muy pocos pedidos terminados para saber`);
  return x.length ? [[`${titulo} <i>(pedidos de hace 10 a 60 días)</i>`, ...x, 'Es un consejo: ningún anuncio se cambia solo.'].join('\n')] : [];
}

export function ganancia(v: Parte<VentasMes>, mes: string, { plata, num, corto }: Formato): string[] {
  if (v === undefined || v === false) return [];
  const titulo = `🏷️ <b>Ganancia por producto en ${mes}</b>`;
  if (!v) return [`${titulo}\n${FALLA}`];
  const p = v.productos.filter((x) => x.entregados + x.devueltos > 0).slice(0, 8);
  if (!p.length) return [];
  return [[titulo, ...p.map((x) => `• ${corto(x.producto, 40)}: ${num(x.entregados)} entregados, ${x.queda == null ? 'falta su costo' : x.queda < 0 ? `pierde ${plata(-x.queda)}` : `deja ${plata(x.queda)}`}`), 'Ya con transportadora, costo con IVA y pauta.'].join('\n')];
}

// La meta de devoluciones: cómo va cada mes, qué productos la pasan este mes y a quién hay que llamar hoy.
export function metaDevoluciones(v: Parte<VentasMes>, { plata, num, corto }: Formato): string[] {
  const m = v ? v.meta_devoluciones : undefined;
  if (!m?.meses.length) return [];
  const total = (c: Cierre) => c.entregados + c.devueltos, de = (c: Cierre) => `${num((c.devueltos / total(c)) * 100)}% (${num(c.devueltos)} de ${num(total(c))})`;
  const pasa = (c: Cierre) => c.devueltos * 100 >= total(c) * m.meta, falta = (c: Cierre) => (c.abiertos ? `, faltan ${num(c.abiertos)} por terminar` : '');
  const x = [`🎯 <b>Meta: devoluciones por debajo del ${num(m.meta)}%</b>`, ...m.meses.slice(-3).map((c) => {
    const nombre = MESES[Number(c.mes.slice(5, 7)) - 1]!;
    return total(c) ? `${pasa(c) ? '🔴' : c.abiertos ? '🟠' : '🟢'} ${nombre}: ${de(c)}${falta(c)}` : `⚪ ${nombre}: ${num(c.abiertos)} por terminar`;
  })];
  const ultimo = m.meses.at(-1)!.mes;
  const altos = m.productos.flatMap((p) => p.meses.filter((c) => c.mes === ultimo && total(c) >= 10 && pasa(c)).map((c) => `• ${corto(p.producto, 40)}: ${de(c)}`)).slice(0, 5);
  if (altos.length) x.push('Productos que pasan la meta este mes:', ...altos);
  const r = m.por_rescatar;
  if (r.oficina + r.novedad) x.push(`📞 <b>Para llamar hoy: ${[r.oficina ? `${num(r.oficina)} en oficina` : '', r.novedad ? `${num(r.novedad)} que no se pudieron entregar` : ''].filter(Boolean).join(' y ')}, por ${plata(r.valor)}</b>`, 'La lista está en el panel, en Ventas por internet');
  return [x.join('\n')];
}

// El porcentaje real de la página web. Misma cuenta que apps/web/src/lib/ganancia.ts: si cambia allá, cambia aquí.
export function real(r: Real | null | undefined, { corto }: Formato): string[] {
  const filas = (r?.productos ?? []).filter((p) => p.entregados + p.devueltos >= 30 && p.venta > 0 && p.costo != null && p.pauta != null)
    .sort((a, b) => b.entregados + b.devueltos - a.entregados - a.devueltos).slice(0, 6);
  if (!r || !filas.length) return [];
  const uno = (x: number) => Math.abs(x).toFixed(1).replace('.', ',').replace(/,0$/, '');
  const mes = (d: string) => MESES[Number(d.slice(5, 7)) - 1]!.toLowerCase();
  const x = filas.map((p) => {
    const de = (v: number) => (v / p.venta) * 100, pauta = p.pauta! * (p.entregados + p.devueltos) / p.pedidos;
    const queda = de(p.venta - p.costo! - p.cobros_cerrados - pauta), cero = uno(queda) === '0';
    return `${cero ? '🟠' : queda > 0 ? '🟢' : '🔴'} ${corto(p.producto, 40)}: <b>${queda < 0 && !cero ? '−' : ''}${uno(queda)}%</b>\n   De cada $ 100: producto ${uno(de(p.costo!))}, flete y cobros ${uno(de(p.cobros_cerrados - p.cobros_devueltos))}, pauta ${uno(de(pauta))}, devoluciones ${uno(de(p.cobros_devueltos))}`;
  });
  return [[`💯 <b>Tu ganancia real en la página web</b> <i>(${mes(r.desde)} y ${mes(r.hasta)})</i>`, ...x, 'Porcentaje sobre la venta, con todo descontado. Son meses ya cerrados: los pedidos nuevos todavía se pueden devolver.'].join('\n')];
}

export function devoluciones(v: Parte<VentasMes>, mes: string, { plata, num, corto }: Formato): string[] {
  if (v === undefined || v === false) return [];
  const titulo = `↩️ <b>Devoluciones de ${mes}</b>`;
  if (!v) return [`${titulo}\n${FALLA}`];
  const r = v.resumen, total = r.entregados + r.devueltos;
  if (!total) return [];
  if (!r.devueltos) return [`${titulo}\nNinguna hasta ahora 🙌`];
  const de = (corte: string, nombre: string, n = 3) => {
    const x = v.devoluciones.filter((d) => d.corte === corte && d.devueltos > 0).sort((a, b) => b.devueltos - a.devueltos || (b.pct ?? 0) - (a.pct ?? 0)).slice(0, n);
    return x.length ? [`${nombre}:`, ...x.map((d) => `• ${corto(d.nombre, 40)}: ${num(d.devueltos)} de ${num(d.entregados + d.devueltos)}`)] : [];
  };
  return [[titulo, `${num(r.devueltos)} de ${num(total)} pedidos terminados (${num((r.devueltos / total) * 100)}%). En fletes costaron ${plata(r.costo_devoluciones)}`,
    ...de('producto', 'Por producto'), ...de('transportadora', 'Por transportadora', 4), ...de('ciudad', 'Por ciudad')].join('\n')];
}

export function wallet(i: Internet, { plata, num }: Formato): string[] {
  if (i.dia === undefined || i.dia === false) return [];
  const x = ['🪙 <b>Effi Wallet y pedidos que no cuadran</b>'], w = i.dia?.wallet;
  if (!w) x.push('El panel no alcanzó a leer la wallet hoy.');
  else if (!w.movimientos) x.push('Ese día no hubo movimientos en la wallet');
  else x.push(`Entró: ${plata(w.entro)}`, `Cobros de la transportadora y otros: ${plata(w.cobros)}`, ...(w.traslados ? [`Retiros y traslados: ${plata(Math.abs(w.traslados))}`] : []));
  if (i.meses) {
    const suma = (k: 'por_entrar' | 'no_cuadran') => (i.meses as Mes[]).reduce((t, m) => t + Number(m[k]), 0), avisos: Record<string, number> = {};
    for (const m of i.meses) for (const [k, n] of Object.entries(m.avisos)) avisos[k] = (avisos[k] ?? 0) + n;
    if (suma('por_entrar') > 0) x.push(`Falta que entre: ${plata(suma('por_entrar'))} de pedidos ya entregados`);
    const n = suma('no_cuadran'), cuales = i.meses.length > 1 ? 'este mes y el pasado' : 'este mes';
    x.push(n ? `⚠️ No cuadran ${num(n)} ${n === 1 ? 'pedido' : 'pedidos'} de ${cuales}:` : `✅ Todos los pedidos de ${cuales} cuadran`,
      ...Object.entries(avisos).sort((a, b) => b[1] - a[1]).map(([k, c]) => `• ${num(c)}: ${AVISOS[k] ?? k}`));
  } else if (i.meses === null) x.push('El panel no alcanzó a revisar los pedidos hoy.');
  return [x.join('\n')];
}

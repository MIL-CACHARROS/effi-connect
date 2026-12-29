// Arma el texto del informe diario (HTML de Telegram). Sin red ni base: solo cifras → texto, para poder probarlo.

import { anuncios, cadena, devoluciones, ganancia, metaDevoluciones, pautaVentasEnvios, real, wallet, type Internet } from './internet.ts';

export type Kpis = { ventas?: number; documentos?: number; ticket_promedio?: number; descuentos?: number; devoluciones?: number };
export type Ventas = { kpis: Kpis; sucursales: { id: number; nombre: string; valor: number }[] };
export type Datos = {
  metas: { meta: number; sucursal: number | null; nombre: string | null; vendido: number | null }[];
  categorias: { nombre: string; ahora: number; antes: number }[] | null;
  agotados: { n: number; top: { nombre: string; u30: number }[] };
  por_agotarse: { n: number; top: { nombre: string; stock: number; dias: number }[] };
  quietos: { n: number; valor: number } | null;
};
export type Seccion = 'ventas' | 'metas' | 'cambios' | 'agotados' | 'quietos' | 'enlinea' | 'logistica' | 'contabilidad' | 'proveedores' | 'cartera' | 'pauta' | 'anuncios' | 'ganancia' | 'devoluciones' | 'wallet';
export type MesPauta = { mes: string; entregadas: number; devueltas: number; abiertas: number; venta_neta: number; pauta: number | null; pauta_tienda?: number; pauta_por_entregado: number | null; queda: number | null };
export type Fila = { nombre: string; valor: number };
export type Deuda = { total: number; vencido: number; mas_90: number; quienes: Fila[] };
export type Entrada = {
  secciones?: Seccion[];        // lo que recibe el grupo; sin esto, todo
  empresa: string; dia: string; moneda: string;
  parcial: boolean;             // true = el día aún no termina (informe de la noche)
  ventasDia: Ventas; semanaPasada: Ventas | null; mes: Ventas; mesPasado: Ventas | null;
  datos: Datos;
  alertas: { titulo: string; cantidad: number }[];
  mas_vendidos?: { nombre: string; unidades: number; total: number }[];
  // null = se pidió y Effi no la dio
  cartera?: { cobrar: Deuda | null; pagar: Deuda | null; vence_semana: number } | null; // cobrar o pagar en null: el usuario de Effi no tiene ese permiso
  proveedores?: { compras_dia: number; documentos_dia: number; compras_mes: number; compras_antes: number | null; top: Fila[] } | null;
  logistica?: {
    guias_dia: number; flete_dia: number; guias_30: number; con_estado: number; pct_entregadas: number; pct_devueltas: number; dias_entrega: number | null;
    sin_despachar: number; en_camino: number; novedades: number; en_oficina: number;
  } | null;
  contabilidad?: { entro: number; salio: number; compras_mes: number; compras_antes: number | null; egresos: { nombre: string; valor: number }[] } | null;
  pauta?: { falla: boolean; gasto_dia: number; meses: MesPauta[] } | null; // null = la empresa no paga pauta o Meta no está conectada
  internet?: Internet; // solo la empresa que vende por internet
  prueba?: boolean;
};

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const LIMITE = 4096; // máximo de Telegram por mensaje

const fecha = (iso: string) => new Date(`${iso}T12:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const sumarDias = (dia: string, n: number) => iso(new Date(fecha(dia).getTime() + n * 86_400_000));
export const inicioMes = (dia: string) => `${dia.slice(0, 8)}01`;
const diasDelMes = (dia: string) => new Date(Date.UTC(Number(dia.slice(0, 4)), Number(dia.slice(5, 7)), 0)).getUTCDate();
// Mismos días del mes anterior: del 1 al 20 de diciembre → del 1 al 20 de noviembre (31 → último día que haya).
export function mismosDiasMesPasado(dia: string): { desde: string; hasta: string } {
  const finPasado = sumarDias(inicioMes(dia), -1);
  const n = Math.min(Number(dia.slice(8, 10)), Number(finPasado.slice(8, 10)));
  return { desde: inicioMes(finPasado), hasta: `${finPasado.slice(0, 8)}${String(n).padStart(2, '0')}` };
}
// Antes de mediodía se informa el día anterior (ya completo); de mediodía en adelante, el mismo día.
export const diaDelInforme = (hoy: string, hora: number) => (hora < 12 ? sumarDias(hoy, -1) : hoy);

// En Effi la tienda en línea es una sucursal más: se reconoce por el nombre.
const EN_LINEA = /internet|en l[ií]nea|online|virtual|e-?commerce|\bweb\b/i;

// Plata que solo cambia de caja: en Effi se registra como egreso, pero no es un gasto.
const INTERNO = /recogida|cierre|traslado|consignaci/i;
const GENERICO = /consumidor final/i; // no es un cliente ni un proveedor al que se pueda llamar

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const corto = (s: string, n = 45) => esc(s.trim().length > n ? `${s.trim().slice(0, n - 1).trimEnd()}…` : s.trim());
const num = (x: number) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(x);
const dec = (x: number) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 }).format(x);

function cambio(ahora: number, antes: number): string | null {
  if (!(antes > 0)) return null;
  const p = Math.round(((ahora - antes) / antes) * 100);
  if (p === 0) return '➖ igual que';
  return p > 0 ? `🔼 ${num(p)}% más que` : `🔻 ${num(-p)}% menos que`;
}

export function armarMensaje(e: Entrada): string {
  const plata = (x: number) =>
    new Intl.NumberFormat('es-CO', { style: 'currency', currency: e.moneda, maximumFractionDigits: 0 }).format(x).replace(/\u00a0/g, ' ');
  const f = fecha(e.dia), nDia = f.getUTCDate(), semana = DIAS[f.getUTCDay()]!, mes = MESES[f.getUTCMonth()]!;
  const partes: string[] = [], va = (s: Seccion) => !e.secciones || e.secciones.includes(s);
  const v = e.ventasDia.kpis.ventas ?? 0;

  // Una frase de entrada. Con el día a medias no se opina: la comparación engaña.
  const previo = e.semanaPasada?.kpis.ventas ?? 0, dif = previo > 0 ? Math.round(((v - previo) / previo) * 100) : null;
  const animo = !va('ventas') || e.parcial || dif === null ? '' : dif > 0 ? ` Nos fue mejor que el ${semana} pasado 🙌` : dif < 0 ? ` Estuvo más flojito que el ${semana} pasado.` : ` Quedamos igualitos al ${semana} pasado.`;
  partes.push(`${e.prueba ? '🧪 <i>Mensaje de prueba</i>\n' : ''}Hola, ¿qué más pues? 👋 Mirá cómo ${e.parcial ? 'va' : 'le fue a'} <b>${esc(e.empresa)}</b> ${e.parcial ? 'hoy' : 'el'} ${semana} ${nDia} de ${mes}${e.parcial ? ' (hasta ahora)' : ''}.${animo}`);

  // Ventas del día
  const l = [`💰 <b>Ventas del día: ${plata(v)}</b>`];
  if (e.ventasDia.kpis.documentos) l.push(e.ventasDia.kpis.documentos === 1 ? 'Fue una sola venta' : `Fueron ${num(e.ventasDia.kpis.documentos)} ventas, de a ${plata(v / e.ventasDia.kpis.documentos)} en promedio`);
  const antes = e.semanaPasada?.kpis.ventas ?? 0, c = cambio(v, antes);
  if (c) l.push(`${c} el ${semana} pasado (${plata(antes)}${e.parcial ? ', día completo' : ''})`);
  if (e.ventasDia.sucursales.length > 1) for (const s of e.ventasDia.sucursales.slice(0, 6)) l.push(`• ${corto(s.nombre)}: ${plata(s.valor)}`);
  // Con un solo artículo genérico (empresas que no llevan inventario en Effi) la lista no dice nada.
  if ((e.mas_vendidos?.length ?? 0) > 1) l.push('Lo que más salió:', ...e.mas_vendidos!.map((x) => `• ${corto(x.nombre, 40)}: ${num(x.unidades)} und · ${plata(x.total)}`));
  const { descuentos: desc = 0, devoluciones: dev = 0 } = e.ventasDia.kpis;
  if (desc > 0 || dev > 0) l.push([...(desc > 0 ? [`Descuentos: ${plata(desc)}`] : []), ...(dev > 0 ? [`Devoluciones: ${plata(dev)}`] : [])].join(' · '));
  if (va('ventas')) partes.push(l.join('\n'));

  // Mes
  const vm = e.mes.kpis.ventas ?? 0, am = e.mesPasado?.kpis.ventas ?? 0, cm = cambio(vm, am);
  if (va('ventas')) partes.push([`📅 <b>${mes[0]!.toUpperCase()}${mes.slice(1)}, del 1 al ${nDia}: ${plata(vm)}</b>`, ...(cm ? [`${cm} los mismos días del mes pasado (${plata(am)})`] : [])].join('\n'));

  // Tienda en línea
  const linea = (x: Ventas | null) => x?.sucursales.filter((s) => EN_LINEA.test(s.nombre)) ?? [];
  if (va('enlinea') && (linea(e.mes).length || linea(e.mesPasado).length)) {
    const suma = (x: Ventas | null) => linea(x).reduce((t, s) => t + s.valor, 0);
    const cl = cambio(suma(e.mes), suma(e.mesPasado));
    partes.push([`🌐 <b>Tienda en línea: ${plata(suma(e.ventasDia))}</b>`, `Del 1 al ${nDia}: ${plata(suma(e.mes))}`,
      ...(cl ? [`${cl} los mismos días del mes pasado (${plata(suma(e.mesPasado))})`] : [])].join('\n'));
  }

  // Metas
  const faltanDias = diasDelMes(e.dia) - nDia;
  const metas = e.datos.metas.slice(0, 6).map((m) => {
    const suc = m.sucursal == null ? null : e.mes.sucursales.find((s) => s.id === m.sucursal);
    const vendido = m.vendido ?? (m.sucursal == null ? vm : suc?.valor ?? 0);
    const nombre = [m.sucursal == null ? null : suc?.nombre ?? `Sucursal ${m.sucursal}`, m.nombre].filter(Boolean).join(' · ') || 'Toda la empresa';
    const falta = m.meta - vendido, proyeccion = (vendido / nDia) * (nDia + faltanDias);
    const cab = `${falta <= 0 ? '✅' : proyeccion >= m.meta ? '🟢' : '🟠'} ${corto(nombre)}: ${num(Math.floor((vendido / m.meta) * 100))}% de ${plata(m.meta)}`;
    if (falta <= 0) return `${cab}. ¡Cumplida!`;
    if (faltanDias === 0) return `${cab}. Faltaron ${plata(falta)}`;
    return `${cab}\n   Faltan ${plata(falta)}: ${plata(falta / faltanDias)} por día`;
  });
  if (va('metas')) partes.push(`🎯 <b>Metas del mes</b>\n${metas.length ? metas.join('\n') : 'Todavía no hay metas. Se ponen en el Asistente del panel.'}`);

  // Cambios por categoría (los que más plata mueven). Con el día a medias la comparación engaña, así que no va.
  if (va('cambios') && e.datos.categorias && !e.parcial) {
    const difs = e.datos.categorias.map((x) => ({ ...x, dif: x.ahora - x.antes }));
    const linea = (x: { nombre: string; dif: number }) => `${corto(x.nombre, 30)} (${x.dif > 0 ? '+' : '−'}${plata(Math.abs(x.dif))})`;
    const sube = difs.filter((x) => x.dif > 0).sort((a, b) => b.dif - a.dif).slice(0, 3);
    const baja = difs.filter((x) => x.dif < 0).sort((a, b) => a.dif - b.dif).slice(0, 3);
    const lineas = [...(sube.length ? [`🔼 Subió: ${sube.map(linea).join(', ')}`] : []), ...(baja.length ? [`🔻 Bajó: ${baja.map(linea).join(', ')}`] : [])];
    if (lineas.length) partes.push(`🔄 <b>Cambios contra el ${semana} pasado</b>\n${lineas.join('\n')}`);
  }

  // Logística
  if (va('logistica') && e.logistica === null) partes.push('🚚 <b>Envíos</b>\nEffi no entregó estas cifras hoy.');
  else if (va('logistica') && e.logistica?.guias_30) {
    const g = e.logistica;
    const x = [g.guias_dia ? `🚚 <b>Envíos del día: ${num(g.guias_dia)} ${g.guias_dia === 1 ? 'guía' : 'guías'}</b> · flete ${plata(g.flete_dia)}` : '🚚 <b>Envíos: ese día no se hicieron guías</b>'];
    if (g.con_estado) x.push(`Últimos 30 días: ${num(g.guias_30)} guías, ${num(g.pct_entregadas)}% entregadas y ${num(g.pct_devueltas)}% devueltas${g.dias_entrega ? ` · ${dec(g.dias_entrega)} días en llegar` : ''}`);
    if (g.en_camino) x.push(`• En camino: ${num(g.en_camino)}`);
    if (g.en_oficina) x.push(`• Esperan en oficina: ${num(g.en_oficina)}. Avísales a esos clientes para que no se devuelvan`);
    if (g.novedades) x.push(`• Con novedad: ${num(g.novedades)}. Hay que resolverlas`);
    if (g.sin_despachar) x.push(`• Con guía hecha y sin salir: ${num(g.sin_despachar)}`);
    partes.push(x.join('\n'));
  }

  // Ventas por internet. Si no están sus cifras (la empresa paga pauta pero no es la tienda de internet), sale la pauta sencilla de abajo.
  const i = e.internet ?? {}, formato = { plata, num, corto };
  const completa = va('pauta') ? pautaVentasEnvios(i, e.pauta?.gasto_dia ?? 0, e.pauta?.falla ?? true, e.dia, formato) : [];
  partes.push(...completa);
  if (va('pauta')) partes.push(...cadena(i.cadena, mes, formato));
  if (va('anuncios')) partes.push(...anuncios(i.anuncios, formato));
  if (va('ganancia')) partes.push(...ganancia(i.ventas, mes, formato), ...real(i.ventas ? i.ventas.real : null, formato));
  if (va('devoluciones')) partes.push(...metaDevoluciones(i.ventas, formato), ...devoluciones(i.ventas, mes, formato));
  if (va('wallet')) partes.push(...wallet(i, formato));

  // Pauta contra venta neta (gasto de Meta y guías de Effi)
  if (va('pauta') && e.pauta && !completa.length) {
    const { falla, gasto_dia, meses } = e.pauta;
    const x = [falla && !gasto_dia ? '📢 <b>Pauta de Facebook e Instagram</b>' : `📢 <b>Pauta del día: ${plata(gasto_dia)}</b> en Facebook e Instagram`];
    if (falla) x.push('⚠️ El gasto no se está actualizando. Revisa la llave de Meta en Configuración');
    for (const m of meses.slice(0, 2)) {
      const nombre = MESES[Number(m.mes.slice(5, 7)) - 1]!, actual = m.mes === e.dia.slice(0, 7);
      x.push(`<b>${nombre[0]!.toUpperCase()}${nombre.slice(1)}${actual ? ', hasta hoy' : ''}</b>`,
        `• Entregados: ${num(m.entregadas)} · devueltos: ${num(m.devueltas)} · en camino: ${num(m.abiertas)}`,
        `• Venta neta, sin devoluciones: ${plata(m.venta_neta)}`,
        m.pauta == null ? '• Pauta: sin datos' : `• Pauta: ${plata(m.pauta)}${m.pauta_por_entregado ? `, o sea ${plata(m.pauta_por_entregado)} por pedido entregado` : ''}`,
        ...(m.pauta_tienda ? [`• Aparte, pauta de la tienda física: ${plata(m.pauta_tienda)}`] : []),
        ...(m.queda == null ? [] : [`• Queda ${plata(m.queda)} después de transportadora y pauta. Falta restar el costo del producto`]));
    }
    partes.push(x.join('\n'));
  }

  // Contabilidad (lo que hay en Effi)
  if (va('contabilidad') && e.contabilidad === null) partes.push('🧮 <b>Contabilidad</b>\nEffi no entregó estas cifras hoy.');
  else if (va('contabilidad') && e.contabilidad) {
    const k = e.contabilidad, cc = cambio(k.compras_mes, k.compras_antes ?? 0);
    const gastos = k.egresos.filter((g) => g.valor > 0 && !INTERNO.test(g.nombre)).sort((a, b) => b.valor - a.valor).slice(0, 4);
    partes.push([`🧮 <b>Contabilidad</b>`, `Entró a cajas y bancos: ${plata(k.entro)}`, `Salió: ${plata(k.salio)} (incluye recogidas y cierres de caja)`,
      ...(va('proveedores') && e.proveedores ? [] : [`Compras del 1 al ${nDia}: ${plata(k.compras_mes)}`, ...(cc ? [`${cc} los mismos días del mes pasado (${plata(k.compras_antes!)})`] : [])]),
      ...(gastos.length ? [`Lo que más se pagó en ${mes}:`, ...gastos.map((g) => `• ${corto(g.nombre)}: ${plata(g.valor)}`)] : [])].join('\n'));
  }

  // Proveedores y cartera. Lo que se les debe a los proveedores sale una sola vez aunque el grupo reciba las dos.
  const lista = (f: Fila[]) => f.filter((x) => x.valor > 0 && !GENERICO.test(x.nombre)).slice(0, 3).map((x) => `• ${corto(x.nombre)}: ${plata(x.valor)}`);
  const deuda = (titulo: string, x: Deuda, quien: string) => {
    const q = lista(x.quienes), vieja = x.mas_90 > 0 ? `, y de eso ${plata(x.mas_90)} hace más de 90 días` : '';
    return [`${titulo}: ${plata(x.total)}`, ...(x.vencido > 0 ? [`Ya vencido: ${plata(x.vencido)}${vieja}`] : []), ...(q.length ? [quien, ...q] : [])];
  };
  const porPagar = e.cartera?.pagar ? [...deuda('Les debes', e.cartera.pagar, 'A quién más le debes:'), ...(e.cartera.vence_semana > 0 ? [`📤 Esta semana vencen ${plata(e.cartera.vence_semana)}`] : [])] : [];
  if (va('proveedores') && e.proveedores !== undefined) {
    const p = e.proveedores, x = ['🏭 <b>Proveedores</b>'];
    if (p) {
      const cp = cambio(p.compras_mes, p.compras_antes ?? 0), top = lista(p.top);
      x.push(p.compras_dia > 0 ? `Compras del día: ${plata(p.compras_dia)} (${num(p.documentos_dia)} ${p.documentos_dia === 1 ? 'documento' : 'documentos'})` : 'Ese día no se registraron compras',
        `Compras del 1 al ${nDia}: ${plata(p.compras_mes)}`, ...(cp ? [`${cp} los mismos días del mes pasado (${plata(p.compras_antes!)})`] : []),
        ...(top.length ? [`A quién más le compraste en ${mes}:`, ...top] : []));
    } else x.push('Effi no entregó las compras hoy.');
    partes.push([...x, ...porPagar].join('\n'));
  }
  if (va('cartera') && e.cartera !== undefined) {
    const x = !e.cartera ? ['Effi no entregó estas cifras hoy.'] : [...(e.cartera.cobrar ? deuda('Te deben', e.cartera.cobrar, 'Quién más te debe:') : []), ...(va('proveedores') && e.proveedores !== undefined ? [] : porPagar.map((t, i) => (i ? t : t.replace('Les debes', 'Debes a proveedores'))))];
    if (x.length) partes.push(['💳 <b>Cartera</b>', ...x].join('\n'));
  }

  // Oportunidades
  const o: string[] = [], d = e.datos;
  if (va('agotados') && d.agotados.n) o.push(`🛒 <b>${num(d.agotados.n)} agotados que sí se venden.</b> Pide primero: ${d.agotados.top.map((x) => corto(x.nombre, 40)).join('; ')}`);
  if (va('agotados') && d.por_agotarse.n) o.push(`⏳ <b>${num(d.por_agotarse.n)} se acaban en 7 días o menos.</b> Por ejemplo: ${d.por_agotarse.top.map((x) => `${corto(x.nombre, 40)} (quedan ${num(x.stock)})`).join('; ')}`);
  if (va('quietos') && d.quietos?.n) o.push(`🐢 <b>${num(d.quietos.n)} productos sin ventas en 90 días</b>${d.quietos.valor > 0 ? `, con ${plata(d.quietos.valor)} quietos` : ''}. Sirven para una promoción`);
  if (va('cartera')) for (const a of e.alertas.slice(0, 4)) o.push(`⚠️ ${corto(a.titulo, 60)}: ${num(a.cantidad)}`);
  if (o.length) partes.push(`💡 <b>Ojo con esto</b>\n${o.join('\n')}`);

  partes.push(partes.length === 1 ? 'Hoy no hay novedades por acá. ¡Que estén muy bien!' : 'Y eso es todo por ahora. ¡Que rinda mucho! 💪');

  return partes.join('\n\n');
}

// Un informe largo sale en varios mensajes. Se corta entre secciones (o entre líneas si una sola no cabe): ninguna etiqueta pasa de una línea a otra.
export function trocear(texto: string, limite = LIMITE): string[] {
  const juntar = (piezas: string[], sep: string) => piezas.reduce<string[]>((r, p) => {
    const ultimo = r[r.length - 1];
    if (ultimo !== undefined && ultimo.length + sep.length + p.length <= limite) r[r.length - 1] = ultimo + sep + p; else r.push(p);
    return r;
  }, []);
  return juntar(texto.split('\n\n').flatMap((s) => (s.length > limite ? juntar(s.split('\n'), '\n') : [s])), '\n\n');
}

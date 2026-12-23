// De los campos de un contacto de Lucid Bot saca la guía de su pedido y el anuncio que lo trajo. Sin red, para poder probarlo.

export type Pedido = { contacto_id: string; guia: string; anuncio_id: string; lucid_sales_id: string };

const texto = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const esAnuncio = (v: string) => (/^\d{8,25}$/.test(v) ? v : '');

/** Lucid Bot entrega los campos como lista [{name, value}] o como objeto {nombre: valor}. */
export function campos(datos: unknown): Record<string, unknown> {
  const d = datos && typeof datos === 'object' && 'data' in datos ? (datos as { data: unknown }).data : datos;
  if (Array.isArray(d)) return Object.fromEntries(d.filter((x) => x?.name).map((x) => [String(x.name), x.value]));
  return d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
}

export function leerPedido(contacto_id: string, datos: unknown): Pedido {
  const c = campos(datos);
  // El anuncio del pedido manda sobre el del contacto: el contacto pudo volver después por otro anuncio. El número va
  // entre comillas en el JSON; se busca con una expresión porque a veces el JSON llega con notas mal escapadas.
  const delPedido = /"ad"\s*:\s*"?(\d+)/.exec(texto(c.json_lucid_sales))?.[1] ?? '';
  const guia = texto(c.guia_transportadora);
  // Número del pedido en Lucid Sales: viene en su respuesta o, si el pedido se modificó, al inicio del JSON del pedido.
  const ls = /"id"\s*:\s*"?(\d{4,12})\b/.exec(texto(c.Mensaje_lucidsales))?.[1] ?? /^\s*\{\s*"id"\s*:\s*"?(\d{4,12})\b/.exec(texto(c.json_lucid_sales))?.[1] ?? '';
  return { contacto_id, guia: /^[A-Za-z0-9-]{5,40}$/.test(guia) ? guia : '', anuncio_id: esAnuncio(delPedido) || esAnuncio(texto(c['Anuncio Facebook'])), lucid_sales_id: ls };
}

/** Embudos donde Lucid Bot deja los pedidos (los id cambian de una cuenta a otra). */
export const esDePedidos = (nombre: unknown) => /^(pedidos\b|estados? de pedido)/i.test(texto(nombre));

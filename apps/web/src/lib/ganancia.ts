// Cuánto deja un producto vendido por internet y a qué precio deja de perder (con pruebas en apps/web/test/ganancia.test.ts).
// Fuente de verdad: docs/reglas-negocio.md, sección 8c.

export type ProductoInternet = {
  producto: string; pedidos: number; entregados: number; devueltos: number; unidades: number;
  venta: number; costo: number | null; pauta: number | null; cobros_cerrados?: number; cobros_devueltos?: number;
};
export type CuentaProducto = {
  producto: string; cerrados: number; entregados: number; devueltos: number; devolucion: number;
  precio: number; costo: number; transporte: number; pauta: number | null; queda: number | null; minimo: number | null; firme: boolean;
  /** Parte del transporte que se fue en pedidos devueltos. */
  devoluciones: number;
  /** Porcentajes sobre el precio de venta: solo venta − costo, y el real con todo descontado. */
  margen: number; real: number | null;
};

/** Con menos pedidos terminados que estos, un par de devoluciones cambia toda la cuenta. */
export const MIN_CERRADOS = 30;

/**
 * Todo por unidad entregada. `transporte` son los cobros de la wallet de los entregados y también de los devueltos: así cada
 * venta buena paga su parte de las devoluciones. La pauta se reparte entre todos los pedidos y solo se carga la de los terminados.
 */
export function cuentaProducto(p: ProductoInternet): CuentaProducto | null {
  const cerrados = p.entregados + p.devueltos;
  if (!p.unidades || !p.entregados || !(p.venta > 0) || p.costo == null || !p.pedidos) return null;
  const u = p.unidades, precio = p.venta / u, costo = p.costo / u, transporte = (p.cobros_cerrados ?? 0) / u;
  const pauta = p.pauta == null ? null : (p.pauta / p.pedidos) * cerrados / u;
  const minimo = pauta == null ? null : costo + transporte + pauta, queda = minimo == null ? null : precio - minimo;
  return {
    producto: p.producto, cerrados, entregados: p.entregados, devueltos: p.devueltos, devolucion: p.devueltos / cerrados,
    precio, costo, transporte, pauta, queda, minimo, firme: cerrados >= MIN_CERRADOS,
    devoluciones: (p.cobros_devueltos ?? 0) / u, margen: (precio - costo) / precio, real: queda == null ? null : queda / precio,
  };
}

/** A dónde se va cada $100 que paga el cliente. La suma de las partes y de lo que queda siempre da 100. */
export function deCadaCien(c: CuentaProducto) {
  const de = (v: number) => (v / c.precio) * 100;
  return { producto: de(c.costo), flete: de(c.transporte - c.devoluciones), pauta: de(c.pauta ?? 0), devoluciones: de(c.devoluciones), queda: de(c.queda ?? 0) };
}

import { describe, expect, it } from "vitest";
import { cuentaProducto, deCadaCien } from "../src/lib/ganancia";

const base = { producto: "Olla", pedidos: 40, entregados: 24, devueltos: 8, unidades: 24, venta: 2_400_000, costo: 1_200_000, cobros_cerrados: 720_000, pauta: 400_000 };

describe("ganancia de un producto por internet", () => {
  it("carga a cada venta buena su flete, las devoluciones y la pauta de los pedidos terminados", () => {
    const r = cuentaProducto(base)!;
    expect([r.precio, r.costo, r.transporte, r.devolucion, r.firme]).toEqual([100_000, 50_000, 30_000, 0.25, true]);
    expect(r.pauta).toBeCloseTo(13_333.33, 1); // 10.000 por pedido × 32 terminados ÷ 24 unidades
    expect(r.minimo).toBeCloseTo(93_333.33, 1);
    expect(r.queda).toBeCloseTo(6_666.67, 1);
  });
  it("dice el porcentaje real y a dónde se va cada $100, y las partes suman 100", () => {
    const r = cuentaProducto({ ...base, cobros_devueltos: 240_000 })!, d = deCadaCien(r);
    expect([r.margen, r.devoluciones]).toEqual([0.5, 10_000]);
    expect(r.real).toBeCloseTo(0.0667, 3);
    expect([d.producto, d.flete, d.devoluciones]).toEqual([50, 20, 10]);
    expect(d.producto + d.flete + d.pauta + d.devoluciones + d.queda).toBeCloseTo(100, 6);
    const mal = cuentaProducto({ ...base, costo: 1_800_000 })!; // pierde: lo que queda es negativo y sigue sumando 100
    expect(mal.real).toBeLessThan(0);
    expect(Object.values(deCadaCien(mal)).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 6);
  });
  it("no inventa cuando falta el costo, la pauta o no hay entregas", () => {
    expect(cuentaProducto({ ...base, costo: null })).toBeNull();
    expect(cuentaProducto({ ...base, entregados: 0, unidades: 0 })).toBeNull();
    expect(cuentaProducto({ ...base, venta: 0 })).toBeNull();
    expect(cuentaProducto({ ...base, pauta: null })).toMatchObject({ pauta: null, queda: null, minimo: null, real: null });
    expect(cuentaProducto({ ...base, entregados: 5, devueltos: 1 })!.firme).toBe(false);
  });
});

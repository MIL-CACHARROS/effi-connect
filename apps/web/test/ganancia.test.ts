import { describe, expect, it } from "vitest";
import { cuentaProducto } from "../src/lib/ganancia";

const base = { producto: "Olla", pedidos: 40, entregados: 24, devueltos: 8, unidades: 24, venta: 2_400_000, costo: 1_200_000, cobros_cerrados: 720_000, pauta: 400_000 };

describe("ganancia de un producto por internet", () => {
  it("carga a cada venta buena su flete, las devoluciones y la pauta de los pedidos terminados", () => {
    const r = cuentaProducto(base)!;
    expect([r.precio, r.costo, r.transporte, r.devolucion, r.firme]).toEqual([100_000, 50_000, 30_000, 0.25, true]);
    expect(r.pauta).toBeCloseTo(13_333.33, 1); // 10.000 por pedido × 32 terminados ÷ 24 unidades
    expect(r.minimo).toBeCloseTo(93_333.33, 1);
    expect(r.queda).toBeCloseTo(6_666.67, 1);
  });
  it("no inventa cuando falta el costo, la pauta o no hay entregas", () => {
    expect(cuentaProducto({ ...base, costo: null })).toBeNull();
    expect(cuentaProducto({ ...base, entregados: 0, unidades: 0 })).toBeNull();
    expect(cuentaProducto({ ...base, pauta: null })).toMatchObject({ pauta: null, queda: null, minimo: null });
    expect(cuentaProducto({ ...base, entregados: 5, devueltos: 1 })!.firme).toBe(false);
  });
});

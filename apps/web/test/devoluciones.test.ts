import { describe, expect, it } from 'vitest';
import { estadoMeta, tasa, whatsapp } from '../src/lib/devoluciones';

const c = (entregados: number, devueltos: number, abiertos = 0) => ({ entregados, devueltos, abiertos });
describe('meta de devoluciones', () => {
  it('solo cumple cuando lo abierto ya no puede dañarla', () => {
    expect(estadoMeta(c(90, 10), 20)).toBe('cumple');
    expect(estadoMeta(c(81, 19, 30), 20)).toBe('va_bien');
    expect(estadoMeta(c(80, 20), 20)).toBe('por_encima'); // 20 % exacto no es menos de 20
    expect(estadoMeta(c(5, 0), 20)).toBe('pocos');
    expect(estadoMeta(c(0, 0, 4), 20)).toBe('nada');
    expect(tasa(c(3, 1))).toBe(0.25);
  });
  it('enlace de WhatsApp con indicativo, y ninguno sin teléfono', () => {
    expect(whatsapp('300 000 0001', 'TIENDA_CO')).toBe('https://wa.me/573000000001');
    expect(whatsapp('+57 300 000 0001', 'TIENDA_CO')).toBe('https://wa.me/573000000001');
    expect(whatsapp('', 'TIENDA_CO')).toBeNull();
  });
});

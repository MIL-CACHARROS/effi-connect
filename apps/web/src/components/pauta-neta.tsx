import { diaCorto, dinero, entero, pct } from "@/lib/formato";
import { infoCuenta } from "@/lib/paises";
import { cop } from "./publicidad-montos";
import { Panel, TablaScroll, Vacio } from "./ui";

// Pauta contra venta neta: lo que se gastó en anuncios frente a lo que de verdad se entregó (sin devoluciones), por mes.
export type MesNeto = {
  cuenta: string; mes: string; despachadas: number; entregadas: number; devueltas: number; abiertas: number; pct_devolucion: number | null;
  venta_neta: number; cobros: number; pauta: number | null; pauta_tienda?: number; pauta_por_entregado: number | null; queda: number | null;
};
export type Anuncio = { anuncio_id: string; anuncio: string; campana: string | null; gasto: number; chats: number; por_chat: number | null; ultimo: string };

const nombreMes = (mes: string) =>
  new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${mes}-15T12:00:00Z`));

export function PautaNeta({ meses, error }: { meses: MesNeto[]; error?: string }) {
  const varias = new Set(meses.map((m) => m.cuenta)).size > 1;
  return (
    <Panel
      titulo="Pauta contra venta neta"
      detalle="Últimos 6 meses, por el mes en que se hizo la guía. La venta neta es solo lo entregado, ya sin devoluciones. «Queda» es la venta neta menos los cobros de la transportadora y la pauta: todavía falta restar lo que te cuesta el producto."
      className="mb-3"
    >
      {error ? <Vacio>No se pudo calcular: {error}</Vacio> : meses.length ? (
        <>
          <TablaScroll>
            <thead>
              <tr>
                {varias && <th>Empresa</th>}
                <th>Mes</th><th className="text-right">Despachados</th><th className="text-right">Entregados</th><th className="text-right">Devueltos</th>
                <th className="text-right">En camino</th><th className="text-right">Venta neta</th><th className="text-right">Transportadora</th>
                <th className="text-right">Pauta</th><th className="text-right">Pauta por entregado</th><th className="text-right">Queda</th>
              </tr>
            </thead>
            <tbody>
              {meses.map((m) => (
                <tr key={`${m.cuenta}|${m.mes}`}>
                  {varias && <td>{infoCuenta(m.cuenta).bandera} {infoCuenta(m.cuenta).nombre}</td>}
                  <td className="font-medium">{nombreMes(m.mes)}</td>
                  <td className="text-right num">{entero(m.despachadas)}</td>
                  <td className="text-right num font-semibold">{entero(m.entregadas)}</td>
                  <td className="text-right num">{entero(m.devueltas)} <span className="text-muted text-xs">({pct(m.pct_devolucion, 0)})</span></td>
                  <td className="text-right num text-muted">{entero(m.abiertas)}</td>
                  <td className="text-right num">{dinero(m.venta_neta, m.cuenta)}</td>
                  <td className="text-right num text-muted">{dinero(m.cobros, m.cuenta)}</td>
                  <td className="text-right num">{m.pauta == null ? <span className="text-amber">sin datos</span> : dinero(m.pauta, m.cuenta)}
                    {!!m.pauta_tienda && <span className="block text-xs text-muted">aparte, tienda física {dinero(m.pauta_tienda, m.cuenta)}</span>}</td>
                  <td className="text-right num">{dinero(m.pauta_por_entregado, m.cuenta)}</td>
                  <td className={`text-right num font-semibold ${Number(m.queda) < 0 ? "text-red" : ""}`}>{dinero(m.queda, m.cuenta)}</td>
                </tr>
              ))}
            </tbody>
          </TablaScroll>
          <p className="text-xs text-muted mt-3">Mientras haya pedidos en camino, el mes todavía puede cambiar. Hoy la pauta incluye Facebook e Instagram; TikTok y Google no.</p>
        </>
      ) : <Vacio>Sin guías ni pauta en estos meses.</Vacio>}
    </Panel>
  );
}

export function AnunciosMeta({ filas }: { filas: Anuncio[] }) {
  return (
    <Panel titulo="Anuncios" detalle="Gasto del periodo por anuncio y cuántos chats inició, según Meta. Para ver cuáles pedidos se entregaron hay que cruzarlo con Lucid Bot." className="mb-3">
      <TablaScroll>
        <thead>
          <tr><th>Anuncio</th><th>Campaña</th><th className="text-right">Gasto</th><th className="text-right">Chats</th><th className="text-right">Por chat</th><th className="text-right">Último día</th></tr>
        </thead>
        <tbody>
          {filas.map((a) => (
            <tr key={a.anuncio_id}>
              <td className="font-medium max-w-[20rem] truncate" title={a.anuncio}>{a.anuncio}</td>
              <td className="text-muted max-w-[16rem] truncate" title={a.campana ?? undefined}>{a.campana ?? "—"}</td>
              <td className="text-right num font-semibold">{cop(a.gasto)}</td>
              <td className="text-right num">{entero(a.chats)}</td>
              <td className="text-right num">{cop(a.por_chat)}</td>
              <td className="text-right text-muted">{diaCorto(a.ultimo)}</td>
            </tr>
          ))}
        </tbody>
      </TablaScroll>
    </Panel>
  );
}

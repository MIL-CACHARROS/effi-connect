import { createClient, exigirModulo } from "@/lib/supabase/server";
import { leerFiltros, rpcArgs } from "@/lib/filtros";
import { kpiUtilidad } from "@/lib/datos";
import { dias, dinero, entero, fechaHora, pct } from "@/lib/formato";
import { infoCuenta, semaforoDevolucion, semaforoEfectividad } from "@/lib/paises";
import { Encabezado } from "@/components/encabezado";
import { Chip, Kpi, Panel, TablaScroll, Vacio } from "@/components/ui";
import { PestanasOperacion } from "@/components/operacion";

type Resumen = {
  guias: number; entregadas: number; devoluciones: number; en_transito: number; novedad: number; en_oficina: number;
  pendientes: number; efectividad: number | null; pct_devolucion: number | null; dias_entrega: number | null; dias_pago: number | null;
};
type Transp = {
  cuenta: string; transportadora: string; guias: number; entregadas: number; devoluciones: number; abiertas: number;
  efectividad: number | null; pct_devolucion: number | null; flete_promedio: number | null; dias_entrega: number | null; sin_liquidar: number;
};
type Estancada = { cuenta: string; guia: string | null; estado: string | null; transportadora: string | null; destino: string; ultimo_cambio: string; dias: number; valor_recaudo: number | null };
type Producto = {
  producto: string; guias: number; unidades: number; entregadas: number; devoluciones: number; abiertas: number; efectividad: number | null;
  recaudo: number; costo: number; flete: number; flete_dev: number; fulfillment: number; utilidad: number | null; falta_costo?: boolean;
};
type PanelOp = {
  calle: { sin_liquidar: number; n_sin_liquidar: number; en_camino: number; n_en_camino: number; total: number } | null;
  productos: Producto[];
  n_productos: number;
};

// 🧭 Panel de operación: efectividad, dinero en la calle, utilidad, guías estancadas, transportadoras y productos.
export default async function OperacionPage({ searchParams }: PageProps<"/operacion">) {
  await exigirModulo("resumen");
  const sp = await searchParams;
  const f = leerFiltros(sp);
  const cuenta = f.cuentas?.[0] ?? "";
  const pais = infoCuenta(cuenta);
  const supabase = await createClient();
  const [{ data: re }, { data: op, error: errOp }, { data: tr }, { data: es }, util] = await Promise.all([
    supabase.rpc("kpi_resumen", rpcArgs(f)),
    supabase.rpc("operacion_panel", { p_cuenta: cuenta, p_desde: f.desde, p_hasta: f.hasta }),
    supabase.rpc("kpi_transportadoras", rpcArgs(f)),
    supabase.rpc("kpi_estancadas", { p_cuentas: f.cuentas, p_dias: 5 }),
    kpiUtilidad(cuenta, f.desde, f.hasta),
  ]);
  const r = ((re ?? []) as Resumen[])[0] ?? null;
  const panel = (op ?? null) as PanelOp | null;
  const calle = panel?.calle ?? null;
  const productos = panel?.productos ?? [];
  const transp = (tr ?? []) as Transp[];
  const estancadas = (es ?? []) as Estancada[];
  const u = util.data;
  const abiertas = r ? Number(r.en_transito) + Number(r.novedad) + Number(r.en_oficina) + Number(r.pendientes) : 0;
  const recaudoEstancado = estancadas.reduce((s, e) => s + Number(e.valor_recaudo ?? 0), 0);
  const d = (v: unknown) => dinero(v, cuenta);

  return (
    <>
      <Encabezado
        titulo="🧭 Panel de operación"
        subtitulo={`${pais.bandera} ${pais.nombre} · montos en ${pais.divisa}. Guías vigentes creadas en el periodo con su estado actual; el dinero sale del wallet de Effi.`}
        f={f}
      />
      <PestanasOperacion activa="/operacion" f={f} />

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
        <Kpi
          etiqueta="Efectividad"
          valor={pct(r?.efectividad)}
          semaforo={semaforoEfectividad(r?.efectividad == null ? null : Number(r.efectividad))}
          nota={`${entero(r?.entregadas ?? 0)} entregadas de ${entero(Number(r?.entregadas ?? 0) + Number(r?.devoluciones ?? 0))} cerradas`}
          acento
        />
        <Kpi
          etiqueta="Dinero en la calle"
          valor={d(calle?.total ?? 0)}
          nota={`${d(calle?.sin_liquidar ?? 0)} entregado sin pagar · ${d(calle?.en_camino ?? 0)} en camino`}
        />
        <Kpi
          etiqueta="Utilidad neta"
          valor={u ? d(u.utilidad_neta) : "—"}
          nota={u ? `${d(u.pyg_total)} después del costo con IVA y los fletes, menos publicidad, gastos y devoluciones proyectadas${u.sin_costo ? ` · falta el costo de ${entero(u.sin_costo)} pedidos` : ""}` : "Sin datos del wallet"}
        />
        <Kpi
          etiqueta="Guías estancadas"
          valor={entero(estancadas.length)}
          semaforo={estancadas.length ? "naranja" : "verde"}
          nota={estancadas.length ? `${d(recaudoEstancado)} por recaudar sin moverse hace más de 5 días` : "Ninguna guía lleva más de 5 días sin moverse"}
        />
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-6 gap-3 mt-3">
        <Kpi etiqueta="Guías" valor={entero(r?.guias ?? 0)} />
        <Kpi etiqueta="Entregadas" valor={entero(r?.entregadas ?? 0)} />
        <Kpi etiqueta="Devoluciones" valor={entero(r?.devoluciones ?? 0)} nota={pct(r?.pct_devolucion)} semaforo={semaforoDevolucion(cuenta, r?.pct_devolucion == null ? null : Number(r.pct_devolucion))} />
        <Kpi etiqueta="Abiertas" valor={entero(abiertas)} nota={`${entero(r?.novedad ?? 0)} con novedad · ${entero(r?.en_oficina ?? 0)} en oficina`} />
        <Kpi etiqueta="Días a la entrega" valor={dias(r?.dias_entrega)} />
        <Kpi etiqueta="Días al pago" valor={dias(r?.dias_pago)} nota="De la entrega al wallet" />
      </div>

      <Panel titulo="Por producto" detalle="El contenido de cada guía se separa por producto y su dinero se reparte por unidades · Utilidad = recaudo del wallet − costo con IVA − fletes − fulfillment" className="mt-3">
        {errOp ? <Vacio>No se pudo calcular: {errOp.message}</Vacio> : productos.length ? (
          <div className="max-h-[34rem] overflow-y-auto">
            <TablaScroll>
              <thead>
                <tr>
                  <th>Producto</th><th className="text-right">Guías</th><th className="text-right">Unidades</th><th className="text-right">Entregadas</th>
                  <th className="text-right">Devol.</th><th className="text-right">Abiertas</th><th className="text-right">Efectividad</th>
                  <th className="text-right">Recaudo</th><th className="text-right">Costo con IVA</th><th className="text-right">Fletes</th><th className="text-right">Utilidad</th>
                </tr>
              </thead>
              <tbody>
                {productos.map((p) => (
                  <tr key={p.producto}>
                    <td className="font-medium max-w-[22rem] truncate" title={p.producto}>{p.producto}</td>
                    <td className="text-right num">{entero(p.guias)}</td>
                    <td className="text-right num">{entero(p.unidades)}</td>
                    <td className="text-right num">{entero(p.entregadas)}</td>
                    <td className="text-right num">{entero(p.devoluciones)}</td>
                    <td className="text-right num text-muted">{entero(p.abiertas)}</td>
                    <td className="text-right"><Chip s={semaforoEfectividad(p.efectividad == null ? null : Number(p.efectividad))}>{pct(p.efectividad)}</Chip></td>
                    <td className="text-right num">{d(p.recaudo)}</td>
                    <td className="text-right num">{p.falta_costo ? <span className="text-amber">Falta costo</span> : d(p.costo)}</td>
                    <td className="text-right num">{d(Number(p.flete) + Number(p.flete_dev) + Number(p.fulfillment))}</td>
                    <td className={`text-right num font-medium ${Number(p.utilidad) < 0 ? "text-red" : ""}`}>{d(p.utilidad)}</td>
                  </tr>
                ))}
              </tbody>
            </TablaScroll>
            {panel && panel.n_productos > productos.length && <p className="text-xs text-muted mt-2">Se muestran los {entero(productos.length)} productos con más guías de {entero(panel.n_productos)}.</p>}
          </div>
        ) : <Vacio>Sin guías en este periodo.</Vacio>}
      </Panel>

      <Panel titulo="Por transportadora" detalle="Días entrega = de la creación de la guía a la entrega" className="mt-3">
        {transp.length ? (
          <TablaScroll>
            <thead>
              <tr>
                <th>Transportadora</th><th className="text-right">Guías</th><th className="text-right">Entregadas</th><th className="text-right">Devol.</th>
                <th className="text-right">Abiertas</th><th className="text-right">Efectividad</th><th className="text-right">% devolución</th>
                <th className="text-right">Flete prom.</th><th className="text-right">Días entrega</th><th className="text-right">Sin liquidar</th>
              </tr>
            </thead>
            <tbody>
              {transp.map((t) => (
                <tr key={t.transportadora}>
                  <td className="font-medium">{t.transportadora}</td>
                  <td className="text-right num">{entero(t.guias)}</td>
                  <td className="text-right num">{entero(t.entregadas)}</td>
                  <td className="text-right num">{entero(t.devoluciones)}</td>
                  <td className="text-right num text-muted">{entero(t.abiertas)}</td>
                  <td className="text-right"><Chip s={semaforoEfectividad(t.efectividad == null ? null : Number(t.efectividad))}>{pct(t.efectividad)}</Chip></td>
                  <td className="text-right"><Chip s={semaforoDevolucion(t.cuenta, t.pct_devolucion)}>{pct(t.pct_devolucion)}</Chip></td>
                  <td className="text-right num">{d(t.flete_promedio)}</td>
                  <td className="text-right num">{dias(t.dias_entrega)}</td>
                  <td className={`text-right num ${t.sin_liquidar ? "text-amber" : "text-muted"}`}>{entero(t.sin_liquidar)}</td>
                </tr>
              ))}
            </tbody>
          </TablaScroll>
        ) : <Vacio>Sin guías en este periodo.</Vacio>}
      </Panel>

      <Panel titulo="Guías estancadas" detalle="Abiertas (tránsito, oficina o novedad) sin cambio de estado hace más de 5 días, de los últimos 90 días" className="mt-3">
        {estancadas.length ? (
          <div className="max-h-[34rem] overflow-y-auto">
            <TablaScroll>
              <thead><tr><th>Guía</th><th>Estado</th><th>Transportadora</th><th>Destino</th><th className="text-right">Último cambio</th><th className="text-right">Días</th><th className="text-right">Recaudo</th></tr></thead>
              <tbody>
                {estancadas.map((e) => (
                  <tr key={`${e.cuenta}-${e.guia}-${e.ultimo_cambio}`}>
                    <td className="font-mono text-xs">{e.guia ?? "—"}</td>
                    <td>{e.estado ?? "—"}</td>
                    <td>{e.transportadora ?? "—"}</td>
                    <td className="max-w-[16rem] truncate" title={e.destino}>{e.destino || "—"}</td>
                    <td className="text-right num text-muted">{fechaHora(e.ultimo_cambio)}</td>
                    <td className="text-right num text-amber">{dias(e.dias)}</td>
                    <td className="text-right num">{d(e.valor_recaudo)}</td>
                  </tr>
                ))}
              </tbody>
            </TablaScroll>
          </div>
        ) : <Vacio>Ninguna guía estancada.</Vacio>}
      </Panel>
    </>
  );
}

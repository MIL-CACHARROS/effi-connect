# Reglas de negocio — Effi contraentrega

Única definición de las métricas. El código vive en `packages/core` y cada regla tiene su test en `packages/core/test`. **Si una regla cambia, se cambia aquí y en su test, en el mismo PR.**

## 1. Estados unificados de guía (`estados.ts`)
| Estado Effi (texto) | Estado unificado |
|---|---|
| Entregada a destino | ENTREGADO |
| En transito, En reparto, Recolectado | EN_TRANSITO |
| Devolución a origen | DEVOLUCION |
| Novedad | NOVEDAD |
| Generada, Pendiente | PENDIENTE |
| Disponible para retiro en oficina | EN_OFICINA |
| Indemnización | INDEMNIZACION |
| Cancelada, Rechazada, Cancelada por transportadora | EXCLUIDA (fuera de todo cálculo) |

- **Cerradas:** ENTREGADO y DEVOLUCION. **Abiertas:** EN_TRANSITO, NOVEDAD, PENDIENTE y EN_OFICINA.
- **El wallet manda:** si existe un movimiento "Recaudo de venta" para la guía, cuenta como ENTREGADO aunque su estado nominal diga otra cosa.
- Un texto que no se reconoce devuelve `null`: se muestra como "sin clasificar" y no se adivina.

## 2. Métricas de guías (`guias.ts`)
- **Efectividad** = entregadas / (entregadas + devueltas). Solo guías cerradas; INDEMNIZACION no entra.
- **% devolución por transportadora** = devueltas / total de guías vigentes de esa transportadora.
- **Promedio por guía** = Σ valor de recaudo / número de guías contraentrega.
- **Recaudo potencial** = Σ recaudo de las guías contraentrega. **Recaudo efectivo** = Σ recaudo de las ENTREGADO.
- **Guía estancada:** abierta y sin cambio de estado en más de N días (5 por defecto).
- **Entrega en oficina:** la dirección coincide con `/oficina|inter\s*rapid|interrapid|recoge|punto de/i`.
- **Nombres de transportadora:** INTERRAPIDISIMO → INTER RAPIDÍSIMO; ENVIA → ENVÍA COLVANES.

## 3. Novedades (`novedades.ts`)
- Una guía puede tener varias novedades; los conteos son por guía única.
- **Recuperada:** guía con novedad que termina ENTREGADO. **% recuperación** = recuperadas / guías con novedad.
- **Devuelta por novedad:** estado de la novedad `/cerrado|devoluci|incidencia/`.

## 4. Dinero (`wallet.ts`)
| Movimiento | Línea | Tratamiento |
|---|---|---|
| Recaudo de venta | INGRESO | PyG |
| Entrada por garantía / indemnización | INGRESO | PyG |
| Compra de mercancía (dropshipping a proveedor) | COSTO_MERCANCIA | PyG |
| Flete crédito con recaudo | FLETE_CON_RECAUDO | PyG |
| Flete crédito devolución | FLETE_DEVOLUCION | PyG (valor real del wallet) |
| Flete sin recaudo | FLETE_SIN_RECAUDO | PyG |
| Servicio de Fulfillment | FULFILLMENT | PyG |
| 4xmil, comisión por retiro, cruce de factura | OTROS | PyG |
| Débito revertido / Crédito revertido | REVERSION | PyG |
| Retiro de dinero, transferencias entre wallets, recargas | CAJA | **Fuera del PyG** |

- **Guías sin liquidar:** ENTREGADO sin "Recaudo de venta" acreditado. Hay que reclamarlas.
- **Días entrega → pago** = fecha del "Recaudo de venta" − fecha de ENTREGADO.
- **Costo de mercancía = 0** en devoluciones. **Ganancia por guía** = venta − costo − flete − otros (solo ENTREGADO).
- **Devoluciones proyectadas:** las abiertas se proyectan como devolución con el flete de devolución promedio real del país.
- **Montos:** la API devuelve `valor` en la moneda de la cuenta, con signo (créditos +, débitos −). No se divide entre 100.

## 5. Semáforos por país (`paises.ts`)
| País | Moneda | Verde | Amarillo | Rojo |
|---|---|---|---|---|
| Colombia | COP (0 dec) | ≤25 % | ≤32 % | >32 % |
| Ecuador | USD (2 dec) | ≤25 % | ≤35 % | >35 % |
| Guatemala | GTQ (0 dec) | ≤22 % | ≤30 % | >30 % |
| Costa Rica | CRC | ≤25 % | ≤35 % | >35 % |
| Honduras | HNL | ≤25 % | ≤35 % | >35 % |

Países sin datos reales (Costa Rica, Honduras, cualquiera nuevo) usan los umbrales de Ecuador. **Efectividad por ciudad:** verde ≥70 %, amarillo ≥50 %, rojo por debajo.

## 6. Proveeduría
- El **cliente** de una proveeduría es el distribuidor o dropshipper que despacha sus productos (`empresa_distribuidor` en guías y remisiones; `dropshipping_proveedor=1` las aísla).
- **Rankings:** clientes por guías, venta y efectividad; productos por unidades y venta; % de devolución por cliente y por producto.
- **Fulfillment:** quién lo paga se decide por la dirección del remitente, no por el nombre del proveedor.
- Una organización puede ser tienda y proveeduría a la vez: el tablero muestra cada rol por separado y un consolidado.

## 7. Fidelización (`apps/web/src/lib/fidelizacion.ts`)
Módulo para quien hace fidelización de clientes; viene oculto y se activa en Configuración → Módulos del panel. Los datos los carga el usuario (Excel de fidelizados o a mano); no vienen de la API.

- **Bonificación que corresponde:** promedio mensual de guías de los últimos N meses cargados (6 por defecto) contra los mínimos del país para 10 %, 15 %, 20 % y 25 %. Nunca por debajo de la mínima de fidelizados (15 %).
- **Estados:** correcta · cerca de subir (promedio ≥ 90 % del siguiente mínimo) · subir · bajar · vitalicio (tiene más de lo que corresponde y no baja) · nuevo (primeros 90 días, no se toca) · sin pedidos · sin datos · falta registrar la asignada · país sin tabla.
- **Mínimos por defecto (guías/mes):** Colombia 100 / 300 / 1 500 / 4 500 · Guatemala 0 / 600 / 1 800 / 4 200 · República Dominicana y Ecuador 120 / 600 / 1 200 / 1 800 · Costa Rica 90 / 600 / 1 800 / 3 000. Se editan en "Reglas y datos".
- **Tendencia de envíos:** con 6 meses o más, promedio de los últimos 3 contra los 3 anteriores; si no, último mes contra el anterior. Crece o cae a partir de ±15 %.
- **Cumpleaños:** por mes y día; "felicitado" se marca por año.

## 8. Conciliación por medio de pago (`apps/web/src/lib/conciliacion.ts`, función `conciliacion`)
Solo datos de Effi, consultados en vivo: remisiones y facturas de venta del periodo (con su guía), y los comprobantes de ingreso desde el inicio del periodo.

- **Medio de pago de una venta:** los de la venta misma (`lista_medios_pago`) más los de cada comprobante de ingreso que la abona. Un pago mixto se reparte en la proporción de cada medio.
- **Contra entrega / por cobrar:** toda venta con saldo pendiente (`pdte_cobro` > 0) aparece ahí por ese saldo.
- **Remisión facturada:** cuenta la factura, no la remisión (si la API key deja ver facturas).
- **Comprobante individual o agrupado:** individual si el comprobante abona una sola venta.
- **Comprobante automático:** uno por venta, por el saldo pendiente que Effi reporta en ese momento (la venta se vuelve a consultar antes de crear), con el medio de pago y la caja o cuenta que elige el usuario. `idempotency_key` = venta + saldo: repetir no duplica. Vienen marcadas las ventas con guía entregada. Queda bitácora en `conc_ingresos`.
- **Liquidada en wallet:** la marca de liquidación de la guía (`liquidacion_efficommerce`) y su tipo: con recaudo, sin recaudo, devolución o indemnización. Solo aplica a guías de transportadoras Effi. También se sugiere el comprobante de las liquidadas con recaudo.
- **Conciliada / sin conciliar:** conciliada = sin saldo pendiente y con el pago identificado (medio de pago en la venta o comprobante de ingreso). Parcial = tiene abonos y aún queda saldo. Sin conciliar = con saldo sin abonos, o sin saldo pero sin pago a la vista. Lo parcial se cuenta en "Sin conciliar".
- **Conciliar (manual):** las listas "Sin conciliar" y "Conciliados" las separa el botón Conciliar, que guarda la venta en `conc_conciliadas`; se puede devolver. El estado del pago en Effi (pago identificado, abono parcial, sin pago) es una columna de ayuda y un filtro, no decide la lista. Esto reemplaza la regla automática del punto anterior.

## 8b. Ganancia de cada pedido por internet (`pedidos_ganancia`, función `pedidos-documentos`)
Effi es la verdad. Todo va con IVA incluido (venta, compra y costo): no se resta el IVA por pagar; lo que se resta son las devoluciones.

- **Queda** = lo que movió la wallet por la guía (recaudo menos flete, 4x1.000, reliquidaciones y demás cobros) − costo del producto entregado − pauta. El comprobante de ingreso es el soporte del pago y nunca se suma.
- **Wallet sin pedido** (`wallet_sin_pedido`): reliquidaciones, retenciones y otros movimientos sin guía entran en el total por su fecha. Si traen una guía que el panel no copió, son de pedidos más viejos: se muestran y no cambian el total.
- **Cómo se une:** contacto de Lucid Bot (anuncio, número en Lucid Sales) → número de guía → guía de Effi → factura o remisión → nota crédito o devolución, comprobante de ingreso → wallet por guía inicial.
- **Terminado:** entregado con dinero en la wallet (o pagado por fuera) y devuelto con su cobro. Lo demás no entra en la cuenta todavía.
- **Devuelto:** se resta lo que cobró la wallet; el producto se cuenta como recuperado. **Indemnizado:** entra la indemnización y se resta el producto.
- **Costo:** el que escribe el dueño; si no hay, el del artículo con el mismo nombre en Effi, más su IVA. Effi guarda los costos (último, promedio y manual) **sin IVA**: todo costo, valor de inventario o ganancia lleva sumado el IVA propio del artículo (19 % o 5 %; en Colombia, 19 % si Effi no lo dice). Un costo en $0 no cuenta: se toma el primero con valor. Las órdenes de compra sí van sin IVA, porque Effi lo suma (`costo_con_iva`). Un combo toma el costo de su artículo original por la cantidad que lleva: el ID que Effi muestra en «Artículos del combo», guardado en `inv_combos` con `guardar_combos` porque la API no lo entrega. Mientras no esté guardado, toma el del artículo de compra que se llama igual sin contar espacios ni signos («RF 100» = «RF100»); si el nombre cambia, se une por código de barras siempre que todas las palabras del combo estén en el nombre del artículo. Con otra referencia, o si dos artículos coinciden con costos distintos, queda sin costo. El renglón FLETE de la guía no es un producto.
- **Precio de venta:** siempre el que paga el cliente, con IVA. En la lista de artículos de Effi es el valor entre paréntesis en las sucursales físicas, y el valor de afuera (sin sumarle nada) en la sucursal de la página web. Los informes no usan precios de lista: toman el **total facturado**, que ya es ese valor.
- **Utilidad en Panel de operación y Datos:** resta el costo que cobró la wallet y, si la wallet no lo cobró (mercancía propia), el costo del artículo con IVA de cada pedido pagado o indemnizado (`guias_costo_propio`). Un producto sin costo conocido no muestra utilidad.
- **Porcentaje de utilidad:** sobre el precio de venta, no sobre el costo, igual que la ficha del artículo en Effi: (precio − costo) ÷ precio, los dos con IVA.
- **Ventas por artículo** (metas por categoría o marca, lo que más salió, inventario): Effi las resume **sin impuestos**; se guardan con el IVA de cada artículo, ajustado a los impuestos que cobró cada sucursal ese día (`asis_guardar_dia`). A una sucursal que factura sin impuestos no se le suma nada.
- **Pauta de un pedido:** gasto del anuncio en las fechas ÷ pedidos que trajo. El total resta toda la pauta de internet de las fechas.
- **Pauta de la tienda física** (`pauta_tienda_campanas`): las campañas que el dueño marca no se restan a internet; salen aparte (`pauta_tienda`). El PyG de la empresa sí cuenta toda la pauta.
- **No cuadran:** entregado sin dinero (5 días), dinero o factura con otro valor (más de $1.000), guía sin factura, factura anulada, devuelto sin nota crédito (7 días), entregado con nota crédito, entregado con la factura sin cobrar (15 días) y pedidos de Lucid cuya guía no está en Effi. De un documento solo se opina cuando su copia está completa para esa fecha.

## 8c. Ganancia por artículo (`ganancia_articulos`, pantalla `/ganancia`)

- **Sucursales físicas**: precio que pagó el cliente con IVA − costo de Effi con el IVA del artículo (último, promedio o manual: el primero mayor que cero). El porcentaje es sobre el precio de venta. Solo este mes y el anterior.
- Sin costo no es ganancia del 100 %: esa venta se muestra aparte y no entra en la ganancia. Un costo de más de 3 veces el precio o de menos del 3 % es «para revisar» y tampoco entra.
- Las devoluciones se muestran por empresa y no se reparten por artículo. No se restan gastos fijos.
- **Sucursal de internet** (`lib/ganancia.ts`): por unidad entregada, precio − costo con IVA − todo lo que cobró la wallet en entregados **y devueltos** − pauta de los pedidos terminados. Precio para no perder = la suma de esos tres. Usa los dos últimos meses completos con 28 días o más de cerrados (`ganancia_internet_real`), porque los nuevos aún se pueden devolver. Con menos de 30 terminados no es firme. **Porcentaje real** = lo que queda ÷ precio; «de cada $100» parte el precio en producto, flete de ida y cobros, pauta, devoluciones y lo que queda.
- **Siempre lista** (`ganancia_guardada`): las dos cuentas se guardan cada hora y la pantalla solo las lee; si aún no están, las calcula al abrir.
- Las 9 reglas fijas que confirmó el dueño están escritas en la pantalla (`components/reglas-ganancia.tsx`).

## 9. Panel de operación

Pantalla `/operacion` (módulo Datos). Reúne en un solo lugar lo que ya calcula el panel y agrega dos cálculos (`operacion_panel`):

- **Dinero en la calle** = recaudo de guías entregadas que el wallet todavía no paga + recaudo de guías abiertas (pendiente, tránsito, novedad, oficina). Solo guías con recaudo.
- **Por producto**: el contenido de la guía (`2 * Producto A. 1 * Producto B.`) se separa por producto. El dinero de la guía se reparte **por unidades**. Utilidad = recaudo del wallet − costo − flete − flete de devolución − fulfillment. Una guía sin el formato `N * nombre` cuenta como un producto con su contenido completo.
- Efectividad, transportadoras, estancadas (más de 5 días sin cambio) y utilidad neta usan las funciones existentes (`kpi_resumen`, `kpi_transportadoras`, `kpi_estancadas`, `kpi_utilidad`).

Informes (`operacion_informes`, pestañas del Panel de operación):

- **Ciudades**: departamento → ciudad → transportadora. Mejores y peores ciudades solo con 5 o más guías cerradas.
- **Fletes y devoluciones**: lo cobrado en el wallet por envío, devolución y fulfillment, por transportadora. Costo logístico = suma de los tres; se compara contra el recaudo pagado.
- **Productos por ciudad**: guías y unidades de cada producto en cada ciudad, con su efectividad.

## 10. Pedidos

Pantalla `/pedidos` (solo el dueño). Lee Effi en vivo con la función `pedidos`.

- **Por remisionar**: órdenes de venta vigentes sin remisión ni factura. **Por guía**: remisiones vigentes sin guía. Las dos juntas son «Por enviar».
- Con guía, la etapa sale del estado de la guía: generada · en tránsito (camino, reparto, oficina) · novedad · finalizada (entregada, devuelta, indemnizada).
- **Pago**: manda el estado del pago en la tienda en línea (`transaction_status`: success = ya pagó). Si no hay, una remisión con saldo «paga al recibir» y sin saldo «ya pagó»; una orden se guía por su forma de pago.
- **Cotizar**: sin tablas de tarifas. Las transportadoras, su servicio, forma de pago y remitente se toman de las guías vigentes de la misma cuenta (últimos 60 días, lo más frecuente). El flete es la mediana de lo cobrado en sus guías a esa ciudad; si no hay guías a esa ciudad, la mediana de todas sus guías con esa transportadora, marcada como aproximada («~»).
- **Crear**: una orden → remisión (`action 3`, con artículos, precios, dirección y formas de pago de la misma orden) y luego guía; una remisión → guía. 1 paquete, peso que diga el usuario (1 kg por defecto), contenido y valor declarado copiados del documento. El pedido se vuelve a leer en Effi antes de crear; llaves `ec-rv-<sucursal>-<id>` y `ec-gt-<sucursal>-<id>[-intento]`. Si la transportadora rechaza la guía (queda anulada), se muestra su motivo. Todo queda en `ped_registro`.

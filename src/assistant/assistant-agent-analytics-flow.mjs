import { civil } from './assistant-query.mjs';
import { chart, count, formatDate, interval, localizedDecimal } from './assistant-agent-analytics-numbers.mjs';

const day = 86_400_000;

function bad(message) {
  throw Object.assign(new Error(message),{status:422});
}

function quantity(value) {
  const fraction = String(value ?? '').split('.')[1]?.replace(/0+$/,'') ?? '';
  return localizedDecimal(value,fraction.length);
}

export async function analyzeProductFlow(client,meta,args) {
  const end = args.asOf ?? meta.asOf;
  const start = args.startDate ?? end.slice(0,7) + '-01';
  const productId = args.productId?.trim() || null;
  const grain = args.grain ?? 'product';
  if (!civil(end) || !civil(start) || end > meta.asOf || start > end) bad('Selecciona un periodo válido dentro del corte de Gold.');
  if (args.productId !== undefined && !productId) bad('Indica un código de producto válido.');
  if (grain === 'month' && (!productId || Date.parse(end) - Date.parse(start) > 366*day)) {
    bad('El detalle mensual requiere un código de producto y un periodo de hasta 366 días.');
  }
  const limit = args.limit ?? 10;
  const buckets = grain === 'month' ? `SELECT GREATEST(bucket::date,$2::date) AS opening,
      LEAST((bucket+INTERVAL '1 month'-INTERVAL '1 day')::date,$3::date) AS closing
      FROM generate_series(date_trunc('month',$2::date::timestamp),$3::date::timestamp,INTERVAL '1 month') AS dates(bucket)`
    : 'SELECT $2::date AS opening,$3::date AS closing';
  const flows = table => `SELECT b.opening,f.producto_id,SUM(f.cantidad) AS units,COUNT(*) AS records
      FROM bounds b JOIN dw.${table} f ON f.fecha BETWEEN b.opening AND b.closing
      WHERE f.revision=$1::bigint AND f.estado='confirmed' AND ($4::text IS NULL OR f.producto_id=$4::text)
      GROUP BY b.opening,f.producto_id`;
  const {rows} = await client.query(`WITH bounds AS (${buckets}),
    purchases AS (${flows('fact_compras')}), sales AS (${flows('fact_ventas')}),
    openings AS (
      SELECT b.opening,s.producto_id,s.cantidad FROM bounds b CROSS JOIN LATERAL dw.saldo_inventario(b.opening-1) s
      WHERE $4::text IS NULL OR s.producto_id=$4::text
    ), closings AS (
      SELECT b.opening,s.producto_id,s.cantidad,s.base_fecha FROM bounds b CROSS JOIN LATERAL dw.saldo_inventario(b.closing) s
      WHERE $4::text IS NULL OR s.producto_id=$4::text
    ), related AS (
      SELECT b.opening,b.closing,p.id,p.nombre,p.unidad,
        o.cantidad AS opening_qty,c.cantidad AS closing_qty,c.base_fecha,
        COALESCE(q.units,0) AS purchased,COALESCE(v.units,0) AS sold,
        COALESCE(q.records,0) AS purchase_records,COALESCE(v.records,0) AS sale_records
      FROM bounds b CROSS JOIN dw.dim_producto p
      LEFT JOIN purchases q ON q.producto_id=p.id AND q.opening=b.opening
      LEFT JOIN sales v ON v.producto_id=p.id AND v.opening=b.opening
      LEFT JOIN openings o ON o.producto_id=p.id AND o.opening=b.opening
      LEFT JOIN closings c ON c.producto_id=p.id AND c.opening=b.opening
      WHERE ($4::text IS NULL OR p.id=$4::text) AND (p.eliminado_en IS NULL OR q.records IS NOT NULL OR v.records IS NOT NULL)
    ) SELECT to_char(opening,'YYYY-MM-DD') AS opening,to_char(closing,'YYYY-MM-DD') AS closing,id,nombre,unidad,
      opening_qty::text,closing_qty::text,purchased::text,sold::text,(purchased-sold)::text AS net_movement,
      (closing_qty-(opening_qty+purchased-sold))::text AS residual,to_char(base_fecha,'YYYY-MM-DD') AS base_date,
      COUNT(*) OVER() AS spots,COUNT(closing_qty) OVER() AS observed,
      COUNT(*) FILTER (WHERE closing_qty<0) OVER() AS negative,
      COUNT(*) FILTER (WHERE base_fecha BETWEEN opening AND closing) OVER() AS counted_in_range,
      COUNT(*) FILTER (WHERE closing_qty-(opening_qty+purchased-sold)<>0) OVER() AS diverging,
      COUNT(*) FILTER (WHERE purchase_records>0) OVER() AS purchases_observed,
      COUNT(*) FILTER (WHERE sale_records>0) OVER() AS sales_observed
    FROM related ORDER BY ${grain === 'month' ? 'opening,id' : '(closing_qty < 0) DESC NULLS LAST,nombre,id'} LIMIT $5::integer`,
  [meta.revision,start,end,productId,limit + 1]);
  const first = rows[0];
  const detail = {asOf:end,source:meta.source,sources:['dw.fact_ventas','dw.fact_compras','dw.fact_inventario','dw.dim_producto'],
    period:{start,end},filters:{productId},evidenceCategory:'flow',metric:'Compras, ventas y saldo por producto',href:'#reports',label:'Informes'};
  if (!first) return {...detail,summary:'No hay productos para el código y periodo solicitado.',findings:[],
    limitations:['El cruce necesita un producto identificado en Gold.'],complete:false};
  const observed = Number(first.observed);
  const missing = Number(first.spots) - observed;
  const grainLabel = grain === 'month' ? 'producto-mes' : 'producto';
  const displayed = rows.slice(0,limit);
  const summary = `Cruce de compras, ventas e inventario del ${interval({start,end})}, al grano ${grainLabel}. `
    + `Hay saldo calculado en ${count(observed)} de ${count(first.spots)} filas; ${count(first.negative)} presentan saldo negativo.`;
  const findings = [
    `${count(first.purchases_observed)} filas tuvieron compras confirmadas y ${count(first.sales_observed)} tuvieron ventas confirmadas en sus periodos.`,
    `${count(first.counted_in_range)} filas cuentan con un conteo registrado dentro del periodo y ${count(first.diverging)} muestran una diferencia respecto al saldo de apertura más movimientos.`,
  ];
  const limitations = ['Apertura al cierre del día anterior; cierre al corte indicado. Compras y ventas se agregan por separado antes de relacionarlas por código y periodo.',
    'La diferencia compara dos saldos calculados con el movimiento neto. Puede coincidir con un nuevo conteo; no confirma un problema físico ni permite atribuir una variación comercial a la disponibilidad.',
    'Un saldo negativo calculado indica un faltante en los registros. Verificar el faltante físico requiere un conteo. Cada fila conserva su unidad de medida.'];
  if (missing) limitations.push('Sin datos significa que no hay conteo ni movimientos observados para calcular ese saldo.');
  if (rows.length > limit) limitations.push(`Se muestran hasta ${limit} filas. La cobertura de la selección completa aparece en el resumen.`);
  return {...detail,summary,limitations,findings,complete:observed > 0 && Number(first.purchases_observed) > 0 && Number(first.sales_observed) > 0,
    rows:{headers:[...(grain === 'month' ? ['Periodo'] : []),'Código','Producto','Unidad','Saldo apertura','Compras','Ventas','Movimiento neto','Saldo cierre','Diferencia','Último conteo'],
      values:displayed.map(row => [ ...(grain === 'month' ? [interval({start:row.opening,end:row.closing})] : []),row.id,row.nombre,row.unidad,
        row.opening_qty == null ? 'Sin datos' : quantity(row.opening_qty),quantity(row.purchased),quantity(row.sold),quantity(row.net_movement),
        row.closing_qty == null ? 'Sin datos' : quantity(row.closing_qty),quantity(row.residual),row.base_date ? formatDate(row.base_date) : '—'])},
    ...(grain === 'month' && displayed[0]?.unidad ? chart('Saldo calculado al cierre','line',displayed[0].unidad,
      displayed.map(row => row.closing),'Saldo calculado',displayed.map(row => row.closing_qty)) : {}),
  };
}

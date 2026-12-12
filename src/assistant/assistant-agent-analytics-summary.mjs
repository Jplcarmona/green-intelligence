import { civil } from './assistant-query.mjs';
import { periodBounds } from './assistant-tools.mjs';
import { chart, count, formatDate, interval, money, percent } from './assistant-agent-analytics-numbers.mjs';

const ops = value => Number(value) === 1 ? '1 operación' : `${count(value)} operaciones`;

function fail(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}

function variation(current, previous) {
  const cur = Number(current);
  const prev = Number(previous);
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return (100 * (cur - prev) / prev).toFixed(2);
}

export async function analyzeBusinessSummary(client, meta, access, args = {}) {
  const end = args.asOf ?? meta.asOf;
  if (!civil(end) || end > meta.asOf) {
    fail('Selecciona una fecha válida dentro del corte de Gold.');
  }
  if (args.startDate && (!civil(args.startDate) || args.startDate > end)) {
    fail('Selecciona un periodo válido dentro del corte de Gold.');
  }
  const [current, previous] = args.startDate
    ? periodBounds(end, 'month', args.startDate)
    : periodBounds(end, 'month');

  const has = id => Boolean(access.datasets?.has(id));
  const candidateTables = [
    ...(has('sales') ? ['fact_ventas'] : []),
    ...(has('purchases') ? ['fact_compras'] : []),
    ...(has('customers') || has('sales') ? ['dim_cliente'] : []),
    ...(has('products') || has('sales') || has('stock') ? ['dim_producto'] : []),
    ...(has('stock') ? ['fact_inventario'] : []),
    ...(has('risk') && access.riskModels?.length ? ['inferencias_cliente'] : []),
    ...(has('forecast') ? ['pronostico_ventas'] : []),
  ];

  const present = new Set();
  if (candidateTables.length) {
    const { rows } = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'dw' AND table_name = ANY($1::text[])",
      [candidateTables]
    );
    for (const row of rows) present.add(row.table_name);
  }

  let hasStockFn = false;
  if (has('stock') && has('products')) {
    const { rows } = await client.query(
      "SELECT routine_name FROM information_schema.routines WHERE routine_schema = 'dw' AND routine_name = 'saldo_inventario'",
      []
    );
    hasStockFn = rows.length > 0;
  }

  const sources = [];
  const rowValues = [];
  const findings = [];
  const narrative = [];
  let salesRow = null;
  let purchasesRow = null;

  if (has('sales') && present.has('fact_ventas')) {
    sources.push('dw.fact_ventas');
    const { rows: [sales] } = await client.query(
      `WITH obs AS (
        SELECT f.importe_cop, f.cliente_id, f.producto_id, f.fecha BETWEEN $2::date AND $3::date AS actual
        FROM dw.fact_ventas f
        WHERE f.revision = $1::bigint AND f.estado = 'confirmed'
          AND ((f.fecha BETWEEN $2::date AND $3::date) OR (f.fecha BETWEEN $4::date AND $5::date))
      )
      SELECT ROUND(COALESCE(SUM(importe_cop) FILTER (WHERE actual), 0)::numeric, 2)::text AS cur_amt,
        ROUND(COALESCE(SUM(importe_cop) FILTER (WHERE NOT actual), 0)::numeric, 2)::text AS prev_amt,
        COUNT(*) FILTER (WHERE actual)::int AS cur_cnt,
        COUNT(*) FILTER (WHERE NOT actual)::int AS prev_cnt,
        ROUND(AVG(importe_cop) FILTER (WHERE actual)::numeric, 2)::text AS avg_ticket,
        COUNT(DISTINCT cliente_id) FILTER (WHERE actual)::int AS buyers
      FROM obs`,
      [meta.revision, current.start, current.end, previous.start, previous.end]
    );
    salesRow = sales;
    const rate = Number(sales.prev_cnt) > 0 ? variation(sales.cur_amt, sales.prev_amt) : null;
    const deltaNote = Number(sales.prev_cnt) > 0
      ? `Anterior: ${money(sales.prev_amt)} (${percent(rate)})`
      : 'Sin ventas confirmadas en el periodo anterior comparable';
    rowValues.push(['Ventas confirmadas (COP)', money(sales.cur_amt), `${ops(sales.cur_cnt)} · ${deltaNote}`]);
    if (Number(sales.cur_cnt) > 0) {
      rowValues.push(['Ticket promedio de venta', money(sales.avg_ticket), `Por registro confirmado en el periodo`]);
      if (has('customers')) {
        rowValues.push(['Compradores distintos', count(sales.buyers), `Clientes con compra confirmada`]);
      }
      narrative.push(`Ventas confirmadas de ${money(sales.cur_amt)} en ${ops(sales.cur_cnt)}` + (rate == null ? '' : ` (${percent(rate)} frente al periodo anterior)`));
      if (rate != null) {
        findings.push(`Ventas confirmadas ${Number(rate) < 0 ? 'bajaron' : Number(rate) > 0 ? 'subieron' : 'se mantuvieron en'} ${percent(rate)} frente al ${interval(previous)}.`);
      }
    } else {
      narrative.push('Sin ventas confirmadas en el periodo');
    }

    if (Number(sales.cur_cnt) > 0 && has('customers') && present.has('dim_cliente')) {
      sources.push('dw.dim_cliente');
      const { rows: [topClient] } = await client.query(
        `WITH grp AS (
          SELECT COALESCE(NULLIF(TRIM(c.nombre), ''), f.cliente_id) AS label, SUM(f.importe_cop) AS amt
          FROM dw.fact_ventas f LEFT JOIN dw.dim_cliente c ON c.id = f.cliente_id
          WHERE f.revision = $1::bigint AND f.estado = 'confirmed' AND f.fecha BETWEEN $2::date AND $3::date
          GROUP BY 1
        ), tot AS (SELECT SUM(amt) AS total FROM grp)
        SELECT g.label, ROUND(g.amt::numeric, 2)::text AS amt,
          ROUND(100 * g.amt / NULLIF(t.total, 0), 2)::text AS share
        FROM grp g CROSS JOIN tot t ORDER BY g.amt DESC, g.label LIMIT 1`,
        [meta.revision, current.start, current.end]
      );
      if (topClient) {
        rowValues.push(['Principal comprador', topClient.label, `${money(topClient.amt)} (${percent(topClient.share)} del total)`]);
        if (Number(topClient.share) >= 20) {
          findings.push(`Concentración comercial destacada: ${topClient.label} representó ${percent(topClient.share)} de las ventas del periodo.`);
        }
      }
    }
    if (Number(sales.cur_cnt) > 0 && has('products') && present.has('dim_producto')) {
      sources.push('dw.dim_producto');
      const { rows: [topProd] } = await client.query(
        `WITH grp AS (
          SELECT COALESCE(NULLIF(TRIM(p.nombre), ''), f.producto_id) AS label, SUM(f.importe_cop) AS amt
          FROM dw.fact_ventas f LEFT JOIN dw.dim_producto p ON p.id = f.producto_id
          WHERE f.revision = $1::bigint AND f.estado = 'confirmed' AND f.fecha BETWEEN $2::date AND $3::date
          GROUP BY 1
        ), tot AS (SELECT SUM(amt) AS total FROM grp)
        SELECT g.label, ROUND(g.amt::numeric, 2)::text AS amt,
          ROUND(100 * g.amt / NULLIF(t.total, 0), 2)::text AS share
        FROM grp g CROSS JOIN tot t ORDER BY g.amt DESC, g.label LIMIT 1`,
        [meta.revision, current.start, current.end]
      );
      if (topProd) {
        rowValues.push(['Producto líder en ventas', topProd.label, `${money(topProd.amt)} (${percent(topProd.share)} del total)`]);
      }
    }
  }

  if (has('purchases') && present.has('fact_compras')) {
    sources.push('dw.fact_compras');
    const { rows: [purchases] } = await client.query(
      `WITH obs AS (
        SELECT f.importe_cop, f.fecha BETWEEN $2::date AND $3::date AS actual
        FROM dw.fact_compras f
        WHERE f.revision = $1::bigint AND f.estado = 'confirmed'
          AND ((f.fecha BETWEEN $2::date AND $3::date) OR (f.fecha BETWEEN $4::date AND $5::date))
      )
      SELECT ROUND(COALESCE(SUM(importe_cop) FILTER (WHERE actual), 0)::numeric, 2)::text AS cur_amt,
        ROUND(COALESCE(SUM(importe_cop) FILTER (WHERE NOT actual), 0)::numeric, 2)::text AS prev_amt,
        COUNT(*) FILTER (WHERE actual)::int AS cur_cnt,
        COUNT(*) FILTER (WHERE NOT actual)::int AS prev_cnt
      FROM obs`,
      [meta.revision, current.start, current.end, previous.start, previous.end]
    );
    purchasesRow = purchases;
    const rate = Number(purchases.prev_cnt) > 0 ? variation(purchases.cur_amt, purchases.prev_amt) : null;
    const deltaNote = Number(purchases.prev_cnt) > 0
      ? `Anterior: ${money(purchases.prev_amt)} (${percent(rate)})`
      : 'Sin compras confirmadas en el periodo anterior comparable';
    rowValues.push(['Compras confirmadas (COP)', money(purchases.cur_amt), `${ops(purchases.cur_cnt)} · ${deltaNote}`]);
    if (Number(purchases.cur_cnt) > 0) {
      narrative.push(`Compras confirmadas de ${money(purchases.cur_amt)} (${ops(purchases.cur_cnt)})`);
      const { rows: [topSupplier] } = await client.query(
        `WITH grp AS (
          SELECT COALESCE(NULLIF(TRIM(f.proveedor), ''), 'Sin proveedor registrado') AS label, SUM(f.importe_cop) AS amt
          FROM dw.fact_compras f
          WHERE f.revision = $1::bigint AND f.estado = 'confirmed' AND f.fecha BETWEEN $2::date AND $3::date
          GROUP BY 1
        ), tot AS (SELECT SUM(amt) AS total FROM grp)
        SELECT g.label, ROUND(g.amt::numeric, 2)::text AS amt,
          ROUND(100 * g.amt / NULLIF(t.total, 0), 2)::text AS share
        FROM grp g CROSS JOIN tot t ORDER BY g.amt DESC, g.label LIMIT 1`,
        [meta.revision, current.start, current.end]
      );
      if (topSupplier) {
        rowValues.push(['Principal proveedor', topSupplier.label, `${money(topSupplier.amt)} (${percent(topSupplier.share)} de las compras)`]);
        if (Number(topSupplier.share) >= 20) {
          findings.push(`Concentración en abastecimiento: ${topSupplier.label} concentró ${percent(topSupplier.share)} de las compras confirmadas del periodo.`);
        }
      }
    } else {
      narrative.push('Sin compras confirmadas en el periodo');
    }
  }

  if (has('stock') && has('products') && hasStockFn) {
    sources.push('dw.fact_inventario');
    const { rows: [stock] } = await client.query(
      `SELECT COUNT(*) FILTER (WHERE cantidad IS NOT NULL)::int AS tracked,
        COUNT(*) FILTER (WHERE cantidad < 0)::int AS negative_count
      FROM dw.saldo_inventario($1::date)`,
      [end]
    );
    const tracked = Number(stock?.tracked ?? 0);
    const neg = Number(stock?.negative_count ?? 0);
    rowValues.push(['Referencias con saldo calculado', count(tracked), neg ? `${count(neg)} con faltante de registro (saldo negativo)` : 'Sin saldos negativos al corte']);
    if (!has('sales')) narrative.push(`${count(tracked)} productos con saldo calculado al corte (${count(neg)} con saldo negativo)`);
    if (neg > 0) {
      findings.push(`Alerta de inventario: ${count(neg)} referencias presentan saldo negativo calculado al ${formatDate(end)}.`);
    }
  }

  if (has('customers') && present.has('dim_cliente')) {
    if (!sources.includes('dw.dim_cliente')) sources.push('dw.dim_cliente');
    if (!has('sales')) {
      const { rows: [cust] } = await client.query(
        'SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE activo)::int AS active FROM dw.dim_cliente',
        []
      );
      rowValues.push(['Clientes en catálogo', count(cust?.total ?? 0), `${count(cust?.active ?? 0)} activos`]);
      narrative.push(`${count(cust?.active ?? 0)} clientes activos de ${count(cust?.total ?? 0)} en catálogo`);
    }
  }

  if (has('products') && present.has('dim_producto') && !has('sales')) {
    if (!sources.includes('dw.dim_producto')) sources.push('dw.dim_producto');
    const { rows: [prod] } = await client.query(
      'SELECT COUNT(*) FILTER (WHERE eliminado_en IS NULL)::int AS total, COUNT(*) FILTER (WHERE eliminado_en IS NULL AND activo)::int AS active FROM dw.dim_producto',
      []
    );
    rowValues.push(['Productos vigentes', count(prod?.total ?? 0), `${count(prod?.active ?? 0)} activos`]);
  }

  if (has('risk') && access.riskModels?.length && present.has('inferencias_cliente')) {
    sources.push('dw.inferencias_cliente');
    const { rows: riskRows } = await client.query(
      `WITH cut AS (
        SELECT modelo, MAX(fecha_corte) AS fecha_corte
        FROM dw.inferencias_cliente
        WHERE revision_modelo <= $1::bigint AND fecha_corte <= $2::date AND modelo = ANY($3::text[])
        GROUP BY modelo
      ), latest AS (
        SELECT DISTINCT ON (i.modelo, i.cliente_id) i.modelo, i.fecha_corte, i.probabilidad
        FROM dw.inferencias_cliente i
        JOIN cut c ON c.modelo = i.modelo AND c.fecha_corte = i.fecha_corte
        WHERE i.revision_modelo <= $1::bigint
        ORDER BY i.modelo, i.cliente_id, i.fecha_corte_modelo DESC, i.revision_modelo DESC, i.inferido_en DESC, i.huella_compras DESC
      )
      SELECT modelo, MAX(fecha_corte)::text AS cutoff,
        COUNT(*) FILTER (WHERE probabilidad IS NOT NULL)::int AS scored,
        COUNT(*) FILTER (WHERE probabilidad IS NOT NULL AND ((modelo = 'churn-forecast' AND probabilidad * 100 >= 50) OR (modelo = 'purchase-forecast' AND probabilidad * 100 >= 70)))::int AS highlighted
      FROM latest GROUP BY modelo ORDER BY modelo`,
      [meta.revision, end, access.riskModels]
    );
    for (const r of riskRows) {
      const label = r.modelo === 'churn-forecast' ? 'Riesgo de inactividad (>= 50 %)' : 'Alta probabilidad de recompra (>= 70 %)';
      const cutLabel = formatDate(r.cutoff);
      rowValues.push([label, `${count(r.highlighted)} clientes`, `Sobre ${count(r.scored)} evaluados al corte ${cutLabel}`]);
      if (r.highlighted > 0) {
        findings.push(`${label}: ${count(r.highlighted)} de ${count(r.scored)} clientes evaluados en el corte guardado del ${cutLabel}.`);
      }
      if (!has('sales')) narrative.push(`${label}: ${count(r.highlighted)} clientes al ${cutLabel}`);
    }
  }

  if (has('forecast') && present.has('pronostico_ventas')) {
    sources.push('dw.pronostico_ventas');
    const { rows: [fc] } = await client.query(
      `WITH cut AS (
        SELECT MAX(fecha_corte) AS fecha_corte FROM dw.pronostico_ventas WHERE revision = $1::bigint AND fecha_corte <= $2::date
      )
      SELECT p.fecha_corte::text AS cutoff, COUNT(*)::int AS rows_count, COUNT(DISTINCT p.producto_id)::int AS products_count
      FROM dw.pronostico_ventas p JOIN cut c ON c.fecha_corte = p.fecha_corte
      WHERE p.revision = $1::bigint GROUP BY p.fecha_corte`,
      [meta.revision, end]
    );
    if (fc) {
      rowValues.push(['Pronóstico semanal guardado', `${count(fc.products_count)} productos`, `${count(fc.rows_count)} semanas previstas desde corte ${formatDate(fc.cutoff)}`]);
    }
  }

  const uniqueSources = [...new Set(sources)];
  const detail = {
    asOf:end,
    source:meta.source,
    sources:uniqueSources,
    period:{ start:current.start, end:current.end },
    filters:args.startDate ? { startDate:current.start, asOf:current.end } : { asOf:end },
    evidenceCategory:'summary',
    metric:'Resumen ejecutivo del negocio',
    href:'#dashboard',
    label:'Panel general',
  };

  if (!uniqueSources.length || !rowValues.length) {
    return {
      ...detail,
      summary:`No hay registros confirmados en las fuentes habilitadas para resumir el periodo ${interval(current)}.`,
      findings:[],
      limitations:['Las fuentes autorizadas para tu rol no tienen datos disponibles en este corte.'],
      complete:false,
    };
  }

  const visual = salesRow && purchasesRow
    ? chart('Ventas vs compras confirmadas (COP)', 'bar', 'COP', ['Ventas confirmadas', 'Compras confirmadas'], 'Importe (COP)', [salesRow.cur_amt, purchasesRow.cur_amt])
    : salesRow
      ? chart('Ventas confirmadas frente al periodo anterior', 'bar', 'COP', [interval(previous), interval(current)], 'Ventas (COP)', [salesRow.prev_amt, salesRow.cur_amt])
      : purchasesRow
        ? chart('Compras confirmadas frente al periodo anterior', 'bar', 'COP', [interval(previous), interval(current)], 'Compras (COP)', [purchasesRow.prev_amt, purchasesRow.cur_amt])
        : {};

  const summaryText = `Resumen ejecutivo del ${interval(current)} (corte al ${formatDate(end)}): ${narrative.join('. ')}.`;
  const limitations = [
    `El resumen integra únicamente las fuentes Gold autorizadas para tu rol (${uniqueSources.join(', ')}).`,
    ...(salesRow && purchasesRow ? ['Las compras totales del periodo no equivalen al costo imputado de las ventas ni a utilidad neta contable.'] : []),
  ];

  return {
    ...detail,
    summary:summaryText,
    rows:{ headers:['Indicador', 'Valor', 'Referencia / hallazgo'], values:rowValues },
    findings:findings.slice(0, 5),
    limitations,
    complete:true,
    ...visual,
  };
}

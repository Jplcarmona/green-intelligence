import { civil } from './assistant-query.mjs';
import { count, interval, money, percent } from './assistant-agent-analytics-numbers.mjs';

const maxMonths = 24;

function bad(message) {
  throw Object.assign(new Error(message), { status: 422 });
}

function monthStartOffset(asOf, months) {
  const [year, month] = asOf.split('-').map(Number);
  return new Date(Date.UTC(year, month - months, 1)).toISOString().slice(0, 10);
}

function monthCount(start, end) {
  const [sy, sm] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  return (ey - sy) * 12 + (em - sm) + 1;
}

function roundNumber(value) {
  if (value == null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER ? numeric : null;
}

function marginPercent(profit, coveredSales) {
  const numerator = Number(profit);
  const denominator = Number(coveredSales);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return (100 * numerator / denominator).toFixed(2);
}

export async function analyzeMonthlyResults(client, meta, args = {}) {
  const end = args.asOf ?? meta.asOf;
  if (!civil(end) || end > meta.asOf) bad('Selecciona una fecha válida dentro del corte de Gold.');
  const months = args.months ?? 6;
  const start = args.startDate ?? monthStartOffset(end, months);
  if (!civil(start) || start > end) bad('Selecciona un periodo válido dentro del corte de Gold.');
  if (monthCount(start, end) > maxMonths) {
    bad('El análisis de resultados mensuales admite hasta 24 meses calendario por consulta.');
  }

  const { rows } = await client.query(`WITH months AS (
      SELECT date_trunc('month', gs)::date AS month
      FROM generate_series(date_trunc('month', $2::date::timestamp), date_trunc('month', $3::date::timestamp), INTERVAL '1 month') AS gs
    ), monthly_sales AS (
      SELECT date_trunc('month', v.fecha::timestamp)::date AS month,
        SUM(v.importe_cop) AS sales_cop,
        COUNT(*)::int AS sales_count
      FROM dw.fact_ventas v
      WHERE v.revision = $1::bigint AND v.estado = 'confirmed' AND v.fecha BETWEEN $2::date AND $3::date
      GROUP BY 1
    ), monthly_purchases AS (
      SELECT date_trunc('month', c.fecha::timestamp)::date AS month,
        SUM(c.importe_cop) AS purchases_cop,
        COUNT(*)::int AS purchases_count
      FROM dw.fact_compras c
      WHERE c.revision = $1::bigint AND c.estado = 'confirmed' AND c.fecha BETWEEN $2::date AND $3::date
      GROUP BY 1
    ), costed_sales AS (
      SELECT date_trunc('month', v.fecha::timestamp)::date AS month,
        v.importe_cop,
        CASE WHEN COALESCE(p.cum_qty, 0) > 0 THEN p.cum_cop * v.cantidad / p.cum_qty ELSE NULL END AS est_cost
      FROM dw.fact_ventas v
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(c.importe_cop), 0) AS cum_cop, COALESCE(SUM(c.cantidad), 0) AS cum_qty
        FROM dw.fact_compras c
        WHERE c.revision = $1::bigint AND c.estado = 'confirmed'
          AND c.producto_id = v.producto_id AND c.fecha <= v.fecha
      ) p ON TRUE
      WHERE v.revision = $1::bigint AND v.estado = 'confirmed' AND v.fecha BETWEEN $2::date AND $3::date
    ), monthly_cost AS (
      SELECT month,
        SUM(est_cost) FILTER (WHERE est_cost IS NOT NULL) AS cost_cop,
        SUM(importe_cop - est_cost) FILTER (WHERE est_cost IS NOT NULL) AS profit_cop,
        SUM(importe_cop) FILTER (WHERE est_cost IS NOT NULL) AS covered_sales_cop,
        COUNT(*) FILTER (WHERE est_cost IS NOT NULL)::int AS costed_count,
        COUNT(*) FILTER (WHERE est_cost IS NULL)::int AS without_cost
      FROM costed_sales
      GROUP BY month
    )
    SELECT to_char(m.month, 'YYYY-MM') AS month,
      ROUND(COALESCE(s.sales_cop, 0), 2)::text AS sales_cop,
      ROUND(COALESCE(p.purchases_cop, 0), 2)::text AS purchases_cop,
      CASE WHEN COALESCE(s.sales_count, 0) = 0 THEN '0.00'
        WHEN COALESCE(c.costed_count, 0) = 0 THEN NULL
        ELSE ROUND(c.cost_cop, 2)::text END AS cost_cop,
      CASE WHEN COALESCE(s.sales_count, 0) = 0 THEN '0.00'
        WHEN COALESCE(c.costed_count, 0) = 0 THEN NULL
        ELSE ROUND(c.profit_cop, 2)::text END AS profit_cop,
      CASE WHEN COALESCE(s.sales_count, 0) = 0 THEN '0.00'
        ELSE ROUND(COALESCE(c.covered_sales_cop, 0), 2)::text END AS covered_sales_cop,
      CASE WHEN COALESCE(c.costed_count, 0) = 0 THEN NULL
        ELSE ROUND(100 * c.profit_cop / NULLIF(c.covered_sales_cop, 0), 2)::text END AS margin_pct,
      COALESCE(s.sales_count, 0) AS sales_count,
      COALESCE(p.purchases_count, 0) AS purchases_count,
      COALESCE(c.costed_count, 0) AS costed_count,
      COALESCE(c.without_cost, 0) AS without_cost
    FROM months m
    LEFT JOIN monthly_sales s USING (month)
    LEFT JOIN monthly_purchases p USING (month)
    LEFT JOIN monthly_cost c USING (month)
    ORDER BY m.month`, [meta.revision, start, end]);

  const detail = {
    asOf: end,
    source: meta.source,
    sources: ['dw.fact_ventas', 'dw.fact_compras'],
    period: { start, end },
    filters: args.startDate ? { startDate: start, asOf: end } : { asOf: end, months },
    evidenceCategory: 'profit',
    metric: 'Resultados mensuales estimados (COP)',
    href: '#reports',
    label: 'Informes',
  };

  const totalSalesCount = rows.reduce((sum, row) => sum + Number(row.sales_count), 0);
  const totalPurchasesCount = rows.reduce((sum, row) => sum + Number(row.purchases_count), 0);
  if (!totalSalesCount && !totalPurchasesCount) {
    return {
      ...detail,
      summary: `No hay ventas ni compras confirmadas entre ${interval({ start, end })} para calcular resultados mensuales.`,
      findings: [],
      limitations: ['El periodo solicitado no registra operaciones confirmadas en Gold.'],
      complete: false,
    };
  }

  const totalSales = rows.reduce((sum, row) => sum + Number(row.sales_cop), 0);
  const totalPurchases = rows.reduce((sum, row) => sum + Number(row.purchases_cop), 0);
  const hasCostBase = rows.some(row => Number(row.costed_count) > 0);
  const totalCost = hasCostBase ? rows.reduce((sum, row) => sum + Number(row.cost_cop ?? 0), 0) : null;
  const totalProfit = hasCostBase ? rows.reduce((sum, row) => sum + Number(row.profit_cop ?? 0), 0) : null;
  const totalCoveredSales = rows.reduce((sum, row) => sum + Number(row.covered_sales_cop ?? 0), 0);
  const totalWithoutCost = rows.reduce((sum, row) => sum + Number(row.without_cost), 0);
  const totalMargin = marginPercent(totalProfit, totalCoveredSales);

  const summary = hasCostBase
    ? `Resultados mensuales estimados del ${interval({ start, end })} (${rows.length} meses). `
      + `Ventas confirmadas ${money(totalSales.toFixed(2))}, compras confirmadas ${money(totalPurchases.toFixed(2))}, `
      + `costo estimado de ventas ${money(totalCost.toFixed(2))} y `
      + `${totalProfit < 0 ? 'pérdida bruta estimada' : 'ganancia bruta estimada'} de ${money(totalProfit.toFixed(2))}`
      + `${totalMargin == null ? '.' : ` (margen bruto estimado ${percent(totalMargin)} sobre ventas cubiertas).`}`
    : `Resultados mensuales del ${interval({ start, end })} (${rows.length} meses). `
      + `Ventas confirmadas ${money(totalSales.toFixed(2))} y compras confirmadas ${money(totalPurchases.toFixed(2))}. `
      + 'Sin compras previas por producto para estimar el costo de ventas.';

  const findings = [];
  const costedMonths = rows.filter(row => Number(row.costed_count) > 0 && row.profit_cop != null);
  if (costedMonths.length) {
    const best = [...costedMonths].sort((a, b) => Number(b.profit_cop) - Number(a.profit_cop) || a.month.localeCompare(b.month))[0];
    const worst = [...costedMonths].sort((a, b) => Number(a.profit_cop) - Number(b.profit_cop) || a.month.localeCompare(b.month))[0];
    findings.push(`Mayor ganancia bruta estimada: ${best.month} con ${money(best.profit_cop)} (ventas ${money(best.sales_cop)}, costo est. ${money(best.cost_cop)}).`);
    const lossMonths = costedMonths.filter(row => Number(row.profit_cop) < 0);
    if (lossMonths.length) {
      findings.push(`Meses con pérdida bruta estimada (${lossMonths.length}): ${lossMonths.map(row => `${row.month} (${money(row.profit_cop)})`).join(', ')}.`);
    } else if (worst.month !== best.month) {
      findings.push(`Menor resultado bruto estimado: ${worst.month} con ${money(worst.profit_cop)} (${percent(worst.margin_pct)}). No hubo meses con pérdida bruta estimada.`);
    } else {
      findings.push('No hubo meses con pérdida bruta estimada entre los periodos con cobertura de costo.');
    }
    if (costedMonths.length >= 2) {
      const prev = costedMonths.at(-2);
      const curr = costedMonths.at(-1);
      const delta = Number(curr.profit_cop) - Number(prev.profit_cop);
      findings.push(`Último tramo con cobertura (${curr.month} frente a ${prev.month}): el resultado bruto estimado pasó de ${money(prev.profit_cop)} a ${money(curr.profit_cop)} (${delta >= 0 ? '+' : ''}${money(delta.toFixed(2))}).`);
    }
  } else {
    const activeMonths = rows.filter(row => Number(row.sales_count) > 0 || Number(row.purchases_count) > 0);
    if (activeMonths.length) {
      const peakSales = [...activeMonths].sort((a, b) => Number(b.sales_cop) - Number(a.sales_cop))[0];
      findings.push(`Mayor facturación mensual: ${peakSales.month} con ${money(peakSales.sales_cop)} y compras de ${money(peakSales.purchases_cop)}.`);
    }
  }
  if (totalWithoutCost > 0) {
    findings.push(`${count(totalWithoutCost)} registros de venta no tienen compras confirmadas previas del producto y quedan excluidos del costo estimado.`);
  }

  const limitations = [
    'El costo estimado usa el promedio ponderado acumulado de compras confirmadas por producto hasta la fecha de cada venta, igual que el Panel e Informes.',
    'La ganancia o pérdida bruta estimada no equivale a utilidad neta contable: no incluye fletes, comisiones, devoluciones, impuestos ni gastos operativos.',
  ];
  if (totalWithoutCost > 0) {
    limitations.push('La cobertura de costo es parcial porque algunas ventas carecen de compras previas registradas para su producto.');
  }
  if (meta.source === 'synthetic') {
    limitations.push('Importes en COP con la TRM simulada guardada en cada operación.');
  }

  const labels = rows.map(row => row.month);
  const series = [
    { label: 'Ventas (COP)', values: rows.map(row => roundNumber(row.sales_cop)) },
    { label: 'Compras (COP)', values: rows.map(row => roundNumber(row.purchases_cop)) },
    ...(hasCostBase
      ? [
          { label: 'Costo estimado (COP)', values: rows.map(row => roundNumber(row.cost_cop)) },
          { label: 'Ganancia / pérdida bruta est. (COP)', values: rows.map(row => roundNumber(row.profit_cop)) },
        ]
      : [
          { label: 'Balance ventas menos compras (COP)', values: rows.map(row => roundNumber((Number(row.sales_cop) - Number(row.purchases_cop)).toFixed(2))) },
        ]),
  ];

  return {
    ...detail,
    summary,
    findings,
    limitations,
    complete: true,
    chart: {
      title: 'Resultados mensuales estimados (COP)',
      type: 'bar',
      unit: 'COP',
      labels,
      series,
    },
    rows: {
      headers: [
        'Mes',
        'Ventas (COP)',
        'Compras (COP)',
        'Costo estimado (COP)',
        'Ganancia / pérdida bruta est. (COP)',
        'Margen bruto est.',
      ],
      values: rows.map(row => [
        row.month,
        money(row.sales_cop),
        money(row.purchases_cop),
        row.cost_cop == null ? 'Sin costo base' : money(row.cost_cop),
        row.profit_cop == null ? 'Sin costo base' : money(row.profit_cop),
        row.margin_pct == null ? '—' : percent(row.margin_pct),
      ]),
    },
  };
}

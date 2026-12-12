import { civil } from './assistant-query.mjs';
import { count, formatDate, interval } from './assistant-agent-analytics-numbers.mjs';

const catalogSources = [
  { id:'sales', table:'fact_ventas', source:'dw.fact_ventas', label:'Ventas confirmadas', dateCol:'fecha',
    where:"revision = $1::bigint AND estado = 'confirmed'" },
  { id:'purchases', table:'fact_compras', source:'dw.fact_compras', label:'Compras confirmadas', dateCol:'fecha',
    where:"revision = $1::bigint AND estado = 'confirmed'" },
  { id:'stock', table:'fact_inventario', source:'dw.fact_inventario', label:'Conteos de inventario', dateCol:'fecha',
    where:'revision = $1::bigint AND eliminado_en IS NULL' },
  { id:'forecast', table:'pronostico_ventas', source:'dw.pronostico_ventas', label:'Pronósticos de ventas', dateCol:'semana_inicio',
    where:'revision = $1::bigint' },
  { id:'risk', table:'inferencias_cliente', source:'dw.inferencias_cliente', label:'Inferencias de riesgo y recompra', dateCol:'fecha_corte',
    where:'revision_modelo <= $1::bigint AND modelo = ANY($2::text[])' },
];

function fail(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}

function fullYear(start, end) {
  return start.slice(0,4) === end.slice(0,4) && start.endsWith('-01-01') && end.endsWith('-12-31')
    ? start.slice(0,4) : null;
}

function periodText(start, end) {
  const year = fullYear(start, end);
  return year ? `el año ${year} (${interval({ start, end })})` : `el periodo ${interval({ start, end })}`;
}

export async function analyzeDataCoverage(client, meta, access, args = {}) {
  const hasStart = Boolean(args.startDate);
  const hasEnd = Boolean(args.asOf);
  if (hasStart !== hasEnd) {
    fail('Indica ambas fechas (inicio y fin) para verificar la cobertura de un periodo.');
  }
  const hasRange = hasStart && hasEnd;
  if (hasRange && (!civil(args.startDate) || !civil(args.asOf) || args.startDate > args.asOf)) {
    fail('Selecciona un rango de fechas válido (inicio anterior o igual al fin).');
  }

  const allowed = catalogSources.filter(item => access.datasets?.has(item.id)
    && (item.id !== 'risk' || (access.riskModels?.length ?? 0) > 0));
  if (args.dataset && !allowed.some(item => item.id === args.dataset)) {
    fail('Tu rol no puede consultar ese conjunto de datos.', 403);
  }
  const selected = args.dataset ? allowed.filter(item => item.id === args.dataset) : allowed;
  if (!selected.length) {
    fail('Tu rol no tiene fuentes con fechas disponibles en Gold.', 403);
  }

  const { rows: existing } = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'dw' AND table_name = ANY($1::text[])",
    [selected.map(item => item.table)]
  );
  const present = new Set(existing.map(row => row.table_name));
  const targets = selected.filter(item => present.has(item.table));

  const detail = {
    asOf:meta.asOf,
    source:meta.source,
    sources:targets.map(item => item.source),
    evidenceCategory:'coverage',
    metric:'Cobertura de datos en Gold',
    href:'#reports',
    label:'Informes',
    filters:{
      ...(args.dataset ? { dataset:args.dataset } : {}),
      ...(hasRange ? { startDate:args.startDate, asOf:args.asOf } : {}),
    },
  };

  if (!targets.length) {
    return {
      ...detail,
      summary:'No hay tablas disponibles con cobertura temporal en las fuentes autorizadas.',
      findings:[],
      limitations:['Las fuentes consultadas no están inicializadas en este corte de Gold.'],
      complete:false,
    };
  }

  const entries = [];
  for (const target of targets) {
    const params = [meta.revision];
    if (target.id === 'risk') params.push(access.riskModels);
    const rangeExpr = hasRange
      ? (() => {
          params.push(args.startDate, args.asOf);
          const s = `$${params.length - 1}::date`;
          const e = `$${params.length}::date`;
          return `, COUNT(*) FILTER (WHERE ${target.dateCol} BETWEEN ${s} AND ${e})::int AS period_count`
            + `, to_char(MIN(${target.dateCol}) FILTER (WHERE ${target.dateCol} BETWEEN ${s} AND ${e}), 'YYYY-MM-DD') AS period_min`
            + `, to_char(MAX(${target.dateCol}) FILTER (WHERE ${target.dateCol} BETWEEN ${s} AND ${e}), 'YYYY-MM-DD') AS period_max`;
        })()
      : '';
    const { rows: [row] } = await client.query(
      `SELECT COUNT(*)::int AS total_count, to_char(MIN(${target.dateCol}), 'YYYY-MM-DD') AS min_date, `
      + `to_char(MAX(${target.dateCol}), 'YYYY-MM-DD') AS max_date${rangeExpr} `
      + `FROM ${target.source} WHERE ${target.where}`,
      params
    );
    entries.push({
      id:target.id,
      label:target.label,
      totalCount:Number(row?.total_count ?? 0),
      minDate:row?.min_date ?? null,
      maxDate:row?.max_date ?? null,
      periodCount:hasRange ? Number(row?.period_count ?? 0) : Number(row?.total_count ?? 0),
      periodMin:hasRange ? (row?.period_min ?? null) : (row?.min_date ?? null),
      periodMax:hasRange ? (row?.period_max ?? null) : (row?.max_date ?? null),
    });
  }

  const withAnyData = entries.filter(item => item.totalCount > 0 && item.minDate && item.maxDate);
  const globalMin = withAnyData.length ? withAnyData.map(item => item.minDate).sort()[0] : null;
  const globalMax = withAnyData.length ? withAnyData.map(item => item.maxDate).sort().at(-1) : null;
  const period = {
    start:hasRange ? args.startDate : (globalMin ?? meta.asOf),
    end:hasRange ? args.asOf : (globalMax ?? meta.asOf),
  };

  if (hasRange) {
    const label = periodText(args.startDate, args.asOf);
    const matching = entries.filter(item => item.periodCount > 0);
    const empty = entries.filter(item => item.periodCount === 0);
    const summary = matching.length
      ? `Sí, hay datos en Gold para ${label}: `
        + matching.map(item => `${item.label} (${count(item.periodCount)} registros del ${formatDate(item.periodMin)} al ${formatDate(item.periodMax)})`).join('; ')
        + `.${empty.length ? ` Sin registros en ese periodo: ${empty.map(item => item.label).join(', ')}.` : ''}`
        + ` Corte actual de Gold al ${formatDate(meta.asOf)}.`
      : `No hay registros en Gold para ${label} en las fuentes autorizadas.`
        + (globalMin && globalMax
          ? ` La cobertura disponible va del ${formatDate(globalMin)} al ${formatDate(globalMax)} (corte al ${formatDate(meta.asOf)}).`
          : ` Corte actual de Gold al ${formatDate(meta.asOf)}.`);
    const findings = matching.length
      ? matching.map(item => `${item.label}: ${count(item.periodCount)} registros en el periodo (${formatDate(item.periodMin)} a ${formatDate(item.periodMax)}).`)
      : [globalMin && globalMax
        ? `Cobertura total disponible en Gold: ${formatDate(globalMin)} a ${formatDate(globalMax)}.`
        : 'Las fuentes autorizadas no registran filas con fecha en este corte.'];
    return {
      ...detail,
      period,
      summary,
      rows:{
        headers:['Fuente','Registros en el periodo','Desde (periodo)','Hasta (periodo)','Cobertura total en Gold','Registros totales'],
        values:entries.map(item => [
          item.label,
          count(item.periodCount),
          item.periodMin ? formatDate(item.periodMin) : '—',
          item.periodMax ? formatDate(item.periodMax) : '—',
          item.minDate && item.maxDate ? `${formatDate(item.minDate)} a ${formatDate(item.maxDate)}` : 'Sin datos',
          count(item.totalCount),
        ]),
      },
      findings,
      limitations:[`La cobertura consultada refleja únicamente las fuentes Gold autorizadas para tu rol hasta el corte ${formatDate(meta.asOf)}.`],
      complete:true,
    };
  }

  const summary = withAnyData.length
    ? `Cobertura disponible en Gold del ${formatDate(globalMin)} al ${formatDate(globalMax)} (corte al ${formatDate(meta.asOf)}): `
      + withAnyData.map(item => `${item.label} (${count(item.totalCount)} registros, ${formatDate(item.minDate)} a ${formatDate(item.maxDate)})`).join('; ') + '.'
    : `No hay registros con fecha en las fuentes autorizadas al corte ${formatDate(meta.asOf)}.`;

  return {
    ...detail,
    period,
    summary,
    rows:{
      headers:['Fuente','Registros totales','Primera fecha','Última fecha'],
      values:entries.map(item => [
        item.label,
        count(item.totalCount),
        item.minDate ? formatDate(item.minDate) : '—',
        item.maxDate ? formatDate(item.maxDate) : '—',
      ]),
    },
    findings:withAnyData.length
      ? withAnyData.map(item => `${item.label}: ${count(item.totalCount)} registros desde ${formatDate(item.minDate)} hasta ${formatDate(item.maxDate)}.`)
      : ['Sin registros disponibles en las fuentes autorizadas para este corte.'],
    limitations:[`La cobertura consultada refleja únicamente las fuentes Gold autorizadas para tu rol hasta el corte ${formatDate(meta.asOf)}.`],
    complete:true,
  };
}

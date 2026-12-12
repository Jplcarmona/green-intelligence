import { canAccess, predictionModelsFor } from '../core/auth.mjs';
import { matchMentions } from './assistant-agent-entities.mjs';
import { mayReadCustomerActivity, queryCustomerActivity } from './assistant-customer-activity.mjs';
import { goldCatalog, queryGold } from './assistant-gold-analysis.mjs';
import { goldReadTools, goldToolSources } from './assistant-gold.mjs';
import { describePrediction, predictionFindings, shiftPredictionDate } from './assistant-prediction-evidence.mjs';
import { civil, normalize } from './assistant-query.mjs';
import { periodBounds, runAssistantTool } from './assistant-tools.mjs';
import { chart, count, formatDate, interval, money, percent } from './assistant-agent-analytics-numbers.mjs';
import { decomposeRevenue } from './assistant-agent-analytics-revenue.mjs';
import { analyzeProductFlow } from './assistant-agent-analytics-flow.mjs';
import { prioritizeCustomers } from './assistant-agent-analytics-priority.mjs';
import { analyzeMonthlyResults } from './assistant-agent-analytics-results.mjs';
import { analyzeDataCoverage } from './assistant-agent-analytics-coverage.mjs';
import { analyzeBusinessSummary } from './assistant-agent-analytics-summary.mjs';

function rate(numerator,denominator) {
  if (!denominator) return null;
  const divisor = BigInt(denominator);
  const hundredths = (BigInt(Math.abs(numerator))*10000n + divisor/2n)/divisor;
  return `${numerator < 0 ? '-' : ''}${hundredths/100n}.${String(hundredths%100n).padStart(2,'0')}`;
}
const metricUnit = metric => ['amount','average'].includes(metric) ? 'COP' : metric === 'buyers' ? 'compradores' : 'registros';
const selection = { sales:'dw.fact_ventas',purchases:'dw.fact_compras' };
const displayMetrics = { amount:'Importe (COP)',count:'Registros confirmados',average:'Importe promedio (COP)',buyers:'Compradores distintos' };
const groupFields = {
  product:['f.producto_id','p.nombre','Producto'], client:['f.cliente_id','c.nombre','Cliente'],
  city:["COALESCE(NULLIF(TRIM(c.ciudad),''),'Sin ciudad registrada')",null,'Ciudad'],
  segment:["COALESCE(NULLIF(TRIM(c.segmento),''),'Sin sector registrado')",null,'Sector'],
  supplier:["COALESCE(NULLIF(TRIM(f.proveedor),''),'Sin proveedor registrado')",null,'Proveedor'],
  month:["to_char(f.fecha,'YYYY-MM')",null,'Mes'],
  currency:['f.moneda',null,'Moneda'],
};
const filterFields = { product_id:'f.producto_id',client_id:'f.cliente_id',currency:'f.moneda',
  city:groupFields.city[0],segment:groupFields.segment[0],supplier:groupFields.supplier[0] };
const joins = {
  product:['LEFT JOIN dw.dim_producto p ON p.id=f.producto_id','dw.dim_producto'],
  client:['LEFT JOIN dw.dim_cliente c ON c.id=f.cliente_id','dw.dim_cliente'],
};
const joining = { product:'product',client:'client',city:'client',segment:'client' };

const object = (properties,required = []) => ({type:'object',properties,required,additionalProperties:false});
const choice = values => ({type:'string',enum:values});
const boundedString = (maxLength = 140) => ({type:'string',minLength:1,maxLength});
const date = {type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'};
const size = (minimum,maximum) => ({type:'integer',minimum,maximum});
const list = (items,minItems,maxItems) => ({type:'array',items,minItems,maxItems,uniqueItems:true});
const tool = (name,description,parameters) => ({type:'function',function:{name,description,parameters}});
const range = { asOf:date,startDate:date,previousAsOf:date,previousStartDate:date,period:choice(['month','year']) };
const dateRange = { asOf:date,startDate:date };

function valid(value,schema) {
  if (schema.anyOf) return schema.anyOf.some(item => valid(value,item));
  if (schema.type === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && schema.required.every(key => Object.hasOwn(value,key)) && Object.entries(value).every(([key,item]) =>
      Object.hasOwn(schema.properties,key) && valid(item,schema.properties[key]));
  if (schema.type === 'array') return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems
    && new Set(value.map(item => JSON.stringify(item))).size === value.length && value.every(item => valid(item,schema.items));
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'integer' || schema.type === 'number') return typeof value === 'number' && Number.isFinite(value)
    && (schema.type !== 'integer' || Number.isInteger(value)) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  return typeof value === 'string' && (schema.enum ? schema.enum.includes(value) : value.length <= (schema.maxLength ?? 140)
    && value.length >= (schema.minLength ?? 1) && !/[\u0000-\u001f\u007f]/u.test(value)
    && (schema.pattern !== date.pattern || Boolean(civil(value))));
}

function rejection(message,meta,details = {}) {
  return {summary:message,sources:[],asOf:meta?.asOf ?? null,source:meta?.source ?? null,
    limitations:[message],complete:false,...details};
}

function evidence(result,meta,details = {}) {
  return {summary:result.text,sources:result.sources ?? [],asOf:result.asOf ?? meta.asOf,source:result.source ?? meta.source,
    limitations:[], ...(result.rows ? {rows:result.rows} : {}), ...(result.href ? {href:result.href,label:result.label} : {}),...details};
}

function fail(message,status = 422) {
  throw Object.assign(new Error(message),{status});
}

function comparisonPeriods(args,meta) {
  const asOf = args.asOf ?? meta.asOf;
  if (!civil(asOf) || asOf > meta.asOf || (args.startDate && args.startDate > asOf)) fail('Selecciona un periodo actual válido dentro del corte de Gold.');
  const unit = args.period ?? 'month';
  const calendar = periodBounds(asOf,unit);
  const [current,defaultPrevious] = args.startDate && args.startDate !== calendar[0].start
    ? periodBounds(asOf,unit,args.startDate) : calendar;
  const previous = args.previousAsOf || args.previousStartDate
    ? {start:args.previousStartDate,end:args.previousAsOf} : defaultPrevious;
  if (!civil(previous?.start) || !civil(previous?.end) || previous.start > previous.end || previous.end >= current.start) {
    fail('Indica un periodo anterior completo que termine antes del inicio del periodo actual.');
  }
  return {current,previous};
}

function comparableFilters(dataset,filters = []) {
  const allowed = dataset.filters.map(item => item.id);
  if (filters.some(item => !Object.hasOwn(filterFields,item.field) || !allowed.includes(item.field) || !normalize(item.value))) {
    fail('Uno de los filtros no está permitido para este conjunto de datos.',403);
  }
  return filters;
}

function transactionScope(dataset,period,meta,filters,groupBy,{history = false} = {}) {
  const params = [meta.revision,period.current.start,period.current.end,period.previous.start,period.previous.end];
  const filterJoins = filters.map(item => joining[item.field]);
  const selectedJoins = [...new Set([joining[groupBy],...filterJoins].filter(Boolean))];
  const predicates = filters.map(item => {
    params.push(normalize(item.value));
    return `translate(lower(trim(${filterFields[item.field]})),'áéíóúüñ','aeiouun') = $${params.length}::text`;
  });
  const time = history ? 'f.fecha <= $3::date' : '((f.fecha BETWEEN $2::date AND $3::date) OR (f.fecha BETWEEN $4::date AND $5::date))';
  return {params,joins:selectedJoins.map(key => joins[key][0]).join(' '),sources:[selection[dataset.id],...selectedJoins.map(key => joins[key][1])],
    where:`f.revision = $1::bigint AND f.estado = 'confirmed'
      AND ${time}${predicates.length ? ' AND ' + predicates.join(' AND ') : ''}`};
}

function metricSql(metric,condition) {
  const expression = { amount:'SUM(importe_cop)',count:'COUNT(*)',average:'AVG(importe_cop)',buyers:'COUNT(DISTINCT buyer)' }[metric];
  const aggregate = `${expression} FILTER (WHERE ${condition})`;
  return metric === 'amount' ? `COALESCE(${aggregate},0)` : aggregate;
}

function formattedMetric(value,metric) {
  return ['amount','average'].includes(metric) ? money(value) : count(value);
}

function compareLimitations(period,metric,amountSource) {
  const limits = ['Las variaciones corresponden a los registros confirmados. Explican el aporte contable, sin identificar causa raíz.'];
  const length = ({start,end}) => Date.parse(end) - Date.parse(start);
  if (length(period.current) !== length(period.previous)) limits.push('Los periodos tienen distinta cantidad de días. Se comparan sus totales observados.');
  if (amountSource === 'synthetic' && ['amount','average'].includes(metric)) limits.push('Importes en COP con la TRM simulada guardada en cada operación.');
  return limits;
}

async function compareTransactions(client,meta,dataset,args) {
  const period = comparisonPeriods(args,meta);
  const metric = args.metric ?? 'amount';
  const groupBy = args.groupBy;
  if (!dataset.measures.some(item => item.id === metric) || !Object.hasOwn(displayMetrics,metric)) fail('La métrica no está permitida para esta comparación.',403);
  if (groupBy && (!Object.hasOwn(groupFields,groupBy) || !dataset.dimensions.some(item => item.id === groupBy))) {
    fail('El desglose no está permitido para esta comparación.',403);
  }
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,period,meta,filters,groupBy);
  const aggregates = `${metricSql(metric,'actual')} AS current, ${metricSql(metric,'NOT actual')} AS previous`;
  const [key,label,title] = groupFields[groupBy] ?? [];
  const groupLimit = args.limit ?? 10;
  const additive = metric === 'amount' || metric === 'count';
  const grouping = groupBy ? `, grouped AS (
        SELECT group_id, group_label, ${aggregates} FROM observed GROUP BY group_id, group_label
      ), changes AS (
        SELECT *, current - previous AS delta FROM grouped
      )` : '';
  const detailSelect = groupBy ? `, g.group_id, g.group_label, ROUND(g.previous::numeric,2)::text AS group_previous,
      ROUND(g.current::numeric,2)::text AS group_current, ROUND(g.delta::numeric,2)::text AS group_delta,
      ROUND(100 * g.delta::numeric / NULLIF(g.previous,0),2)::text AS group_rate,
      ${additive ? 'ROUND(100 * g.delta::numeric / NULLIF(t.current-t.previous,0),2)::text' : 'NULL::text'} AS contribution` : '';
  if (groupBy) scope.params.push(groupLimit + 1);
  const {rows} = await client.query(`WITH observed AS (
      SELECT f.importe_cop, ${dataset.id === 'sales' ? 'f.cliente_id' : "NULL::text"} AS buyer,
        f.fecha BETWEEN $2::date AND $3::date AS actual${groupBy ? `, ${key} AS group_id, ${label ?? key} AS group_label` : ''}
      FROM ${selection[dataset.id]} f ${scope.joins} WHERE ${scope.where}
    ), overall AS (
      SELECT ${aggregates}, COUNT(*) FILTER (WHERE actual) AS current_rows,
        COUNT(*) FILTER (WHERE NOT actual) AS previous_rows FROM observed
    )${grouping}
    SELECT ROUND(t.previous::numeric,2)::text AS previous, ROUND(t.current::numeric,2)::text AS current,
      ROUND((t.current-t.previous)::numeric,2)::text AS delta,
      ROUND(100 * (t.current-t.previous)::numeric / NULLIF(t.previous,0),2)::text AS rate,
      t.current_rows::text,t.previous_rows::text${detailSelect}
    FROM overall t${groupBy ? ` LEFT JOIN changes g ON true
      ORDER BY CASE WHEN t.current<t.previous THEN g.delta WHEN t.current>t.previous THEN -g.delta ELSE -ABS(g.delta) END NULLS LAST,
        g.group_label,g.group_id LIMIT $${scope.params.length}::integer` : ''}`,scope.params);
  const first = rows[0];
  const category = groupBy === 'product' ? 'products' : groupBy === 'city' ? 'cities' : 'comparison';
  const limits = compareLimitations(period,metric,meta.source);
  const details = {sources:scope.sources,asOf:period.current.end,period,filters,metric:displayMetrics[metric],evidenceCategory:category};
  if (!first || (!Number(first.current_rows) && !Number(first.previous_rows))) {
    return rejection('No hay registros confirmados para esos periodos y filtros.',meta,details);
  }
  const observedBoth = Number(first.current_rows) > 0 && Number(first.previous_rows) > 0;
  if (!observedBoth) limits.push('Un periodo carece de registros confirmados para esos filtros. El resultado describe solo lo registrado.');
  if (first.rate == null) limits.push('La variación porcentual es indefinida cuando la base es cero o no está disponible.');
  const render = value => formattedMetric(value,metric);
  const summary = `${displayMetrics[metric]} de ${dataset.id === 'sales' ? 'ventas' : 'compras'} del ${interval(period.current)} frente al ${interval(period.previous)}. `
    + `Pasó de ${render(first.previous)} a ${render(first.current)}. Diferencia ${render(first.delta)} y variación ${percent(first.rate)}.`;
  const groups = rows.filter(row => row.group_id != null).slice(0,groupLimit);
  const table = groupBy ? {headers:[title,'Periodo anterior','Periodo actual','Diferencia','Variación',...(additive ? ['Aporte a la variación neta'] : [])],
    values:groups.map(row => [row.group_label ?? row.group_id,render(row.group_previous),render(row.group_current),render(row.group_delta),percent(row.group_rate),
      ...(additive ? [percent(row.contribution)] : [])])}
    : {headers:['Indicador','Periodo anterior','Periodo actual','Diferencia','Variación'],
      values:[[displayMetrics[metric],render(first.previous),render(first.current),render(first.delta),percent(first.rate)]]};
  const leading = groups.find(row => row.group_delta != null && Number(row.group_delta) !== 0);
  if (rows.length > groupLimit) limits.push(`El desglose se limita a los primeros ${groupLimit} grupos ordenados por su variación.`);
  const visual = groupBy ? chart(`Variación por ${title.toLowerCase()}`,'bar',metricUnit(metric),groups.map(row => row.group_label ?? row.group_id),
    displayMetrics[metric],groups.map(row => row.group_delta)) : chart('Comparación de periodos','bar',metricUnit(metric),
    [interval(period.previous),interval(period.current)],displayMetrics[metric],[first.previous,first.current]);
  return evidence({text:summary,rows:table,href:'#reports',label:'Informes'},meta,{...details,limitations:limits,
    complete:observedBoth && first.delta != null,...visual,
    findings:leading ? [`${leading.group_label ?? leading.group_id} varió ${render(leading.group_delta)}${leading.contribution == null ? '' : ` y aportó ${percent(leading.contribution)} de la variación neta`}.`] : []});
}

async function compareBuyers(client,meta,dataset,args) {
  const period = comparisonPeriods(args,meta);
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,period,meta,filters);
  const {rows:[result]} = await client.query(`WITH cohort AS (
      SELECT f.cliente_id, BOOL_OR(f.fecha BETWEEN $2::date AND $3::date) AS actual,
        BOOL_OR(f.fecha BETWEEN $4::date AND $5::date) AS previo
      FROM dw.fact_ventas f ${scope.joins} WHERE ${scope.where} GROUP BY f.cliente_id
    ), counts AS (
      SELECT COUNT(*) FILTER (WHERE actual) AS actual, COUNT(*) FILTER (WHERE previo) AS previo,
        COUNT(*) FILTER (WHERE actual AND previo) AS shared,
        COUNT(*) FILTER (WHERE actual AND NOT previo) AS current_only,
        COUNT(*) FILTER (WHERE previo AND NOT actual) AS previous_only FROM cohort
    ) SELECT *, actual-previo AS delta, ROUND(100 * (actual-previo)::numeric / NULLIF(previo,0),2)::text AS change,
      ROUND(100 * shared::numeric / NULLIF(previo,0),2)::text AS retention FROM counts`,scope.params);
  const details = {asOf:period.current.end,period,filters,sources:scope.sources,evidenceCategory:'buyers',metric:'Cohortes de compradores'};
  if (!result || (!Number(result.actual) && !Number(result.previo))) return rejection('No hay compradores con ventas confirmadas para esos periodos y filtros.',meta,details);
  const findings = [
    `Compradores distintos: ${count(result.previo)} en el periodo anterior y ${count(result.actual)} en el actual; cambio de ${percent(result.change)}.`,
    `${count(result.shared)} compraron en ambos periodos. La retención de compradores fue ${percent(result.retention)}.`,
    `${count(result.previous_only)} compradores del periodo anterior estuvieron ausentes en el actual. ${count(result.current_only)} compradores compraron solo en el periodo actual de la comparación.`,
  ];
  const observedBoth = Number(result.actual) > 0 && Number(result.previo) > 0;
  return evidence({text:`Cohortes de compradores confirmados del ${interval(period.current)} frente al ${interval(period.previous)}. ${findings.join(' ')}`,
    rows:{headers:['Indicador','Valor'],values:[['Compradores periodo anterior',count(result.previo)],['Compradores periodo actual',count(result.actual)],
      ['Compradores en ambos periodos',count(result.shared)],['Solo periodo anterior',count(result.previous_only)],['Solo periodo actual',count(result.current_only)],
      ['Diferencia de compradores',count(result.delta)],['Variación de compradores',percent(result.change)],['Retención de compradores',percent(result.retention)]]},
    href:'#reports',label:'Informes'},meta,{...details,findings,complete:observedBoth,limitations:[...compareLimitations(period,'buyers',meta.source),
    ...(!observedBoth ? ['Un periodo carece de compradores confirmados para esos filtros. La cobertura del periodo requiere verificación.'] : []),
    'Se cuenta un cliente por periodo. La retención divide compradores en ambos periodos por compradores del periodo anterior.',
    'La ausencia en un periodo describe comportamiento observado. Una presencia solo en el periodo actual no confirma un cliente nuevo.']});
}

const reactivationLabels = {
  continuous:'Compra en ambos periodos',returning:'Retoma compra',first_observed:'Primera compra observada',
};

async function reactivation(client,meta,dataset,args) {
  const period = comparisonPeriods(args,meta);
  const adjacent = shiftPredictionDate(period.current.start,-1);
  if (!args.previousStartDate) period.previous.end = adjacent;
  if (!civil(adjacent) || period.previous.end !== adjacent) fail('La reactivación requiere periodos consecutivos para delimitar la ausencia anterior.');
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,period,meta,filters,undefined,{history:true});
  const limit = args.limit ?? 10;
  const mode = args.mode ?? 'all';
  scope.params.push(mode,limit + 1);
  const {rows} = await client.query(`WITH purchases AS (
      SELECT f.cliente_id,MIN(f.fecha) AS first_purchase,
        MAX(f.fecha) FILTER (WHERE f.fecha < $2::date) AS last_before,
        MAX(f.fecha) FILTER (WHERE f.fecha BETWEEN $4::date AND $5::date) AS last_previous,
        MAX(f.fecha) FILTER (WHERE f.fecha BETWEEN $2::date AND $3::date) AS last_current
      FROM dw.fact_ventas f ${scope.joins} WHERE ${scope.where} GROUP BY f.cliente_id
    ), classified AS (
      SELECT *, CASE WHEN last_previous IS NOT NULL THEN 'continuous'
        WHEN last_before IS NOT NULL THEN 'returning' ELSE 'first_observed' END AS classification
      FROM purchases WHERE last_current IS NOT NULL
    ), base AS (
      SELECT to_char(MIN(first_purchase),'YYYY-MM-DD') AS history_start,COUNT(last_previous) AS previous_buyers FROM purchases
    ), totals AS (
      SELECT COUNT(*) AS current_buyers,COUNT(*) FILTER (WHERE classification='continuous') AS continuous,
        COUNT(*) FILTER (WHERE classification='returning') AS returning,
        COUNT(*) FILTER (WHERE classification='first_observed') AS first_observed FROM classified
    ) SELECT base.*,totals.*,chosen.cliente_id,COALESCE(c.nombre,chosen.cliente_id) AS customer,chosen.classification,
      to_char(chosen.first_purchase,'YYYY-MM-DD') AS first_purchase,to_char(chosen.last_before,'YYYY-MM-DD') AS last_before,
      to_char(chosen.last_current,'YYYY-MM-DD') AS last_current
    FROM base CROSS JOIN totals LEFT JOIN LATERAL (
        SELECT * FROM classified WHERE $${scope.params.length - 1}::text='all' OR classification=$${scope.params.length - 1}::text
        ORDER BY classification,last_current DESC,cliente_id LIMIT $${scope.params.length}::integer
      ) chosen ON TRUE LEFT JOIN dw.dim_cliente c ON c.id=chosen.cliente_id
    ORDER BY chosen.classification,chosen.last_current DESC,chosen.cliente_id`,scope.params);
  const first = rows[0];
  const details = {asOf:period.current.end,period,filters,sources:[...new Set([...scope.sources,'dw.dim_cliente'])],
    evidenceCategory:'buyers',metric:'Reactivación histórica de compradores'};
  if (!Number(first?.current_buyers)) return rejection('No hay compradores confirmados en el periodo actual para clasificar.',meta,details);
  const counts = Object.keys(reactivationLabels).map(key => Number(first[key]));
  const current = count(first.current_buyers);
  const findings = [`Entre ${current} compradores del periodo actual, ${count(first.continuous)} compraron en ambos periodos, ${count(first.returning)} retomaron una compra y ${count(first.first_observed)} tienen su primera compra observada.`,
    `Historial confirmado con esos filtros desde ${formatDate(first.history_start)}. ${count(first.previous_buyers)} compradores en el periodo anterior.`];
  const limitations = ['Retoma compra significa que hubo una compra antes del periodo anterior, ausencia durante ese periodo y compra en el actual.',
    'Primera compra observada se limita al historial y filtros disponibles. No confirma un alta, la primera relación comercial ni reactivación causal.'];
  const covered = Number(first.previous_buyers) > 0 || first.history_start < period.previous.start;
  if (!covered) limitations.push('No se observan compras en el periodo anterior ni antes. La cobertura histórica requiere verificación.');
  if (rows.length > limit) limitations.push(`Se muestran las primeras ${limit} filas de la selección. Los conteos cubren la cohorte completa.`);
  return evidence({text:`Reactivación observada del ${interval(period.current)} frente al ${interval(period.previous)}. ${findings[0]}`,
    href:'#clients',label:'Clientes',rows:{headers:['Código','Cliente','Clasificación','Primera compra observada','Última compra anterior','Última compra actual'],
      values:rows.filter(row => row.cliente_id != null).slice(0,limit).map(row => [row.cliente_id,row.customer,reactivationLabels[row.classification],
        formatDate(row.first_purchase),row.last_before ? formatDate(row.last_before) : '—',formatDate(row.last_current)])}},meta,
    {...details,findings,limitations,complete:covered,...chart('Compradores según historial observado','bar','compradores',
      Object.values(reactivationLabels),'Compradores',counts)});
}

async function compareRisk(client,meta,args) {
  const period = comparisonPeriods(args,meta);
  const {previous,current} = period;
  const {rows} = await client.query(`WITH latest AS (
      SELECT DISTINCT ON (i.fecha_corte,i.cliente_id) i.fecha_corte,i.version,i.probabilidad,i.inferido_en,i.fecha_objetivo
      FROM dw.inferencias_cliente i WHERE i.modelo='churn-forecast' AND i.revision_modelo <= $1::bigint
        AND i.fecha_corte IN ($2::date,$3::date)
      ORDER BY i.fecha_corte,i.cliente_id,i.fecha_corte_modelo DESC,i.revision_modelo DESC,i.inferido_en DESC,i.huella_compras DESC
    ) SELECT fecha_corte::text AS cutoff,MIN(version) AS version,COUNT(DISTINCT version)::int AS versions,
      COUNT(probabilidad)::int AS scored,COUNT(*) FILTER (WHERE CASE WHEN $5::boolean
        THEN probabilidad*100 > $4::numeric ELSE probabilidad*100 >= $4::numeric END)::int AS at_risk,
      MAX(inferido_en) AS generated_at,MIN(fecha_objetivo-fecha_corte) FILTER (WHERE probabilidad IS NOT NULL) AS min_days,
      MAX(fecha_objetivo-fecha_corte) FILTER (WHERE probabilidad IS NOT NULL) AS max_days
      FROM latest GROUP BY fecha_corte ORDER BY fecha_corte`,[meta.revision,previous.end,current.end,args.threshold,args.strictThreshold === true]);
  const details = {asOf:current.end,period,sources:['dw.inferencias_cliente'],metric:'Clientes con riesgo de inactividad',evidenceCategory:'risk',
    filters:{threshold:args.threshold,...(args.strictThreshold?{strictThreshold:true}:{})}};
  const [from,to] = rows;
  if (!from?.scored || !to?.scored || from.cutoff !== previous.end || to.cutoff !== current.end ||
      from.versions !== 1 || to.versions !== 1 || from.version !== to.version) {
    return rejection(`Gold requiere dos cortes con probabilidades del mismo modelo y versión para comparar riesgo al ${formatDate(previous.end)} y ${formatDate(current.end)}.`,meta,details);
  }
  const delta = to.at_risk - from.at_risk;
  const change = percent(rate(delta,from.at_risk));
  const fraction = row => percent(rate(row.at_risk,row.scored));
  const findings = [`Clientes sobre el umbral: ${count(from.at_risk)} en el corte anterior, ${count(to.at_risk)} en el actual; variación ${change}.`];
  const predictionMetadata = rows.map(row => describePrediction({model:'churn-forecast',version:row.version,savedAsOf:row.cutoff,
    generatedAt:row.generated_at,minimumDays:row.min_days,maximumDays:row.max_days,scored:row.scored},row.cutoff)).filter(Boolean);
  return evidence({text:`Riesgo de inactividad al ${formatDate(previous.end)} y ${formatDate(current.end)} con ${args.strictThreshold ? 'probabilidad estrictamente mayor a' : 'umbral de'} ${percent(args.threshold)}. ${findings[0]}`,
    href:'#predictions',label:'Predicciones guardadas',rows:{headers:['Corte','Modelo y versión','Última generación UTC','Horizonte en días',
      'Clientes con probabilidad','Clientes sobre el umbral','Proporción entre evaluados'],values:rows.map(row => [formatDate(row.cutoff),
      'Inactividad comercial · ' + row.version,row.generated_at ? new Date(row.generated_at).toISOString() : '—',
      row.min_days == null ? '—' : `${row.min_days}–${row.max_days}`,count(row.scored),count(row.at_risk),fraction(row)])}},meta,{...details,findings,predictionMetadata,
    ...chart('Clientes sobre el umbral de riesgo','bar','clientes',rows.map(row => row.cutoff),'Clientes sobre el umbral',rows.map(row => row.at_risk)),
    limitations:['Este es un recuento de predicciones guardadas sobre un umbral indicado. La cobertura puede variar entre cortes.',
      'Los horizontes son individuales. El riesgo estimado describe inactividad comercial y no confirma abandono.',
      'Esta consulta no cruza clientes en riesgo con los compradores ausentes del periodo.']});
}

function closedMonths(asOf,months) {
  const [year,month,day] = asOf.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year,month,0)).getUTCDate();
  const endMonth = day === lastDay ? month : month - 1;
  const iso = value => value.toISOString().slice(0,10);
  return {start:iso(new Date(Date.UTC(year,endMonth - months,1))),end:iso(new Date(Date.UTC(year,endMonth,0)))};
}

function trendFindings(rows,metric) {
  const transitions = rows.flatMap((row,index) => row.delta == null ? [] : [{row,index}]);
  const largest = [...transitions].sort((a,b) => Number(a.row.magnitude_rank) - Number(b.row.magnitude_rank));
  const highlighted = transitions.length <= 3 ? transitions : [...new Set([transitions.at(-1),...largest])].slice(0,3)
    .sort((a,b) => a.index - b.index);
  if (!highlighted.length) {
    const observed = rows.findLast(row => row.value != null);
    return [`En ${observed.month} se observaron ${formattedMetric(observed.value,metric)}. No hay meses consecutivos con datos para calcular el cambio.`];
  }
  return highlighted.map(({row,index}) => {
    const previous = rows[index - 1];
    const direction = row.direction > 0 ? 'subió' : row.direction < 0 ? 'bajó' : 'se mantuvo';
    const amount = formattedMetric(row.delta,metric);
    const delta = metric === 'amount' && row.direction && Number(row.delta) === 0 ? 'cambio inferior a 0,01 COP en valor absoluto'
      : `cambio ${row.direction > 0 ? '+' : ''}${amount}`;
    const relative = row.change == null ? 'porcentaje no calculable con base cero' : percent(row.change);
    const leading = Number(row.magnitude_rank) === 1 ? 'Mayor variación absoluta: ' : '';
    return `${leading}${row.month} frente a ${previous.month}: ${direction} de ${formattedMetric(previous.value,metric)} a ${formattedMetric(row.value,metric)} (${delta}, ${relative}).`;
  });
}

async function trend(client,meta,dataset,args) {
  const asOf = args.asOf ?? meta.asOf;
  if (!civil(asOf) || asOf > meta.asOf) fail('Selecciona una fecha válida dentro del corte de Gold.');
  const months = args.months ?? 6;
  const period = closedMonths(asOf,months);
  if (!civil(period.start)) fail('El rango de meses completos está fuera de las fechas admitidas.');
  const metric = args.metric ?? 'amount';
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,{current:period,previous:period},meta,filters);
  const sqlMetric = metric === 'amount' ? 'SUM(f.importe_cop)' : 'COUNT(*)::numeric';
  scope.params.push(months - 1);
  const {rows} = await client.query(`WITH calendar AS (
      SELECT day::date AS month FROM generate_series($2::date,$3::date,INTERVAL '1 month') dates(day)
    ), observed AS (
      SELECT date_trunc('month',f.fecha::timestamp)::date AS month,${sqlMetric} AS value
      FROM ${selection[dataset.id]} f ${scope.joins} WHERE ${scope.where} GROUP BY 1
    ), monthly AS (
      SELECT calendar.month,observed.value,LAG(observed.value) OVER (ORDER BY calendar.month) AS previous
      FROM calendar LEFT JOIN observed USING (month)
    ), baseline AS (
      SELECT COUNT(value) AS observations, AVG(value) AS mean, STDDEV_SAMP(value) AS deviation
      FROM monthly WHERE month < date_trunc('month',$3::date::timestamp)::date
    ) SELECT to_char(month,'YYYY-MM') AS month, ROUND(value,2)::text AS value,
      ROUND(value-previous,2)::text AS delta, SIGN(value-previous)::int AS direction,
      ROW_NUMBER() OVER (ORDER BY ABS(value-previous) DESC NULLS LAST,month DESC) AS magnitude_rank,
      ROUND(100*(value-previous)/NULLIF(previous,0),2)::text AS change,
      CASE WHEN month = date_trunc('month',$3::date::timestamp)::date AND value IS NOT NULL
        AND baseline.observations >= 3 AND baseline.observations = $${scope.params.length}::integer AND baseline.deviation > 0
      THEN ABS(value-baseline.mean) > 2 * baseline.deviation ELSE NULL END AS unusual
    FROM monthly CROSS JOIN baseline ORDER BY month`,scope.params);
  const details = {asOf:period.end,source:meta.source,sources:scope.sources,period,filters,
    metric:displayMetrics[metric],evidenceCategory:'trend'};
  if (!rows.some(row => row.value != null)) return rejection('El rango no contiene meses con registros confirmados para esos filtros.',meta,details);
  const latest = rows.at(-1);
  const missing = rows.filter(row => row.value == null).length;
  const summary = `Tendencia de ${displayMetrics[metric]} de ${dataset.id === 'sales' ? 'ventas' : 'compras'} en ${months} meses completos del ${interval(period)}.`;
  const findings = trendFindings(rows,metric);
  if (latest.unusual === true) findings.push('El último mes mostró una señal atípica frente a la serie anterior seleccionada.');
  if (latest.unusual === false) findings.push('La regla aplicada no detectó una señal atípica en el último mes.');
  const limitations = ['Se comparan meses calendario cerrados. La variación intermensual requiere un valor anterior distinto de cero.',
    'La señal atípica es descriptiva. Compara el último mes con la media de los meses anteriores, con un umbral de dos desviaciones estándar muestrales.'];
  if (missing) limitations.push('Un mes sin registros confirmados se marca sin datos. Una serie con huecos no permite evaluar la señal atípica.');
  else if (months < 4) limitations.push('La evaluación de señales atípicas requiere al menos tres meses anteriores observados.');
  else if (latest.unusual == null) limitations.push('La serie anterior no presenta dispersión suficiente para evaluar una señal atípica con esta regla.');
  if (meta.source === 'synthetic' && metric === 'amount') limitations.push('Importes en COP con la TRM simulada guardada en cada operación.');
  return evidence({text:[summary,...findings].join(' '),href:'#reports',label:'Informes',rows:{headers:['Mes',displayMetrics[metric],'Variación frente al mes anterior'],
    values:rows.map(row => [row.month,row.value == null ? 'Sin datos' : formattedMetric(row.value,metric),percent(row.change)])}},meta,
    {...details,limitations,findings,complete:missing === 0 || args.showGaps === true,...chart('Tendencia de meses completos','line',metricUnit(metric),
      rows.map(row => row.month),displayMetrics[metric],rows.map(row => row.value))});
}

async function concentration(client,meta,dataset,args) {
  const asOf = args.asOf ?? meta.asOf;
  const start = args.startDate ?? asOf.slice(0,7) + '-01';
  if (!civil(asOf) || !civil(start) || asOf > meta.asOf || start > asOf) fail('Selecciona un periodo válido dentro del corte de Gold.');
  if (!dataset.dimensions.some(item => item.id === args.groupBy)) fail('El desglose de concentración requiere otro permiso.',403);
  if (args.months) {
    if (args.startDate) fail('Para concentración mensual elige cantidad de meses completos o un rango.');
    return concentrationHistory(client,meta,dataset,args,asOf);
  }
  const period = {start,end:asOf};
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,{current:period,previous:period},meta,filters,args.groupBy);
  const [key,label,title] = groupFields[args.groupBy];
  const limit = args.limit ?? 10;
  scope.params.push(limit + 1);
  const {rows} = await client.query(`WITH groups AS (
      SELECT ${key} AS group_id, ${label ?? key} AS group_label, SUM(f.importe_cop) AS amount
      FROM ${selection[dataset.id]} f ${scope.joins} WHERE ${scope.where} GROUP BY group_id,group_label
    ), shares AS (
      SELECT *, SUM(amount) OVER () AS total, SUM(amount) OVER (ORDER BY amount DESC,group_label,group_id ROWS UNBOUNDED PRECEDING) AS accumulated
      FROM groups
    ) SELECT group_id,group_label,ROUND(amount,2)::text AS amount,
      ROUND(100*amount / NULLIF(total,0),2)::text AS share, ROUND(100*accumulated / NULLIF(total,0),2)::text AS cumulative
      FROM shares ORDER BY shares.amount DESC,group_label,group_id LIMIT $${scope.params.length}::integer`,scope.params);
  const details = {sources:scope.sources,asOf,period,filters,metric:'Concentración por importe en COP',evidenceCategory:'concentration'};
  if (!rows.length || rows[0].share == null) return rejection('El periodo consultado carece de un importe positivo para medir concentración.',meta,details);
  const shown = rows.slice(0,limit);
  const summary = `Concentración de ${dataset.id === 'sales' ? 'ventas' : 'compras'} del ${interval(period)}. El primer grupo, ${rows[0].group_label ?? rows[0].group_id}, representa ${percent(rows[0].share)} del importe total. `
    + `Los ${shown.length} grupos mostrados acumulan ${percent(shown.at(-1).cumulative)}.`;
  const top = Number(rows[0].share), topFive = Number(shown[Math.min(shown.length,5)-1].cumulative);
  const elevated = top >= 20 || shown.length >= 5 && topFive >= 50;
  const dependence = elevated
    ? 'La participación indica exposición al riesgo de que un grupo importante reduzca compras.'
    : shown.length >= 5 || rows.length <= limit
      ? 'La participación observada queda por debajo del criterio exploratorio de riesgo de concentración.'
      : 'El límite de la consulta impide evaluar el componente de cinco grupos del criterio de concentración.';
  const evenlyDistributed=shown.length>1 && shown.every(row=>row.amount===shown[0].amount);
  return evidence({text:summary,
    href:'#reports',label:'Informes',rows:{headers:[title,'Importe (COP)','Participación','Participación acumulada'],
      values:shown.map(row => [row.group_label ?? row.group_id,money(row.amount),percent(row.share),percent(row.cumulative)])}},meta,{...details,
    findings:[...(evenlyDistributed ? ['El importe se repartió en cuotas iguales entre los grupos mostrados.'] : []),dependence],
    limitations:['Criterio exploratorio de riesgo de concentración: 20 % en el grupo principal o 50 % acumulado en cinco grupos. El negocio puede definir sus propios límites.',
      'La participación se calcula sobre todos los registros confirmados del periodo y filtro.',
      ...(rows.length > limit ? [`Se muestran los primeros ${limit} grupos. La última participación mostrada puede ser menor a 100 %.`] : [])]});
}

async function concentrationHistory(client,meta,dataset,args,asOf) {
  const period = closedMonths(asOf,args.months);
  if (!civil(period.start)) fail('El rango de meses completos está fuera de las fechas admitidas.');
  const limit = args.limit ?? 10;
  const filters = comparableFilters(dataset,args.filters);
  const scope = transactionScope(dataset,{current:period,previous:period},meta,filters,args.groupBy);
  const [key,,title] = groupFields[args.groupBy];
  scope.params.push(limit);
  const {rows} = await client.query(`WITH calendar AS (
      SELECT day::date AS month FROM generate_series($2::date,$3::date,INTERVAL '1 month') dates(day)
    ), groups AS (
      SELECT date_trunc('month',f.fecha::timestamp)::date AS month,${key} AS group_id,SUM(f.importe_cop) AS amount
      FROM ${selection[dataset.id]} f ${scope.joins} WHERE ${scope.where} GROUP BY month,group_id
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER (PARTITION BY month ORDER BY amount DESC,group_id) AS position FROM groups
    ), shares AS (
      SELECT month,COUNT(*) AS groups,ROUND(100*SUM(amount) FILTER (WHERE position=1) / NULLIF(SUM(amount),0),2) AS first_share,
        ROUND(100*SUM(amount) FILTER (WHERE position<=$${scope.params.length}::integer) / NULLIF(SUM(amount),0),2) AS top_share
      FROM ranked GROUP BY month
    ) SELECT to_char(calendar.month,'YYYY-MM') AS month,shares.groups,
      first_share::text,top_share::text FROM calendar LEFT JOIN shares USING (month) ORDER BY calendar.month`,scope.params);
  const observed = rows.filter(row => row.top_share != null);
  const details = {sources:scope.sources,asOf:period.end,period,filters,metric:`Concentración Top ${limit} por importe en COP`,evidenceCategory:'concentration'};
  if (!observed.length) return rejection('El rango no tiene meses con importe positivo para medir concentración.',meta,details);
  const last = observed.at(-1);
  return evidence({text:`Evolución de la concentración por ${title.toLowerCase()} en meses completos. En ${last.month}, los primeros ${limit} grupos disponibles acumularon ${percent(last.top_share)}.`,
    href:'#reports',label:'Informes',rows:{headers:['Mes','Grupos','Primer grupo',`Top ${limit} acumulado`],
      values:rows.map(row => [row.month,count(row.groups),percent(row.first_share),percent(row.top_share)])}},meta,{...details,
    complete:observed.length === rows.length,limitations:['El denominador es el importe confirmado de cada mes. Los grupos se ordenan por importe dentro de cada mes y pueden cambiar.',
      ...(observed.length < rows.length ? ['Los meses sin importe positivo se muestran sin participación calculable.'] : [])],
    ...chart('Evolución de la concentración','line','%',rows.map(row => row.month),`Top ${limit}`,rows.map(row => row.top_share))});
}

const union = (datasets,property) => [...new Set(datasets.flatMap(dataset => dataset[property].map(item => item.id)))];

function schemaForGold(datasets,limits) {
  const measures = union(datasets,'measures');
  const dimensions = union(datasets,'dimensions');
  const operators = [...new Set(datasets.flatMap(dataset => dataset.filters.flatMap(item => item.ops)))];
  return object({ ...dateRange,
    dataset:choice(datasets.map(item => item.id)),measures:list(choice(measures),1,limits.measures),
    dimensions:list(choice(dimensions),0,limits.dimensions),
    filters:list(object({field:choice(union(datasets,'filters')),op:choice(operators),
      value:{anyOf:[boundedString(),{type:'number'},{type:'boolean'}]}},['field','op','value']),0,limits.filters),
    orderBy:choice([...new Set([...measures,...dimensions])]),order:choice(['asc','desc']),limit:size(1,limits.rows),
  },['dataset','measures']);
}

function schemaForTransactions(datasets,dimensions) {
  return {
    ...range,dataset:choice(datasets.map(item => item.id)),
    ...(dimensions.length ? {groupBy:choice(dimensions)} : {}),
    filters:list(object({field:choice(union(datasets,'filters').filter(id => Object.hasOwn(filterFields,id))),
      op:choice(['eq']),value:boundedString()},['field','op','value']),0,6),limit:size(1,50),
  };
}

function goldEvidence(result,meta,args) {
  const forecast = result.context?.forecastCutoff;
  const snapshot = result.context?.savedCutoff;
  const limitations = [];
  if (args.dataset === 'forecast') limitations.push('Pronóstico guardado del corte mostrado. Las filas se refieren a semanas, no a ventas observadas.');
  if (args.dataset === 'risk') limitations.push('Inferencias guardadas con cobertura parcial. Los resultados son estimaciones de un modelo.');
  if (args.dataset === 'stock') limitations.push('Un saldo negativo indica un faltante en los registros. La constatación física requiere un conteo.');
  if (!result.rows?.values?.length) limitations.push('La consulta no obtuvo registros para esa combinación.');
  return evidence(result,meta,{limitations,metric:args.measures.join(', '),filters:args.filters ?? [],
    ...(result.chartFrame ? {chartFrame:result.chartFrame} : {}),
    ...(result.predictionMetadata ? {predictionMetadata:result.predictionMetadata,findings:predictionFindings(result.predictionMetadata)} : {}),
    period:{start:result.startDate ?? null,end:result.asOf,...(forecast ? {forecastCutoff:forecast} : {}),...(snapshot ? {savedCutoff:snapshot} : {})},
    ...(args.dataset === 'risk' ? {evidenceCategory:'risk'} : {}),complete:Boolean(result.rows?.values?.length)});
}

async function ficha(client,meta,actor,kind,args) {
  const intent = {kind,...args};
  const tools = goldReadTools(client,meta,actor);
  let catalog;
  let models = [];
  const result = await runAssistantTool({ ...tools,
    async list(resource,options) {
      catalog = await tools.list(resource,options);
      return catalog;
    },
    async predictionDetails(type,id,names,options) {
      const saved = await tools.predictionDetails(type,id,names,options);
      models = saved.models;
      return saved;
    },
  },actor,intent);
  const entity = !result.context?.awaitingEntity && catalog?.find(row => row.id === result.context?.query);
  const predictionMetadata = models.filter(model => model.status === 'inactivity-reached' || model.rows?.length).map(model => {
    const forecast = model.name === 'forecast';
    return describePrediction({model:model.name,version:model.version,generatedAt:model.generatedAt,savedAsOf:model.asOf,trainedAsOf:model.trainedAsOf,
      ...(forecast ? {windowStart:model.rows[0].week,windowEnd:shiftPredictionDate(model.rows.at(-1).week,6),records:model.rows.length,entities:1}
        : {targetDate:model.inactivity?.targetDate,minimumDays:model.inactivity?.daysUntil,maximumDays:model.inactivity?.daysUntil,
          records:1,entities:1,scored:Number(model.rows.length > 0)})},result.asOf);
  }).filter(Boolean);
  return evidence(result,meta,{sources:goldToolSources(kind,result,intent,actor),
    limitations:['Los atributos descriptivos provienen del catálogo vigente. Cuando existen, las predicciones proceden de resultados guardados.'],
    ...(entity ? {entities:[{kind,id:entity.id,label:entity.name}]} : {}),
    ...(predictionMetadata.length ? {predictionMetadata,findings:predictionFindings(predictionMetadata)} : {}),
    complete:!result.context?.awaitingEntity});
}

export function createAgentTools(service,actor) {
  const mayUse = () => typeof service?.assistantGold === 'function' && actor?.active !== false && Boolean(actor?.role) && canAccess(actor,'assistant');
  const catalog = mayUse() ? goldCatalog(actor) : {datasets:[],limits:{}};
  const transactions = catalog.datasets.filter(item => Object.hasOwn(selection,item.id));
  const sales = transactions.find(item => item.id === 'sales');
  const capabilities = new Set(catalog.datasets.map(item => item.id));
  const definitions = [];
  const facets = [];
  const actions = new Map();
  const register = (name,description,schema,work) => {
    definitions.push(tool(name,description,schema));
    actions.set(name,{schema,work});
  };
  const datasetFor = id => {
    const dataset = goldCatalog(actor).datasets.find(item => item.id === id);
    if (!dataset) fail('Tu rol no puede consultar ese conjunto de datos.',403);
    return dataset;
  };
  if (capabilities.size) {
    const available = catalog.datasets.map(item => `${item.id} ${item.measures.map(metric => metric.id).join(',')}/${item.dimensions.map(axis => axis.id).join(',')}`);
    register('consultar_gold','Datos Gold autorizados. Fechas AAAA-MM-DD. Sin inicio usa el historial disponible o el catálogo/saldo/predicción al corte. Catálogo (métricas/dimensiones): ' + available.join('; '),
      schemaForGold(catalog.datasets,catalog.limits),async (client,meta,args) => goldEvidence(await queryGold(client,actor,args,meta,{includeEvidence:true}),meta,args));
    if (capabilities.has('stock')) facets.push('stock');
    if (capabilities.has('forecast')) facets.push('forecast');
  }
  if (transactions.length) {
    const dimensions = union(transactions,'dimensions').filter(id => Object.hasOwn(groupFields,id));
    const metrics = union(transactions,'measures').filter(id => Object.hasOwn(displayMetrics,id));
    const parameters = schemaForTransactions(transactions,dimensions);
    register('comparar_periodos','Compara ventas o compras confirmadas. Sin fechas anteriores explícitas usa el periodo anterior comparable. Con groupBy obtienes los aportes descriptivos por producto, ciudad u otra dimensión permitida. Dos periodos explícitos usan startDate, asOf, previousStartDate y previousAsOf.',
      object({...parameters,metric:choice(metrics)},['dataset']),
      (client,meta,args) => compareTransactions(client,meta,datasetFor(args.dataset),args));
    register('analizar_tendencia','Muestra de 2 a 12 meses calendario completos de ventas o compras confirmadas y su variación intermensual. Evalúa señales atípicas descriptivas con al menos tres meses previos observados; el mes parcial queda fuera.',
      object({dataset:parameters.dataset,filters:parameters.filters,asOf:date,months:size(2,12),metric:choice(['amount','count']),showGaps:{type:'boolean'}},['dataset']),
      (client,meta,args) => trend(client,meta,datasetFor(args.dataset),args));
    facets.push('comparison');
    facets.push('trend');
    if (sales?.dimensions.some(axis => axis.id === 'product')) facets.push('products');
    if (sales?.dimensions.some(axis => axis.id === 'city')) facets.push('cities');
    const ranked = dimensions.filter(id => ['client','city','product','supplier'].includes(id));
    if (ranked.length) {
      const {filters,limit,dataset} = parameters;
      register('analizar_concentracion','Participación y Pareto por grupo. Con months calcula Top N en meses cerrados.',
        object({...dateRange,dataset,filters,limit,months:size(2,12),groupBy:choice(ranked)},['dataset','groupBy']),
        (client,meta,args) => concentration(client,meta,datasetFor(args.dataset),args));
      facets.push('concentration');
    }
  }
  if (sales && mayReadCustomerActivity(actor)) {
    const {filters} = schemaForTransactions([sales],[]);
    register('descomponer_ingresos','Descompone la variación de ventas entre periodos en compradores, frecuencia e importe por registro. Usa aportes Shapley.',
      object({...range,filters}),(client,meta,args) => {
        if (!mayReadCustomerActivity(actor)) fail('Tu rol necesita acceso a compradores y ventas confirmadas.',403);
        const dataset = datasetFor('sales');
        const period = comparisonPeriods(args,meta);
        const selected = comparableFilters(dataset,args.filters);
        return decomposeRevenue(client,meta,period,transactionScope(dataset,period,meta,selected),selected);
      });
    facets.push('decomposition');
    const priorityAccess = () => {
      const current = new Set(goldCatalog(actor).datasets.map(item => item.id));
      return {products:current.has('products'),inventory:current.has('stock'),
        models:current.has('risk') ? predictionModelsFor(actor,'clients') : []};
    };
    const available = priorityAccess();
    register('priorizar_clientes','Selecciona clientes activos por recencia, valor o frecuencia. Con modelo autorizado cruza probabilidades compatibles del corte y muestra cobertura.',
      object({...dateRange,minimumDays:size(0,36600),minimumCycles:{type:'number',minimum:1,maximum:10},limit:size(1,50),
        orderBy:choice(['value','recency','frequency',...(available.models.length ? ['probability'] : [])]),
        ...(available.products ? {productId:boundedString()} : {}),...(available.inventory ? {includeStock:{type:'boolean'}} : {}),
        ...(available.models.length ? {model:choice(available.models),threshold:{type:'number',minimum:0,maximum:100}} : {}),
      }),(client,meta,args) => {
        if (!mayReadCustomerActivity(actor)) fail('Tu rol necesita acceso a compradores y ventas confirmadas.',403);
        return prioritizeCustomers(client,meta,args,priorityAccess());
      });
    facets.push('priority');
    register('comparar_cohortes','Compara compradores distintos de ventas confirmadas entre dos periodos. Cuenta compradores de cada periodo, en ambos, solo en uno, y calcula variación y retención. Una ausencia no confirma abandono.',
      object({...range,filters}), (client,meta,args) => compareBuyers(client,meta,datasetFor('sales'),args));
    register('analizar_reactivacion','Clasifica compras actuales de periodos consecutivos: continua, retoma tras ausencia o primera observada. mode filtra filas y conserva conteos de cohorte.',
      object({...range,filters,mode:choice(['all','continuous','returning','first_observed']),limit:size(1,50)}),
      (client,meta,args) => reactivation(client,meta,datasetFor('sales'),args));
    register('consultar_actividad_clientes','Consulta clientes sin compras confirmadas en un periodo (period), según días transcurridos desde su última compra (recency), o sin historial (never).',
      object({...dateRange,mode:choice(['recency','period','never']),population:choice(['active','inactive','all']),city:boundedString(80),
        minimum:size(1,36600),limit:size(1,50),count:{type:'boolean'}},['mode']),async (client,meta,args) => {
        const result = await queryCustomerActivity(client,actor,{asOf:meta.asOf,...args},meta);
        return evidence(result,meta,{evidenceCategory:'buyers',metric:'Actividad de compradores',
          period:{start:args.startDate ?? null,end:result.asOf},limitations:['Se analiza historial confirmado. Esto no estima probabilidad de abandono.']});
      });
    facets.push('buyers');
  }
  if (sales && capabilities.has('purchases')) {
    register('analizar_resultados_mensuales','Calcula por mes ventas confirmadas, compras confirmadas, costo estimado por promedio ponderado acumulado y ganancia o pérdida bruta estimada con gráfico y tabla. Usar para ganancias y pérdidas, margen bruto estimado o balance mensual.',
      object({...dateRange,months:size(2,12)}),(client,meta,args) => {
        datasetFor('sales');
        datasetFor('purchases');
        return analyzeMonthlyResults(client,meta,args);
      });
    facets.push('profit');
  }
  if (['sales','purchases','products','stock'].every(id => capabilities.has(id))) {
    register('analizar_flujo_producto','Relaciona compras, ventas y saldos calculados por producto y periodo. grain month requiere productId. Un saldo negativo es de registro.',
      object({...dateRange,productId:boundedString(),grain:choice(['product','month']),limit:size(1,50)}),(client,meta,args) => {
        for (const dataset of ['sales','purchases','products','stock']) datasetFor(dataset);
        return analyzeProductFlow(client,meta,args);
      });
    facets.push('flow');
  }
  if (capabilities.has('risk') && predictionModelsFor(actor,'clients').includes('churn-forecast')) {
    register('comparar_riesgo','Compara recuentos de riesgo de inactividad en dos cortes exactos del mismo modelo y versión. Indica explícitamente el umbral como porcentaje de 0 a 100. Si falta un corte, no se reemplaza con una fecha diferente.',
      object({...range,threshold:{type:'number',minimum:0,maximum:100},strictThreshold:{type:'boolean'}},['threshold']),(client,meta,args) => {
        datasetFor('risk');
        if (!predictionModelsFor(actor,'clients').includes('churn-forecast')) fail('Tu rol no permite leer predicciones de inactividad.',403);
        return compareRisk(client,meta,args);
      });
    facets.push('risk');
  }
  for (const [kind,dataset] of [['client','customers'],['product','products']]) {
    if (!capabilities.has(dataset)) continue;
    const label = kind === 'client' ? 'cliente' : 'producto';
    register('ficha_' + label,`Consulta la ficha del ${label} por código o nombre, con historial resumido o predicciones guardadas según permisos.`,
      object({asOf:date,query:boundedString()},['query']),(client,meta,args) => {
        datasetFor(dataset);
        return ficha(client,meta,actor,kind,args);
      });
  }
  const datedDatasets = ['sales','purchases','stock','forecast','risk']
    .filter(id => capabilities.has(id) && (id !== 'risk' || predictionModelsFor(actor,'clients').length > 0));
  if (datedDatasets.length) {
    register('consultar_cobertura_datos',
      'Verifica si existen datos en Gold para un año o rango de fechas y muestra las fechas mínima, máxima y cantidad de registros por fuente autorizada.',
      object({ ...dateRange, dataset:choice(datedDatasets) }),
      (client,meta,args) => {
        const current = new Set(goldCatalog(actor).datasets.map(item => item.id));
        const riskModels = current.has('risk') ? predictionModelsFor(actor,'clients') : [];
        return analyzeDataCoverage(client,meta,{ datasets:current, riskModels },args);
      });
    facets.push('coverage');
  }
  if (capabilities.size) {
    register('analizar_resumen_negocio',
      'Genera un análisis rápido y resumen ejecutivo del negocio adaptado a las fuentes Gold autorizadas para el rol actual (ventas, compras, inventario, clientes, productos, pronósticos o riesgo).',
      object({ ...dateRange }),
      (client,meta,args) => {
        const current = new Set(goldCatalog(actor).datasets.map(item => item.id));
        const riskModels = current.has('risk') ? predictionModelsFor(actor,'clients') : [];
        return analyzeBusinessSummary(client,meta,{ datasets:current, riskModels },args);
      });
    facets.push('summary');
  }
  return {
    definitions,facets,
    async resolveMentions(question) {
      const resources=[['clients','customers'],['products','products']]
        .filter(([resource,id])=>capabilities.has(id) && canAccess(actor,resource));
      if (!mayUse() || !resources.length) return [];
      return service.assistantGold(async (client,meta)=>{
        const tools=goldReadTools(client,meta,actor);
        const catalogs=Object.fromEntries(await Promise.all(resources.map(async ([resource])=>[resource,await tools.catalog(resource)])));
        return matchMentions(question,catalogs);
      });
    },
    async knownCities() {
      if (!mayUse() || !capabilities.has('customers') || !canAccess(actor,'clients')) return null;
      return service.assistantGold(async client => {
        const { rows } = await client.query("SELECT DISTINCT ciudad FROM dw.dim_cliente WHERE ciudad IS NOT NULL AND TRIM(ciudad) <> ''");
        return new Set(rows.map(row => normalize(row.ciudad)).filter(Boolean));
      });
    },
    async getAsOf() {
      if (!mayUse() || !definitions.length) return null;
      return (await service.assistantGold()).asOf ?? null;
    },
    async execute(name,args,signal) {
      signal?.throwIfAborted();
      const action = actions.get(name);
      if (!action || !mayUse()) return rejection('La herramienta no está autorizada o Gold no está disponible.');
      if (!valid(args,action.schema)) return rejection('Los argumentos no coinciden con la herramienta autorizada.');
      let metadata;
      try {
        return await service.assistantGold((client,meta) => {
          signal?.throwIfAborted();
          metadata = meta;
          return action.work(client,meta,args);
        });
      } catch (error) {
        signal?.throwIfAborted();
        if ([400,403,422].includes(error?.status)) return rejection(error.message,metadata);
        return rejection('No fue posible verificar los datos de Gold para esta consulta.',metadata);
      }
    },
  };
}


import { civil } from './assistant-query.mjs';
import { describePrediction, predictionFindings, predictionVersion } from './assistant-prediction-evidence.mjs';
import { count, formatDate, localizedDecimal, money, percent } from './assistant-agent-analytics-numbers.mjs';

const orderColumns = {value:'value_cop',recency:'days_since',frequency:'purchase_days',probability:'probability'};
const orderLabels = {value:'importe histórico',recency:'días desde la última compra',frequency:'días con compras',probability:'probabilidad estimada'};
const modelTitles = {'purchase-forecast':'Recompra','churn-forecast':'Inactividad comercial'};

function bad(message,status = 422) {
  throw Object.assign(new Error(message),{status});
}

export async function prioritizeCustomers(client,meta,args,{products,inventory,models}) {
  const asOf = args.asOf ?? meta.asOf;
  const start = args.startDate ?? '1900-01-01';
  if (!civil(asOf) || !civil(start) || start > asOf || asOf > meta.asOf) bad('Selecciona una fecha válida dentro del corte de Gold.');
  const model = args.model;
  const orderBy = args.orderBy ?? (model ? 'probability' : 'value');
  if (model && !models.includes(model)) bad('Tu rol no puede consultar ese modelo de clientes.',403);
  if ((args.threshold !== undefined || orderBy === 'probability') && !model) bad('Indica un modelo autorizado para aplicar el umbral u ordenar por probabilidad.');
  if ((args.productId && !products) || (args.includeStock && !inventory)) bad('Tu rol no puede cruzar la información solicitada de producto o inventario.',403);
  const minimumDays = args.minimumDays ?? 0;
  const limit = args.limit ?? 5;
  const productId = args.productId?.trim() || null;
  if (args.productId !== undefined && !productId) bad('Indica un código de producto válido.');
  const minimumCycles=args.minimumCycles ?? null;
  const params = [meta.revision,asOf,start,minimumDays,productId,limit];
  const prediction = model ? `, trained AS (
      SELECT modelo,version,fecha_corte,revision FROM dw.modelos_cliente
      WHERE modelo=$7::text AND version=$8::text AND fecha_corte <= $2::date AND revision <= $1::bigint
      ORDER BY fecha_corte DESC,revision DESC LIMIT 1
    ), scored AS (
      SELECT e.*,prediction.probability,prediction.generated_at,prediction.trained_as_of,prediction.target_date
      FROM eligible e LEFT JOIN LATERAL (
        SELECT i.probabilidad AS probability,i.inferido_en AS generated_at,t.fecha_corte AS trained_as_of,i.fecha_objetivo AS target_date
        FROM trained t JOIN dw.inferencias_cliente i ON i.modelo=t.modelo AND i.version=t.version
          AND i.fecha_corte_modelo=t.fecha_corte AND i.revision_modelo=t.revision
        WHERE i.cliente_id=e.cliente_id AND i.fecha_corte=$2::date AND i.huella_compras=e.fingerprint
        ORDER BY i.inferido_en DESC,i.huella_compras LIMIT 1
      ) prediction ON TRUE
    )` : '';
  const source = model ? 'scored' : 'eligible';
  const threshold = '$9::numeric';
  if (model) params.push(model,predictionVersion(model),args.threshold ?? 0);
  params.push(minimumCycles);
  const cycleParam='$'+params.length+'::numeric';
  const coverage = model ? `,COUNT(probability) AS scored_count,
      COUNT(*) FILTER (WHERE probability*100 >= ${threshold}) AS qualifying_count,MAX(generated_at) AS latest_generation,
      to_char(MAX(trained_as_of),'YYYY-MM-DD') AS training_cutoff,
      MIN(target_date-$2::date) FILTER (WHERE probability IS NOT NULL) AS min_days,
      MAX(target_date-$2::date) FILTER (WHERE probability IS NOT NULL) AS max_days` : '';
  const match = model ? `WHERE coverage.scored_count=0 OR f.probability*100 >= ${threshold}` : '';
  const ordering = [orderBy,'value','recency','frequency']
    .filter((item,index,all) => all.indexOf(item) === index).map(key => `f.${orderColumns[key]} DESC NULLS LAST`).join(', ');
  const product = products ? `LEFT JOIN LATERAL (
      SELECT p.id,p.nombre,p.unidad FROM history h JOIN dw.dim_producto p ON p.id=h.producto_id
      WHERE h.cliente_id=ranked.cliente_id AND h.fecha>=$3::date AND ($5::text IS NULL OR p.id=$5::text)
      GROUP BY p.id,p.nombre,p.unidad ORDER BY COUNT(DISTINCT h.fecha) DESC,SUM(h.importe_cop) DESC,p.id LIMIT 1
    ) usual ON TRUE` : '';
  const stock = args.includeStock ? 'LEFT JOIN dw.saldo_inventario($2::date) balance ON balance.producto_id=usual.id' : '';
  const {rows} = await client.query(`WITH history AS (
      SELECT f.cliente_id,f.fecha,f.producto_id,f.importe_cop FROM dw.fact_ventas f
      WHERE f.revision=$1::bigint AND f.fecha <= $2::date AND f.estado='confirmed'
    ), history_summary AS (
      SELECT h.cliente_id,MAX(fecha) AS last_purchase,COALESCE(SUM(importe_cop) FILTER (WHERE fecha>=$3::date),0) AS value_cop,
        COUNT(DISTINCT fecha) FILTER (WHERE fecha>=$3::date) AS purchase_days,
        BOOL_OR(fecha>=$3::date AND producto_id=$5::text) AS bought_product
        ${model ? `,encode(sha256(convert_to(array_to_json(array_agg(DISTINCT fecha::text ORDER BY fecha::text))::text,'UTF8')),'hex') AS fingerprint` : ''}
      FROM history h GROUP BY h.cliente_id
    ), purchase_dates AS (
      SELECT DISTINCT cliente_id,fecha FROM history
    ), all_gaps AS (
      SELECT cliente_id,fecha,fecha-LAG(fecha) OVER (PARTITION BY cliente_id ORDER BY fecha) AS gap FROM purchase_dates
    ), recent_gaps AS (
      SELECT cliente_id,gap,ROW_NUMBER() OVER (PARTITION BY cliente_id ORDER BY fecha DESC) AS step FROM all_gaps WHERE gap IS NOT NULL
    ), cycle AS (
      SELECT cliente_id,PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY gap)::numeric AS days FROM recent_gaps WHERE step <= 5 GROUP BY cliente_id
    ), eligible AS (
      SELECT h.*,c.nombre,$2::date-last_purchase AS days_since,cycle.days AS cycle_days FROM history_summary h
      LEFT JOIN cycle USING (cliente_id)
      JOIN dw.dim_cliente c ON c.id=h.cliente_id AND c.activo
      WHERE $2::date-last_purchase >= $4::integer AND ($5::text IS NULL OR bought_product)
        AND (${cycleParam} IS NULL OR $2::date-last_purchase >= ${cycleParam} * cycle.days)
    )${prediction}, coverage AS (
      SELECT COUNT(*) AS eligible_count${coverage} FROM ${source}
    ), ranked AS (
      SELECT f.*,ROW_NUMBER() OVER (ORDER BY ${ordering},f.cliente_id) AS position
      FROM ${source} f CROSS JOIN coverage ${match} ORDER BY position LIMIT $6::integer
    ) SELECT coverage.*,ranked.cliente_id,ranked.nombre,ranked.days_since,ranked.purchase_days,ranked.cycle_days::text AS cycle_days,
      to_char(ranked.last_purchase,'YYYY-MM-DD') AS last_purchase,ROUND(ranked.value_cop,2)::text AS value_cop
      ${model ? ',ROUND(ranked.probability*100,2)::text AS probability,to_char(ranked.target_date,\'YYYY-MM-DD\') AS target_date' : ''}
      ${products ? ',usual.id AS product_id,usual.nombre AS product_name,usual.unidad AS product_unit' : ''}
      ${args.includeStock ? ',balance.cantidad::text AS stock' : ''}
    FROM coverage LEFT JOIN ranked ON TRUE ${product} ${stock} ORDER BY ranked.position`,params);
  const first = rows[0];
  const candidates = rows.filter(row => row.cliente_id != null);
  const sources = ['dw.fact_ventas','dw.dim_cliente',...(model ? ['dw.inferencias_cliente','dw.modelos_cliente'] : []),
    ...(products ? ['dw.dim_producto'] : []),...(args.includeStock ? ['dw.fact_compras','dw.fact_inventario'] : [])];
  const filters = {minimumDays,orderBy,...(minimumCycles ? {minimumCycles}:{}),...(productId ? {productId} : {}),...(model ? {model,threshold:args.threshold ?? null} : {})};
  const detail = {asOf,source:meta.source,sources,period:{start:args.startDate ?? null,end:asOf},filters,evidenceCategory:'priority',
    metric:'Priorización de clientes por criterios observados',href:'#clients',label:'Clientes'};
  if (!Number(first?.eligible_count)) return {...detail,summary:'No hay clientes activos con historial confirmado que cumplan los filtros.',
    findings:[],limitations:['La lista requiere al menos un registro histórico confirmado por cliente.'],complete:false};
  const scored = Number(first.scored_count ?? 0);
  const fallback = Boolean(model && !scored);
  const rankedBy = fallback && orderBy === 'probability' ? 'importe histórico, días desde la última compra y frecuencia' : orderLabels[orderBy];
  const availability=candidates.length < limit
    ? 'Hay ' + count(candidates.length) + ' candidatos que cumplen los criterios. El máximo solicitado fue ' + count(limit) + '. '
    : '';
  const summary = availability + `${count(candidates.length)} de hasta ${count(limit)} clientes seleccionados de ${count(first.eligible_count)} elegibles, `
    + `ordenados por ${rankedBy}.` + (model ? ` ${count(scored)} tienen una probabilidad compatible del modelo ${modelTitles[model]} al corte.` : '')
    + (scored && args.threshold !== undefined ? ` ${count(first.qualifying_count)} cumplen el umbral de ${percent(args.threshold)}.` : '');
  const modelMetadata = scored ? describePrediction({model,version:predictionVersion(model),savedAsOf:asOf,generatedAt:first.latest_generation,
    trainedAsOf:first.training_cutoff,
    minimumDays:first.min_days,maximumDays:first.max_days,entities:first.eligible_count,scored},asOf) : null;
  const limitations = [`Elegibilidad: catálogo activo, historial confirmado y al menos ${count(minimumDays)} días desde la última compra observada. `
    + 'La recencia usa todo el historial al corte. Importe y frecuencia usan la ventana solicitada.',
  'El orden compara indicadores explícitos y desempata por código. El importe histórico refleja ventas confirmadas en COP, no margen ni valor futuro.'];
  if (minimumCycles) limitations.push('Criterio exploratorio de recencia: al menos ' + minimumCycles + ' ciclos del cliente. El ciclo es la mediana de hasta cinco intervalos recientes entre compras confirmadas.');
  if (productId) limitations.push('El producto filtra la elegibilidad. La recencia y el valor corresponden a todas las compras del cliente.');
  if (model) limitations.push('Las probabilidades guardadas corresponden al mismo corte, versión, entrenamiento y huella del historial observado. Son estimaciones.');
  if (fallback) limitations.push('No hay probabilidades compatibles para la selección. Las filas visibles se priorizan solo con evidencia histórica.');
  else if (model && scored < Number(first.eligible_count)) limitations.push('La cobertura predictiva es parcial. Los candidatos sin una probabilidad compatible no se clasifican por riesgo o recompra.');
  if (args.includeStock) limitations.push('El saldo del producto habitual es calculado al corte y excluye verificación física. El producto habitual es el de más días con compras dentro del periodo.');
  const findings = candidates.slice(0,5).map(row => `${row.nombre} (${row.cliente_id}): ${money(row.value_cop)} de importe histórico, ${count(row.days_since)} días sin comprar, `
      + `${count(row.purchase_days)} días con compras${row.probability != null ? ` y ${percent(row.probability)} de probabilidad guardada` : ''}.`);
  if (modelMetadata) findings.push(...predictionFindings([modelMetadata]));
  return {...detail,summary,findings,limitations,complete:!fallback && Boolean(candidates.length || scored === Number(first.eligible_count)),
    ...(modelMetadata ? {predictionMetadata:[modelMetadata]} : {}),
    rows:{headers:['Código','Cliente','Compra más reciente','Días sin comprar','Días con compras','Importe histórico (COP)',
      ...(model ? [modelTitles[model],'Fecha de umbral individual'] : []),...(products ? ['Producto habitual'] : []),
      ...(args.includeStock ? ['Saldo calculado del producto'] : [])],values:candidates.map(row => [row.cliente_id,row.nombre,formatDate(row.last_purchase),
      count(row.days_since),count(row.purchase_days),money(row.value_cop),
      ...(model ? [row.probability == null ? (row.target_date && row.target_date <= asOf ? 'Umbral individual alcanzado' : 'Sin predicción aplicable')
        : percent(row.probability),row.target_date ? formatDate(row.target_date) : '—'] : []),
      ...(products ? [row.product_name ? `${row.product_name} (${row.product_id})` : 'Sin compra del periodo'] : []),
      ...(args.includeStock ? [row.stock == null ? 'Sin datos' : `${localizedDecimal(row.stock,6)} ${row.product_unit}`] : []),
    ])},
  };
}

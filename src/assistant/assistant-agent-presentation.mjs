import { normalize } from './assistant-query.mjs';

const visible = (value,limit = 110) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,limit) : '';
const array = value => Array.isArray(value) ? value : [];
const chartWords = /\b(?:grafic\w*|diagram\w*|visualiz\w*|dibuja\w*|plot)\b/;
const choiceWords = /\b(?:prefiero|preferencia|por defecto|de ahora en adelante|siempre)\b/;

export function chartIntent(message,preferences) {
  const text = normalize(message);
  const requested = chartWords.test(text);
  const type = /\b(?:lineas?|lineal)\b/.test(text) ? 'line' : /\b(?:barras?|columnas?)\b/.test(text) ? 'bar' : undefined;
  const choosing = choiceWords.test(text);
  const pref = requested && type && choosing ? type : undefined;
  const style = choosing && /\brespuestas? (?:mas )?(?:breves|cortas)\b/.test(text) ? 'brief'
    : choosing && /\brespuestas? (?:mas )?(?:detalladas|completas)\b/.test(text) ? 'detailed' : undefined;
  const standalone = /^(?:por favor\s+)?(?:grafical[oa]s?|dibujal[oa]s?|visualizal[oa]s?|muestral[oa]s? en (?:un )?grafico)(?:\s+(?:de|con|en|como)\s+(?:grafico de\s+)?(?:lineas?|barras?|columnas?))?[\s.?!]*$/
    .test(text.replace(/^[¿¡]+/,''));
  const preferenceOnly = (pref || style) && !/\b(?:ventas?|compras?|clientes?|producto|inventario|facturacion|margen|pronostico|riesgo|registros)\b/.test(text);
  return {requested,type:type ?? preferences.chartType,preference:pref,style,brief:(style ?? preferences.responseStyle) === 'brief',
    preferenceOnly,standalone};
}

export function validateAgentChart(input) {
  if (!input || !['line','bar'].includes(input.type)) return;
  const title = visible(input.title,135);
  const unit = visible(input.unit,35);
  const labels = array(input.labels).slice(0,30).map(value => visible(value,120));
  if (!title || !unit || !labels.length || labels.some(label => !label)) return;
  const series = array(input.series).slice(0,4).flatMap(item => {
    const label = visible(item.label);
    const values = array(item.values).slice(0,labels.length);
    return label && values.length === labels.length && values.every(value => value === null || Number.isFinite(value))
      && values.some(Number.isFinite) ? [{label,values}] : [];
  });
  return series.length ? {title,type:input.type,unit,labels,series} : undefined;
}

export function createEvidenceChart(result,presentation,requested = false) {
  const existing = validateAgentChart(result.chart);
  if (existing) return adaptChart(existing,presentation);
  const frame = result.chartFrame;
  const columns = array(frame?.columns);
  const rows = array(frame?.rows).slice(0,30);
  const dimensionIndexes = columns.flatMap((item,index) => item.role === 'dimension' ? [index] : []);
  const metrics = columns.flatMap((item,index) => item.role === 'metric' && item.unit ? [{...item,index}] : []);
  if (!rows.length || !metrics.length || !dimensionIndexes.length && !requested) return;
  const unit = metrics[0].unit;
  if (dimensionIndexes.some(index => rows.some(row => typeof row?.[index] !== 'string'))) return;
  const dateIndex = dimensionIndexes.length === 1 && columns[dimensionIndexes[0]].temporal ? dimensionIndexes[0] : -1;
  if (dateIndex >= 0) {
    const dateKey = value => /^\d{2}\/\d{2}\/\d{4}$/.test(value) ? value.split('/').reverse().join('-') : value;
    rows.sort((left,right) => dateKey(left[dateIndex]).localeCompare(dateKey(right[dateIndex]),'es-CO',{numeric:true}));
  }
  const labels = rows.map(row => dimensionIndexes.length
    ? dimensionIndexes.map(index => visible(row[index],62)).filter(Boolean).join(' · ')
    : 'Total');
  const series = metrics.filter(item => item.unit === unit).slice(0,4).map(item => ({
    label:item.label,values:rows.map(row => row[item.index] ?? null),
  }));
  const direction = dateIndex >= 0 && labels.length > 1;
  const chart = validateAgentChart({title:frame.title ?? result.label ?? metrics[0].label,type:direction ? 'line' : 'bar',unit,labels,series});
  return chart && adaptChart(chart,presentation);
}

function adaptChart(chart,presentation) {
  return presentation.type && chart.labels.length > 1 ? {...chart,type:presentation.type} : chart;
}

const product = item => item.entities?.find(entry => entry.kind === 'product')?.label ??
  firstLabel(item,'producto');
const customer = item => item.entities?.find(entry => entry.kind === 'client')?.label ??
  firstLabel(item,'cliente');
const location = item => firstLabel(item,'ciudad');
const topic = value => value ? '«' + visible(value,100) + '»' : '';
const firstLabel = (item,key) => {
  const index = item.rows?.headers.findIndex(header => normalize(header) === key) ?? -1;
  return index >= 0 ? visible(item.rows.values[0]?.[index],100) : '';
};
const filterSignature = item => JSON.stringify(array(item.filters?.filters)
  .map(filter => JSON.stringify([filter.field,filter.op,filter.value])).sort());
const samePeriod = (a,b) => a.asOf && a.asOf === b.asOf &&
  ['current','previous'].every(part => a.period?.[part]?.start && a.period[part].end &&
    a.period[part].start === b.period?.[part]?.start && a.period[part].end === b.period[part].end) &&
  filterSignature(a) === filterSignature(b);
const validScope = item => item.complete !== false && item.calculatedBy === 'motor_determinista';

const actions = {
  products:item => product(item)
    ? 'Prioriza ' + topic(product(item)) + '. Comprueba si sus compradores habituales redujeron pedidos y revisa los saldos del mismo periodo.'
    : 'Revisa el historial de los productos con mayor aporte a la variación y sus saldos durante el periodo.',
  buyers:item => customer(item)
    ? 'Revisa el historial de ' + topic(customer(item)) + ' y contrasta la última compra con su ciclo habitual antes de priorizar seguimiento.'
    : 'Revisa el historial y el ciclo habitual de los compradores ausentes para priorizar el seguimiento.',
  risk:() => 'Cruza los códigos de compradores ausentes con el corte predictivo disponible, usando el mismo umbral y población, antes de priorizar contactos.',
  stock:item => product(item)
    ? 'Contrasta el saldo de ' + topic(product(item)) + ' con el último conteo y los movimientos confirmados.'
    : 'Contrasta los saldos con los conteos y movimientos confirmados de las referencias analizadas.',
  cities:item => location(item) ? 'Desglosa la variación de ' + topic(location(item)) + ' por cliente y producto para ubicar qué operaciones explican el cambio.'
    : 'Desglosa las ciudades con mayor variación por producto y comprador.',
  concentration:item => customer(item) || product(item)
    ? 'Vuelve a medir la participación de ' + topic(customer(item) || product(item)) + ' en periodos comparables.'
    : 'Vuelve a medir por periodo la participación de los grupos de mayor importe.',
  forecast:item => product(item) ? 'Cuando cierre el horizonte, compara la previsión de ' + topic(product(item)) + ' con las ventas observadas.'
    : 'Cuando cierre el horizonte, mide la diferencia entre la previsión y las unidades vendidas.',
  trend:item => 'Desglosa por cliente o producto los meses que se apartan del patrón de la serie de ' +
    (item.filters?.dataset === 'purchases' ? 'compras' : 'ventas') + '.',
  profit:() => 'Revisa los productos cuyo costo estimado supera el precio vendido o los meses sin costo base para confirmar compras previas pendientes.',
  comparison:() => 'Desglosa la variación observada por producto y cliente en los mismos periodos para identificar qué operaciones concentran el cambio.',
  decomposition:() => 'Contrasta si el cambio proviene de menos compradores activos, menor frecuencia o variaciones en el ticket promedio y revisa la retención de cohorte.',
  flow:() => 'Concilia físicamente los productos con saldo negativo o sin conteo reciente y verifica compras confirmadas pendientes de registro.',
  priority:() => 'Organiza el seguimiento empezando por los clientes con mayor valor histórico y revisa su último pedido antes de contactarlos.',
  summary:() => 'Profundiza en el indicador o alerta más relevante del resumen (ventas, concentración, inventario o riesgo) en el mismo corte.',
  coverage:() => 'Si falta información para el periodo buscado, consulta los periodos con cobertura confirmada o valida si existen cargas pendientes en Importar Excel.',
  results:() => 'Desglosa el resultado consultado por producto, cliente o mes comparable para detectar dónde se concentra el mayor aporte.',
};
export const actionFacets = Object.keys(actions);

export function analysisOptions(evidence) {
  const verified = evidence.filter(validScope);
  const actionsAvailable = verified.flatMap(item => actions[item.facet]
    ? [{key:item.facet,evidence:item.id,text:actions[item.facet](item)}] : []);
  const hypotheses = [];
  const add = (left,right,text,verification,comparable = samePeriod) => {
    if (!left || !right || !comparable(left,right)) return;
    hypotheses.push({id:'H' + (hypotheses.length + 1),text,verification,evidence:[left.id,right.id]});
  };
  const comparison = verified.find(item => item.facet === 'comparison' && item.filters?.dataset === 'sales');
  const products = verified.find(item => item.facet === 'products' && product(item));
  const buyers = verified.find(item => item.facet === 'buyers');
  const risk = verified.find(item => item.facet === 'risk');
  const stock = verified.find(item => item.facet === 'stock' && products && normalize(product(item) ?? '') === normalize(product(products)));
  const cities = verified.find(item => item.facet === 'cities' && location(item));
  const flow = verified.find(item => item.facet === 'flow' && item.rows?.values.length);
  const concentration = verified.find(item => item.facet === 'concentration' && item.rows?.values.length);
  if (products) add(comparison,products,
    'Los compradores habituales de ' + topic(product(products)) + ' podrían concentrar parte de su variación.',
    'Compara el cambio en facturación de ese producto por cliente en los mismos periodos y separa compradores recurrentes, ausentes y de primera compra observada.');
  add(comparison,buyers,'Parte del cambio en facturación podría estar asociada a una variación en la base compradora.',
    'Descompón la diferencia de facturación entre compradores presentes en ambos periodos y compradores presentes en uno solo.');
  add(buyers,risk,'Los compradores ausentes podrían coincidir con parte del grupo de riesgo estimado.',
    'Cruza ambos conjuntos por código de cliente y mide la coincidencia sobre el universo con probabilidad guardada en ese corte.');
  if (stock && products) add(products,stock,'La disponibilidad de ' + topic(product(products)) + ' podría estar asociada al cambio observado.',
    'Compara las fechas de conteo y saldo bajo con los movimientos y pedidos disponibles en el periodo.',
    (group,currentStock) => group.asOf && group.asOf === currentStock.asOf);
  if (cities) add(comparison,cities,'El cambio podría estar concentrado en un grupo de clientes de ' + topic(location(cities)) + '.',
    'Mide el aporte de los clientes de esa ciudad en ambos periodos con los mismos filtros.');
  if (flow) hypotheses.push({id:'H' + (hypotheses.length + 1),evidence:[flow.id],
    text:'Las diferencias entre los saldos y los movimientos podrían estar relacionadas con los ajustes de conteo.',
    verification:'Contrasta los conteos físicos y la fecha de registro de las compras y ventas por código de producto en ese periodo.'});
  if (concentration && /exposición al riesgo/.test(concentration.findings?.join(' ') ?? '')) {
    hypotheses.push({id:'H' + (hypotheses.length + 1),evidence:[concentration.id],
      text:'La dependencia observada podría persistir si los mismos grupos mantienen su participación en los cierres siguientes.',
      verification:'Calcula la participación acumulada en meses cerrados comparables y comprueba si se repiten los principales grupos.'});
  }
  return {actions:actionsAvailable,hypotheses};
}

export function selectAnalysis(options,choices) {
  const actionsChosen = [...new Set([...array(choices?.acciones),...options.actions.map(item => item.key)])];
  const recommendations = actionsChosen.flatMap(key => {
    const item = options.actions.find(action => action.key === key);
    return item ? [item.text + ' [' + item.evidence + ']'] : [];
  }).slice(0,3);
  const candidateIds = array(choices?.hipotesis).length ? choices.hipotesis : options.hypotheses.map(item => item.id);
  const hypotheses = [...new Set(candidateIds)].flatMap(id => {
    const item = options.hypotheses.find(candidate => candidate.id === id);
    return item ? [{text:item.text,verification:item.verification,evidence:item.evidence}] : [];
  }).slice(0,3);
  return {recommendations,hypotheses};
}

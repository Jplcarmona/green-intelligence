import { asksRanking, breakdownClause, civil, comparesPeriods, explicitSpan, forecastActivity, months, normalize, purchaseActivity, saleActivity } from './assistant-query.mjs';
import { periodBounds } from './assistant-tools.mjs';

const dimensionPhrases = [
  ['month',/\b(?:mes(?:es)?|mensual(?:mente)?)\b/], ['year',/\bano(?:s)?\b/], ['date',/\b(?:dia|fecha)(?:s)?\b/],
  ['city',/\bciudad(?:es)?\b/], ['segment',/\b(?:sector|segmento)(?:s|es)?\b/],
  ['client',/\b(?:cliente|comprador)(?:s|es)?\b/], ['product',/\b(?:producto|referencia|articulo)s?\b/],
  ['category',/\bcategorias?\b/], ['unit',/\bunidades?\b/],
  ['supplier',/\b(?:proveedor|abastecedor)(?:es)?\b/], ['currency',/\bmonedas?\b/], ['active',/\b(?:estado|actividad)\b/],
  ['country',/\bpais(?:es)?\b/], ['region',/\b(?:region(?:es)?|departamentos?|barrios?)\b/],
  ['seller',/\b(?:vendedor(?:es)?|canal(?:es)?|sucursal(?:es)?)\b/],
];
const measurePhrases = [
  ['average_price',/\b(?:(?:precio|costo)(?:\s+unitario)?\s+(?:promedio|medio)|promedio (?:de |del )?(?:precio|costo unitario))\b/],
  ['average_discount',/\b(?:descuento promedio|descuento medio|promedio de descuento)\b/],
  ['average',/\b(?:ticket (?:promedio|medio)|importe (?:promedio|medio)|gasto (?:medio|promedio)(?:\s+por\s+(?:operacion|venta|compra|registro))?|promedio (?:por|de) (?:venta|compra|transaccion|operacion))\b/],
  ['amount',/\b(?:importes?|monto|factur\w*|ingresos|(?:total|valor) (?:de )?(?:ventas?|compras?))\b/],
  ['count',/\b(?:transacciones|registros|operaciones|cuantas (?:ventas|compras)|numero de (?:ventas|compras))\b/],
  ['buyers',/\b(?:compradores|clientes distintos|clientes unicos|cuantos clientes)\b/],
  ['products',/\b(?:productos? (?:distint\w*|unic\w*|diferentes?)|referencias? (?:distint\w*|diferentes?|unic\w*)|codigos? de producto (?:distint\w*|diferentes?|unic\w*)|cuantos productos)\b/],
  ['units',/\b(?:unidades|volumen|cantidad (?:vendida|comprada))\b/],
  ['baseline_units',/\b(?:referencia|promedio) (?:de )?4 semanas\b/],
  ['model_units',/\b(?:gradient boosting|modelo avanzado)\b/],
];
const metricBreakdown = /^(?:unidades|volumen|importe|valor|factur\w*|ingresos|transacciones|registros|numero de (?:ventas|compras)|cantidad|ticket promedio)\b/;
const customerLocation = /^(?:(?:la )?ubicacion de|donde (?:estan|se (?:encuentran|ubican))) (?:los |nuestros )?(?:clientes|compradores)$/;

export function explicitGoldMeasures(text) {
  const grouping = breakdownClause(text);
  const metricText = grouping && (grouping.distributive || !metricBreakdown.test(grouping.value))
    ? text.replace(grouping.phrase,'') : text;
  return measurePhrases.filter(([,pattern]) => pattern.test(metricText)).map(([key]) => key);
}

export function wantsGoldTotal(text) {
  return /^[¿ ]*(?:(?:dime|dame)\s+)?(?:cuant[oa]s? (?:vendimos|facturamos|compramos|desembolsamos|pagamos|ventas|compras|registros|clientes)|(?:que|cual (?:es|fue) el) (?:importe|total|valor|monto))\b/.test(text)
    && !breakdownClause(text) && !/\b(?:separad\w*|desglos\w*|distribu\w*|agrup\w*|donde|mes a mes|tendencia|evolucion)\b/.test(text);
}

export function rankingMetricReply(text) {
  const reply = text.replace(/^[¿¡? ]*(?:(?:ordenalo|ordena) por |por )?(?:el |la )?/,'').replace(/[?!. ]+$/,'');
  if (!/^[a-z][a-z ]{1,45}$/.test(reply) || /\b(?:y|o|por|en|durante|desde|hasta|con|sin|top|ranking)\b/.test(reply)) return;
  return measurePhrases.find(([,pattern]) => pattern.test(reply))?.[0];
}

const readIds = list => new Set(list.map(field => field.id));
const datasetOf = (catalog,id) => catalog.datasets.find(spec => spec.id === id);
const monthStart = day => day.slice(0,8) + '01';
const yearStart = day => day.slice(0,4) + '-01-01';
const entityFields = { client:'client_id', product:'product_id' };
const monthWords = months.join('|');
const followUpStart = new RegExp('^[¿? ]*(?:y |ahora |solo |filtra\\b|hazlo\\b|agrega\\b|anade\\b|ademas\\b|por (?!que\\b|favor\\b)|desde |entre |sin |(?:de |en |para )?cada |en (?:\\d|el mes\\b|(?:' + monthWords + ')\\b))');
const openPeriod = new RegExp('\\b(?:antes|despues) de(?:l)?\\s+(?:(?:el\\s+)?(?:' + monthWords + ')\\b|\\d{1,2}/|(?:19|20)\\d{2}\\b)');
export function isGoldFollowUp(text) {
  return followUpStart.test(text) || /^[¿? ]*top\s+\d{1,3}[?!. ]*$/.test(text)
    || /^[¿? ]*compar\w*\s+/.test(text) && !saleActivity.test(text) && !purchaseActivity.test(text);
}
const currencyTerms = /\b(?:en moneda|moneda(?:\s+original)?(?:\s+(?:fue|es|sea|en))?|solo(?:\s+en)?|originalmente en|operaciones en|en)\s+(usd|cop|dolares?|pesos(?: colombianos)?)\b/;
const stateTerms = {
  voided:/\b(?:anulad\w*|cancelad\w*)\b/,
  confirmed:/\b(?:confirmad\w*|vigentes?)\b/,
};
const comparators = {
  'mas de':'gt','menos de':'lt','mayor a':'gt','mayores a':'gt','superior a':'gt','superiores a':'gt',
  'menor a':'lt','menores a':'lt','inferior a':'lt','inferiores a':'lt','al menos':'gte','como minimo':'gte','como maximo':'lte','hasta':'lte',
  'por encima de':'gt','por debajo de':'lt',
};
const amountThreshold = new RegExp('\\b(' + Object.keys(comparators).join('|') + ')\\s+'
  + '(\\d+(?:[.,]\\d+)*)\\s*(millones|millon|mil)?\\s*(pesos(?: colombianos)?|cop|dolares?|usd|unidades?)?(?=$|[\\s?.,!])','g');
const removeFilters = {
  moneda:['currency'], ciudad:['city'], cliente:['client','client_id'], producto:['product','product_id'],
  proveedor:['supplier'], importe:['amount'], estado:['status','active'], sector:['segment'], categoria:['category'],
};
const bothCurrencies = /\b(?:cop|usd|pesos(?: colombianos)?|dolares?)\s+(?:y|o)\s+(?:en\s+)?(?:cop|usd|pesos(?: colombianos)?|dolares?)\b/;
const geographic = /\b(?:pais(?:es)?|region(?:es)?|departamentos?|barrios?)\b/;
const joinedOperations = /\b(?:ventas?|vendimos|vendemos|facturacion|compras?|compramos|adquirimos)\s+(?:y|o|vs|versus|frente a|comparadas? con)\s+(?:las |lo que )?(?:ventas?|vendimos|vendemos|compras?|compramos|compra|adquirimos)\b/;
export const rankingWithoutGroup = {
  missing:'group',
  clarify:'¿Quieres ordenar clientes, productos, ciudades o proveedores? Elige un grupo e indica qué indicador quieres usar.',
  interpretation:['Pediste un ranking. Falta precisar qué debe representar cada fila.'],
};

function mentionedState(text) {
  const negated = /\b(?:sin (?:contar |incluir |considerar )?(?:las |los )?|excluy\w* (?:las |los )?|no (?:las |los )?)(anulad\w*|cancelad\w*|confirmad\w*|vigentes?)\b/i.exec(text);
  if (negated) return stateTerms.voided.test(negated[1]) ? 'confirmed' : 'voided';
  if (stateTerms.voided.test(text)) return stateTerms.confirmed.test(text) ? 'both' : 'voided';
  if (stateTerms.confirmed.test(text)) return 'confirmed';
}

function numericFilters(text) {
  return [...text.matchAll(amountThreshold)].flatMap(([, comparator, raw, scale, unit]) => {
    if (!scale && !unit && (comparator === 'hasta' || !/\b(?:ventas?|compras?|importes?|montos?|valores?|valor|cantidad)\b/.test(text))) return [];
    const number = Number(raw.replace(/\.(?=\d{3}(?:\D|$))/g,'').replace(',','.'));
    const value = number * (scale === 'mil' ? 1_000 : scale ? 1_000_000 : 1);
    if (!Number.isFinite(value)) return [];
    return [{ field:/^unidad/.test(unit ?? '') || (!unit && /\bcantidad por (?:registro|venta|compra)\b/.test(text)) ? 'quantity' : 'amount',
      op:comparators[comparator], value, unit }];
  });
}

function supplierValue(question) {
  const match = question.match(/\b(?:compras?|compramos|adquisiciones?)\s+(al|del|a|de|para)\s+(?:(?:el\s+)?(proveedor)\s+(?:llamado\s+)?)?(?:"([^"]+)"|«([^»]+)»|([^?!.;,]+?)(?=\s+(?:en|durante|desde|hasta|entre|este mes|por|de cada|para cada|con descuento|sin descuento|frente)\b|[?!.;,]|$))/iu);
  if (!match) return;
  const [, relation, explicit, quoted, angleQuoted, plain] = match;
  const name = (quoted ?? angleQuoted ?? plain)?.trim();
  if (!name) return;
  if (explicit || quoted || angleQuoted) return name;
  if (/^a(?:l)?$/i.test(relation)
      && !/^(?:proveedores?\b|nuestros proveedores\b|cada\b|[0-9]|el |la |los |las |este |ese |menos\b|(?:primera|segunda) quincena|mes\b|ano\b|hoy\b|ayer\b)/.test(normalize(name))
      && !months.includes(normalize(name).split(/\s+/)[0])) return name;
}

export function goldQuestionClarification(text,prior,latest) {
  if (!saleActivity.test(text) && !purchaseActivity.test(text) && !['sales','purchases'].includes(prior?.dataset)) return null;
  if (saleActivity.test(text) && purchaseActivity.test(text) && comparesPeriods(text) && !joinedOperations.test(text)) {
    return '¿Quieres comparar ventas y compras en el mismo periodo? Si necesitas un periodo distinto para cada operación, consulta las dos cifras por separado.';
  }
  if (/\b(?:vendedor(?:es|a|as)?|asesores? (?:comercial(?:es)?|de ventas))\b/.test(text)) {
    return 'Gold registra las operaciones, pero no el vendedor que las atendió. El ranking por vendedor requiere incorporar ese dato.';
  }
  if (/\b(?:que|cual(?: es| fue) el) porcentaje\b|\b(?:porcentaje|participacion|proporcion) de (?:las )?(?:ventas|compras)\b/.test(text)) {
    return '¿Quieres calcular el porcentaje por número de registros o por importe en COP? En Gold puedes consultar los valores por moneda para calcularlo.';
  }
  if (geographic.test(text)) {
    return 'Gold registra ciudad para clientes y proveedor para compras. En este conjunto de datos no hay país, región, departamento ni barrio.';
  }
  if (/\b(?:no|nunca)\s+(?:(?:se|ha|han|hayan|habian)\s+)*(?:compran|compraron|comprado|vendieron|vendimos|vendido)\b/.test(text)) {
    return 'Para identificar quién no compró o qué no se vendió hace falta definir el universo a comparar, como el catálogo activo vigente y el periodo. El asistente aún no cruza el catálogo con las operaciones ausentes.';
  }
  if (/\b(?:excluy\w*|excepto|sin (?:el|la|los|las) (?:cliente|productos?|proveedor|ciudad)|sin (?:cli|pro)[- ]?\d+)\b/.test(text)
      && !/\b(?:excluy\w*|excepto) (?:los |las )?(?:confirmad\w*|anulad\w*|cancelad\w*)\b/.test(text)) {
    return 'El asistente puede restringir la consulta a un cliente, producto o lugar. Para excluir un valor concreto todavía necesita un filtro de exclusión.';
  }
  if (/\b(?:entre|de)\s+\d+(?:[.,]\d+)?(?:\s+(?:mil|millon(?:es)?))?\s+(?:y|a)\s+\d+(?:[.,]\d+)?\s+(?:cop|usd|dolares?|pesos|mil|millon(?:es)?)\b/.test(text)) {
    return 'Indica el intervalo como «al menos X COP y como máximo Y COP» para aplicar ambos límites.';
  }
  if (/\b(?:reembolsos?|devoluciones?|devolucion)\b/.test(text)) {
    return 'Gold tiene ventas confirmadas y anuladas. Esta consulta requiere un registro de devoluciones o reembolsos vinculado a las ventas.';
  }
  if (openPeriod.test(text) && explicitSpan(text,latest).asOf) {
    return 'Indica las dos fechas que delimitan el periodo, por ejemplo «desde 01/01/2026 hasta 30/09/2026».';
  }
  if (/\b(?:manana|pasado manana)\b/.test(text) && !forecastActivity.test(text)) {
    return 'Los registros de ventas y compras llegan hasta el último corte. Si buscas una previsión, puedes consultar el pronóstico semanal de ventas guardado.';
  }
  return null;
}

export function goldModelCatalog(catalog) {
  return catalog.datasets.map(dataset => ({
    dataset:dataset.id, label:dataset.label, measures:dataset.measures.map(field => field.id),
    dimensions:dataset.dimensions.map(field => field.id),
    filters:dataset.filters.filter(field => !['date','month','year'].includes(field.type)).map(field => [field.id,field.ops]),
    labels:Object.fromEntries([...dataset.filters,...dataset.dimensions,...dataset.measures].map(field => [field.id,
      field.id === 'city' ? 'Ciudad registrada del cliente' : field.label])),
  }));
}

function datasetFromQuestion(text,intent) {
  if (forecastActivity.test(text)) return 'forecast';
  if (/\b(?:stock|inventario|existenci\w*)\b/.test(text)) return 'stock';
  if (intent?.kind === 'directory') return intent.entity === 'products' ? 'products' : 'customers';
  if (intent?.kind === 'sales' || intent?.kind === 'purchases') return intent.kind;
  if (saleActivity.test(text)) return 'sales';
  if (/\b(?:compras?|adqui\w*|proveedores?)\b/.test(text)) return 'purchases';
  if (/\b(?:catalogo|distribuc\w*|por|repart\w*)\b/.test(text)) {
    if (/\bclientes\b/.test(text)) return 'customers';
    if (/\bproductos\b/.test(text)) return 'products';
  }
}

export function authenticatedFilters(question,dataset,intent,prior) {
  const text = normalize(question);
  const allowed = readIds(dataset.filters);
  const removal = text.match(/\bsin\s+(?:(?:el\s+)?filtro(?:s)?\s+(?:de\s+)?)?(moneda|ciudad|cliente|producto|proveedor|importe|estado|sector|categoria)\b/)?.[1];
  const cleared = /\bsin filtros\b(?!\s+de)/.test(text) ? [...allowed] : removeFilters[removal] ?? [];
  const filters = (prior?.filters ?? []).filter(filter => allowed.has(filter.field) && !cleared.includes(filter.field)
    && dataset.filters.find(field => field.id === filter.field)?.ops.includes(filter.op));
  const set = (field,value,op = 'eq') => {
    if (!allowed.has(field) || cleared.includes(field) || value == null) return;
    const index = filters.findIndex(filter => filter.field === field && filter.op === op);
    const valueFilter = { field,op,value };
    if (index !== -1) filters.splice(index,1,valueFilter);
    else filters.push(valueFilter);
  };
  if (intent?.city && (!prior || !/\bsin\b/.test(text))) set('city',intent.city);
  if (typeof intent?.active === 'boolean') set('active',intent.active);
  const customerStatus = /\bclientes? (inactiv[oa]s?|activ[oa]s?)\b/.exec(text)?.[1];
  if (customerStatus) set('customer_active',!customerStatus.startsWith('inactiv'));
  if (/\bcon descuento\b/.test(text)) set('discount',0,'gt');
  if (/\bsin descuento\b/.test(text)) set('discount',0);
  const status = mentionedState(text);
  if (status && status !== 'both') set('status',status);
  const currency = text.match(currencyTerms)?.[1];
  if (bothCurrencies.test(text)) {
    const existing = filters.findIndex(filter => filter.field === 'currency');
    if (existing !== -1) filters.splice(existing,1);
  } else if (currency) set('currency',/^(?:usd|dolar)/.test(currency) ? 'USD' : 'COP');
  for (const { field,op,value } of numericFilters(text)) set(field,value,op);
  const code = question.match(/\b(?:PRO|CLI)[- ]?\d+\b/i)?.[0];
  if (code) set(/^pro/i.test(code) ? 'product_id' : 'client_id',code.replace(' ','').toUpperCase());
  if (intent?.resolvedEntity) set(entityFields[intent.groupBy],intent.query);
  const supplier = allowed.has('supplier') && supplierValue(question);
  if (supplier) set('supplier',supplier);
  return filters;
}

function dateScope(text,intent,latest,prior) {
  const span = explicitSpan(text,latest,prior?.asOf ?? latest);
  if (span.invalidDate || span.invalidRange || span.ambiguousDates) return null;
  const asOf = span.asOf ?? intent?.asOf ?? prior?.asOf ?? latest;
  const all = /\b(?:todo el historial|historico completo|desde el inicio|todos los periodos)\b/.test(text);
  const startDate = all ? undefined : span.startDate ?? (span.asOf ? monthStart(asOf) : prior ? prior.startDate :
    intent?.startDate ?? (intent?.period === 'year' ? yearStart(asOf) : intent?.period === 'month' ? monthStart(asOf) : undefined));
  return { asOf, ...(startDate ? { startDate } : {}) };
}

export function validGoldContext(input,catalog) {
  const dataset = datasetOf(catalog,input?.dataset);
  if (!dataset || !Array.isArray(input.measures) || !Array.isArray(input.dimensions) || !Array.isArray(input.filters)) return null;
  const measures = readIds(dataset.measures), dimensions = readIds(dataset.dimensions);
  if (!input.measures.length || input.measures.length > 3 || input.dimensions.length > 3 || input.filters.length > 8
      || !input.measures.every(id => measures.has(id)) || !input.dimensions.every(id => dimensions.has(id))) return null;
  const filters = input.filters.filter(filter => filter && typeof filter === 'object' && filter.value !== null
    && ['boolean','number','string'].includes(typeof filter.value) && String(filter.value).length <= 120
    && dataset.filters.some(field => field.id === filter.field && field.ops.includes(filter.op)))
    .map(({field,op,value}) => ({field,op,value}));
  if (filters.length !== input.filters.length) return null;
  const clean = { dataset:dataset.id, measures:[...new Set(input.measures)], dimensions:[...new Set(input.dimensions)], filters };
  for (const name of ['startDate','asOf']) if (civil(input[name])) clean[name] = input[name];
  if (Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 50) clean.limit = input.limit;
  if ([...clean.measures,...clean.dimensions].includes(input.orderBy)) clean.orderBy = input.orderBy;
  if (['asc','desc'].includes(input.order)) clean.order = input.order;
  return clean;
}

export function cityGoldPlan(question,intent,catalog,latest) {
  const dataset = datasetOf(catalog,'sales');
  if (!dataset || !readIds(dataset.dimensions).has('city')) return null;
  const scope = dateScope(normalize(question),intent,latest,null);
  if (!scope) return null;
  const metric = ['count','average','units'].includes(intent.metric) ? intent.metric : 'amount';
  const measures = metric === 'units' ? [metric] : [metric,metric === 'count' ? 'amount' : 'count'];
  return { dataset:'sales', measures, dimensions:['city'], ...scope, filters:authenticatedFilters(question,dataset,intent,null),
    orderBy:metric, order:intent.order ?? 'desc', limit:50 };
}

export function composeGoldPlan(question,intent,prior,catalog,latest,rankBy) {
  const text = normalize(question);
  const carry = prior && isGoldFollowUp(text);
  if (intent?.invalidDate || intent?.invalidRange || intent?.invalidComparison || intent?.ambiguousDates) return null;
  if (intent?.unsupportedRanking === 'customer-risk' && datasetOf(catalog,'risk')) {
    const requested = Number(text.match(/\b(?:top|los|las)\s+(\d{1,3})\b/)?.[1] ?? 10);
    const filters = [{ field:'model_id',op:'eq',value:/\brecompra\b/.test(text) ? 'purchase-forecast' : 'churn-forecast' }];
    const percent = text.match(/\b(?:mayor(?:es)? (?:a|al)|al menos|desde|superior(?:es)? (?:a|al))\s+(\d+(?:[,.]\d+)?)\s*%/)?.[1];
    if (percent) filters.push({ field:'probability', op:'gte', value:Number(percent.replace(',','.')) });
    return { dataset:'risk', measures:['probability'], dimensions:['client'], filters, asOf:intent.asOf ?? latest,
      orderBy:'probability', order:/\b(?:menos|menor)\b/.test(text) ? 'asc' : 'desc', limit:Math.max(1,Math.min(requested,50)) };
  }
  if (intent?.metric === 'profit'
      || /\b(?:ganancia|rentabil\w*|margen|riesgo|recompra|inactividad comercial|pedido[s]? sugerid\w*)\b/.test(text)) return null;
  const mixed = saleActivity.test(text) && purchaseActivity.test(text) && joinedOperations.test(text);
  const id = mixed ? 'sales' : datasetFromQuestion(text,intent) ?? (carry ? prior.dataset : undefined);
  const dataset = datasetOf(catalog,id);
  if (mixed && (!dataset || !datasetOf(catalog,'purchases'))) return { clarify:'Tu rol necesita acceso a ventas y compras para comparar ambos registros.' };
  if (id === 'forecast' && !dataset) return { clarify:'Tu rol no tiene acceso al pronóstico guardado de ventas.' };
  if (!dataset) return null;
  const changedDataset = carry && prior.dataset !== id;
  const span = explicitSpan(text,latest,carry ? prior.asOf ?? latest : latest);
  const forecastDates = id === 'forecast' && !!span.startDate;
  const forecastCode = forecastDates && /\bpro[- ]?\d+\b/i.test(question);
  if (intent?.query && !forecastCode
      && (!intent.resolvedEntity || id !== intent.kind || !readIds(dataset.filters).has(entityFields[intent.groupBy]))) return null;
  if (forecastDates && !forecastCode && /\b(?:del producto|para el producto)\s+\S/.test(text)) {
    return { clarify:'Indica el código del producto para filtrar las semanas del pronóstico guardado.' };
  }
  const breakdown = breakdownClause(text);
  const by = (breakdown?.value ?? '').split(/\b(?:solo moneda|sin filtro|frente|vs|versus|respecto a)\b/)[0].trim();
  const metricClause = !breakdown?.distributive && metricBreakdown.test(by);
  let clause = metricClause ? '' : by;
  const ranking = asksRanking(text);
  if (ranking || /\b(?:cual(?:es)?|quien(?:es)?)\b/.test(text)) clause += ' ' + text.split(/\b(?:con mas|con menos|con mayor|con menor|por|que mas|en|durante)\b/,1)[0];
  const allMonths = /\btodos los meses\b/.test(text);
  if (allMonths || /\bmes a mes\b/.test(text)) clause += ' mensual';
  if (bothCurrencies.test(text)) clause += ' moneda';
  const groupIds = readIds(dataset.dimensions), measureIds = readIds(dataset.measures);
  const byCustomerLocation = id === 'sales' && customerLocation.test(by);
  const namedDimensions = byCustomerLocation ? ['city'] : dimensionPhrases.filter(([,pattern]) => pattern.test(clause)).map(([key]) => key);
  const dimensions = namedDimensions.map(key => key === 'active' && groupIds.has('status') ? 'status' : key);
  if (breakdown?.distributive && !dimensions.length) {
    return { clarify:'¿Cómo quieres separar los resultados? Indica un grupo disponible en Gold, como producto o mes.',
      semanticBreakdown:true, dataset:id, interpretation:['Pediste un desglose. Falta identificar el grupo solicitado en Gold.'] };
  }
  if (dimensions.includes('city') && (id === 'purchases' || mixed)) {
    return { clarify:'Gold tiene ciudad del cliente para ventas. Para compras registra el proveedor. ¿Quieres ventas por ciudad o compras por proveedor?' };
  }
  if (dimensions.some(key => !groupIds.has(key))) return { clarify:'El catálogo Gold disponible para tu rol no tiene ese desglose para esta consulta. Indica un grupo que figure entre las fuentes disponibles.' };
  const thresholds = numericFilters(text);
  const currency = currencyTerms.test(text);
  const supplier = id === 'purchases' && supplierValue(question);
  const clientStatus = /\bclientes? (inactiv[oa]s?|activ[oa]s?)\b/.test(text) && id === 'sales';
  const discount = /\b(?:con|sin) descuento\b/.test(text) && ['sales','purchases'].includes(id);
  const filterIds = readIds(dataset.filters);
  if ((clientStatus && !filterIds.has('customer_active')) || (discount && !filterIds.has('discount'))
      || (currency && !filterIds.has('currency')) || (supplier && !filterIds.has('supplier'))) {
    return { clarify:'Tu consulta pide un filtro que no está disponible para este conjunto de Gold con tu rol.' };
  }
  if (thresholds.some(({ unit }) => /^(?:usd|dolar)/.test(unit ?? ''))) {
    return { clarify:'El filtro por importe de Gold se aplica en COP. Indica el umbral en pesos colombianos.' };
  }
  if (/\b(?:convierte|expresa|muestra el importe|da(?:me)? el total|total|importe|monto|valor)\s+(?:\w+\s+){0,2}(?:a|en)\s+(?:usd|dolares?)\b/.test(text)
      && !/\b(?:original|originalmente|facturad\w*|registrad\w*|moneda)\b/.test(text)) {
    return { clarify:'¿Quieres filtrar las operaciones registradas en USD o convertir el total a USD? Gold publica este indicador en COP con la TRM guardada.' };
  }
  const measureText = breakdown && !metricClause ? text.replace(breakdown.phrase, '') : text;
  const requested = measurePhrases.filter(([,pattern]) => pattern.test(measureText)).map(([key]) => key)
    .filter(key => !(key === 'buyers' && !['sales','purchases'].includes(id)) && !(key === 'products' && !['sales','purchases'].includes(id)));
  if (requested.some(key => !measureIds.has(key)) || thresholds.some(({field}) => !readIds(dataset.filters).has(field))) {
    return { clarify:'La medida o el filtro solicitado no está disponible para este conjunto de datos de Gold con tu rol.' };
  }
  const measures = requested;
  const primary = ranking && metricClause ? measurePhrases.find(([,pattern]) => pattern.test(by.split(/\s+(?:y|o)\s+/,1)[0]))?.[0] : undefined;
  const alternative = by.split(/\s+o\s+/).slice(1).join(' ');
  const alternativeMeasures = primary && measurePhrases.filter(([key,pattern]) => key !== primary && measures.includes(key) && pattern.test(alternative));
  const choices = alternativeMeasures?.length ? [primary,...alternativeMeasures.map(([key]) => key)] : [];
  const chosen = choices.includes(rankBy) ? rankBy : undefined;
  if (choices.length && !chosen) {
    const names = choices.map(key => dataset.measures.find(item => item.id === key).label);
    return { missing:'metric', clarify:'¿Qué indicador quieres usar para ordenar? Puedo mostrar ambos y ordenar la tabla por el que elijas.',
      interpretation:['Pediste un ranking con dos posibles indicadores para ordenar. ' + names.join(' o ') + '.'] };
  }
  const status = mentionedState(text);
  if ((status || dimensions.includes('status')) && !readIds(dataset.filters).has('status')) return { clarify:'El estado solicitado todavía no está habilitado para esta consulta de Gold.' };
  if ((status === 'both' || dimensions.includes('status')) && !status) return { clarify:'Puedes consultar los registros confirmados y los anulados por separado. ¿Cuál de los dos estados quieres consultar?' };
  if ((status === 'voided' || status === 'both') && !measures.length && measureIds.has('count')) measures.push('count');
  const inherited = carry && !changedDataset ? prior : null;
  const distributed = breakdown?.distributive && dimensions.length > 0;
  const firstGroupWord = by.replace(/^(?:el|la|los|las) /,'').split(/\s+/,1)[0];
  const explicitGroup = byCustomerLocation || (!metricClause && dimensionPhrases.some(([,pattern]) => pattern.test(firstGroupWord)));
  const capability = carry || mixed || span.comparison || forecastDates || distributed || explicitGroup || (ranking && dimensions.length > 0) || dimensions.length > 1 || measures.length > 1
    || dimensions.some(key => ['category','currency','date','year','unit','active'].includes(key))
    || measures.some(key => ['buyers','products','model_units','baseline_units','average_price','average_discount'].includes(key))
    || status === 'both' || status === 'voided' || status === 'confirmed' && stateTerms.voided.test(text)
    || (intent?.resolvedEntity && dimensions.length > 0) || currency || thresholds.length > 0 || clientStatus || discount || supplier;
  const requestedMeasures = measures.length ? measures : inherited ? prior.measures :
    changedDataset ? prior.measures.filter(key => measureIds.has(key)) : [];
  if (!requestedMeasures.length) requestedMeasures.push(measureIds.has('amount') ? 'amount' : dataset.measures[0].id);
  const explicitMeasures = inherited && /\b(?:tambien|agrega|anade|ademas)\b/.test(text)
    ? [...new Set([...prior.measures,...requestedMeasures])] : requestedMeasures;
  const bareRemoval = /\bsin (ciudad|moneda|cliente|producto|proveedor|sector|categoria)\b/.exec(text)?.[1];
  const changedDimensions = inherited && bareRemoval && !prior.filters.some(({field}) => removeFilters[bareRemoval].includes(field))
    ? prior.dimensions.filter(key => !removeFilters[bareRemoval].includes(key)) : inherited?.dimensions;
  const resultDimensions = allMonths && inherited ? [...new Set(['month',...prior.dimensions])]
    : dimensions.length ? dimensions : /\bsin (?:desglose|agrupar)\b/.test(text) ? []
    : inherited ? changedDimensions : changedDataset ? prior.dimensions.filter(key => groupIds.has(key))
    : groupIds.has(intent?.groupBy) && !intent?.resolvedEntity ? [intent.groupBy] : [];
  if (ranking && !resultDimensions.length) return rankingWithoutGroup;
  if (!capability) return null;
  const scope = forecastDates ? { asOf:latest, startDate:span.startDate } : dateScope(text,intent,latest,carry ? prior : null);
  if (!scope) return null;
  if (id === 'stock' && distributed && !span.startDate && !inherited?.startDate) delete scope.startDate;
  if (resultDimensions.length > 3 || explicitMeasures.length > 3) {
    return { clarify:'Puedes combinar hasta tres medidas y tres desgloses por consulta. ¿Cuáles quieres conservar?' };
  }
  const top = text.match(/\btop\s+(\d{1,3})\b/)?.[1];
  if (top && Number(top) < 1) return { clarify:'Indica cuántos resultados quieres ver. El mínimo es uno.' };
  const rowLimit = catalog.limits?.rows ?? 50;
  const limit = allMonths ? rowLimit : top ? Math.min(Number(top),rowLimit) : intent?.limit ?? (distributed ? rowLimit : carry ? prior.limit : undefined);
  const orderBy = allMonths ? 'month' : chosen ?? (explicitMeasures.includes(primary) ? primary
    : inherited && [...explicitMeasures,...resultDimensions].includes(prior.orderBy) ? prior.orderBy : undefined);
  const order = allMonths ? 'asc' : intent?.order ?? (carry ? prior.order : undefined);
  const filters = authenticatedFilters(question,dataset,intent,carry ? prior : null);
  if (forecastDates) {
    const previousEnd = filters.findIndex(item => item.field === 'date' && item.op === 'lte');
    if (previousEnd !== -1) filters.splice(previousEnd,1);
    filters.push({ field:'date',op:'lte',value:span.asOf });
  }
  if (changedDataset) {
    const compatible = new Set(['currency','status','amount','date','month','year','quantity']);
    for (let i = filters.length - 1; i >= 0; i--) if (!compatible.has(filters[i].field)) filters.splice(i,1);
  }
  const result = { dataset:id, measures:explicitMeasures, dimensions:resultDimensions,
    filters,
    ...(dataset.dated ? scope : {}), ...(limit ? { limit } : {}), ...(order ? { order } : {}), ...(orderBy ? { orderBy } : {}) };
  if (mixed) {
    const purchases = datasetOf(catalog,'purchases');
    if (!result.dimensions.every(key => readIds(purchases.dimensions).has(key))
        || !result.measures.every(key => readIds(purchases.measures).has(key))
        || !result.filters.every(({field}) => readIds(purchases.filters).has(field))) {
      return { clarify:'Ventas y compras usan campos diferentes en Gold. Indica un desglose común, como mes o producto, o consulta cada operación por separado.' };
    }
    const parts = [result,{ ...result,dataset:'purchases' }];
    if (span.comparison) {
      const { startDate,asOf } = span.comparison;
      return { parts:parts.flatMap(part => [part,{ ...part,startDate,asOf }]), axis:'Operación y periodo' };
    }
    return { parts, axis:'Operación' };
  }
  if (status === 'both') {
    const parts = ['confirmed','voided'].map(value => ({ ...result,
      filters:[...filters.filter(item => item.field !== 'status'),{ field:'status',op:'eq',value }] }));
    if (span.comparison) {
      const { startDate,asOf } = span.comparison;
      return { parts:parts.flatMap(part => [part,{ ...part,startDate,asOf }]), axis:'Estado y periodo' };
    }
    return { parts, axis:'Estado' };
  }
  if (intent?.compare || span.comparison) {
    if (!dataset.dated || !['sales','purchases'].includes(id)) return { clarify:'Indica dos periodos para comparar ventas o compras de Gold.' };
    if (!comparesPeriods(text) && inherited) return result;
    const alignment = span.period ?? intent.period ?? 'month';
    const priorPeriod = span.comparison ?? (() => {
      const [, previous] = periodBounds(scope.asOf,alignment,alignment === 'all' ? scope.startDate : undefined);
      return previous && { startDate:previous.start, asOf:previous.end };
    })();
    if (!priorPeriod) return { clarify:'Indica dos periodos para poder calcular la comparación.' };
    return { parts:[result,{ ...result, startDate:priorPeriod.startDate, asOf:priorPeriod.asOf }], axis:'Periodo' };
  }
  if (inherited && !dimensions.length && !measures.length && JSON.stringify(filters) === JSON.stringify(prior.filters)
      && scope.startDate === prior.startDate && scope.asOf === prior.asOf && limit === prior.limit && order === prior.order
      && resultDimensions.length === prior.dimensions.length && !/\b(?:sin filtros?|sin (?:moneda|ciudad|cliente|producto))\b/.test(text)) return null;
  return result;
}

export function validateModelGold(raw,question,intent,prior,catalog,latest) {
  if (!raw?.dataset || !Array.isArray(raw.measures)) return null;
  const text = normalize(question);
  const inherited = prior?.dataset === raw.dataset && isGoldFollowUp(text) ? prior : null;
  const candidate = validGoldContext({ ...raw,dimensions:raw.dimensions ?? inherited?.dimensions ?? [],
    filters:raw.filters ?? inherited?.filters ?? [] },catalog);
  if (!candidate) return null;
  const dataset = datasetOf(catalog,candidate.dataset);
  if (intent?.query && (!intent.resolvedEntity || candidate.dataset !== intent.kind
      || !readIds(dataset.filters).has(entityFields[intent.groupBy]))) return null;
  const proposedFilters = candidate.filters.filter(({ field,op,value }) => {
    if (op !== 'eq' || typeof value !== 'string' || text.includes(normalize(value))) return true;
    if (field === 'status' && value === 'confirmed') return false;
    return !candidate.dimensions.includes(field) || !/^(?:all|tod[oa]s?)$/i.test(value);
  });
  const filters = proposedFilters.filter(filter => {
    if (inherited?.filters.some(old => old.field === filter.field && old.op === filter.op && old.value === filter.value)) return true;
    if (typeof filter.value === 'boolean') return /activ[oa]s?|habilitad[oa]s?/.test(text);
    return normalize(String(filter.value)).length >= 1 && text.includes(normalize(String(filter.value)));
  });
  if (filters.length !== proposedFilters.length) return null;
  const breakdown = breakdownClause(text);
  const asksOnlyTotal = wantsGoldTotal(text);
  if (!inherited && asksOnlyTotal) candidate.dimensions = [];
  if (breakdown && candidate.dimensions.length === 0 && (breakdown.distributive || intent?.groupBy)) return null;
  if (!candidate.dimensions.length && asksRanking(text)) return null;
  const explicitMeasures = explicitGoldMeasures(text).filter(key => readIds(dataset.measures).has(key));
  if (explicitMeasures.length) candidate.measures = explicitMeasures.slice(0,3);
  else if (!inherited && !/\b(?:y|ademas|junto con)\b/.test(text)) candidate.measures = candidate.measures.slice(0,1);
  if (candidate.orderBy && ![...candidate.measures,...candidate.dimensions].includes(candidate.orderBy)) delete candidate.orderBy;
  const scope = dateScope(text,intent,latest,inherited);
  if (!scope) return null;
  if (!inherited && !breakdown && scope.startDate?.slice(0,7) === scope.asOf.slice(0,7)
      && !/\b(?:mes a mes|mensual(?:mente)?)\b/.test(text)) {
    candidate.dimensions = candidate.dimensions.filter(key => key !== 'month');
  }
  const { limit,asOf,startDate,...validated } = candidate;
  const mentionsLimit = limit && new RegExp('\\b' + limit + '\\b').test(text);
  const requestedLimit = intent?.limit ?? (mentionsLimit ? limit : inherited?.limit);
  return { ...validated, filters:authenticatedFilters(question,dataset,intent,{ filters }),
    ...(requestedLimit ? { limit:requestedLimit } : {}), ...(dataset.dated ? scope : {}) };
}

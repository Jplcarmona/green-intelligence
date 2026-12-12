import { civil, explicitSpan, forecastActivity, months, normalize } from './assistant-query.mjs';
import { explicitGoldMeasures } from './assistant-gold-plan.mjs';
import { namedRecord } from './assistant.mjs';

const request = (name,args,exact = false) => ({function:{name,arguments:args},exact});
const monthFollowUp = new RegExp('^[¿¡ ]*(?:y|ahora)\\s+(?:en|durante)\\s+(' + months.join('|') + ')(?: (?:de )?\\d{4})?[.?! ]*$');
const clientOperation = /\b(?:cuanto|importe|total|valor|monto|ventas?|facturacion)\b/;
const clientPurchase = /\b(?:compro|compraron|compras?|ventas?|vendimos|vendio|facturo|facturacion)\b/;
const reactivation = /\b(?:retomaron (?:sus |las )?compras|volvieron a comprar|reactivaron(?: sus compras)?|regresaron a comprar)\b/;
const cause = /\b(?:por que|causa(?:s)?|factores asociados|diagnostic\w*)\b/;
const coverageAsk = /\b(?:tenemos|hay|existen|contamos con|disponemos de|tienen|estan cargados|se tienen)\s+(?:datos|registros|informacion|cifras|operaciones|historial|fechas)\b|\b(?:que|cuales?)\s+(?:anos|meses|periodos|fechas|rango de fechas)\s+(?:tenemos|hay|existen|estan|cubre|abarca|tiene|disponibles|cargados|registrados)\b|\b(?:desde que|hasta que|cual es el|cual es la)\s+(?:fecha|ano|mes|periodo|rango|cobertura|corte)\b.*\b(?:datos|registros|historial|informacion|gold|ventas|compras|inventario|disponible|cargad\w*|llega\w*)\b|\b(?:desde que fecha|hasta que fecha)\s+(?:tenemos|hay|existen|llegan|van)\b|\bcobertura\s+(?:de\s+)?(?:datos|fechas|historica|temporal|en gold)\b/;
const coverageExclude = /\b(?:cuanto|importe|monto|factur\w*|total|suma|promedio|ticket|top|ranking|por (?:mes|producto|cliente|ciudad|proveedor|sector)|desglos\w*|compar\w*|frente|versus|vs|tendencia|evolucion|concentracion|gananci\w*|perdid\w*|margen|rentabilidad|utilidad|prioriz\w*|grafic\w*|dibuja\w*|sin comprar|no compraron|retomaron|reactiv\w*|cli[- ]?\d+|pro[- ]?\d+)\b/;

export function isCoverageQuestion(text) {
  return coverageAsk.test(text) && !coverageExclude.test(text);
}

const executiveSummaryAsk = /\b(?:resumen ejecutivo|resumen (?:general|rapido|del negocio|de la empresa)|analisis rapido|panorama general|como va (?:el negocio|la empresa|todo)|como vamos|como nos fue|diagnostico rapido|vision general|estado (?:general )?del negocio|principales (?:hallazgos|alertas|indicadores)(?: del negocio| de la empresa)?)\b/;
const executiveSummaryExclude = /\b(?:ganancias? y perdidas?|perdidas? y ganancias?|por mes|por producto|por cliente|por ciudad|por proveedor|frente a|versus|vs|por que|causa|vendedor\w*|devolucion\w*|cli[- ]?\d+|pro[- ]?\d+)\b/;

export function isExecutiveSummaryQuestion(text) {
  return executiveSummaryAsk.test(text) && !executiveSummaryExclude.test(text);
}

const detailedPeriodAsk = /\b(?:analisis|analiz\w*|resumen|informe|reporte|diagnostico|evaluacion|balance|comportamiento|desempeno|todo lo que paso|como nos fue)\b/;
const detailedPeriodSpecific = /\b(?:por\s*que|porque|lo inicias|inicias|empiezas|mostraste|pusiste|usaste|cuando te pido|ventas?|compras?|inventario|stock|existencias|clientes?|compradores?|productos?|proveedores?|ciudad\w*|ganancias? y perdidas?|perdidas? y ganancias?|margen|rentabilidad|utilidad|pronostic\w*|riesgo|inactividad|recompra|por mes|por producto|por cliente|por ciudad|por proveedor|top|ranking|cuanto|importe|monto|factur\w*|cobertura|tenemos datos|hay datos|vendedor\w*|devolucion\w*|cartera|cli[- ]?\d+|pro[- ]?\d+)\b/;

export function isDetailedPeriodAnalysis(text, span) {
  return Boolean(span?.startDate && span?.asOf && !span.comparison && !span.ambiguousDates
    && detailedPeriodAsk.test(text) && !detailedPeriodSpecific.test(text));
}

export function isDateBoundaryQuestion(text) {
  return /\b(?:por\s*que|porque|a que se debe)\b/.test(text)
    && /\b(?:inici\w*|empiez\w*|arranc\w*|comienz\w*|termin\w*|cort\w*|fecha(?:s)?|desde)\b/.test(text)
    && (/\b(?:\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}|(?:19|20)\d{2})\b/.test(text)
      || /\b(?:analisis|cobertura|periodo|rango|datos|combinar)\b/.test(text));
}

const coverageDatasets = [
  ['sales',/\bventas?\b/],
  ['purchases',/\bcompras?\b/],
  ['stock',/\b(?:inventario|existencias|stock)\b/],
  ['forecast',/\bpronostic\w*\b/],
  ['risk',/\b(?:riesgo|inactividad|recompra)\b/],
];

const formatDate = raw => civil(raw.includes('/') ? raw.split('/').reverse().map(part => part.padStart(2,'0')).join('-') : raw);
const splitCuts = text => (text.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\b/g) ?? [])
  .map(formatDate).filter(Boolean).sort();

export function salesDiagnosisRequested(question,span) {
  const text = normalize(question);
  const main = text.split(/[.!?](?:\s|$)/,1)[0];
  return Boolean(span?.comparison && cause.test(text) && /\b(?:ventas?|facturacion|ingresos?)\b/.test(text) &&
    explicitGoldMeasures(main).every(metric => metric === 'amount'));
}

export function explicitToolRequest(question,cutoff,span,memory,reference,presentation,byName) {
  if (!cutoff) return;
  const text = normalize(question);
  if (byName.has('consultar_cobertura_datos') && isCoverageQuestion(text)) {
    const allowedDatasets = new Set(byName.get('consultar_cobertura_datos')?.function?.parameters?.properties?.dataset?.enum ?? []);
    const mentioned = coverageDatasets.filter(([,pattern]) => pattern.test(text)).map(([id]) => id);
    const single = mentioned.length === 1 && allowedDatasets.has(mentioned[0]) ? mentioned[0] : undefined;
    const args = {
      ...(span?.startDate && span?.asOf && !span.comparison && !span.ambiguousDates
        ? { startDate:span.startDate, asOf:span.asOf } : {}),
      ...(single ? { dataset:single } : {}),
    };
    return request('consultar_cobertura_datos',args,true);
  }
  if (byName.has('analizar_resumen_negocio') && isExecutiveSummaryQuestion(text)) {
    const args = span?.startDate && span?.asOf && span.asOf <= cutoff && !span.comparison && !span.ambiguousDates
      ? { startDate:span.startDate, asOf:span.asOf } : {};
    return request('analizar_resumen_negocio',args,true);
  }
  const cli = /\bcliente\s+(CLI[- ]?\d+)\b/i.exec(question)?.[1];
  if (!(span?.comparison) && clientOperation.test(text) && clientPurchase.test(text) &&
      !/\bproveedores?\b/.test(text) && (cli || reference?.subject?.kind === 'client') && byName.has('consultar_gold')) {
    const measures = explicitGoldMeasures(text);
    const client = cli?.replaceAll(' ','').toUpperCase() ?? reference.subject.id;
    return request('consultar_gold',{dataset:'sales',measures:measures.length ? measures : ['amount'],dimensions:[],
      filters:[client ? {field:'client_id',op:'eq',value:client} : {field:'client',op:'eq',value:reference.subject.label}]});
  }
  if (monthFollowUp.test(text) && span?.startDate && span.asOf) {
    const prior = memory.refs[0];
    if (prior?.tool === 'consultar_gold' && ['sales','purchases'].includes(prior.filters.dataset) && byName.has(prior.tool)) {
      const filters = (prior.filters.filters ?? []).filter(filter => !['date','month','year'].includes(filter.field));
      return request(prior.tool,{...prior.filters,filters,startDate:span.startDate,asOf:span.asOf},true);
    }
  }
  if (byName.has('comparar_riesgo') && /\b(?:riesgo|inactividad)\b/.test(text) && /\bcortes?\b/.test(text)) {
    const dates = splitCuts(text);
    const percent = /\b(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(text)?.[1];
    const threshold = percent === undefined ? 50 : Number(percent.replace(',','.'));
    const strictThreshold = /\b(?:estrictamente|excluye exactamente|sin incluir el umbral)\b/.test(text);
    if (dates.length === 2 && dates[0] < dates[1] && dates[1] <= cutoff && threshold >= 0 && threshold <= 100) {
      return request('comparar_riesgo',{asOf:dates[1],startDate:dates[1],previousAsOf:dates[0],previousStartDate:dates[0],threshold,
        ...(strictThreshold?{strictThreshold}:{})},true);
    }
  }
  if (byName.has('analizar_reactivacion') && reactivation.test(text)) {
    const [currentText,previousText] = text.split(/\b(?:despues de|tras|luego de)\b/,2);
    const current = explicitSpan(currentText,cutoff);
    const previous = previousText ? explicitSpan(previousText,cutoff,current.asOf ?? cutoff) : null;
    if (current.startDate && current.asOf && current.asOf <= cutoff && (!previousText || previous?.startDate && previous.asOf)) {
      return request('analizar_reactivacion',{mode:'returning',asOf:current.asOf,startDate:current.startDate,
        ...(previous ? {previousAsOf:previous.asOf,previousStartDate:previous.startDate} : {})});
    }
  }
  if (presentation.requested && forecastActivity.test(text) && /\b(?:semana|semanas|semanal(?:es)?)\b/.test(text) &&
      span?.asOf && span.startDate && byName.has('consultar_gold')) {
    const product = namedRecord(question,'product');
    const filter = product ? {field:/^[A-Z0-9_-]+$/.test(product) ? 'product_id' : 'product',op:'eq',value:product} : undefined;
    if (!/\bproducto\b/.test(text) || filter) return request('consultar_gold',{
      dataset:'forecast',measures:['units'],dimensions:['date'],asOf:cutoff,startDate:span.startDate,
      filters:[{field:'date',op:'lte',value:span.asOf},...(filter ? [filter] : [])],
    });
  }
}

const docQuestion = /\b(?:como se calcula|como se vuelve a calcular|de que manera se vuelve a calcular|de que manera se calcula|como funciona|que significa|que variables usa|cuales son los pasos)\b/;
const sellerGap = /\b(?:vendedor(?:es|a|as)?|asesor(?:es|a|as)? (?:comercial(?:es)?|de ventas)|ejecutiv[oa]s? de cuenta|sucursal(?:es)?|punto(?:s)? de venta|canal(?:es)? de venta)\b/;
const salesBySupplierGap = text => /\b(?:ventas?|vend\w*|factur\w*|ingresos?)\b/.test(text)
  && (/\b(?:por|segun|cada|de cada)\s+(?:el\s+|los\s+)?(?:proveedor(?:es)?|abastecedor(?:es)?)\b/.test(text)
    || /\bventas?\s+(?:por|de|del|de los|segun)\s+(?:el\s+|los\s+)?(?:proveedor(?:es)?|abastecedor(?:es)?)\b/.test(text))
  && !/\b(?:compras?|flujo|abastecimiento)\b/.test(text);
const unintegratedFinanceGap = /\b(?:devolucion(?:es)?|reembolso(?:s)?|notas?\s+credito|cartera|cuentas?\s+por\s+(?:cobrar|pagar)|flujo\s+de\s+caja|tesoreria|nomina|salarios?|gastos?\s+(?:operativos?|administrativos?)|impuestos?|iva|retencion\s+en\s+la\s+fuente)\b/;

export function describeAvailableCapabilities(catalog) {
  const ids = new Set((catalog?.datasets ?? []).map(item => item.id));
  const list = [];
  if (ids.has('sales')) list.push('ventas (por cliente, producto, categoría, ciudad, sector o mes)');
  if (ids.has('purchases')) list.push('compras (por proveedor, producto o mes)');
  if (ids.has('sales') && ids.has('purchases')) list.push('ganancias y pérdidas brutas estimadas por mes');
  if (ids.has('stock')) list.push('saldos e inventario por producto');
  if (ids.has('customers')) list.push('catálogo y estado de clientes');
  if (ids.has('products')) list.push('catálogo de productos');
  if (ids.has('forecast')) list.push('pronósticos semanales de ventas');
  if (ids.has('risk')) list.push('predicciones guardadas de recompra e inactividad');
  return list;
}

export function unsupportedBusinessQuestion(question, catalog) {
  const text = normalize(question);
  if (docQuestion.test(text)) return null;
  const ids = new Set((catalog?.datasets ?? []).map(item => item.id));
  const capabilities = describeAvailableCapabilities(catalog);
  const hint = capabilities.length
    ? ` Con tu acceso actual puedes consultar: ${capabilities.join(', ')}, o pedir un resumen general del negocio.`
    : '';

  if (sellerGap.test(text)) {
    return {
      text:'Por el momento no tengo información de vendedores, canales ni sucursales en Gold (las ventas registran fecha, cliente, producto, cantidad, precio, descuento y moneda, pero no quién las atendió).' + hint,
      limitation:'El modelo Gold actual no registra vendedor, canal ni sucursal en las ventas.',
      termination:'source_unavailable',
    };
  }
  if (salesBySupplierGap(text)) {
    const alt = [
      ...(ids.has('purchases') ? ['comportamiento y compras por proveedor'] : []),
      ...(ids.has('sales') ? ['ventas por producto, cliente, categoría o ciudad'] : []),
    ];
    return {
      text:'No tengo información de ventas atribuidas por proveedor en Gold: el proveedor solo se registra en Compras y un mismo producto puede abastecerse con varios proveedores.'
        + (alt.length ? ` Puedo mostrarte ${alt.join(' o ')}.` : hint),
      limitation:'Gold asocia proveedores a las compras confirmadas, no directamente a cada venta.',
      termination:'source_unavailable',
    };
  }
  if (unintegratedFinanceGap.test(text)) {
    return {
      text:'Por el momento no cuento con esa información en Gold (no están integrados registros de devoluciones, cartera, tesorería, nómina, gastos operativos ni impuestos).' + hint,
      limitation:'Fuente financiera o contable no integrada en Gold.',
      termination:'source_unavailable',
    };
  }
  if (!ids.size) return null;

  const missing = [];
  const asksProfit = /\b(?:ganancias? y perdidas?|perdidas? y ganancias?|estado de resultados|margen(?:es)? brut[oa]s?|rentabilidad|utilidad(?:es)? brut[ao]s?)\b/.test(text);
  if (asksProfit) {
    if (!ids.has('sales')) missing.push('Ventas');
    if (!ids.has('purchases')) missing.push('Compras');
  } else {
    const asksSales = /\b(?:ventas?(?:\s+confirmadas|\s+por|\s+del|\s+de\b)?|facturacion|ingresos?|vendimos|vendio|ticket promedio)\b/.test(text)
      && !/\b(?:pronostic\w*|prevision|proyeccion|ventas?\s+previstas?)\b/.test(text);
    const asksPurchases = /\b(?:compras?(?:\s+(?:a|de)\s+proveedores|\s+confirmadas|\s+del|\s+por|\s+de\b)?|compramos|adquirimos|adquisiciones?|proveedores?|abastecimiento|desembolsos?)\b/.test(text)
      && !/\b(?:recompra|clientes?|compradores?)\b/.test(text);
    const asksStock = /\b(?:inventario|existencias|stock)\b/.test(text) && !/\b(?:clientes?|ventas?|compras?)\b/.test(text);
    const asksForecast = /\b(?:pronosticos?\s+de\s+ventas?|ventas?\s+previstas?)\b/.test(text);
    const asksRisk = /\b(?:riesgo de inactividad|prediccion(?:es)? de (?:inactividad|recompra)|probabilidad de (?:recompra|fuga|inactividad))\b/.test(text);
    if (asksSales && !ids.has('sales')) missing.push('Ventas');
    if (asksPurchases && !ids.has('purchases')) missing.push('Compras');
    if (asksStock && !ids.has('stock')) missing.push('Inventario');
    if (asksForecast && !ids.has('forecast')) missing.push('Pronósticos de ventas');
    if (asksRisk && !ids.has('risk')) missing.push('Predicciones de clientes');
  }
  if (missing.length) {
    const uniqueMissing = [...new Set(missing)];
    return {
      text:`Tu rol actual no tiene permiso para consultar ${uniqueMissing.join(' ni ')} en Gold.` + hint,
      limitation:`El rol vigente no cuenta con permisos sobre ${uniqueMissing.join(', ')}.`,
      termination:'source_unavailable',
    };
  }
  return null;
}

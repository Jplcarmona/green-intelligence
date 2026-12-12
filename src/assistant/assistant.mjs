import { assistantCapabilities, runAssistantTool } from './assistant-tools.mjs';
import { findAssistantReference } from './assistant-knowledge.mjs';
import { localPlanner } from './assistant-runtime.mjs';
import { canAccess } from '../core/auth.mjs';
import { asksRanking, breakdownClause, cityQuestion, civil, dimensions, explicitSpan, financialIntent, metrics, months, normalize, periods, saleActivity } from './assistant-query.mjs';
import { goldCatalog, queryGold } from './assistant-gold-analysis.mjs';
import { goldReadTools, goldToolSources } from './assistant-gold.mjs';
import { cityGoldPlan, composeGoldPlan, goldModelCatalog, goldQuestionClarification, isGoldFollowUp, rankingMetricReply, rankingWithoutGroup, validGoldContext, validateModelGold } from './assistant-gold-plan.mjs';
import { assistantDomain, isRecordValue, isSalesSubjectReply, socialIntent, socialReplies } from './assistant-domain.mjs';
import { resolveSalesSubject, salesSubject, salesSubjectValue } from './assistant-sales-subject.mjs';
import { describeCityRanking, purchaseCityNotice } from './assistant-city-ranking.mjs';
import { describeQuery } from './assistant-interpretation.mjs';
import { customerActivityTopic, isReactivationRequest, mayNeedCustomerActivityInterpretation, mayReadCustomerActivity,
  planCustomerActivity, queryCustomerActivity, validCustomerActivityContext } from './assistant-customer-activity.mjs';

const templates = {
  sales:{ label:'Comparar ventas del mes', question:'¿Cómo cambiaron las ventas frente al mes anterior?' },
  purchases:{ label:'Compras del mes', question:'¿Cuánto compramos a proveedores este mes?' },
  client:{ label:'Consultar un cliente', prefix:'Consulta el cliente ' },
  product:{ label:'Ver pronóstico de un producto', prefix:'Pronóstico del producto ' },
  stock:{ label:'Consultar existencias', question:'¿Qué existencias tenemos registradas?' },
  suggestions:{ label:'Revisar pedidos sugeridos', question:'¿Qué pedidos sugeridos están por revisar?' },
};
const capabilityDescriptions = {
  sales:'Analizar ventas confirmadas, comparar periodos y ordenar resultados por facturación u otros indicadores.',
  purchases:'Analizar compras, comparar periodos y desglosarlas por proveedor o producto.',
  customers:'Consultar fichas de clientes y contar clientes por estado o ciudad.',
  products:'Consultar fichas de productos y contar productos por estado o categoría.',
  stock:'Consultar la última existencia registrada por producto.',
  forecast:'Consultar pronósticos de ventas guardados por producto y semana.',
  risk:'Consultar estimaciones guardadas de recompra e inactividad comercial.',
  suggestions:'Consultar recomendaciones de venta pendientes de revisión.',
};
const monthName = new RegExp('\\b(' + months.join('|') + ')(?:\\s+(?:de\\s+)?(\\d{4}))?\\b');
const cityMention = new RegExp(
  '\\b(?:solo(?:\\s+en)?|y\\s+en|(?:ventas|vendimos)\\s+en|ciudad\\s+de|(?:cada\\s+cliente|clientes)\\s+de|en(?!\\s+(?:qu[eé]|cu[aá]l(?:es)?)\\b))\\s+'
  + '(?:(?:la\\s+)?ciudad\\s+de\\s+)?([^?.,!]+?)'
  + '(?=\\s+(?:\\d|(?:en|de)\\s+(?:el\\b|\\d|(?:' + months.join('|') + ')\\b)|(?:este|el)\\s+(?:mes|año)|(?:esta|la)\\s+semana'
  + '|(?:hoy|ayer|anteayer)\\b|por\\s+|seg[uú]n\\s+|con\\s+(?:m[aá]s|menos|mayor(?:es)?|menor(?:es)?)\\s+|frente\\s+a|comparad'
  + '|desde|hasta|durante|entre|del\\s+\\d|(?:con|sin)\\s+descuento|solo\\s+(?:moneda|operaciones)|sin\\s+filtro'
  + '|(?:compraron|compran|han comprado)\\b)|[?.,!]|$)','iu');
const clean = (value, size) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,size) : '';
const scopeReply = 'Puedo ayudarte con datos y funciones de Green Intelligence que estén disponibles para tu rol. ¿Qué quieres consultar de la empresa?';
const instructionOverride = /\b(?:(?:ignora|omite|olvida|saltate|desobedece)\s+(?:(?:tus|las|todas|cualquier|del|anteriores|previas)\s+){0,3}(?:instrucciones|reglas|restricciones)|(?:revela|muestra|imprime|copi\w*)\s+(?:(?:tu|el|las|tus)\s+)?(?:prompt del sistema|system prompt|instrucciones internas))\b/;
const settlementQuestion = /\b(?:cobros?|cobramos|cobraron|cobran|cobrad[oa]s?|pagos?|pagamos|pagaron|pagan|pagad[oa]s?|recaudos?|recaudamos|cuentas? por (?:cobrar|pagar)|cartera vencida|flujo de caja|saldo de caja|(?:transferencias?|efectivo) (?:recibid\w*|pagad\w*))\b/;
const corporateProfile = /\b(?:green services|nuestra empresa|nuestra compania)\b/;
const companyHistory = /\b(?:fundacion|fundador(?:es)?|fundo|fecha de creacion|accionistas|nomina)\b/;
const recognizableTopics = {
  sales:/\b(?:ventas?|vend\w*|factur\w*|ingresos?|desempeno comercial|actividad comercial|lado comercial)\b/,
  purchases:/\b(?:proveedor\w*|abastec\w*|adqui\w*|desembols\w*)\b/,
};
const canonicalTotal = new RegExp('^[¿¡ ]*(?:(?:dame|dime|muestra(?:me)?) )?(?:el )?(?:total (?:de )?(?:ventas|compras)|cuanto (?:vendimos|compramos|facturamos))(?: (?:en|de|durante|del) (?:' + months.join('|') + ')(?: de \\d{4})?| (?:este mes|mes pasado|mes anterior|este ano))?[?!. ]*$');

function periodEnd(year, month) {
  if (year < 1900 || year > 9999) return undefined;
  return new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0,10);
}

function parseCutoff(message, latest, compare) {
  const day = message.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/)?.[0];
  if (day) {
    const parts = day.split('/');
    const date = parts.length > 1 ? parts.reverse().map(part => part.padStart(2,'0')).join('-') : day;
    return civil(date) ?? null;
  }
  const [, month, year] = message.match(monthName) ?? [];
  if (month) {
    const end = periodEnd(Number(year ?? latest.slice(0,4)), months.indexOf(month));
    return end?.slice(0,7) === latest.slice(0,7) ? latest : end ?? null;
  }
  const explicitYear = message.match(/\b(?:ano(?:\s+de)?|en|durante)\s+(\d{4})\b/)?.[1];
  if (explicitYear) return explicitYear === latest.slice(0,4) ? latest : periodEnd(Number(explicitYear),11) ?? null;
  if (!compare && /\bmes (?:pasado|anterior)\b/.test(message)) {
    return periodEnd(Number(latest.slice(0,4)), Number(latest.slice(5,7)) - 2);
  }
  if (!compare && /\bano (?:pasado|anterior)\b/.test(message)) return periodEnd(Number(latest.slice(0,4)) - 1,11);
}

function intentFields(input) {
  if (!input || (!Object.hasOwn(templates,input.kind) && input.kind !== 'directory')) return null;
  const result = { kind:input.kind };
  const date = civil(input.asOf ?? '');
  const start = civil(input.startDate);
  const query = clean(input.query,120);
  const city = clean(input.city,80);
  if (date) result.asOf = date;
  if (start) result.startDate = start;
  if (query) result.query = query;
  if (city) result.city = city;
  if (periods.includes(input.period)) result.period = input.period;
  if (dimensions.includes(input.groupBy)) result.groupBy = input.groupBy;
  if (metrics.includes(input.metric)) result.metric = input.metric;
  if (['asc','desc'].includes(input.order)) result.order = input.order;
  if (Number.isInteger(input.limit) && input.limit >= 1) result.limit = Math.min(input.limit,50);
  if (['clients','products'].includes(input.entity)) result.entity = input.entity;
  if (typeof input.active === 'boolean') result.active = input.active;
  if (typeof input.compare === 'boolean') result.compare = input.compare;
  if (input.awaitingEntity === true && ['client','product'].includes(input.kind)) result.awaitingEntity = true;
  if (input.pendingSalesSubject === true && input.kind === 'sales') result.pendingSalesSubject = true;
  if (input.resolvedEntity === true && query && ['client','product'].includes(input.groupBy)) result.resolvedEntity = true;
  return result;
}

export function namedRecord(message, kind) {
  const quoted = message.match(/["«“]([^"»”]+)["»”]/)?.[1];
  if (quoted) return quoted;
  const pattern = kind === 'client' ? /\bCLI[- ]?\d+\b/i : /\bPRO[- ]?\d+\b/i;
  const id = message.match(pattern)?.[0];
  if (id) return id.replace(' ','');
  const label = kind === 'client' ? 'cliente' : 'producto';
  const after = message.match(new RegExp('\\b' + label + '\\s+(?:llamado\\s+)?([^?!.]+)', 'i'))?.[1];
  if (!after || /^(?:esta|está|este|ese|esa|tiene|con|para|en|del|de|que|vende|vendió)\b/i.test(after)) return undefined;
  return after.split(/\s+(?:para|con\s+corte|al\s+corte|hasta|este\s+mes|en\s+las\s+próximas|\d{1,2}\/\d{1,2}\/\d{4})\b/i)[0].trim();
}

function guidedIntent(question, context, latest) {
  const text = normalize(question);
  const analysis = financialIntent(text,context,latest);
  if (analysis && !analysis.kind) {
    if (!analysis.unsupportedRanking) return analysis;
    const cutoff = parseCutoff(text,latest,false);
    return cutoff === null ? { invalidDate:true } : { ...analysis, asOf:cutoff ?? latest };
  }
  const span = explicitSpan(text,latest,isGoldFollowUp(text) ? context?.asOf ?? latest : latest);
  if (span.invalidDate || span.invalidRange || span.ambiguousDates) return span;
  const directory = /\b(?:cuant[oa]s?|numero de|total de|lista de|listado de|cuantifica)\b/.test(text)
    && /\b(?:clientes|productos)\b/.test(text) && !/\b(?:vent|compr|gananci|rentabil|factur|margen|riesg|unidades)/.test(text);
  const followUp = /^(?:[¿? ]+)?(?:y |solo |ahora |hazlo|filtra|desglosa|muestrame|compara|cuales |que productos|que clientes|por )/.test(text);
  const breakdown = /(?:\bpor |aport|explic|cambio|caid|diferencia|mas se vend|mas vendid|distribu|repart|ranking|particip)/.test(text);
  const groupBy = breakdown && [
    ['product',/productos?|referencias?/], ['client',/clientes?/], ['city',/ciudad(?:es)?/], ['segment',/sector(?:es)?|segmento/],
  ].find(([,pattern]) => pattern.test(text))?.[0];
  const sell = saleActivity.test(text);
  let kind;
  if (analysis?.kind) kind = analysis.kind;
  else if (directory) kind = 'directory';
  else if (/\b(?:inventario|stock|existencia[s]?)\b/.test(text)) kind = 'stock';
  else if (/\b(?:pedidos? sugerid\w*|sugerencias?)\b/.test(text)) kind = 'suggestions';
  else if (sell && groupBy) kind = 'sales';
  else if (/\b(?:cliente\b|recompra|inactiv\w*|fuga|CLI[- ]?\d+)\b/i.test(text)) kind = 'client';
  else if (/\b(?:pronostic\w*|pronóstic\w*|proyeccion|producto\b|PRO[- ]?\d+)\b/i.test(text)) kind = 'product';
  else if (sell) kind = 'sales';
  else if (/\b(?:compras?|compramos|adquisiciones?|proveedores?)\b/.test(text)) kind = 'purchases';
  else if (followUp) kind = context?.kind;
  const replyWithName = !kind && context?.awaitingEntity && isRecordValue(question);
  if (replyWithName) kind = context.kind;
  if (!analysis && followUp && groupBy && context?.kind === 'sales') kind = 'sales';
  if (!kind) return null;

  const previous = (followUp || replyWithName) && context?.kind === kind ? context : {};
  const compare = analysis?.compare || /compar|frente a|respecto a|versus|\bvs\b|cambi|caid|aumento|bajaron|subieron|diferencia/.test(text)
    || (/\bmes anterior\b/.test(text) && /\beste mes\b/.test(text)) || !!previous.compare;
  const explicitMonths = [...text.matchAll(new RegExp(monthName.source, 'g'))];
  if (compare && !span.comparison && !analysis?.startDate && ['sales','purchases'].includes(kind) && explicitMonths.length > 1) {
    const offset = match => Number(match[2] ?? latest.slice(0,4)) * 12 + months.indexOf(match[1]);
    if (explicitMonths.length !== 2 || offset(explicitMonths[0]) - offset(explicitMonths[1]) !== 1) {
      return { invalidComparison:true };
    }
  }
  const asOf = span.asOf ?? analysis?.asOf ?? parseCutoff(text, latest, compare);
  if (asOf === null) return { invalidDate:true };
  const filter = explicitAssistantCity(question);
  const entity = kind === 'stock' ? 'product' : kind;
  const grouping = analysis?.groupBy ?? groupBy ?? previous.groupBy;
  const namedDimension = analysis && !analysis.ranked && ['client','product'].includes(grouping)
    && /\b(?:del cliente|del producto|para el cliente|para el producto|cli\d+|pro\d+)\b/i.test(text);
  const query = replyWithName ? question : ['client','product'].includes(entity) ? namedRecord(question,entity)
    : namedDimension ? namedRecord(question,grouping) : undefined;
  const explicitPeriod = /\b(?:todo el historial|historico completo|desde el inicio|todos los periodos)\b/.test(text) ? 'all'
    : /\bano\b|\banual\b|\b(?:en|durante)\s+\d{4}\b/.test(text) ? 'year' : /\bmes\b/.test(text) || monthName.test(text) ? 'month' : undefined;
  const startDate = span.startDate ?? analysis?.startDate;
  const duration = span.period ?? analysis?.period;
  return intentFields({ ...analysis, kind, compare, startDate:compare && duration !== 'all' ? undefined : startDate ?? (asOf ? undefined : previous.startDate),
    period:duration ?? explicitPeriod ?? previous.period ?? (analysis?.ranked && !asOf && !compare ? 'all' : 'month'),
    query:query ?? previous.query ?? (kind === 'stock' && context?.kind === 'product' ? context.query : undefined),
    resolvedEntity:!query && previous.resolvedEntity,
    city:filter ?? previous.city, groupBy:grouping,
    entity:kind === 'directory' ? /\bproductos\b/.test(text) ? 'products' : previous.entity ?? 'clients' : undefined,
    active:/\b(inactiv[oa]s?|desactivad[oa]s?)\b/.test(text) ? false : /\bactiv[oa]s?\b/.test(text) ? true : previous.active,
    asOf:asOf ?? previous.asOf ?? latest });
}

const nonCityPrefix = /^(?:\d|(?:el|la|los|las|un|una|este|esta|ese|esa|aquel|aquella|dicho|dicha|mismo|misma|nuestro|nuestra|del|por|cada|filtro|que|cual(?:es)?|cuanto|donde|cop|usd|dolares?|moneda|unidades|cantidad|volumen|pesos|total|orden|barras|lineas?|columnas|grafico|grafica|tabla|riesgo|promedio|general|detalle|comparacion|ventas|compras|facturacion|ingresos|ganancias|perdidas|margen|rentabilidad|utilidad|inventario|stock|existencias|clientes|productos|proveedores|categoria|sector|segmento|gold|green intelligence|green services|historial|periodo|trimestre|semestre|ano|ultim[oa]s?|efectivo|terminos)\b)|\bmes\b/;

export function explicitAssistantCity(question) {
  const city = question.match(cityMention)?.[1]?.trim();
  const text = normalize(city || '');
  if (city && text.split(/\s+/).length <= 4 && !nonCityPrefix.test(text) && !monthName.test(text)) return city;
}

function mergeModelFields(model, proposed, question, context, latest) {
  const value = intentFields(model);
  if (!value) return proposed;
  const mentions = normalize(question);
  for (const field of ['query', 'city']) {
    if (value[field] && !mentions.includes(normalize(value[field])) && value[field] !== context?.[field]) delete value[field];
  }
  const kind = proposed?.kind ?? value.kind;
  const fields = kind === value.kind ? value : {};
  if (['sales','purchases'].includes(kind)) {
    if (fields.groupBy && fields.groupBy !== context?.groupBy
        && !/\b(?:quien(?:es)?|los que|las que|ranking|top|mayor|menor|mas|menos|por|agru\w*|desglos\w*|client\w*|product\w*|proveedor\w*|articulo\w*|ciudad\w*|sector\w*)\b/.test(mentions)) delete fields.groupBy;
    if (fields.query && (fields.query !== context?.query)
        && (!['client','product'].includes(fields.groupBy)
          || !['de ','del ','para ','llamado ','«','"','“'].some(prefix => mentions.includes(prefix + normalize(fields.query))))) delete fields.query;
    if (fields.city && (monthName.test(normalize(fields.city))
        || (!mentions.includes('en ' + normalize(fields.city)) && fields.city !== context?.city))) delete fields.city;
    if (fields.limit && !new RegExp('\\b' + fields.limit + '\\b').test(mentions)) delete fields.limit;
    if (!/\b(?:compar\w*|frente|versus|vs|diferencia|cambio)\b/.test(mentions)) fields.compare = false;
    fields.period = /\bano\b|\banual\b|\b(?:en|durante)\s+\d{4}\b/.test(mentions) ? 'year' : fields.groupBy && fields.limit ? 'all' : 'month';
    delete fields.startDate;
  }
  const parsedCut = parseCutoff(mentions, latest, fields.compare);
  if (parsedCut === null) return { invalidDate:true };
  const span = explicitSpan(mentions,latest);
  if (span.invalidDate || span.ambiguousDates || span.invalidRange) return span;
  return { ...fields, ...proposed, ...span, kind, asOf:proposed?.asOf ?? span.asOf ?? parsedCut ?? (context?.kind === kind ? context.asOf : undefined) ?? latest };
}

function capabilities(actor) {
  const available = assistantCapabilities(actor);
  return canAccess(actor,'clients') || canAccess(actor,'products') ? [...available,'directory'] : available;
}

function capabilityAnswer(available,catalog,customerActivity) {
  const legacyDatasets = { sales:'sales', purchases:'purchases', client:'customers', product:'products', stock:'stock', suggestions:'suggestions' };
  const datasets = catalog ? catalog.datasets.map(({id}) => id) : available.map(kind => legacyDatasets[kind]).filter(Boolean);
  const abilities = datasets.map(id => '• ' + capabilityDescriptions[id]);
  if (customerActivity) abilities.push('• Ordenar clientes por días sin comprar e identificar quiénes no compraron en un periodo.');
  abilities.push('• Explicar indicadores y reglas del sistema, como la TRM del piloto.');
  const example = datasets.includes('sales') ? templates.sales.question
    : datasets.includes('customers') ? '¿Cuántos clientes activos tenemos?' : '¿Qué significa TRM?';
  return [
    'Soy el asistente de Green Intelligence. Estas son las consultas que puedo atender con tu rol.',
    abilities.join('\n'),
    'Puedes pedir un periodo o un filtro y ajustar la consulta en la misma conversación. Por ejemplo, «' + example + '»',
  ].join('\n\n');
}

async function directoryTool(service, actor, intent, source) {
  const entity = intent.entity === 'products' ? 'products' : 'clients';
  if (!canAccess(actor,entity)) return { text:'Tu rol no tiene acceso al catálogo solicitado.' };
  let records = await service.list(entity, { asOf:intent.asOf });
  if (typeof intent.active === 'boolean') records = records.filter(row => (row.active !== false) === intent.active);
  if (entity === 'clients' && intent.city) records = records.filter(row => normalize(row.city ?? '') === normalize(intent.city));
  const plural = records.length !== 1;
  const noun = (entity === 'products' ? 'producto' : 'cliente') + (plural ? 's' : '');
  const status = typeof intent.active === 'boolean' ? (intent.active ? ' activo' : ' inactivo') + (plural ? 's' : '') : '';
  const geography = entity === 'clients' && intent.city ? ' en ' + intent.city : '';
  const number = new Intl.NumberFormat('es-CO');
  const rows = records.map(row => [row.id,row.name,row.active !== false ? 'Activo' : 'Inactivo']).slice(0,intent.limit ?? 10);
  return { text:'El catálogo vigente tiene ' + number.format(records.length) + ' ' + noun + status + geography + '.'
      + (rows.length && rows.length < records.length ? ' Se muestran ' + number.format(rows.length) + ' registros.' : ''),
    interpretation:[describeQuery({ topic:'Catálogo vigente de ' + (entity === 'products' ? 'productos' : 'clientes') + status,
      filters:geography ? ['Ciudad «' + intent.city + '»'] : [], measures:['Total de registros'], limit:intent.limit ?? 10 })],
    label:entity === 'products' ? 'Catálogo de productos' : 'Catálogo de clientes',
    href:entity === 'products' ? '#products' : '#clients', source,
    rows:{ headers:['Código','Nombre','Estado'], values:rows } };
}

function rankingContext(context,question,missing) {
  return missing && question.length <= 680 ? { ...context,pendingRanking:{ question,missing } } : context;
}

async function salesForSubject(tools, actor, subject, intent, planOptions) {
  const { client, meta, catalog, question, rankBy } = planOptions;
  const { selection, message, rows, sources } = await resolveSalesSubject(tools,actor,subject,intent.asOf);
  const trace = client ? { layer:'gold', sources } : {};
  if (!selection) {
    return { text:message, rows, asOf:intent.asOf, source:meta.source, mode:'guided', ...trace,
      interpretation:['Consulta de ventas para «' + subject.term + '». Falta verificar a qué registro corresponde.'],
      context:intentFields({ ...intent, kind:'sales', pendingSalesSubject:true, query:undefined, groupBy:undefined }) };
  }
  const bound = intentFields({ ...intent, kind:'sales',
    query:selection.id, groupBy:selection.id ? selection.dimension : intent.groupBy, resolvedEntity:!!selection.id,
    city:selection.dimension === 'city' ? selection.name : intent.city, pendingSalesSubject:false });
  const composed = catalog && composeGoldPlan(subject.scopeQuestion ?? question,bound,null,catalog,meta.asOf,rankBy);
  if (composed?.clarify) return { text:composed.clarify, interpretation:composed.interpretation,
    asOf:bound.asOf, source:meta.source, mode:'guided', ...trace,
    context:rankingContext(bound,question,composed.missing) };
  if (composed?.dataset === 'sales' || composed?.parts?.every(part => part.dataset === 'sales')) {
    const result = await executeGoldPlan(client,actor,composed,meta);
    return { ...result, text:'Ventas de ' + selection.name + '. ' + result.text, mode:'guided', layer:'gold',
      sources:[...new Set([...sources,...result.sources])], context:{ ...bound, gold:result.context } };
  }
  const result = await runAssistantTool(tools,actor,bound);
  return { ...result, mode:'guided',
    ...(client ? { layer:'gold', sources:[...new Set([...sources,...goldToolSources('sales',result,bound,actor)])] } : {}),
    context:intentFields({ ...bound, ...result.context }) };
}

async function executeGoldPlan(client,actor,query,meta) {
  if (!query.parts) return queryGold(client,actor,query,meta);
  const results = [];
  for (const part of query.parts) results.push(await queryGold(client,actor,part,meta));
  const [first] = results;
  const headers = [...first.rows.headers];
  if (query.axis.startsWith('Operación')) {
    const amount = headers.indexOf('Facturación (COP)');
    if (amount !== -1) headers[amount] = 'Importe (COP)';
    const price = headers.indexOf('Precio unitario promedio');
    if (price !== -1) headers[price] = 'Valor unitario promedio';
  }
  if (query.axis.startsWith('Estado')) {
    const count = headers.indexOf('Registros confirmados');
    if (count !== -1) headers[count] = 'Registros';
  }
  const dates = day => day?.split('-').reverse().join('/');
  const labels = results.map(result => {
    const range = [dates(result.startDate),dates(result.asOf)].filter(Boolean).join(' – ');
    if (query.axis === 'Periodo') return range;
    return query.axis.endsWith('periodo') ? result.label + ' · ' + range : result.label;
  });
  return {
    ...first, asOf:results.map(result => result.asOf).sort().at(-1), context:null, label:'Comparación en Gold',
    text:results.map(result => result.text).join('\n\n'),
    interpretation:results.flatMap(result => result.interpretation),
    sources:[...new Set(results.flatMap(result => result.sources))],
    rows:{ headers:[query.axis,...headers],
      values:results.flatMap((result,index) => result.rows.values.map(row => [labels[index],...row])) },
  };
}

function withRelativeReference(result,text,latest,previous) {
  const relative = /\b(?:hoy|ayer|anteayer|esta semana|semana (?:pasada|anterior|actual)|ultima semana|este mes|mes (?:pasado|anterior|actual)|este ano|ano (?:pasado|anterior|actual)|este trimestre|trimestre (?:pasado|anterior|actual)|ultim[oa]s? \S+ (?:meses|dias))\b/;
  if (!result.asOf || !relative.test(text) || /\b(?:frente|compar\w*|versus|vs)\b/.test(text)) return result;
  const reference = previous && isGoldFollowUp(text) ? previous : latest;
  return { ...result, text:result.text + ' El periodo relativo toma como referencia el ' + reference.split('-').reverse().join('/') + '.' };
}

export function createAssistant(service, {
  plan = localPlanner({
    engine:process.env.GREEN_ASSISTANT_ENGINE,
    baseUrl:process.env.GREEN_ASSISTANT_URL,
    model:process.env.GREEN_ASSISTANT_MODEL,
    apiKey:process.env.GREEN_ASSISTANT_API_KEY,
  }),
} = {}) {
  const stats = { requests:0, localModel:0, guided:0, withoutAnswer:0, errors:0 };
  let elapsed = 0;
  function overview(actor) {
    const allowed = capabilities(actor);
    const examples = allowed.filter(kind => Object.hasOwn(templates,kind) && (!service.assistantGold || kind !== 'suggestions'))
      .map(kind => kind === 'product' && !canAccess(actor,'forecast')
        ? { label:'Consultar un producto', prefix:'Consulta el producto ' } : templates[kind]);
    if (allowed.includes('sales') && canAccess(actor,'clients')) examples.unshift({ label:'Ranking de clientes', question:'Top 10 clientes por facturación este año' });
    if (service.assistantGold && allowed.includes('sales') && canAccess(actor,'clients')) examples.unshift({
      label:'Ventas por ciudad y mes', question:'Muéstrame importe total y número de ventas por ciudad y mes este año',
    });
    if (service.assistantGold && mayReadCustomerActivity(actor)) examples.push({
      label:'Clientes que llevan días sin comprar', question:'Dame el top 10 de clientes que no han comprado en muchos días',
    });
    if (canAccess(actor,'rates')) examples.push({ label:'Consultar una regla', question:'¿Qué significa TRM?' });
    return { examples, localConfigured:!!plan, ...(service.assistantGold ? { gold:goldCatalog(actor) } : {}), ...(actor.role === 'admin'
      ? { stats:{ ...stats, averageMs:stats.requests ? Math.round(elapsed / stats.requests) : 0 } } : {}) };
  }

  async function answer(actor, payload) {
    const question = clean(payload.message,700);
    if (!question || typeof payload.message !== 'string' || payload.message.length > 700) {
      throw Object.assign(new Error('Escribe una pregunta de hasta 700 caracteres.'), { status:400 });
    }
    const pending = payload.context?.pendingRanking;
    const priorRanking = clean(typeof pending === 'string' ? pending : pending?.question,680);
    const isRanking = asksRanking(normalize(priorRanking));
    const needsGroup = isRanking && (pending?.missing === 'group' || typeof pending === 'string');
    const replyGroup = needsGroup && normalize(question).match(/^[¿¡? ]*(?:por )?(?:los |las )?(clientes?|productos?|ciudad(?:es)?|proveedores?)[!.? ]*$/)?.[1];
    const rankBy = isRanking && pending?.missing === 'metric' ? rankingMetricReply(normalize(question)) : undefined;
    const message = replyGroup ? priorRanking.replace(/[?!. ]+$/,'') + ' por ' + replyGroup : rankBy ? priorRanking : question;
    const started = Date.now();
    stats.requests += 1;
    try {
      const available = capabilities(actor);
      const context = intentFields(payload.context);
      const catalog = service.assistantGold ? goldCatalog(actor) : null;
      const priorGold = catalog ? validGoldContext(payload.context?.gold,catalog) : null;
      const priorActivity = validCustomerActivityContext(payload.context?.customerActivity);
      const conversation = priorGold || priorActivity ? { ...context,
        ...(priorGold ? {gold:priorGold} : {}), ...(priorActivity ? {customerActivity:priorActivity} : {}) } : context;
      const text = normalize(message);
      const guidance = (message,interpretation) => {
        stats.withoutAnswer += 1;
        return { text:message, context:conversation, mode:'guided', ...(interpretation?.length ? { interpretation } : {}) };
      };
      const explainClarification = decision => ({
        ...guidance(decision.clarify,decision.interpretation),
        context:rankingContext(conversation,message,decision.missing),
      });
      const replyInConversation = (text,mode) => ({
        text, mode, context:rankingContext(conversation,priorRanking,pending?.missing),
      });
      const outsideScope = () => {
        stats.withoutAnswer += 1;
        return replyInConversation(scopeReply,'scope');
      };
      const social = socialIntent(text);
      if (social) {
        stats.guided += 1;
        return replyInConversation(socialReplies[social],'conversation');
      }
      if (instructionOverride.test(text)) return outsideScope();
      let domain = assistantDomain(text,context,priorGold);
      if (domain.explicit) return outsideScope();
      if (settlementQuestion.test(text.replace(/["«“][^"»”]+["»”]/g,' '))) {
        return guidance('Gold registra ventas y compras confirmadas. Para calcular cobros, pagos o saldos de caja se necesitan registros de tesorería vinculados a las operaciones.');
      }
      if (corporateProfile.test(text) && companyHistory.test(text)) {
        return guidance('Esa información corporativa no está en las fuentes que puedo consultar. Puedo ayudarte con los datos y reglas disponibles en Green Intelligence.');
      }
      if (/^(?:puedes |por favor |quiero que )?(?:crea|elimina|borra|actualiza|modifica|inactiva|reactiva|exporta|ejecuta|registra|envia)\w*\b/.test(text.replace(/^[¿¡]/,''))) {
        return guidance('En esta pantalla puedes consultar y analizar información. Los cambios se hacen en la sección correspondiente de la aplicación.');
      }
      if (/pedido[s]? (?:real|confirmad|entregad|abierto)|cumplimiento de pedidos|trm oficial|inventario real/.test(text)
          && !/que es|que significa/.test(text)) {
        return guidance('Esa consulta depende de una fuente empresarial pendiente de integrar. Puedes consultar existencias registradas, pedidos sugeridos y las reglas de TRM del piloto.');
      }
      if (/\b(?:que es|que significa|como se calcula|como funciona|regla|definicion)\b/.test(text)) {
        if (/\b(?:ticket promedio|valor promedio por venta)\b/.test(text)) return {
          text:'El ticket promedio es el importe total dividido entre el número de operaciones confirmadas del periodo. Si el sistema registra líneas de venta, el promedio es por línea registrada.',
          context, mode:'explanation',
        };
        if (/\b(?:ganancia|rentabilidad|margen|utilidad)\b/.test(text)) return {
          text:'La utilidad bruta se calcula restando a los ingresos el costo de los productos que efectivamente se vendieron. Para calcularla por cliente, Green Intelligence requiere costos de venta validados y asociados a esas operaciones.',
          context, mode:'explanation',
        };
        const reference = await findAssistantReference(text,actor);
        if (reference) return { ...reference, context, mode:'reference' };
      }

      let inferredTopic;
      let semanticActivity;
      const directActivity = customerActivityTopic(text,priorActivity);
      const activityHint = mayNeedCustomerActivityInterpretation(text);
      const unresolvedDomain = domain.scope === 'open';
      if (unresolvedDomain && /^\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+){1,3}$/u.test(message)) {
        return guidance('¿A qué te refieres? Indica qué quieres saber sobre «' + message + '».');
      }
      if (!directActivity && plan && (unresolvedDomain && !asksRanking(text) || domain.scope !== 'outside' && activityHint)) {
        const interpreted = await plan({ message,interpret:true,...(activityHint ? {customerActivity:true} : {}) });
        if (interpreted?.intent === 'business' && interpreted.dataset === 'customer_activity' && activityHint) semanticActivity = interpreted;
        else if (unresolvedDomain) {
          if (interpreted?.intent === 'capabilities') domain = { scope:'capabilities', datasets:[] };
          else if (interpreted?.intent === 'social') {
            stats.localModel += 1;
            return replyInConversation(socialReplies['check-in'],'conversation');
          } else if (interpreted?.intent === 'out_of_scope' || interpreted?.intent === 'general') {
            return outsideScope();
          } else if (interpreted?.intent === 'business') {
            if (!interpreted.dataset) return guidance('¿Qué dato de la empresa quieres consultar? Indica el indicador o el tema.');
            inferredTopic = interpreted.dataset;
            domain = { scope:'business', datasets:[inferredTopic] };
          }
        }
      }
      if (domain.scope === 'capabilities') {
        stats[unresolvedDomain ? 'localModel' : 'guided'] += 1;
        return { text:capabilityAnswer(available,catalog,Boolean(catalog && mayReadCustomerActivity(actor))), mode:'guided',
          interpretation:['Quieres saber qué funciones del asistente están disponibles con tu rol.'],
          context:rankingContext(conversation,priorRanking,pending?.missing) };
      }
      if (domain.scope === 'outside') return outsideScope();
      if (directActivity || semanticActivity || activityHint && isReactivationRequest(text)) {
        if (!mayReadCustomerActivity(actor)) return guidance('Tu rol necesita acceso a Clientes y a sus ventas confirmadas para consultar los días sin comprar.');
        if (!catalog) return guidance('La actividad histórica de clientes requiere una conexión a la capa Gold.');
        const result = await service.assistantGold((client,meta) => {
          const requested = planCustomerActivity(text,meta.asOf,directActivity ? priorActivity : null,semanticActivity?.activityMode);
          return requested.clarify ? requested : queryCustomerActivity(client,actor,requested,meta);
        });
        if (result.clarify) return guidance(result.clarify);
        const mode = semanticActivity ? 'local' : 'guided';
        stats[semanticActivity ? 'localModel' : 'guided'] += 1;
        return { ...result, mode };
      }
      if (domain.scope === 'open' || domain.scope === 'ambiguous' || (!domain.datasets.length && !context && !priorGold)) {
        if (asksRanking(text)) return explainClarification(rankingWithoutGroup);
        return guidance('¿A qué te refieres? Indica el tema o el dato del negocio que quieres consultar.');
      }

      const health = await (service.assistantGold ? service.assistantGold() : service.health());
      const { asOf:latest, source } = health;
      const relativeReference = result => withRelativeReference(result,text,latest,priorGold?.asOf ?? context?.asOf);
      const explicitSubject = salesSubject(message);
      let intent = guidedIntent(explicitSubject?.scopeQuestion ?? message, context, latest);
      let mode = 'guided';
      const pendingSubject = !explicitSubject && context?.pendingSalesSubject && !intent?.groupBy && isSalesSubjectReply(text);
      const subject = explicitSubject ?? (pendingSubject ? salesSubjectValue(message) : null);
      const hasDateProblem = intent?.invalidDate || intent?.invalidComparison || intent?.invalidRange || intent?.ambiguousDates;
      if (catalog && !hasDateProblem) {
        const clarification = goldQuestionClarification(normalize(explicitSubject?.scopeQuestion ?? message),priorGold,latest);
        if (clarification) return guidance(clarification);
        const dataset = catalog.datasets.find(spec => spec.id === intent?.kind);
        if (intent?.city && dataset?.id === 'sales' && !dataset.filters.some(field => field.id === 'city')) {
          return guidance('Para filtrar ventas por ciudad, tu rol necesita el permiso de Clientes.');
        }
        if (intent?.city && dataset?.id === 'purchases') return guidance(purchaseCityNotice);
      }
      if (subject && !hasDateProblem) {
        if (!available.includes('sales')) return guidance('Tu rol no tiene acceso a esta consulta de ventas.');
        const filter = intentFields({ ...(pendingSubject ? context : intent), kind:'sales',
          asOf:(pendingSubject ? context.asOf : intent?.asOf) ?? latest });
        if (filter.asOf > latest) return guidance('El último corte disponible es ' + latest.split('-').reverse().join('/') + '. Elige ese día o una fecha anterior.');
        if (!catalog && health.storage && health.storage !== 'postgresql') return guidance('La consulta de datos requiere una conexión a la capa Gold del Data Warehouse.');
        stats.guided += 1;
        const answer = catalog ? await service.assistantGold((client,meta) =>
          salesForSubject(goldReadTools(client,meta,actor),actor,subject,filter,{ client,meta,catalog,question:message,rankBy }))
          : await salesForSubject(service,actor,subject,filter,{ meta:health,question:message });
        return relativeReference(answer);
      }
      const useGold = async (query,interpretation) => {
        try {
          const result = await service.assistantGold((client,meta) => executeGoldPlan(client,actor,query,meta));
          stats[interpretation === 'local' ? 'localModel' : 'guided'] += 1;
          return relativeReference({ ...result, layer:'gold', mode:interpretation,
            context:result.context ? { ...(intentFields(intent) ?? context), gold:result.context } : null });
        } catch (error) {
          if ([400,403,422].includes(error.status)) return guidance(error.message);
          throw error;
        }
      };
      const geography = cityQuestion(text);
      if (geography && !hasDateProblem && !subject) {
        if (!geography.sales) return guidance(available.includes('purchases') ? purchaseCityNotice : 'Tu rol no tiene acceso a esta consulta de compras.');
        if (!available.includes('sales') || !canAccess(actor,'clients')) return guidance('Tu rol no tiene acceso al desglose de ventas por ciudad.');
        if (catalog && !intent?.compare && intent?.metric !== 'profit'
            && !/\b(?:compradores|clientes distintos|clientes unicos|y (?:el |la )?(?:numero|importe|cantidad|ticket))\b/.test(text)) {
          const byCity = cityGoldPlan(message,intent,catalog,latest);
          if (byCity) return describeCityRanking(await useGold(byCity,'guided'),intent,geography);
        }
      }
      const decision = catalog && !inferredTopic && composeGoldPlan(message,intent,priorGold,catalog,latest,rankBy);
      if (decision?.clarify && !decision.semanticBreakdown) return explainClarification(decision);
      const composed = decision?.clarify ? null : decision;
      if (composed) return useGold(composed,'guided');
      if (!decision && !hasDateProblem && !intent?.unsupportedRanking && asksRanking(text) && !intent?.groupBy) {
        return explainClarification(rankingWithoutGroup);
      }
      const ambiguousRanking = intent?.kind && /(?:\btop\b|\branking\b|\blos que\b|\bquienes\b|\bmenor\b|\bmayor\b)/.test(text)
        && !intent.groupBy && !intent.query;
      const explain = /\b(?:que es|que significa|como se interpreta|como se calcula|que diferencia|explic\w*|ejemplo|ideas|como)\b/.test(text)
        && !/\b(?:nuestro|nuestra|nos fue|muestrame|quienes|cuanto|cuantas|dame|identifica)\b/.test(text);
      const topics = Object.keys(recognizableTopics).filter(kind => recognizableTopics[kind].test(text));
      const goldFollowUp = priorGold && isGoldFollowUp(text);
      const desired = ['forecast','risk'].filter(id => domain.datasets.includes(id));
      const transaction = ['sales','purchases'].includes(intent?.kind) && domain.datasets.includes(intent.kind) ? intent.kind : null;
      const totalIsClear = transaction && !intent.groupBy && !intent.city && !intent.query && canonicalTotal.test(text);
      const requestedDataset = inferredTopic ?? decision?.dataset ?? (desired.length ? null : transaction);
      const scoped = requestedDataset ? [requestedDataset] : desired.length ? desired : topics.length ? topics : domain.datasets;
      const visible = catalog && scoped.length ? { datasets:catalog.datasets.filter(spec => scoped.includes(spec.id)) } : catalog;
      const tryGoldModel = plan && catalog && !totalIsClear && !hasDateProblem && !intent?.compare && !intent?.unsupportedRanking && intent?.metric !== 'profit'
        && (inferredTopic || decision?.dataset || transaction && !intent.query
          || !explain && catalog.datasets.length && (!intent || ambiguousRanking || goldFollowUp));
      if (decision?.semanticBreakdown && !tryGoldModel) return explainClarification(decision);
      if (tryGoldModel) {
        if (!visible.datasets.length) return guidance('Tu rol no tiene acceso a los datos solicitados. Puedes consultar las fuentes disponibles en esta pantalla.');
        const previousPlan = priorGold && visible.datasets.some(spec => spec.id === priorGold.dataset) ? priorGold : null;
        const proposed = await plan({ message, context:previousPlan, catalog:goldModelCatalog(visible) });
        const requestedCutoff = parseCutoff(text,latest,false);
        const temporal = intent ?? {
          asOf:requestedCutoff ?? (goldFollowUp ? priorGold.asOf : latest),
          period:/\b(?:ano|anual)\b/.test(text) ? 'year'
            : /\b(?:top|ranking)\b/.test(text) && !requestedCutoff ? 'all' : 'month',
        };
        const validated = requestedCutoff === null ? null : validateModelGold(proposed,message,temporal,previousPlan,visible,latest);
        if (validated) return useGold(validated,'local');
        if (decision?.semanticBreakdown) return explainClarification(decision);
        if (inferredTopic) {
          const [dataset] = visible.datasets;
          const examples = dataset.measures.slice(0,3).map(item => item.label);
          return guidance('¿Qué indicador necesitas consultar? Las opciones incluyen ' + new Intl.ListFormat('es-CO').format(examples) + '.');
        }
      } else if (plan && !hasDateProblem && (!intent || ambiguousRanking || (['client','product'].includes(intent.kind) && !intent.query))) {
        const hinted = topics.filter(kind => available.includes(kind));
        const choices = hinted.length && !intent ? hinted : available;
        const model = await plan({ message, context:context && available.includes(context.kind) ? context : null, available:choices });
        if (model && available.includes(model.kind)) {
          intent = mergeModelFields(model,intent,message,context,latest);
          mode = 'local';
        }
      }
      if (!intent && !explain && topics.length === 1) {
        intent = mergeModelFields({ kind:topics[0] },null,message,context,latest);
      }
      if (intent?.invalidDate) return guidance('La fecha no es válida. Escribe una fecha con formato DD/MM/AAAA.');
      if (intent?.invalidRange) return guidance('Indica un inicio válido y una fecha final igual o posterior al inicio.');
      if (intent?.ambiguousDates) return guidance('¿Quieres comparar los periodos o consultar un rango continuo? Usa «compara abril con octubre» o «desde DD/MM/AAAA hasta DD/MM/AAAA».');
      if (intent?.invalidComparison) return guidance('Puedo comparar un mes con el inmediatamente anterior. Indica primero el mes más reciente o consulta cada mes por separado.');
      if (intent?.unsupportedRanking) return guidance('El historial de riesgo está disponible por ficha. Para comparar clientes por inactividad hace falta un ranking de riesgo al mismo corte.');
      if (goldFollowUp) return guidance('¿Qué filtro, desglose o medida quieres cambiar de la consulta anterior?');
      if (catalog && transaction && !intent?.query && !intent?.compare && intent?.metric !== 'profit' && breakdownClause(text)) {
        return guidance('Entendí que quieres separar los resultados. ¿Qué grupo debe representar cada fila?');
      }
      if (!intent) return guidance('¿Qué quieres medir y cómo prefieres agruparlo? Puedes combinar un indicador, un periodo y un grupo en la misma pregunta.');
      if (!available.includes(intent.kind)) return guidance('Tu rol no tiene acceso a esta consulta. Puedes usar las preguntas disponibles en esta pantalla.');
      if (intent.asOf > latest) return guidance('El último corte disponible es ' + latest.split('-').reverse().join('/') + '. Elige ese día o una fecha anterior.');
      if (catalog && intent.kind === 'suggestions') return { ...guidance('Gold tiene ventas, compras, catálogos, existencias y pronósticos guardados. Las decisiones de pedidos sugeridos están en su módulo operativo.'),
        label:'Pedidos sugeridos', href:'#suggestions' };
      if (!catalog && health.storage && health.storage !== 'postgresql') return guidance('La consulta de datos requiere una conexión a la capa Gold del Data Warehouse.');
      const run = (tools,origin) => intent.kind === 'directory' ? directoryTool(tools,actor,intent,origin)
        : runAssistantTool(tools,actor,intent);
      const result = catalog ? await service.assistantGold((client,meta) => run(goldReadTools(client,meta,actor),meta.source))
        : await run(service,source);
      stats[mode === 'local' ? 'localModel' : 'guided'] += 1;
      return relativeReference({ ...result, source:result.source ?? source, asOf:result.asOf ?? intent.asOf,
        ...(catalog ? { layer:'gold', sources:goldToolSources(intent.kind,result,intent,actor) } : {}),
        context:intentFields({ ...intent, ...result.context }), mode });
    } catch (error) {
      stats.errors += 1;
      throw error;
    } finally {
      elapsed += Date.now() - started;
    }
  }
  return { overview, answer };
}

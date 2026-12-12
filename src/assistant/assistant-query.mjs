export const dimensions = ['product','client','city','segment','supplier','month'];
export const metrics = ['amount','units','count','average','profit'];
export const periods = ['month','year','all'];
export const months = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const monthPart = '(' + months.join('|') + ')(?:\\s+(?:de\\s+)?(\\d{4}))?';
const namedRange = new RegExp('\\b(?:desde|de|entre)\\s+' + monthPart + '\\s+(?:hasta|a|y)\\s+' + monthPart + '\\b');
const namedMonth = new RegExp('\\b' + monthPart + '\\b','g');
const groupBoundary = '(?=\\s+(?:desde|hasta|durante|entre|(?:de|en)\\s+(?:\\d+|(?:' + months.join('|')
  + ')\\b)|(?:este|el|en el|del|de este)\\s+(?:mes|ano)|(?:y|e)\\s+(?:(?:el|la)\\s+)?'
  + '(?:cuant[oa]s?|factur\\w*|importe|monto|ticket\\s+promedio|numero\\s+de\\s+(?:ventas|compras)))\\b|[,;?!.]|$)';
const distribution = new RegExp('\\b(?:(?:de|para|en|a|por)\\s+)?cada\\s+(?:(?:uno|una)\\s+de\\s+(?:los|las)\\s+)?(.+?)' + groupBoundary);
const groupingWords = new RegExp('\\b(?:por(?!\\s+(?:favor|gentileza)\\b)|segun|agrupad[oa]s?\\s+en|desglosad[oa]s?\\s+en)\\s+(.+?)' + groupBoundary);
export const normalize = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
export const startsWithRanking = text => /^[¿¡? ]*(?:(?:el|la|los|las)\s+)?(?:top\s+\d+\b|ranking\b|clasificacion\s+(?:de|por)\b|\d+\s+(?:mejores|peores|primeros|ultimos)\b)/.test(text);
export const asksRanking = text => /\b(?:top(?:\s+\d+)?|ranking|clasificacion\s+(?:de|por))\b/.test(text);

export function breakdownClause(text) {
  const each = text.match(distribution);
  const match = each ?? text.match(groupingWords);
  if (match) return { phrase:match[0], value:match[1], distributive:!!each };
}

export function civil(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return undefined;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value ? value : undefined;
}

export const saleActivity = /\b(?:ventas?|vend\w*|factur\w*|ingresos?|(?:ha|han|habian) comprado|compraron|compran los clientes|clientes? (?:que )?(?:no )?compran)\b/;
export const purchaseActivity = /\b(?:compras?|compramos|adquirimos|adquisiciones?|desembols\w*)\b/;
export const forecastActivity = /\b(?:pronostic\w*|proyeccion\w*|prevision\w*|ventas? previst\w*|estim\w* (?:de )?ventas?|predicci\w* de ventas?|(?:se espera|esperam\w*) vender)\b/;

export function comparesPeriods(text) {
  return /\b(?:compar\w*|frente|respecto|vs|versus|contra|diferencia|variacion)\b/.test(text);
}

const iso = date => date.toISOString().slice(0,10);
const localDay = day => new Date(day + 'T12:00:00Z');
const offsetDay = (day,offset) => {
  const date = localDay(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return iso(date);
};
const monthBounds = (year,month) => [iso(new Date(Date.UTC(year,month,1))),iso(new Date(Date.UTC(year,month+1,0)))];
function bounded(startDate,endDate,latest,period = 'all') {
  return { startDate, asOf:startDate <= latest && endDate > latest ? latest : endDate, period };
}

function dimensionOf(text) {
  return [
    ['supplier',/\b(?:proveedor(?:es)?|abastecedor(?:es)?)\b/],
    ['product',/\b(?:productos?|articulos?|referencias?|sku)\b/],
    ['client',/\b(?:clientes?|compradores?)\b/],
    ['city',/\bciudad(?:es)?\b/],
    ['segment',/\b(?:sectores?|segmentos?)\b/],
    ['month',/\b(?:mes\s+a\s+mes|por\s+mes(?:es)?|mensualmente|evolucion\s+mensual)\b/],
  ].find(([,pattern]) => pattern.test(text))?.[0];
}

function measureOf(text) {
  if (/\b(?:gananci\w*|rentabil\w*|utilidad(?:es)?|margen(?:es)?|beneficios?\s+(?:netos?|brutos?))\b/.test(text)) return 'profit';
  if (/\b(?:ticket\s+promedio|importe\s+promedio|valor\s+promedio|promedio\s+por\s+(?:pedido|venta|compra)|gasto\s+promedio)\b/.test(text)) return 'average';
  if (/\b(?:unidades|volumen|cantidad\s+(?:vendid\w*|comprad\w*)|cuant[oa]s?\s+unidades|mas\s+vendid\w*)\b/.test(text)) return 'units';
  if (/\b(?:(?:cuantas|numero\s+de|cantidad\s+de|mas|menos)\s+(?:ventas|compras|operaciones|transacciones)|transacciones|frecuencia\s+de\s+compra)\b/.test(text)) return 'count';
  if (/\b(?:factur\w*|venta[s]?|compras?|vend\w*|compramos|ingresos?|desembols\w*|adquir\w*|aport\w*|importe)\b/.test(text)) return 'amount';
}

export function cityQuestion(text) {
  const location = /\b(?:donde|(?:que|cual(?:es)?)(?:\s+(?:es|son))?\s+(?:(?:la|las)\s+)?ciudad(?:es)?)\b/.test(text);
  const comparison = /\b(?:mas|menos|mayor(?:es)?|menor(?:es)?|lider\w*|primer[oa]s?)\b/.test(text);
  if (!location || !comparison || /\b(?:vendera[n]?|pronostic\w*|proxim\w*|previsti?\w*)\b/.test(text)) return null;
  const sales = /\b(?:ventas?|vend\w*|factur\w*|ingresos?)\b/.test(text);
  const purchases = /\b(?:compr\w*|adquisi\w*|proveedor\w*|desembols\w*)\b/.test(text);
  if (!sales && !purchases) return null;
  const clientPurchases = purchases && /\b(?:clientes?|compradores?|consumidores?)\b/.test(text)
    && !/\b(?:proveedor\w*|compramos|adquirimos)\b/.test(text);
  return { sales:sales || clientPurchases, purchases:purchases && !clientPurchases };
}

export function explicitSpan(text, latest, reference = latest) {
  text = text.replace(new RegExp('\\bno\\s+(?:(?:en|de)\\s+)?(?:' + monthPart + '|(?:19|20)\\d{2})\\s*,?\\s+sino\\s+(?:(?:en|de)\\s+)?'), '');
  // A comparison can contain two disjoint periods. Each side is resolved separately.
  const comparisonBoundary = /\s+(?:frente\s+al?|respecto\s+al?|vs\.?|versus|contra|con(?!\s+corte\b))\s+/;
  const pair = comparesPeriods(text) ? text.split(comparisonBoundary) : [];
  const explicitBoundary = pair.length > 1;
  if (pair.length === 1) pair.splice(0,1,...text.split(/\s+y\s+/));
  if (pair.length === 2 && !/\bentre\b/.test(pair[0]) && !/\b(?:desde|al corte)\b$/.test(pair[0])) {
    const first = explicitSpan(pair[0],latest,reference);
    const second = explicitSpan(pair[1],latest,first.asOf ?? reference);
    if (first.invalidDate || second.invalidDate) return { invalidDate:true };
    if (first.invalidRange || second.invalidRange) return { invalidRange:true };
    if (first.ambiguousDates || second.ambiguousDates) return { ambiguousDates:true };
    if (first.startDate && second.startDate) return { ...first, comparison:second };
    if (explicitBoundary && !first.asOf && second.startDate && !/\b(?:anterior|pasado|pasada)\b/.test(pair[1])) {
      const current = second.period === 'year' ? 'este ano' : second.period === 'month' ? 'este mes' : null;
      return current ? { ...explicitSpan(current,latest,reference), comparison:second } : { ambiguousDates:true };
    }
    if (first.startDate && /^(?:el |al |la )?(?:mes|ano) (?:anterior|pasado)\b/.test(pair[1])) return first;
  }
  const rawDates = [...text.matchAll(/\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{1,4})?)\b/g)];
  if (rawDates.some(([raw]) => !/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/.test(raw))) return { invalidDate:true };
  const dates = rawDates.map(([raw]) =>
    civil(raw.includes('/') ? raw.split('/').reverse().map(part => part.padStart(2,'0')).join('-') : raw));
  if (dates.includes(undefined)) return { invalidDate:true };
  if (dates.length > 2 || (dates.length === 2 && !/\b(?:entre|de|del|desde|hasta)\b/.test(text))) return { ambiguousDates:true };
  if (dates.length === 2) {
    if (dates[0] > dates[1]) return { invalidRange:true };
    return { startDate:dates[0], asOf:dates[1], period:'all' };
  }
  if (dates.length === 1 && /\bdesde\b/.test(text)) {
    if (dates[0] > latest) return { invalidRange:true };
    return { startDate:dates[0], asOf:latest, period:'all' };
  }
  if (dates.length === 1) {
    const day = dates[0];
    if (/\b(?:hasta|al|a|con corte(?: al| del)?|al corte(?: del)?)\s+(?:el\s+)?\d/.test(text)) {
      return { asOf:day, period:'month' };
    }
    return { startDate:day, asOf:day, period:'all' };
  }
  const range = !dates.length && text.match(namedRange);
  if (range) {
    const [, from, fromYear, to, toYear] = range;
    const [first, last] = [months.indexOf(from), months.indexOf(to)];
    const endYear = Number(toYear ?? fromYear ?? latest.slice(0,4));
    const startYear = Number(fromYear ?? (first > last ? endYear - 1 : endYear));
    if (startYear < 1900 || endYear > 9999) return { invalidRange:true };
    const startDate = new Date(Date.UTC(startYear,first,1)).toISOString().slice(0,10);
    const endDate = new Date(Date.UTC(endYear,last + 1,0)).toISOString().slice(0,10);
    if (startDate > endDate) return { invalidRange:true };
    return bounded(startDate,endDate,latest);
  }
  if (!dates.length && /\b(?:ultimos?|ultimas?)\s+(?:\d{1,2}|\btres\b)\s+(?:meses|dias)\b/.test(text)) {
    const [, count, unit] = text.match(/\b(?:ultimos?|ultimas?)\s+(\d{1,2}|tres)\s+(meses|dias)\b/);
    const amount = count === 'tres' ? 3 : Number(count);
    if (!amount) return { invalidRange:true };
    const start = new Date(latest + 'T12:00:00Z');
    if (unit === 'meses') start.setUTCMonth(start.getUTCMonth() - amount + 1,1);
    else start.setUTCDate(start.getUTCDate() - amount + 1);
    return { startDate:start.toISOString().slice(0,10), asOf:latest, period:'all' };
  }
  const mentions = [...text.matchAll(namedMonth)];
  if (mentions.length > 1 && !/\bno\s+(?:(?:en|de)\s+)?/.test(text)) return { ambiguousDates:true };
  const years = [...text.matchAll(/\b(?:19|20)\d{2}\b/g)];
  if (years.length > 1 && !/\bno\s+(?:(?:en|de)\s+)?/.test(text)) return { ambiguousDates:true };
  const [year,month] = reference.split('-').map(Number);
  const [,name,namedYear] = mentions[0] ?? [];
  const selectedYear = Number(namedYear ?? years[0]?.[0] ?? year);
  const selectedMonth = name ? months.indexOf(name) : month - 1;
  const quarter = text.match(/\b(?:(primer(?:o)?|segundo|tercer(?:o)?|cuarto|[1-4])\s+trimestre|trimestre\s+([1-4])|([1-4])(?:er|ro|do|to)\s+trimestre)\b/);
  if (quarter || /\b(?:(?:este|ultimo) trimestre|trimestre (?:pasado|anterior|actual))\b/.test(text)) {
    const ordinal = ['primer','primero','segundo','tercer','tercero','cuarto'];
    const quarterMonths = [0,0,3,6,6,9];
    const label = quarter?.slice(1).find(Boolean);
    const first = label ? quarterMonths[ordinal.indexOf(label)] ?? ((Number(label)-1)*3)
      : Math.floor(selectedMonth / 3) * 3 - (/\b(?:ultimo trimestre|trimestre (?:pasado|anterior))\b/.test(text) ? 3 : 0);
    return bounded(monthBounds(selectedYear,first)[0],monthBounds(selectedYear,first+2)[1],latest);
  }
  const fortnight = text.match(/\b(primera|segunda) quincena\b/);
  if (fortnight) {
    const [start,end] = monthBounds(selectedYear,selectedMonth);
    return fortnight[1] === 'primera' ? bounded(start,start.slice(0,8) + '15',latest)
      : bounded(start.slice(0,8) + '16',end,latest);
  }
  const week = text.match(/\b(?:(?:esta|ultima|proxima|siguiente) semana|semana (actual|pasada|anterior|proxima|siguiente))\b/);
  if (week) {
    const weekday = (localDay(reference).getUTCDay() + 6) % 7;
    const weekOffset = /(?:ultima|pasada|anterior)/.test(week[0]) ? -7 : /(?:proxima|siguiente)/.test(week[0]) ? 7 : 0;
    const end = 6 - weekday + weekOffset;
    return bounded(offsetDay(reference,end-6),offsetDay(reference,end),latest);
  }
  if (/\banteayer\b|\bayer\b|\bhoy\b/.test(text)) {
    const day = offsetDay(reference,/\banteayer\b/.test(text) ? -2 : /\bayer\b/.test(text) ? -1 : 0);
    return bounded(day,day,latest);
  }
  if (name || /\b(?:este mes|(?:proximo|siguiente) mes|mes (?:actual|proximo|siguiente))\b/.test(text)
      || /\bmes (?:anterior|pasado)\b/.test(text) && !comparesPeriods(text)) {
    const offset = name ? 0 : /\bmes (?:anterior|pasado)\b/.test(text) ? -1
      : /\b(?:(?:proximo|siguiente) mes|mes (?:proximo|siguiente))\b/.test(text) ? 1 : 0;
    const [start,end] = monthBounds(selectedYear,selectedMonth+offset);
    if (name && /\bdesde\s+(?:el\s+)?$/.test(text.slice(0,mentions[0].index))) {
      return start > latest ? { invalidRange:true } : bounded(start,latest,latest);
    }
    return bounded(start,end,latest,'month');
  }
  if (years.length || /\b(?:este ano|ano actual)\b/.test(text) || /\bano (?:anterior|pasado)\b/.test(text) && !comparesPeriods(text)) {
    const previous = !years.length && /\bano (?:anterior|pasado)\b/.test(text);
    const target = selectedYear - Number(previous);
    const start = String(target) + '-01-01';
    if (years.length && /\bdesde\s+(?:(?:el )?ano\s+)?$/.test(text.slice(0,years[0].index))) {
      return start > latest ? { invalidRange:true } : bounded(start,latest,latest);
    }
    return bounded(start,String(target) + '-12-31',latest,'year');
  }
  return {};
}

export function financialIntent(text, context, latest) {
  const span = explicitSpan(text,latest);
  const geographic = cityQuestion(text);
  const breakdown = breakdownClause(text);
  const distributed = breakdown?.distributive;
  const namedDimension = geographic ? 'city' : (distributed ? dimensionOf('por ' + breakdown.value) : undefined) ?? dimensionOf(text);
  let metric = measureOf(text);
  const ranked = /\b(?:top|ranking|lider\w*|primeros?|ultimos?|mejores?|peores?|mayor(?:es)?|menor(?:es)?|mas|menos|clasifica\w*|encabez\w*)\b/.test(text);
  const number = text.match(/\b(?:top|primeros|mejores|peores|ultimos|los|las|solo|ahora)\s+(\d{1,3})\b/)?.[1];
  const direction = /\b(?:descendente|de mayor a menor)\b/.test(text) ? 'desc'
    : /\b(?:menor(?:es)?|menos|peores?|ascendente|de menor a mayor)\b/.test(text) ? 'asc'
    : ranked ? 'desc' : undefined;
  const grouping = ranked || distributed || /\b(?:por|del cliente|del producto|para el cliente|para el producto|listado de|desglos\w*|agru\w*|distribu\w*|concentr\w*|aport\w*|represent\w*|explic\w*|separa|mes\s+a\s+mes)\b/.test(text);
  const mentionsSales = saleActivity.test(text), mentionsPurchases = purchaseActivity.test(text);
  const finance = !!geographic || mentionsSales || mentionsPurchases || /\bproveedores?\b/.test(text);
  const explicitSales = distributed && mentionsSales && !mentionsPurchases;
  const purchase = geographic ? !geographic.sales
    : /\b(?:compras? (?:a|de) proveedores|adquisicion\w*|proveedores?|compramos|desembols\w*)\b/.test(text)
      || /\bcompras?\b/.test(text) && !/\b(?:ventas?|clientes?|vend\w*)\b/.test(text);
  const dimension = namedDimension ?? (finance && /\b(?:quien|quienes)\b/.test(text) ? purchase ? 'supplier' : 'client' : undefined);
  const prediction = /\b(?:pronostic\w*|preve\w*|proxim[oa]s?|riesgo|inactiv\w*|recompra|estim\w*)\b/.test(text);
  const comparison = /\b(?:compar\w*|frente|vs|versus|variac\w*|cambio|diferencia|subio|bajo)\b/.test(text);
  const isFollowUp = /^(?:[¿? ]+)?(?:y |solo |ahora |hazlo|filtra|desglosa|muestrame|por |entre |desde |del )/.test(text);
  const prior = isFollowUp && ['sales','purchases'].includes(context?.kind) ? context : null;

  if (prediction) {
    if (ranked && dimension && /\b(?:riesgo|inactiv\w*|recompra)\b/.test(text)) return { unsupportedRanking:'customer-risk' };
    return null;
  }
  const aggregate = (dimension && grouping && (finance || ranked || metric)) || (metric && metric !== 'amount') || (finance && span.startDate);
  const followsRanking = prior && (prior.metric || prior.groupBy) && (isFollowUp && !finance || dimension || metric !== 'amount');
  if (!aggregate && !followsRanking) return null;
  if (span.invalidDate || span.invalidRange || span.ambiguousDates) return span;
  const inferredKind = !explicitSales && (purchase || dimension === 'supplier') ? 'purchases' : 'sales';
  const keepPrior = distributed && prior && !mentionsSales && !mentionsPurchases;
  const kind = keepPrior ? prior.kind : finance || dimension || metric === 'profit' ? inferredKind : prior?.kind ?? 'sales';
  if (!metric || (metric === 'amount' && followsRanking && !finance)) metric = prior?.metric ?? 'amount';
  return {
    kind, metric, groupBy:grouping && dimension ? dimension : prior?.groupBy,
    order:direction ?? prior?.order, limit:number ? Number(number) : prior?.limit,
    compare:comparison || !!prior?.compare,
    period:span.period ?? prior?.period,
    startDate:span.startDate, asOf:span.asOf,
    ranked,
  };
}

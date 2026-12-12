import { canAccess, canAnalyzeTransactions, predictionModelsFor } from '../core/auth.mjs';
import { describePeriod, describeQuery } from './assistant-interpretation.mjs';

const tools = {
  sales: { required: ['dashboard', 'sales'], label: 'Informes de ventas', href: '#reports' },
  purchases: { required: ['dashboard', 'purchases'], label: 'Informes de compras', href: '#reports' },
  client: { required: ['clients'], label: 'Clientes', href: '#clients' },
  product: { required: ['products'], label: 'Productos', href: '#products' },
  stock: { required: ['stock', 'products'], label: 'Inventario', href: '#stock' },
  suggestions: { required: ['suggestions', 'clients', 'products'], label: 'Pedidos sugeridos', href: '#suggestions' },
};
const assistant = { label: 'Asistente', href: '#assistant' };
const predictions = { label: 'Predicciones', href: '#predictions' };
const limit = 10;
const minDate = '1900-01-01';
const dayMilliseconds = 86_400_000;
const metrics = { amount: 'Importe (COP)', units: 'Cantidad', count: 'Registros confirmados', average: 'Ticket promedio (COP)' };
const groupLabels = { client: 'Cliente', product: 'Producto', city: 'Ciudad', segment: 'Sector', supplier: 'Proveedor', month: 'Mes' };
const locale = new Intl.NumberFormat('es-CO');
const collator = new Intl.Collator('es-CO', { sensitivity: 'base', numeric: true });
const normalize = value => String(value ?? '').trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const civil = date => date.split('-').reverse().join('/');
const magnitude = value => value < 0n ? -value : value;
const detailTable = (headers, values) => ({ headers, values });
const byId = rows => new Map(rows.map(row => [row.id, row]));
const classification = { frequent: 'Frecuente', cold: 'Frío', regular: 'Regular', no_history: 'Sin historial' };

export function assistantCapabilities(actor) {
  if (!actor?.role || actor.active === false) return [];
  return Object.keys(tools).filter(kind => ['sales','purchases'].includes(kind) ? canAnalyzeTransactions(actor,kind)
    : tools[kind].required.every(resource => canAccess(actor,resource)));
}

function response(link, data, text, rows) {
  return { text, ...data, label: link.label, href: link.href, ...(rows ? { rows } : {}) };
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < minDate) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function search(rows, query) {
  const exactIds = rows.filter(row => normalize(row.id) === query);
  if (exactIds.length) return exactIds;
  const exactNames = rows.filter(row => normalize(row.name) === query);
  if (exactNames.length) return exactNames;
  return rows.filter(row => normalize(row.name).includes(query) || normalize(row.id).includes(query));
}

function choice(rows, query, name, link, data) {
  const interpretation = query ? 'Búsqueda de ' + name + ' con el nombre o código «' + query + '».' : 'Consulta de un ' + name + '.';
  const pending = { ...data, interpretation:[interpretation], context:{ ...data.context, awaitingEntity:true } };
  if (!query) return response(link, pending, `Indica el nombre o código del ${name} que quieres consultar.`);
  const options = search(rows, normalize(query));
  if (!options.length) return response(link, pending, `No encontré el ${name} con esa búsqueda. Revisa el nombre o el código en el catálogo.`);
  if (options.length > 1) {
    const selected = options.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id)).slice(0, limit);
    return response(link, pending, `Hay ${options.length} coincidencias. Elige un código para precisar la consulta.`,
      detailTable(['Código', 'Nombre'], selected.map(row => [row.id, row.name])));
  }
  return { entity: options[0] };
}

function relatedModels(actor, type) {
  return canAccess(actor, 'predictions') ? predictionModelsFor(actor, type) : [];
}

const scale = 1_000_000n;
const denominator = scale ** 4n;

function scaled(value, places) {
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole + fraction.padEnd(places, '0').slice(0, places));
}

function amountNumerator(record) {
  if (record.quantity == null || record.unitPrice == null) return scaled(record.amountCop, 2) * denominator;
  const quantity = scaled(record.quantity, 6);
  const price = scaled(record.unitPrice, 6);
  const discount = scaled(record.discount ?? '0', 6);
  const rate = scaled(record.rate ?? '1', 6);
  return quantity * price * (100n * scale - discount) * rate;
}

function money(cents) {
  const unsigned = magnitude(cents);
  return `${cents < 0n ? '-' : ''}${locale.format(unsigned / 100n)},${String(unsigned % 100n).padStart(2, '0')}`;
}

function percent(numerator, denominator) {
  if (denominator === 0n) return '—';
  const tenths = (numerator * 1000n + denominator / 2n) / denominator;
  return `${locale.format(tenths / 10n)},${tenths % 10n} %`;
}

export function periodBounds(cutoff, period, startDate) {
  if (startDate) {
    const start = Date.parse(startDate);
    const length = (Date.parse(cutoff) - start) / dayMilliseconds + 1;
    const priorDate = days => new Date(start - days * dayMilliseconds).toISOString().slice(0, 10);
    return [{ start: startDate, end: cutoff }, { start: priorDate(length), end: priorDate(1) }];
  }
  if (period === 'all') return [{ start: minDate, end: cutoff }];
  const [year, month, day] = cutoff.split('-').map(Number);
  const isYear = period === 'year';
  const startOf = date => `${isYear ? date.slice(0, 4) + '-01' : date.slice(0, 7)}-01`;
  const previous = new Date(Date.UTC(year - Number(isYear), month - (isYear ? 1 : 2), 1));
  const last = new Date(Date.UTC(previous.getUTCFullYear(), previous.getUTCMonth() + 1, 0)).getUTCDate();
  previous.setUTCDate(Math.min(day, last));
  const end = previous.toISOString().slice(0, 10);
  return [{ start: startOf(cutoff), end: cutoff }, { start: startOf(end), end }];
}

function quantity(value) {
  const unsigned = magnitude(value);
  const fraction = String(unsigned % scale).padStart(6, '0').replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${locale.format(unsigned / scale)}${fraction ? `,${fraction}` : ''}`;
}

function metricValue(bucket, metric) {
  const { raw = 0n, count = 0 } = bucket ?? {};
  if (metric === 'units') return raw;
  if (metric === 'count') return BigInt(count);
  if (metric === 'average' && count === 0) return null;
  const divisor = metric === 'average' ? denominator * BigInt(count) : denominator;
  return (raw + divisor / 2n) / divisor;
}

function formatMetric(value, metric) {
  if (value === null) return '—';
  if (metric === 'count') return locale.format(value);
  return metric === 'units' ? quantity(value) : money(value);
}

function accumulate(buckets, key, labels, value) {
  const bucket = buckets.get(key) ?? { ...labels, raw: 0n, count: 0 };
  bucket.raw += value;
  bucket.count += 1;
  buckets.set(key, bucket);
}

function summarize(rows, span, metric, groupBy, clients, products, alignMonths) {
  const totals = new Map();
  const groups = new Map();
  const monthIndex = day => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  const dimension = {
    product: row => [row.productId, products.get(row.productId)?.name ?? row.productId],
    client: (row, client) => [row.clientId, client?.name ?? row.clientId],
    city: (_row, client) => [normalize(client?.city), client?.city || 'Sin ciudad registrada'],
    segment: (_row, client) => [normalize(client?.segment), client?.segment || 'Sin sector registrado'],
    supplier: row => [normalize(row.supplier), row.supplier || 'Sin proveedor registrado'],
    month: row => [alignMonths ? monthIndex(row.date) - monthIndex(span.start) : row.date.slice(0, 7), row.date.slice(0, 7)],
  }[groupBy];
  let count = 0;
  for (const row of rows) {
    if (row.status !== 'confirmed' || row.date < span.start || row.date > span.end) continue;
    let unit = '';
    let unitKey = '';
    if (metric === 'units') {
      const registered = products.get(row.productId)?.unit?.trim();
      unit = registered || `Unidad sin identificar (${row.productId})`;
      unitKey = registered ? `catalog:${normalize(registered)}` : `missing:${row.productId}`;
    }
    const value = metric === 'units' ? scaled(row.quantity, 6) : metric === 'count' ? 0n : amountNumerator(row);
    accumulate(totals, unitKey, { unit }, value);
    count += 1;
    if (dimension) {
      const [id, name] = dimension(row, clients.get(row.clientId));
      accumulate(groups, JSON.stringify([id, unitKey]), { name, unit, unitKey }, value);
    }
  }
  return { totals, groups, count };
}

function variation(current, prior) {
  return current === null || prior === null ? null : current - prior;
}

function signedMetric(value, metric) {
  return `${value > 0n ? '+' : ''}${formatMetric(value, metric)}`;
}

function metricTable(values, spans, groupBy, metric, options) {
  const [current, prior] = values;
  const comparison = Boolean(prior);
  const { cap, order, spanText, profit } = options;
  const units = metric === 'units';
  const rows = [];
  const header = profit ? 'Facturación (COP)' : metrics[metric];
  const prefixes = variationLabel(metric);
  const shares = metric === 'amount' && Boolean(groupBy);
  const fields = [groupBy ? groupLabels[groupBy] : 'Periodo', ...(units ? ['Unidad'] : [])];
  if (!groupBy && metric !== 'count' && !units) fields.push('Registros confirmados');
  fields.push(groupBy && metric === 'amount' ? (profit ? 'Facturación actual (COP)' : 'Importe actual (COP)') : header);
  if (shares) fields.push('Aporte actual');

  if (groupBy) {
    if (comparison) fields.push(metric === 'amount' ? (profit ? 'Facturación previa (COP)' : 'Importe previo (COP)') : `${header} previo`, prefixes);
    const keys = new Set([...current.groups.keys(), ...(prior?.groups.keys() ?? [])]);
    const entries = [...keys].map(key => {
      const now = current.groups.get(key);
      const previous = prior?.groups.get(key);
      const { name, unit, unitKey } = now ?? previous;
      const label = groupBy === 'month' && now && previous && now.name !== previous.name ? `${name} · previo ${previous.name}` : name;
      const currentValue = metricValue(now, metric);
      const priorValue = metricValue(previous, metric);
      return { name: label, unit, unitKey, currentValue, priorValue, change: variation(currentValue, priorValue) };
    });
    const rank = entry => {
      const value = comparison ? entry.change : entry.currentValue;
      if (value === null) return null;
      if (order) return order === 'asc' ? -value : value;
      const totalChange = variation(metricValue(current.totals.get(entry.unitKey), metric), metricValue(prior?.totals.get(entry.unitKey), metric));
      if (!comparison || totalChange === null) return value;
      return totalChange === 0n ? magnitude(value) : totalChange < 0n ? -value : value;
    };
    entries.sort((a, b) => {
      if (units && a.unitKey !== b.unitKey) return collator.compare(a.unit, b.unit);
      if (groupBy === 'month' && !comparison && !order) return collator.compare(a.name, b.name);
      const first = rank(a);
      const second = rank(b);
      if (first === null || second === null) return Number(first === null) - Number(second === null) || collator.compare(a.name, b.name);
      return first > second ? -1 : first < second ? 1 : collator.compare(a.name, b.name);
    });
    for (const entry of entries.slice(0, cap)) {
      rows.push([entry.name, ...(units ? [entry.unit] : []), formatMetric(entry.currentValue, metric),
        ...(shares ? [percent(entry.currentValue, metricValue(current.totals.get(''), metric))] : []),
        ...(comparison ? [formatMetric(entry.priorValue, metric), signedMetric(entry.change, metric)] : [])]);
    }
    return { table: detailTable(fields, rows), groupCount: entries.length };
  }

  for (const [index, summary] of values.entries()) {
    if (units) {
      const buckets = [...summary.totals.values()].sort((a, b) => collator.compare(a.unit, b.unit));
      for (const bucket of buckets) rows.push([spanText(spans[index]), bucket.unit, formatMetric(metricValue(bucket, metric), metric)]);
    } else {
      rows.push([spanText(spans[index]), ...(metric === 'count' ? [] : [summary.count]), formatMetric(metricValue(summary.totals.get(''), metric), metric)]);
    }
  }
  return { table: detailTable(fields, units ? rows.slice(0, cap) : rows), groupCount: units ? rows.length : 0 };
}

function variationLabel(metric) {
  return metric === 'amount' || metric === 'average' ? 'Variación (COP)' : 'Variación';
}

async function financialTool(service, actor, intent, data, originalLink) {
  const { period = 'month', startDate, compare, metric: requestedMetric = 'amount', limit: cap = limit, order } = intent;
  let { kind, groupBy } = intent;
  const { city, query } = data.context;
  const profit = requestedMetric === 'profit';
  const metric = profit ? 'amount' : requestedMetric;
  const profitContext = 'La base no registra un costo de venta validado por operación o producto para calcular rentabilidad. La facturación es una referencia disponible.';
  const supplierProfit = profit && groupBy === 'supplier';
  if (profit) {
    if (!assistantCapabilities(actor).includes('sales')) return response(originalLink, data, 'Calcular rentabilidad requiere un costo de venta validado y acceso a facturación.');
    kind = 'sales';
    if (supplierProfit) groupBy = undefined;
  }
  const link = tools[kind];
  const sales = kind === 'sales';
  const noun = sales ? 'ventas' : 'compras';
  const useClients = city || ['client', 'city', 'segment'].includes(groupBy);
  const useProducts = groupBy === 'product' || metric === 'units';
  if ((sales && groupBy === 'supplier') || (!sales && useClients)) {
    return response(link, data, sales ? 'Los proveedores figuran en los registros de compras. Consulta Compras para ver el desglose por proveedor.'
      : 'Puedo agrupar compras por producto, proveedor o mes. La ciudad del catálogo corresponde a clientes de ventas.');
  }
  if (query && !supplierProfit && !['client', 'product', 'supplier'].includes(groupBy)) {
    return response(link, data, 'Para una consulta por nombre, indica si se trata de un cliente, un producto o un proveedor.');
  }
  if (useClients && !canAccess(actor, 'clients')) {
    return response(assistant, data, 'El filtro o desglose solicitado requiere permiso de Clientes.');
  }
  if (useProducts && !canAccess(actor, 'products')) {
    return response(assistant, data, 'Consultar el producto o su unidad requiere permiso de Productos.');
  }

  const [current, prior] = periodBounds(data.asOf, period, startDate);
  const comparison = compare === true && prior && validDate(prior.start) && validDate(prior.end);
  const spans = comparison ? [current, prior] : [current];
  const detailed = period !== 'month' || startDate || city || groupBy || metric === 'units' || metric === 'average';
  let values;
  let selected;
  const geography = city || groupBy === 'city' || groupBy === 'segment';
  if (!detailed) {
    const snapshots = await Promise.all(spans.map(span => service.dashboard({ asOf: span.end })));
    values = snapshots.map(({ summary }) => {
      const count = sales ? summary.salesCount : summary.purchasesCount;
      const raw = metric === 'amount' ? scaled(sales ? summary.salesCop : summary.purchasesCop, 2) * denominator : 0n;
      return { totals: new Map([['', { raw, count }]]), count };
    });
  } else {
    const [operations, customers, items] = await Promise.all([
      service.list(kind, { asOf: data.asOf }),
      useClients ? service.list('clients', { asOf: data.asOf }) : [],
      useProducts ? service.list('products', { asOf: data.asOf }) : [],
    ]);
    const clients = byId(customers);
    const products = byId(items);
    let rows = operations;
    if (city) {
      const match = customers.find(customer => normalize(customer.city) === normalize(city));
      if (!match) return response(link, { ...data, interpretation:['Filtro de ciudad «' + city + '».'] },
        'No encontré esa ciudad en el catálogo de clientes. Usa el nombre que figura en Clientes.');
      data = { ...data, context: { ...data.context, city: match.city } };
      rows = rows.filter(row => normalize(clients.get(row.clientId)?.city) === normalize(city));
    }
    if (query && !supplierProfit) {
      const supplierNames = groupBy === 'supplier' ? [...new Set(rows.map(row => row.supplier).filter(Boolean))] : [];
      const catalogs = { client: customers, product: items, supplier: supplierNames.map(name => ({ id: name, name })) };
      const match = choice(catalogs[groupBy], query, groupLabels[groupBy].toLowerCase(), link, data);
      if (!match.entity) return match;
      const key = { client: 'clientId', product: 'productId', supplier: 'supplier' }[groupBy];
      rows = rows.filter(row => normalize(row[key]) === normalize(match.entity.id));
      selected = match.entity.name;
      data = { ...data, context: { ...data.context, query: match.entity.id, resolvedEntity:true } };
    }
    values = spans.map(span => summarize(rows, span, metric, groupBy, clients, products, comparison));
  }

  const title = `${noun}${selected ? ` de ${selected}` : ''}${city ? ` en ${data.context.city}` : ''}`;
  const completeHistory = period === 'all' && !startDate;
  const spanText = span => completeHistory ? `Historial registrado al ${civil(span.end)}` : `${civil(span.start)} al ${civil(span.end)}`;
  const [value, before] = values;
  const currentLabel = completeHistory ? `En el historial registrado hasta el ${civil(current.end)}` : `Del ${spanText(current)}`;
  const currentValue = metricValue(value.totals.get(''), metric);
  const beforeValue = metricValue(before?.totals.get(''), metric);
  const measure = metric === 'amount' ? sales ? 'Facturación (COP)' : 'Importe de compras (COP)' : metrics[metric];
  const filters = [
    ...(city ? ['Ciudad «' + data.context.city + '»'] : []),
    ...(selected ? [groupLabels[groupBy] + ' «' + selected + '»'] : []),
  ];
  const periodDescription = describePeriod(completeHistory ? undefined : current.start,current.end)
    + (before ? '. Comparado con el periodo del ' + civil(prior.start) + ' al ' + civil(prior.end) : '');
  let orderDescription;
  if (groupBy) {
    if (before) orderDescription = order ? 'Variación de ' + (order === 'asc' ? 'menor a mayor' : 'mayor a menor') : 'Orden por aporte al cambio total';
    else if (groupBy === 'month' && !order) orderDescription = 'Orden cronológico';
    else orderDescription = 'De ' + (order === 'asc' ? 'menor a mayor' : 'mayor a menor') + ' por ' + measure;
  }
  if (metric === 'units') orderDescription = orderDescription ? orderDescription + ' dentro de cada unidad' : 'Orden por unidad';
  const interpretation = [describeQuery({
    topic:(sales ? 'Ventas' : 'Compras') + ' confirmadas', measures:[measure],
    dimensions:[...(groupBy ? [groupLabels[groupBy]] : []),...(metric === 'units' ? ['Unidad'] : [])],
    filters, period:periodDescription, order:orderDescription, limit:groupBy || metric === 'units' ? cap : undefined,
  })];
  if (profit) interpretation.unshift('Pediste rentabilidad. La tabla muestra facturación como referencia porque falta el costo de venta validado.');
  let text = value.count ? `${currentLabel} hay ${locale.format(value.count)} ${title} confirmadas` : `${currentLabel} no hay ${title} confirmadas registradas`;
  if (value.count && metric === 'amount') text += ` por ${money(currentValue)} COP`;
  if (value.count && metric === 'average') text += ` con un ticket promedio de ${money(currentValue)} COP por registro`;
  if (value.count && metric === 'units' && value.totals.size === 1) {
    const [bucket] = value.totals.values();
    text += ` que suman ${quantity(bucket.raw)} ${bucket.unit}`;
  }
  text += '.';
  if (before) {
    const periodLabel = ` El periodo comparable del ${spanText(prior)}`;
    if (!before.count) text += `${periodLabel} carece de registros confirmados.`;
    else if (metric === 'amount') text += `${periodLabel} suma ${money(beforeValue)} COP.`;
    else if (metric === 'average') text += `${periodLabel} tiene un ticket promedio de ${money(beforeValue)} COP por registro.`;
    else text += `${periodLabel} registra ${locale.format(before.count)} transacciones confirmadas.`;
    const delta = variation(currentValue, beforeValue);
    if (metric !== 'units' && delta !== null && beforeValue > 0n && value.count) {
      const measured = { amount:'El importe', average:'El ticket promedio', count:'El número de registros' }[metric];
      text += delta === 0n ? ` ${measured} coincide en ambos cortes.`
        : ` ${measured} ${delta < 0n ? 'bajó' : 'subió'} ${percent(magnitude(delta), beforeValue)}.`;
    }
  } else if (compare === true) text += completeHistory ? ' Indica un rango para comparar con un periodo anterior.'
    : ' El periodo previo queda fuera del rango de fechas de la aplicación.';
  if (metric === 'amount' || metric === 'average') {
    text += data.source === 'synthetic' ? ' Los importes en USD usan la TRM simulada guardada en cada operación.'
      : ' Los importes en USD usan la TRM guardada en cada operación.';
  }
  if (metric === 'units') text += ' Las cantidades y sus posiciones en la tabla se informan por unidad del catálogo.';
  if (geography) text += ' La ciudad y el sector corresponden al catálogo actual de clientes.';
  if (profit) text = `${profitContext}${supplierProfit ? ' El registro de ventas carece de asociación con proveedores.' : ''} ${text}`;

  let table;
  if (groupBy || comparison || profit || metric === 'units') {
    const built = metricTable(values, spans, groupBy, metric, { cap, order, spanText, profit });
    table = built.table;
    if (groupBy && comparison && built.groupCount && !order && metric !== 'units') {
      const delta = variation(currentValue, beforeValue);
      if (delta !== null) text += delta === 0n ? ' El desglose ordena los grupos por magnitud de su variación.'
        : ` El desglose ordena los grupos por aporte ${delta < 0n ? 'a la caída' : 'al aumento'}.`;
    }
    if (built.groupCount > cap) text += ` Se muestran ${cap} de ${built.groupCount} ${groupBy ? 'grupos' : 'filas'}.`;
  }
  return response(link, { ...data, interpretation }, text, table);
}

async function clientTool(service, actor, data) {
  const link = tools.client;
  const rows = await service.list('clients', { asOf: data.asOf });
  const result = choice(rows, data.context.query, 'cliente', link, data);
  if (!result.entity) return result;
  const client = result.entity;
  data = { ...data, interpretation:['Ficha del cliente «' + client.name + '» (' + client.id + ') al corte del ' + civil(data.asOf) + '.'] };
  const context = { ...data.context, query: client.id };
  let text = `${client.name} (${client.id}) figura ${client.active ? 'activo' : 'inactivo'}.`;
  if (client.city || client.segment) text += ` Su ficha registra ${[client.city, client.segment].filter(Boolean).join(' y ')}.`;
  if (canAccess(actor,'sales')) {
    text += client.lastPurchase ? ` Su última compra confirmada al corte fue el ${civil(client.lastPurchase)}. Se clasifica como ${classification[client.classification] ?? 'cliente con historial'}.`
      : ' Su ficha carece de compras confirmadas al corte.';
  }

  const models = relatedModels(actor, 'clients');
  if (!models.length) return response(link, { ...data, context }, text);
  const detail = await service.predictionDetails('clients', client.id, models, { asOf: data.asOf, refresh: false });
  const results = [];
  for (const model of detail.models) {
    if (model.status === 'inactivity-reached' && model.inactivity?.targetDate) {
      results.push(['Inactividad comercial', `Umbral alcanzado el ${civil(model.inactivity.targetDate)}`]);
      continue;
    }
    if (!['predicted', 'saved'].includes(model.status) || model.rows?.[0]?.probability == null) continue;
    const probability = Number(model.rows[0].probability);
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) continue;
    const estimate = `${locale.format(Math.round(probability * 1000) / 10)} %`;
    const when = model.outdated && model.asOf ? ` · corte guardado ${civil(model.asOf)}` : '';
    if (model.name === 'purchase-forecast') results.push(['Recompra a 30 días', estimate + when]);
    else if (model.inactivity?.daysUntil) results.push(['Inactividad comercial', `${estimate} en ${model.inactivity.daysUntil} días${when}`]);
  }
  if (!results.length) return response(link, { ...data, context }, `${text} No hay probabilidades aplicables a esta ficha en el corte consultado.`);
  return response(predictions, { ...data, context }, `${text} ${results.map(([label, value]) => `${label} · ${value}`).join('. ')}.`,
    detailTable(['Predicción', 'Resultado'], results));
}

async function productTool(service, actor, data) {
  const link = tools.product;
  const products = await service.list('products', { asOf: data.asOf });
  const result = choice(products, data.context.query, 'producto', link, data);
  if (!result.entity) return result;
  const product = result.entity;
  data = { ...data, interpretation:['Ficha del producto «' + product.name + '» (' + product.id + ') al corte del ' + civil(data.asOf) + '.'] };
  const context = { ...data.context, query: product.id };
  const text = `${product.name} (${product.id}) figura ${product.active ? 'activo' : 'inactivo'}.` +
    (product.category ? ` Pertenece a ${product.category}.` : '') + (product.unit ? ` Su unidad registrada es ${product.unit}.` : '');
  const models = relatedModels(actor, 'products');
  if (!models.length) return response(link, { ...data, context }, text);
  const detail = await service.predictionDetails('products', product.id, models, { asOf: data.asOf, refresh: false });
  const forecast = detail.models.find(model => model.name === 'forecast' && model.rows?.length);
  data = { ...data, interpretation:[...data.interpretation,'Pronóstico de ventas guardado para el producto.'] };
  if (!forecast) return response(predictions, { ...data, context }, `${text} No hay un pronóstico guardado para ese corte.`);
  const quantity = forecast.rows.reduce((sum, row) => sum + Number(row.quantity), 0);
  const message = `${text} El pronóstico guardado del ${civil(forecast.asOf)} estima ${locale.format(quantity)} ${product.unit || 'unidades'} en ${forecast.rows.length} semanas.`;
  return response(predictions, { ...data, context }, message, detailTable(['Semana desde', 'Previsión recomendada'],
    forecast.rows.map(row => [civil(row.week), locale.format(Number(row.quantity))])));
}

async function stockTool(service, data) {
  const link = tools.stock;
  const products = await service.list('products', { asOf: data.asOf });
  let product;
  if (data.context.query) {
    const result = choice(products, data.context.query, 'producto', link, data);
    if (!result.entity) return result;
    product = result.entity;
    data = { ...data, context: { ...data.context, query: product.id } };
  }
  const stockScope = product ? ' del producto «' + product.name + '»' : ' por producto';
  data = { ...data, interpretation:['Saldo calculado de inventario' + stockScope + ' al corte del ' + civil(data.asOf) + '.'] };
  const catalog = byId(products);
  const records = await service.list('stock', { asOf: data.asOf });
  const latest = new Map();
  for (const row of records) {
    if (row.deletedAt || row.date > data.asOf || (product && row.productId !== product.id)) continue;
    if (!latest.has(row.productId) || latest.get(row.productId).date < row.date) latest.set(row.productId, row);
  }
  if (!latest.size) return response(link, data, product ? `No hay conteos ni movimientos confirmados para ${product.name} al corte.`
    : 'No hay conteos ni movimientos confirmados de inventario al corte.');
  const rows = [...latest.values()].sort((a, b) => b.date.localeCompare(a.date) || collator.compare(a.productId, b.productId));
  const unit = product?.unit || 'unidades';
  const shortage = Number(rows[0].quantity) < 0 ? ` Faltan ${String(rows[0].quantity).slice(1)} ${unit}.` : '';
  const text = product ? `El saldo calculado de ${product.name} es de ${rows[0].quantity} ${unit} al ${civil(data.asOf)}.${shortage}`
    : `Hay saldo calculado para ${rows.length} productos al corte. ${rows.filter(row => Number(row.quantity) < 0).length} tienen faltantes.`;
  return response(link, data, text, detailTable(['Producto', 'Saldo calculado', 'Unidad', 'Último movimiento o conteo'],
    rows.slice(0, limit).map(row => [catalog.get(row.productId)?.name ?? row.productId, String(row.quantity),
      catalog.get(row.productId)?.unit ?? '—', civil(row.date)])));
}

async function suggestionTool(service, data) {
  const link = tools.suggestions;
  const [suggestions, clients, products] = await Promise.all([
    service.list('suggestions', { asOf: data.asOf }), service.list('clients', { asOf: data.asOf }), service.list('products', { asOf: data.asOf }),
  ]);
  const customers = byId(clients);
  const catalog = byId(products);
  const query = normalize(data.context.query);
  let selected;
  if (query) {
    const entities = [...clients.map(row => ({ ...row, type: 'Cliente' })), ...products.map(row => ({ ...row, type: 'Producto' }))];
    const matches = search(entities, query);
    if (matches.length !== 1) return response(link, data, matches.length
      ? 'La búsqueda corresponde a varios clientes o productos. Elige un código.' : 'No encontré un cliente o producto para filtrar las sugerencias.',
    matches.length ? detailTable(['Código', 'Nombre', 'Tipo'], matches.slice(0, limit).map(row => [row.id, row.name, row.type])) : undefined);
    [selected] = matches;
  }
  const proposed = suggestions.filter(row => row.status === 'suggested' && row.expectedDate >= data.asOf && row.lastDate <= data.asOf &&
    (!selected || row[selected.type === 'Cliente' ? 'clientId' : 'productId'] === selected.id));
  if (!proposed.length) return response(link, data, 'No hay recomendaciones de venta pendientes en ese corte o para ese filtro.');
  return response(link, data, `Hay ${proposed.length} recomendaciones pendientes de revisión. El estado y fundamento de cada propuesta comercial están en Pedidos sugeridos.`,
    detailTable(['Cliente', 'Producto', 'Cantidad sugerida', 'Fecha esperada'], proposed.slice(0, limit).map(row => [
      customers.get(row.clientId)?.name ?? row.clientId, catalog.get(row.productId)?.name ?? row.productId, String(row.quantity), civil(row.expectedDate),
    ])));
}

export async function runAssistantTool(service, actor, intent) {
  const { kind, asOf: requested, startDate, period, compare, groupBy, metric, limit: cap, order } = intent ?? {};
  if (!Object.hasOwn(tools, kind)) return response(assistant, {}, 'Elige una consulta de ventas, compras, clientes, productos, inventario o pedidos sugeridos.');
  if (!assistantCapabilities(actor).includes(kind)) return response(assistant, {}, 'Tu rol no tiene acceso a los datos necesarios para esta consulta.');
  const link = tools[kind];
  if ((requested !== undefined && !validDate(requested)) || (startDate !== undefined && !validDate(startDate)) ||
      (period !== undefined && !['month', 'year', 'all'].includes(period))) {
    return response(link, {}, 'Indica fechas válidas y un periodo mensual, anual o de todo el historial.');
  }
  if ((groupBy !== undefined && !Object.hasOwn(groupLabels, groupBy)) ||
      (metric !== undefined && metric !== 'profit' && !Object.hasOwn(metrics, metric)) ||
      (cap !== undefined && (!Number.isInteger(cap) || cap < 1 || cap > 50)) ||
      (order !== undefined && !['asc', 'desc'].includes(order))) {
    return response(link, {}, 'Indica una métrica y un desglose disponibles, un orden válido y entre 1 y 50 resultados.');
  }
  const clean = value => typeof value === 'string' ? value.trim().slice(0, 140) : '';
  const query = clean(intent.query);
  const city = clean(intent.city);
  const { asOf: available, source } = await service.health();
  const asOf = requested ?? available;
  const financial = kind === 'sales' || kind === 'purchases';
  const context = { kind, ...(query ? { query } : {}), ...(city ? { city } : {}), ...(financial ? { period: period ?? 'month', metric: metric ?? 'amount' } : {}),
    ...(compare === true ? { compare } : {}), ...(groupBy ? { groupBy } : {}), ...(startDate ? { startDate } : {}),
    ...(cap !== undefined ? { limit: cap } : {}), ...(order ? { order } : {}) };
  if (asOf > available) return response(link, { asOf: available, source, context },
    `El último corte disponible es el ${civil(available)}. Elige esa fecha o una anterior.`);
  const data = { asOf, source, context };
  if (startDate && startDate > asOf) return response(link, data, 'La fecha de inicio debe ser igual o anterior a la fecha de corte.');
  if (financial) return financialTool(service, actor, intent, data, link);
  if (kind === 'client') return clientTool(service, actor, data);
  if (kind === 'product') return productTool(service, actor, data);
  if (kind === 'stock') return stockTool(service, data);
  return suggestionTool(service, data);
}

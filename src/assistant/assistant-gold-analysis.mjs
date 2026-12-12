import { canAccess, canAnalyzeTransactions, predictionModelsFor } from '../core/auth.mjs';
import { describePrediction, predictionVersion } from './assistant-prediction-evidence.mjs';
import { describePeriod, describeQuery } from './assistant-interpretation.mjs';

const minDate = '1900-01-01';
const limits = Object.freeze({ measures: 3, dimensions: 3, filters: 8, rows: 50 });
const forecastVersion = predictionVersion('forecast');
const riskVersions = Object.fromEntries(['purchase-forecast','churn-forecast'].map(name => [name,predictionVersion(name)]));
const locale = new Intl.NumberFormat('es-CO');
const normalize = value => value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const civil = value => value.split('-').reverse().join('/');

const field = (label, sql, type = 'text', join, permission) => ({ label, sql, type, join, permission });
const measure = (label, sql, type, description, permission) => ({ label, sql, type, description, permission });
function identity(label, name, key, join, permission) {
  const value = `COALESCE(NULLIF(TRIM(${name}), ''), ${key})`;
  return { ...field(label, value, 'text', join, permission), displaySql: `${value} || ' (' || ${key} || ')'` };
}

function customerFields(key, joined = true, alias = 'c') {
  return {
    client: identity('Cliente', `${alias}.nombre`, key, joined ? 'client' : undefined, 'clients'),
    client_id: field('Código de cliente', key, 'text', undefined, 'clients'),
    city: field('Ciudad', `COALESCE(NULLIF(TRIM(${alias}.ciudad), ''), 'Sin ciudad registrada')`, 'text', joined ? 'client' : undefined, 'clients'),
    segment: field('Sector', `COALESCE(NULLIF(TRIM(${alias}.segmento), ''), 'Sin sector registrado')`, 'text', joined ? 'client' : undefined, 'clients'),
  };
}

function productFields(key, joined = true) {
  return {
    product: identity('Producto', 'p.nombre', key, joined ? 'product' : undefined, 'products'),
    product_id: field('Código de producto', key, 'text', undefined, 'products'),
    category: field('Categoría', "COALESCE(NULLIF(TRIM(p.categoria), ''), 'Sin categoría registrada')", 'text', joined ? 'product' : undefined, 'products'),
    unit: field('Unidad', `COALESCE(NULLIF(TRIM(p.unidad), ''), 'Unidad sin identificar (' || ${key} || ')')`, 'text', joined ? 'product' : undefined, 'products'),
  };
}

function calendarFields(date) {
  return {
    date: field('Fecha', date, 'date'),
    month: field('Mes', `to_char(${date}, 'YYYY-MM')`, 'month'),
    year: field('Año', `EXTRACT(YEAR FROM ${date})::integer`, 'year'),
  };
}

const saleDates = calendarFields('f.fecha');
const productFact = productFields('f.producto_id');
const clientFact = customerFields('f.cliente_id');
const currency = field('Moneda original', 'f.moneda');
const operationStatus = field('Estado del registro', 'f.estado', 'status');
const amounts = field('Importe por registro (COP)', 'f.importe_cop', 'number');
const quantities = field('Cantidad por registro', 'f.cantidad', 'number', undefined, 'products');
const discount = field('Descuento por registro (%)', 'f.descuento', 'number');
const rowCount = measure('Registros confirmados', 'COUNT(*)', 'count', 'Cuenta los registros de operación confirmados.');
const distinctProducts = measure('Productos distintos', 'COUNT(DISTINCT f.producto_id)', 'count', 'Cuenta códigos de producto diferentes.', 'products');
const totalQuantity = measure('Cantidad', 'SUM(f.cantidad)', 'units', 'Suma cantidades dentro de cada unidad del catálogo.', 'products');
const transactionAverage = measure('Ticket promedio (COP)', 'ROUND(AVG(f.importe_cop), 2)', 'amount', 'Promedio del importe en COP por registro confirmado.');
const discountAverage = measure('Descuento promedio (%)', 'ROUND(AVG(f.descuento), 2)', 'percentage', 'Promedio aritmético del porcentaje de descuento por registro.');

const datasets = {
  sales: {
    label: 'Ventas confirmadas', href: '#reports', permissions: ['dashboard', 'sales'], table: 'dw.fact_ventas', date: 'f.fecha',
    description: 'Operaciones de ventas confirmadas con importe en COP y cantidades en la unidad registrada. Ciudad, sector y categoría proceden del catálogo Gold vigente.',
    dimensions: { ...saleDates, ...clientFact, ...productFact, currency, status:operationStatus },
    filters: { amount: amounts, quantity: quantities, discount,
      customer_active: field('Estado vigente del cliente', 'c.activo', 'boolean', 'client', 'clients') },
    measures: {
      amount: measure('Facturación (COP)', 'ROUND(COALESCE(SUM(f.importe_cop), 0), 2)', 'amount', 'Suma el importe confirmado ya convertido a COP con la TRM guardada.'),
      count: rowCount,
      units: totalQuantity,
      average: transactionAverage,
      average_price: measure('Precio unitario promedio', 'ROUND(AVG(f.precio_unitario), 2)', 'price', 'Promedio aritmético del precio unitario por registro, separado por unidad y moneda original.', 'products'),
      average_discount: discountAverage,
      buyers: measure('Clientes compradores', 'COUNT(DISTINCT f.cliente_id)', 'count', 'Cuenta clientes con al menos un registro confirmado en el grupo.', 'clients'),
      products: distinctProducts,
    },
  },
  purchases: {
    label: 'Compras confirmadas', href: '#reports', permissions: ['dashboard', 'purchases'], table: 'dw.fact_compras', date: 'f.fecha',
    description: 'Operaciones de compras confirmadas, con proveedor, importe en COP y cantidades originales. Los importes son compras registradas, sin asignación como costo de una venta.',
    dimensions: { ...saleDates, ...productFact, supplier: field('Proveedor', "COALESCE(NULLIF(TRIM(f.proveedor), ''), 'Sin proveedor registrado')"), currency, status:operationStatus },
    filters: { amount: amounts, quantity: quantities, discount },
    measures: {
      amount: measure('Importe de compras (COP)', 'ROUND(COALESCE(SUM(f.importe_cop), 0), 2)', 'amount', 'Suma el importe confirmado en COP con la TRM guardada.'),
      count: rowCount,
      units: totalQuantity,
      average: transactionAverage,
      average_price: measure('Costo unitario promedio', 'ROUND(AVG(f.costo_unitario), 2)', 'price', 'Promedio aritmético del costo unitario de compra por registro, separado por unidad y moneda original.', 'products'),
      average_discount: discountAverage,
      products: distinctProducts,
    },
  },
  customers: {
    label: 'Catálogo de clientes', href: '#clients', permissions: ['clients'], table: 'dw.dim_cliente', base: 'c',
    description: 'Catálogo vigente de clientes. El estado activo del catálogo es administrativo.',
    dimensions: { ...customerFields('c.id', false), active: field('Activo', 'c.activo', 'boolean') },
    measures: { count: measure('Clientes', 'COUNT(*)', 'count', 'Cuenta clientes del catálogo vigente.') },
  },
  products: {
    label: 'Catálogo de productos', href: '#products', permissions: ['products'], table: 'dw.dim_producto', base: 'p',
    description: 'Catálogo vigente de productos, con su categoría, unidad y estado.',
    dimensions: { ...productFields('p.id', false), active: field('Activo', 'p.activo', 'boolean') },
    measures: { count: measure('Productos', 'COUNT(*)', 'count', 'Cuenta productos vigentes en el catálogo Gold.') },
  },
  stock: {
    label: 'Saldo de inventario', href: '#stock', permissions: ['stock', 'products'], table: 'dw.fact_inventario', date: 'f.fecha',
    description: 'Saldo al corte por producto y unidad. Parte del último conteo y suma compras confirmadas y resta ventas confirmadas posteriores. Sin conteo usa todos los movimientos. Un saldo negativo indica un faltante. La fecha corresponde al último movimiento o conteo.',
    dimensions: { ...saleDates, ...productFact },
    filters: { quantity: quantities },
    measures: {
      quantity: totalQuantity,
      units: totalQuantity,
      count: measure('Saldos calculados', 'COUNT(*)', 'count', 'Cuenta los productos con saldo calculado al corte.'),
      products: distinctProducts,
    },
  },
  forecast: {
    label: 'Pronóstico guardado de ventas', href: '#predictions', permissions: ['forecast'], table: 'dw.pronostico_ventas', date: 'f.semana_inicio',
    description: 'Última ejecución guardada de ventas por producto al corte. La fecha de cada fila es el lunes de la semana pronosticada. El inicio opcional filtra esas semanas.',
    dimensions: { ...calendarFields('f.semana_inicio'), ...productFact, method: field('Método', 'f.metodo'), forecast_cutoff: field('Corte del pronóstico', 'f.fecha_corte', 'date') },
    filters: { quantity: field('Cantidad prevista por producto-semana', 'f.cantidad', 'number', undefined, 'products') },
    measures: {
      units: measure('Cantidad prevista', 'SUM(f.cantidad)', 'units', 'Suma la previsión recomendada en la misma unidad.', 'products'),
      baseline_units: measure('Referencia de 4 semanas', 'SUM(f.cantidad_referencia)', 'units', 'Suma la referencia de cuatro semanas en la misma unidad.', 'products'),
      model_units: measure('Cantidad de Gradient Boosting', 'SUM(f.cantidad_modelo)', 'units', 'Suma las previsiones disponibles de Gradient Boosting en la misma unidad.', 'products'),
      count: measure('Filas producto-semana', 'COUNT(*)', 'count', 'Cuenta filas de la ejecución guardada.'),
      products: distinctProducts,
    },
  },
  risk: {
    label: 'Predicciones guardadas de clientes', href: '#predictions', permissions: ['clients', 'predictions'],
    table: 'dw.inferencias_cliente', date: 'f.fecha_corte', risk: true,
    description: 'Solo inferencias guardadas de clientes activos en el último corte registrado hasta la fecha solicitada, para los modelos autorizados. La cobertura puede ser parcial.',
    dimensions: {
      ...customerFields('f.cliente_id', false, 'f'),
      ...calendarFields('f.fecha_corte'),
      model: field('Modelo', "CASE f.modelo WHEN 'purchase-forecast' THEN 'Recompra a 30 días' ELSE 'Inactividad comercial' END"),
      model_id: field('Código de modelo', 'f.modelo'),
      target_date: field('Fecha del umbral individual', 'f.fecha_objetivo', 'date'),
      prediction_state: field('Estado de la inferencia', "CASE WHEN f.probabilidad IS NULL THEN 'Umbral alcanzado' ELSE 'Probabilidad guardada' END"),
    },
    filters: { probability: field('Probabilidad guardada (%)', 'f.probabilidad * 100', 'number') },
    measures: {
      count: measure('Inferencias guardadas', 'COUNT(*)', 'count', 'Cuenta inferencias guardadas del corte seleccionado.'),
      customers: measure('Clientes con inferencia guardada', 'COUNT(DISTINCT f.cliente_id)', 'count', 'Cuenta clientes activos con inferencias guardadas en ese corte.'),
      predicted: measure('Probabilidades guardadas', 'COUNT(f.probabilidad)', 'count', 'Cuenta las filas con una probabilidad.'),
      reached: measure('Umbrales alcanzados', 'COUNT(*) FILTER (WHERE f.probabilidad IS NULL AND f.fecha_objetivo IS NOT NULL)', 'count', 'Cuenta umbrales alcanzados disponibles en el modelo de inactividad comercial.'),
      probability: measure('Probabilidad guardada media (%)', 'ROUND(AVG(f.probabilidad) * 100, 2)', 'risk-percentage', 'Promedio de las probabilidades guardadas, separado por modelo. Los umbrales observados se excluyen del promedio.'),
    },
  },
};

const joins = {
  client: ['LEFT JOIN dw.dim_cliente c ON c.id = f.cliente_id', 'dw.dim_cliente'],
  product: ['LEFT JOIN dw.dim_producto p ON p.id = f.producto_id', 'dw.dim_producto'],
};
const operators = {
  boolean: ['eq'], status: ['eq'], text: ['eq', 'contains'], date: ['eq', 'gte', 'lte'],
  month: ['eq', 'gte', 'lte'], year: ['eq', 'gte', 'lte'], number: ['eq', 'gte', 'lte', 'gt', 'lt'],
};
const comparison = { eq: '=', gte: '>=', lte: '<=', gt: '>', lt: '<' };

function allowed(actor, permissions) {
  return actor?.active !== false && Boolean(actor?.role) && permissions.every(resource => canAccess(actor, resource));
}

const riskModels = actor => predictionModelsFor(actor, 'clients').filter(name => Object.hasOwn(riskVersions, name));
const entitled = (actor, dataset) => {
  if (dataset === datasets.sales || dataset === datasets.purchases) {
    return actor?.active !== false && canAnalyzeTransactions(actor,dataset === datasets.sales ? 'sales' : 'purchases');
  }
  return allowed(actor,dataset.permissions) && (!dataset.risk || riskModels(actor).length > 0);
};

function visible(actor, descriptor) {
  return !descriptor.permission || allowed(actor, [descriptor.permission]);
}

export function goldCatalog(actor) {
  return {
    datasets: Object.entries(datasets).filter(([, dataset]) => entitled(actor, dataset)).map(([id, dataset]) => ({
      id, label: dataset.label, description: dataset.description, dated: Boolean(dataset.date),
      measures: Object.entries(dataset.measures).filter(([, item]) => visible(actor, item)).map(([key, item]) => ({
        id: key, label: item.label, description: item.description, type: item.type,
      })),
      dimensions: Object.entries(dataset.dimensions).filter(([, item]) => visible(actor, item)).map(([key, item]) => ({
        id: key, label: item.label, description: item.label,
      })),
      filters: Object.entries({ ...dataset.dimensions, ...dataset.filters }).filter(([, item]) => visible(actor, item)).map(([key, item]) => ({
        id: key, label: item.label, type: item.type, ops: [...operators[item.type]],
        ...(item.type === 'status' ? { values: ['confirmed', 'voided'], default: 'confirmed' } : {}),
      })),
    })),
    limits: { ...limits },
  };
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < minDate) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function selected(entries, maximum, catalog, actor, label) {
  if (!Array.isArray(entries) || entries.length > maximum || new Set(entries).size !== entries.length) {
    fail(`Elige hasta ${maximum} ${label} distintas.`);
  }
  return entries.map(id => {
    if (typeof id !== 'string' || !Object.hasOwn(catalog, id)) fail(`Usa los campos de ${label} que ofrece el catálogo Gold.`);
    if (!visible(actor, catalog[id])) fail(`Tu rol no permite consultar ${catalog[id].label}.`, 403);
    return { id, ...catalog[id] };
  });
}

function filterValue(value, type) {
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  if (type === 'status' && ['confirmed', 'voided'].includes(value)) return value;
  if (type === 'date' && validDate(value)) return value;
  if (type === 'month' && typeof value === 'string' && validDate(`${value}-01`)) return value;
  if (type === 'year' && ['string', 'number'].includes(typeof value) && /^\d{4}$/.test(String(value)) && Number(value) >= 1900) return Number(value);
  if (type === 'number' && ((typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && /^-?\d{1,30}(?:\.\d{1,10})?$/.test(value)))) return value;
  if (type === 'text' && typeof value === 'string' && value.length <= 140 && normalize(value)) return normalize(value);
  fail('El valor del filtro debe coincidir con el tipo indicado en el catálogo Gold.');
}

function prepare(plan, actor, meta) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || typeof plan.dataset !== 'string' || !Object.hasOwn(datasets, plan.dataset)) {
    fail('Selecciona un conjunto de datos del catálogo Gold.');
  }
  const dataset = datasets[plan.dataset];
  if (!entitled(actor, dataset)) fail('Tu rol no permite consultar ese conjunto de datos Gold.', 403);
  const measures = selected(plan.measures, limits.measures, dataset.measures, actor, 'métricas');
  if (!measures.length) fail('Selecciona al menos una métrica del catálogo Gold.');
  const dimensions = selected(plan.dimensions ?? [], limits.dimensions, dataset.dimensions, actor, 'dimensiones');
  const hasUnits = measures.some(item => item.type === 'units');
  const hasPrices = measures.some(item => item.type === 'price');
  const hasRisk = measures.some(item => item.type === 'risk-percentage');
  const required = [...(hasUnits || hasPrices ? ['unit'] : []), ...(hasPrices ? ['currency'] : []), ...(hasRisk ? ['model'] : [])];
  const missing = required.filter(id => !dimensions.some(item => item.id === id));
  if (dimensions.length + missing.length > limits.dimensions) {
    fail(hasRisk ? 'Para promediar probabilidades, incluye el modelo entre las tres dimensiones solicitadas.'
      : hasPrices ? 'Para promediar precios, incluye unidad y moneda original entre las tres dimensiones.'
        : 'Para sumar cantidades, incluye la unidad entre las tres dimensiones solicitadas.', 422);
  }
  dimensions.push(...selected(missing, limits.dimensions, dataset.dimensions, actor, 'dimensiones'));

  const input = plan.filters ?? [];
  if (!Array.isArray(input) || input.length > limits.filters) fail(`Usa como máximo ${limits.filters} filtros del catálogo Gold.`);
  const fields = { ...dataset.dimensions, ...dataset.filters };
  const filters = input.map(filter => {
    if (!filter || typeof filter.field !== 'string' || !Object.hasOwn(fields, filter.field)) fail('El filtro debe usar un campo del catálogo Gold.');
    const item = fields[filter.field];
    if (!visible(actor, item)) fail(`Tu rol no permite filtrar por ${item.label}.`, 403);
    if (!operators[item.type].includes(filter.op)) fail(`El operador no corresponde al campo ${item.label}.`);
    return { ...item, field: filter.field, op: filter.op, value: filterValue(filter.value, item.type) };
  });
  const states = new Set(filters.filter(item => item.field === 'status').map(item => item.value));
  if (states.size > 1) fail('Elige un estado de registro para la consulta.');
  const status = states.values().next().value;
  const voided = status === 'voided';
  if (voided) {
    const labels = {
      amount: 'Importe de registros anulados (COP)', count: 'Registros anulados', buyers: 'Clientes con registros anulados',
      units: 'Cantidad de registros anulados', average: 'Importe promedio por registro anulado (COP)',
    };
    for (const item of measures) if (labels[item.id]) item.label = labels[item.id];
  }
  if (!validDate(meta?.asOf) || !/^\d{1,19}$/.test(String(meta?.revision)) || BigInt(meta.revision) > 9223372036854775807n) {
    fail('El almacén Gold todavía no tiene un corte disponible.', 422);
  }
  const asOf = plan.asOf ?? meta.asOf;
  const startDate = plan.startDate;
  if (!validDate(asOf) || (startDate !== undefined && !validDate(startDate))) fail('Usa fechas civiles válidas en formato AAAA-MM-DD.');
  if (asOf > meta.asOf) fail(`El último corte disponible en Gold es el ${civil(meta.asOf)}. Selecciona esa fecha o una anterior.`, 422);
  if (!dataset.date && (startDate !== undefined || asOf !== meta.asOf)) fail('El catálogo Gold muestra el estado vigente del último corte.', 422);
  if (startDate && plan.dataset !== 'forecast' && startDate > asOf) fail('La fecha inicial debe ser igual o anterior al corte.', 422);

  const limit = plan.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > limits.rows) fail(`Indica un límite de 1 a ${limits.rows} filas.`);
  const columns = [...dimensions.map((item, index) => ({ ...item, alias: `d${index}` })),
    ...measures.map((item, index) => ({ ...item, alias: `m${index}` }))];
  const orderBy = plan.orderBy ?? measures[0].id;
  const order = plan.order ?? 'desc';
  const sort = columns.find(item => item.id === orderBy);
  if (!sort || !['asc', 'desc'].includes(order)) fail('Ordena por una dimensión o métrica seleccionada, con orden ascendente o descendente.');

  return { dataset, measures, dimensions, filters, asOf, startDate, hasUnits, hasPrices, status, voided, limit, columns, sort, order,
    availableRiskModels: dataset.risk ? riskModels(actor) : [] };
}

function predicate(item, add) {
  const value = add(item.value);
  if (item.type === 'text') {
    const expression = `translate(lower(TRIM(${item.sql})), 'áéíóúüñ', 'aeiouun')`;
    return item.op === 'contains' ? `strpos(${expression}, ${value}::text) > 0` : `${expression} = ${value}::text`;
  }
  const sqlType = { date: 'date', month: 'text', year: 'integer', number: 'numeric', boolean: 'boolean', status: 'text' }[item.type];
  return `${item.sql} ${comparison[item.op]} ${value}::${sqlType}`;
}

function sourceFor(input, meta, add) {
  const { dataset, asOf, startDate } = input;
  let from = `${dataset.table} ${dataset.base ?? 'f'}`;
  const where = [];
  const sources = [dataset.table];
  if (dataset.table === 'dw.fact_inventario') {
    from = `dw.saldo_inventario(${add(asOf)}::date) f`;
    where.push('f.cantidad IS NOT NULL');
    sources.push('dw.fact_compras','dw.fact_ventas','dw.dim_producto');
  } else if (dataset.table === 'dw.pronostico_ventas') {
    from += ` INNER JOIN (SELECT revision, fecha_corte, version, generado_en FROM dw.ejecucion_pronostico
      WHERE revision <= ${add(meta.revision)}::bigint AND fecha_corte <= ${add(asOf)}::date AND version = ${add(forecastVersion)}::text
      ORDER BY fecha_corte DESC, revision DESC LIMIT 1) run USING (revision, fecha_corte, version)`;
    sources.push('dw.ejecucion_pronostico');
  } else if (dataset.risk) {
    const revision = add(meta.revision);
    const cutoff = add(asOf);
    const available = input.availableRiskModels.map(name => `(i.modelo = ${add(name)}::text AND i.version = ${add(riskVersions[name])}::text)`);
    from = `(SELECT DISTINCT ON (cliente_id, modelo) cliente_id, modelo, version, probabilidad, fecha_corte, fecha_objetivo, inferido_en, nombre, ciudad, segmento
      FROM (SELECT i.cliente_id, i.modelo, i.version, i.probabilidad, i.fecha_corte, i.fecha_objetivo, i.fecha_corte_modelo, i.revision_modelo,
                   i.inferido_en, i.huella_compras, c.nombre, c.ciudad, c.segmento, MAX(i.fecha_corte) OVER () AS saved_cutoff
            FROM dw.inferencias_cliente i JOIN dw.dim_cliente c ON c.id = i.cliente_id AND c.activo
            WHERE i.revision_modelo <= ${revision}::bigint AND i.fecha_corte <= ${cutoff}::date AND (${available.join(' OR ')})) authorized
      WHERE fecha_corte = saved_cutoff
      ORDER BY cliente_id, modelo, fecha_corte_modelo DESC, revision_modelo DESC, inferido_en DESC, huella_compras DESC) f`;
    sources.push('dw.dim_cliente');
  } else if (dataset.date) {
    where.push(`f.revision = ${add(meta.revision)}::bigint`, `${dataset.date} <= ${add(asOf)}::date`);
    if (!input.status) where.push("f.estado = 'confirmed'");
  } else if (dataset.base === 'p') {
    where.push('p.eliminado_en IS NULL');
  }
  if (startDate) where.push(`${dataset.date} >= ${add(startDate)}::date`);
  for (const name of new Set([...input.dimensions, ...input.filters].map(item => item.join).filter(Boolean))) {
    const [join, table] = joins[name];
    from += ` ${join}`;
    sources.push(table);
  }
  return { from, where, sources };
}

function rankingPartitions(input) {
  const groupIds = { units:['unit'], price:['unit','currency'], 'risk-percentage':['model'] }[input.sort.type] ?? [];
  return groupIds.map(id => input.columns.find(item => item.id === id)).filter(Boolean);
}

function build(input, meta) {
  const params = [];
  const add = value => `$${params.push(value)}`;
  const { from, where, sources } = sourceFor(input, meta, add);
  where.push(...input.filters.map(item => predicate(item, add)));
  const select = input.columns.map(item => `${item.type === 'date' ? `to_char(${item.sql}, 'YYYY-MM-DD')` : item.displaySql ?? item.sql} AS ${item.alias}`);
  select.push('COUNT(*) AS matched_rows');
  if (input.dataset.table === 'dw.pronostico_ventas') select.push("to_char(MIN(f.fecha_corte), 'YYYY-MM-DD') AS forecast_cutoff");
  if (input.dataset.risk) select.push("to_char(MIN(f.fecha_corte), 'YYYY-MM-DD') AS saved_cutoff");
  const group = input.dimensions.length ? `GROUP BY ${input.dimensions.map((_item, i) => i + 1).join(', ')}` : '';
  const order = new Set(rankingPartitions(input).map(item => item.alias));
  order.add(input.sort.alias);
  for (const column of input.columns.slice(0, input.dimensions.length)) order.add(column.alias);
  const ordering = [...order].map(alias => `${alias} ${alias === input.sort.alias && input.order === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`);
  const sql = `SELECT ${select.join(', ')} FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ${group} ORDER BY ${ordering.join(', ')} LIMIT ${add(input.limit + 1)}::integer`;
  return { sql, params, sources };
}

function chartFrame(input,rows) {
  const soleValue = id => {
    const axis = input.columns.find(column => column.id === id);
    const values = axis && [...new Set(rows.map(row => row[axis.alias]).filter(Boolean))];
    return values?.length === 1 ? String(values[0]) : undefined;
  };
  const quantityUnit = soleValue('unit');
  const originalCurrency = soleValue('currency');
  const counts = { buyers:'clientes',customers:'clientes',products:'productos' };
  const countUnit = input.dataset === datasets.stock ? 'saldos' : input.dataset === datasets.customers ? 'clientes'
    : input.dataset === datasets.products ? 'productos' : input.dataset === datasets.forecast ? 'filas producto-semana'
      : input.dataset.risk ? 'inferencias' : 'registros';
  const units = {amount:'COP',percentage:'%', 'risk-percentage':'%',units:quantityUnit,
    price:quantityUnit && originalCurrency ? `${originalCurrency} por ${quantityUnit}` : undefined};
  const metricColumn = column => {
    const unit = column.type === 'count' ? counts[column.id] ?? countUnit : units[column.type];
    return {label:column.label,role:'metric',...(unit ? {unit} : {})};
  };
  const columns = input.columns.map((column,index) => index < input.dimensions.length
    ? {label:column.label,role:'dimension',...(['date','month','year'].includes(column.type) ? {temporal:true} : {})}
    : metricColumn(column));
  return {columns,rows:rows.map(row => input.columns.map((column,index) => {
    const value = row[column.alias];
    if (columns[index].role === 'dimension') return value == null ? null : String(value);
    const numeric = value == null ? null : Number(value);
    return Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER ? numeric : null;
  }))};
}

async function readPredictionEvidence(client,input,meta) {
  const params = [];
  const add = value => `$${params.push(value)}`;
  const {from,where} = sourceFor(input,meta,add);
  where.push(...input.filters.map(item => predicate(item,add)));
  const forecast = input.dataset === datasets.forecast;
  const fields = forecast ? `
      'forecast' AS model, MIN(f.version) AS version, to_char(MIN(f.fecha_corte),'YYYY-MM-DD') AS "savedAsOf",
      MAX(run.generado_en) AS "generatedAt", to_char(MIN(f.semana_inicio),'YYYY-MM-DD') AS "windowStart",
      to_char(MAX(f.semana_inicio) + 6,'YYYY-MM-DD') AS "windowEnd", COUNT(DISTINCT f.producto_id) AS entities`
    : `f.modelo AS model, f.version, to_char(MIN(f.fecha_corte),'YYYY-MM-DD') AS "savedAsOf", MAX(f.inferido_en) AS "generatedAt",
      MIN(f.fecha_objetivo-f.fecha_corte) FILTER (WHERE f.probabilidad IS NOT NULL) AS "minimumDays",
      MAX(f.fecha_objetivo-f.fecha_corte) FILTER (WHERE f.probabilidad IS NOT NULL) AS "maximumDays",
      COUNT(DISTINCT f.cliente_id) AS entities, COUNT(f.probabilidad) AS scored`;
  const {rows} = await client.query(`SELECT ${fields}, COUNT(*) AS records FROM ${from}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}${forecast ? '' : ' GROUP BY f.modelo,f.version ORDER BY f.modelo,f.version'}`,params);
  return rows.map(row => describePrediction(row,input.asOf)).filter(Boolean);
}

function describeGoldQuery(input,plan,label,forecastEnd) {
  const { asOf,startDate,measures,dimensions,limit,sort,order } = input;
  let period = 'Corte del ' + civil(asOf);
  if (['sales','purchases'].includes(plan.dataset)) period = describePeriod(startDate,asOf);
  if (plan.dataset === 'forecast' && startDate) {
    period = 'Semanas con inicio desde el ' + civil(startDate) + (forecastEnd ? ' hasta el ' + civil(forecastEnd) : '') + '. ' + period;
  }
  const filters = input.filters.flatMap((item,index) => {
    if (item.field === 'status' || (forecastEnd && item.field === 'date' && item.op === 'lte')) return [];
    const original = plan.filters[index].value;
    if (item.field === 'customer_active') return [original ? 'Clientes activos según el catálogo vigente' : 'Clientes inactivos según el catálogo vigente'];
    if (item.field === 'active') return [original ? 'Solo registros activos' : 'Solo registros inactivos'];
    if (item.op === 'contains') return [item.label + ' contiene «' + original + '»'];
    const value = item.type === 'date' ? civil(item.value) : item.type === 'number' ? locale.format(item.value) : String(original);
    return [item.label + (item.op === 'eq' ? ' «' + value + '»' : ' ' + comparison[item.op] + ' ' + value)];
  });
  const partitions = rankingPartitions(input).map(item => item.label.toLocaleLowerCase('es-CO'));
  const ordering = 'Orden ' + (order === 'asc' ? 'ascendente' : 'descendente') + ' por ' + sort.label
    + (partitions.length ? ' dentro de cada grupo de ' + partitions.join(' y ') : '');
  return describeQuery({ topic:label, measures:measures.map(item => item.label), dimensions:dimensions.map(item => item.label),
    period, filters, order:dimensions.length ? ordering : undefined, limit:dimensions.length ? limit : undefined });
}

function display(value, type) {
  if (value == null) return '—';
  if (type === 'boolean') return value ? 'Sí' : 'No';
  if (type === 'status') return value === 'voided' ? 'Anulado' : 'Confirmado';
  if (type === 'count') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (!['amount', 'units', 'price', 'percentage', 'risk-percentage'].includes(type)) return value instanceof Date ? value.toISOString().slice(0, 10) : value;
  const [whole, fraction = ''] = String(value).split('.');
  const decimal = type === 'units' ? fraction.replace(/0+$/, '') : fraction.padEnd(2, '0');
  return `${locale.format(BigInt(whole))}${decimal ? `,${decimal}` : ''}`;
}

export async function queryGold(client, actor, plan, meta, { includeEvidence = false } = {}) {
  const input = prepare(plan, actor, meta);
  const { sql, params, sources } = build(input, meta);
  const { rows } = await client.query(sql, params);
  const { dataset, asOf, startDate, dimensions, measures, columns, limit } = input;
  const found = rows.filter(row => Number(row.matched_rows) > 0);
  const value = found.slice(0, limit).map(row => columns.map(item => display(row[item.alias], item.type)));
  const cutoff = found[0]?.forecast_cutoff;
  const savedCutoff = found[0]?.saved_cutoff;
  const label = input.voided ? dataset.label.replace(/confirmadas$/, 'anuladas') : dataset.label;
  let text = `${label} al ${civil(asOf)}${startDate ? ` con inicio el ${civil(startDate)}` : ''}.`;
  if (cutoff) text += ` La ejecución usada se guardó con corte del ${civil(cutoff)}.`;
  const forecastEnd = plan.dataset === 'forecast' && input.filters.find(item => item.field === 'date' && item.op === 'lte')?.value;
  if (forecastEnd) text += ' El lunes de inicio de cada semana debe quedar dentro del periodo y hasta el ' + civil(forecastEnd) + '.';
  if (savedCutoff) text += ` El corte guardado es el ${civil(savedCutoff)}.`;
  const currencyFilter = input.filters.find(item => item.field === 'currency' && item.op === 'eq');
  if (currencyFilter) text += ' Moneda original de las operaciones en ' + currencyFilter.value.toUpperCase() + '.';
  for (const name of ['city','supplier']) {
    const location = input.filters.find(item => item.field === name && item.op === 'eq');
    if (location) {
      const original = plan.filters.find(item => item.field === name && item.op === 'eq').value;
      text += ' ' + location.label + ' «' + original + '».';
    }
  }
  for (const filter of input.filters.filter(item => ['amount','quantity','discount'].includes(item.field))) {
    text += ' ' + filter.label + ' ' + comparison[filter.op] + ' ' + locale.format(filter.value) + '.';
  }
  const customerStatus = input.filters.find(item => item.field === 'customer_active');
  if (customerStatus) text += customerStatus.value ? ' Clientes activos según el catálogo vigente.' : ' Clientes inactivos según el catálogo vigente.';
  if (!value.length) text += ' La consulta no encontró registros para esa combinación.';
  else if (!dimensions.length) text += ` Se obtuvo ${measures.map((item, i) => `${item.label} ${value[0][i]}`).join(', ')}.`;
  else text += ` Se ${value.length === 1 ? 'muestra' : 'muestran'} ${value.length} ${value.length === 1 ? 'fila' : 'filas'}.${found.length > limit ? ' Hay más resultados para esta consulta.' : ''}`;
  if (input.hasUnits) text += ' Las cantidades se mantienen separadas por unidad del catálogo.';
  if (input.hasPrices) text += ' Los promedios conservan la unidad y la moneda original de cada registro.';
  if (dataset.risk) text += ' La cobertura se limita a inferencias guardadas y puede incluir solo una parte de los clientes activos.';
  if (asOf < meta.asOf && sources.some(table => table === 'dw.dim_cliente' || table === 'dw.dim_producto')) {
    text += ' Los atributos de cliente y producto proceden del catálogo Gold vigente.';
  }
  if (measures.some(item => item.type === 'amount')) {
    text += meta.source === 'synthetic' ? ' Los importes en USD se convierten con la TRM simulada guardada.'
      : ' Los importes en USD se convierten con la TRM guardada de cada operación.';
  }

  const predictions = includeEvidence && found.length && (dataset === datasets.forecast || dataset.risk)
    ? await readPredictionEvidence(client,input,meta) : [];

  return {
    text, label, href: dataset.href, asOf, source: meta.source, sources,
    interpretation: [describeGoldQuery(input,plan,label,forecastEnd)],
    ...(startDate ? { startDate } : {}), rows: { headers: columns.map(item => item.label), values: value },
    ...(includeEvidence ? {chartFrame:chartFrame(input,found.slice(0,limit))} : {}),
    ...(predictions.length ? {predictionMetadata:predictions} : {}),
    context: { dataset: plan.dataset, measures: measures.map(item => item.id), dimensions: dimensions.map(item => item.id), asOf,
      ...(startDate ? { startDate } : {}), filters: (plan.filters ?? []).map(({ field, op, value }) => ({ field, op, value })),
      orderBy: input.sort.id, order: input.order, limit, ...(cutoff ? { forecastCutoff: cutoff } : {}), ...(savedCutoff ? { savedCutoff } : {}) },
  };
}

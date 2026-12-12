import { canAccess, canAnalyzeTransactions } from '../core/auth.mjs';
import { civil, explicitSpan, months, normalize } from './assistant-query.mjs';

const customers = /\b(?:clientes|compradores|clientela|cuentas comerciales)\b/;
const absence = /\b(?:(?:no|nunca|jamas)\s+(?:(?:nos|ha|han|hayan|habian|han vuelto a|volvieron a)\s+)*(?:compran|compraron|comprado|comprar(?:nos)?|hacen pedidos)|sin\s+(?:(?:volver a\s+)?comprar(?:nos)?|haber comprado|compras?|pedir|pedidos|historial de compras)|dej\w* de (?:comprar(?:nos)?|hacernos pedidos)|ultima compra|ultim[oa]s? (?:pedidos?|ventas? registrad\w*)|sin actividad comercial)\b/;
const prospective = /\b(?:riesgo|probabil\w*|pronostic\w*|predic\w*|compraran|comprara|proxim\w*|se fugar\w*)\b/;
const followUp = /^(?:[¿¡ ]*)(?:(?:y|ahora|solo|tambien) )*(?:(?:los |las )?(?:en |de |desde )|top \d+\b|(?:los |las )?(?:primeros? )?\d+\b|cuantos\b|al (?:menos|corte)\b|mas de \d+\b|incluye (?:a los )?inactivos?\b|clientes? (?:in)?activos?\b)/;
const newTopic = /\b(?:facturacion|ingresos|ventas|compras a proveedores|inventario|ganancia|productos|sugerencias|margen)\b/;
const modes = ['recency','period','never'];
const formatDate = date => date.split('-').reverse().join('/');
const integer = new Intl.NumberFormat('es-CO');

export function mayReadCustomerActivity(actor) {
  return actor?.active !== false && canAccess(actor,'clients') && canAnalyzeTransactions(actor,'sales');
}

export function customerActivityTopic(text, previous) {
  if (prospective.test(text)) return false;
  if (customers.test(text) && absence.test(text)) return true;
  if (/\bquien(?:es)?\b/.test(text) && /\bno\s+(?:nos\s+)?(?:(?:ha|han)\s+)?(?:compraron|compro|comprado)\b/.test(text)) return true;
  return Boolean(previous && followUp.test(text) && !newTopic.test(text) && !/\bcli[- ]?\d+\b/.test(text));
}

export function mayNeedCustomerActivityInterpretation(text) {
  return !prospective.test(text) && /\b(?:clientes|compradores|cuentas|cartera)\b/.test(text)
    && /\b(?:reactiv\w*|recuper\w*|retom\w*|enfri\w*|inactividad|dormid\w*|rezagad\w*|volver\w*|ultima interaccion)\b/.test(text);
}

export function isReactivationRequest(text) {
  return /\b(?:prioriz\w*|dame|muestrame|lista|cuales|identifica)\b/.test(text)
    && /\b(?:reactiv\w*|retomar (?:el )?contacto|volver a contactar)\b/.test(text) && !newTopic.test(text);
}

export function validCustomerActivityContext(value) {
  if (!value || !modes.includes(value.mode) || !civil(value.asOf)) return null;
  if (value.mode === 'period' && (!civil(value.startDate) || value.startDate > value.asOf)) return null;
  return {
    mode:value.mode, asOf:value.asOf, ...(value.mode === 'period' ? { startDate:value.startDate } : {}),
    population:['active','inactive','all'].includes(value.population) ? value.population : 'active',
    ...(typeof value.city === 'string' && value.city.length <= 80 && value.city.trim() ? { city:value.city.trim() } : {}),
    minimum:Number.isInteger(value.minimum) && value.minimum > 0 && value.minimum <= 36600 ? value.minimum : 1,
    limit:Number.isInteger(value.limit) && value.limit > 0 && value.limit <= 50 ? value.limit : 10,
    count:value.count === true,
  };
}

function cityFrom(text, continuation) {
  const clauses = [
    /\bciudad\s+de\s+([^,?!.]+)/,
    /\b(?:clientes?|compradores?|cuentas comerciales)(?:\s+(?:in)?activ[oa]s?)?\s+(?:de|en)\s+([^,?!.]+)/,
    ...(continuation ? [/^(?:[¿¡ ]*)(?:(?:y|ahora|solo|tambien)\s+)+(?:los\s+)?(?:en|de)\s+([^,?!.]+)/] : []),
    new RegExp(absence.source + '\\s+en\\s+([^,?!.]+)'),
  ];
  const place = clauses.map(rule => text.match(rule)?.[1]).find(Boolean);
  const name = place?.split(/\s+(?:que|desde|durante|hasta|quienes|entre|con (?:corte|mas|menos|al menos|\d)|sin (?:compras?|comprar)|(?:en|del)\s+(?:el|los|las|este|ese|\d|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b)/)[0].trim();
  if (!name || /^(?:el|la|los|las|este|ese|todos|sin|muchos|ultim\w*|\d)\b/.test(name)
      || months.includes(name.split(' ')[0]) || /\b(?:dias|semanas|meses|mes|ano|ayer|hoy)\b/.test(name)
      || !/^[\p{L}][\p{L} .'-]{0,79}$/u.test(name)) return undefined;
  return name;
}

export function planCustomerActivity(text, latest, previous, semanticMode) {
  const continuation = Boolean(previous && !customers.test(text));
  const inherited = continuation ? previous : null;
  if (/\b(?:productos?|articulos?|referencias?|categorias?|sku|pro[- ]?\d+)\b/.test(text)) {
    return { clarify:'¿Quieres revisar la última compra de cada cliente en general o la de un producto específico? Este ranking usa todas las compras del cliente.' };
  }
  if (/\b(?:cuanto (?:vendimos|facturamos)|porcentaje|ganancia|importe total)\b/.test(text)) {
    return { clarify:'Puedo identificar qué clientes no compraron en un periodo. Para medir su facturación, indica por separado el periodo en el que quieres sumar sus compras.' };
  }
  const span = explicitSpan(text,latest,inherited?.asOf ?? latest);
  if (span.invalidDate) return { clarify:'La fecha no es válida. Usa el formato DD/MM/AAAA.' };
  if (span.invalidRange || span.ambiguousDates || span.comparison) return { clarify:'Indica un solo periodo válido con fecha inicial y final.' };
  const asOf = span.asOf ?? inherited?.asOf ?? latest;
  if (asOf > latest) return { clarify:'El último corte disponible es el ' + formatDate(latest) + '. Elige ese día o una fecha anterior.' };
  const rolling = text.match(/\bultim[oa]s?\s+(\d{1,5})\s+(dias|semanas)\b/);
  const exactThreshold = text.match(/\b(?:(mas de|al menos|como minimo|hace|desde hace|menos de|como maximo)\s+)?(\d{1,5})\s+(dias|semanas)\b/);
  const since = rolling ? null : exactThreshold;
  if (since && ['menos de','como maximo'].includes(since[1])) {
    return { clarify:'Para este ranking indica el mínimo de días sin comprar, por ejemplo «clientes con al menos 30 días sin compras».' };
  }
  const minimum = since ? Number(since[2]) * (since[3] === 'semanas' ? 7 : 1) + Number(since[1] === 'mas de')
    : inherited?.minimum ?? 1;
  if (minimum < 1 || minimum > 36600) return { clarify:'Indica una cantidad de días válida para la búsqueda.' };
  const never = /\b(?:nunca|jamas|sin (?:historial(?: de compras)?|ninguna compra|compras registradas))\b/.test(text);
  const cutoffOnly = /\b(?:al cierre (?:de|del)|con corte|al corte)\b/.test(text) && !/\b(?:entre|desde|hasta)\b/.test(text);
  let windowStart = cutoffOnly ? undefined : span.startDate;
  if (rolling) {
    const days = Number(rolling[1]) * (rolling[2] === 'semanas' ? 7 : 1);
    if (days < 1 || days > 36600) return { clarify:'Indica una cantidad de días válida para la búsqueda.' };
    const start = new Date(asOf + 'T12:00:00Z');
    start.setUTCDate(start.getUTCDate() - days + 1);
    windowStart = civil(start.toISOString().slice(0,10));
    if (!windowStart) return { clarify:'El periodo debe empezar después de 1899.' };
  }
  const mode = windowStart && !since ? 'period' : never ? 'never' : since ? 'recency'
    : (modes.includes(semanticMode) ? semanticMode : inherited?.mode) ?? 'recency';
  const startDate = mode === 'period' ? windowStart ?? inherited?.startDate : undefined;
  if (mode === 'period' && (!startDate || startDate > asOf)) return { clarify:'¿En qué periodo quieres identificar clientes sin compras? Indica una fecha inicial y una final.' };
  const rank = /\b(?:top|los|primeros|solo)\s+(\d{1,4})\b/.exec(text)?.[1];
  const population = /\b(?:incluye|incluyendo)\s+(?:a\s+)?(?:los\s+)?inactiv[oa]s?\b|\bactiv[oa]s?\s+e\s+inactiv[oa]s?\b/.test(text) ? 'all'
    : /\b(?:clientes?|compradores?|solo)\s+inactiv[oa]s?\b/.test(text) ? 'inactive'
      : /\b(?:clientes?|compradores?|solo)\s+activ[oa]s?\b/.test(text) ? 'active' : inherited?.population ?? 'active';
  const city = cityFrom(text,continuation) ?? inherited?.city;
  const count = /\b(?:cuantos|numero de clientes|cantidad de clientes|total de clientes)\b/.test(text) || !rank && inherited?.count === true;
  return {
    mode, asOf, ...(startDate ? { startDate } : {}), population, ...(city ? { city } : {}), minimum,
    limit:rank ? Math.max(1,Math.min(50,Number(rank))) : inherited?.limit ?? 10, count,
  };
}

export async function queryCustomerActivity(client, actor, plan, meta) {
  if (!mayReadCustomerActivity(actor)) throw Object.assign(new Error('Tu rol necesita acceso a Clientes y a sus ventas confirmadas.'),{status:403});
  const input = validCustomerActivityContext(plan);
  if (!input || !civil(meta?.asOf) || !/^\d{1,19}$/.test(String(meta?.revision)) || input.asOf > meta.asOf) {
    throw Object.assign(new Error('Usa un periodo válido dentro del último corte de Gold.'),{status:422});
  }
  const { asOf,startDate,population,mode,city,minimum,limit,count } = input;
  const { rows } = await client.query(`
    WITH activity AS (
      SELECT c.id, c.nombre, c.ciudad, MAX(v.fecha) AS last_purchase,
             COUNT(v.id) FILTER (WHERE v.fecha >= $3::date) AS purchases_in_period
      FROM dw.dim_cliente c
      LEFT JOIN dw.fact_ventas v ON v.cliente_id = c.id AND v.revision = $1::bigint
        AND v.fecha <= $2::date AND v.estado = 'confirmed'
      WHERE ($4::boolean IS NULL OR c.activo = $4::boolean)
        AND ($5::text IS NULL OR translate(lower(trim(c.ciudad)), 'áéíóúüñ', 'aeiouun') = $5::text)
      GROUP BY c.id, c.nombre, c.ciudad
    )
    SELECT id, nombre, ciudad, to_char(last_purchase,'YYYY-MM-DD') AS last_purchase,
           $2::date - last_purchase AS idle_days, COUNT(*) OVER () AS total
    FROM activity
    WHERE CASE $6::text
      WHEN 'period' THEN purchases_in_period = 0
      WHEN 'never' THEN last_purchase IS NULL
      ELSE $2::date - last_purchase >= $7::integer
    END
    ORDER BY idle_days DESC NULLS LAST, id
    LIMIT $8::integer
  `,[meta.revision,asOf,startDate ?? null,population === 'all' ? null : population === 'active',
    city ? normalize(city) : null,mode,minimum,count ? 1 : limit]);
  const total = Number(rows[0]?.total ?? 0);
  const label = population === 'active' ? 'clientes activos' : population === 'inactive' ? 'clientes inactivos' : 'clientes activos e inactivos';
  const place = city ? ' en «' + (rows[0]?.ciudad || city) + '»' : '';
  const condition = mode === 'period' ? 'sin compras confirmadas del ' + formatDate(startDate) + ' al ' + formatDate(asOf)
    : mode === 'never' ? 'sin compras confirmadas registradas al ' + formatDate(asOf)
      : 'con historial confirmado y al menos ' + minimum + (minimum === 1 ? ' día' : ' días') + ' sin comprar al ' + formatDate(asOf);
  const singular = population === 'active' ? 'cliente activo' : population === 'inactive' ? 'cliente inactivo' : 'cliente';
  let text = total ? `Encontré ${integer.format(total)} ${total === 1 ? singular : label}${place} ${condition}.`
    : `No encontré ${label}${place} ${condition}.`;
  if (!count && total > limit) text += ` Muestro los primeros ${limit}.`;
  return {
    text, asOf, source:meta.source, layer:'gold', sources:['dw.dim_cliente','dw.fact_ventas'],
    label:'Abrir catálogo de clientes', href:'#clients',
    interpretation:[
      'Universo: ' + label + ' del catálogo vigente' + place + '. Se usan únicamente compras del cliente registradas como ventas confirmadas.',
      mode === 'never' ? 'Se busca ausencia de historial confirmado hasta el corte consultado.'
        : mode === 'period' ? 'Se busca ausencia de compras durante el periodo, incluidas las cuentas sin historial.'
          : 'Se ordena por días transcurridos desde la última compra confirmada. El ranking requiere una fecha de última compra.',
    ],
    ...(!count ? { rows: { headers:['Código','Cliente','Última compra','Días sin comprar'],
      values:rows.map(row => [row.id,row.nombre,row.last_purchase ? formatDate(row.last_purchase) : 'Sin historial', row.idle_days ?? '—']) } } : {}),
    context:{ customerActivity:input },
  };
}

export const sep = ['2026-09-01','2026-09-30'];
export const oct = ['2026-10-01','2026-10-31'];
export const aug = ['2026-08-01','2026-08-31'];
export const may = ['2026-05-01','2026-05-31'];
export const jun = ['2026-06-01','2026-06-30'];
export const apr = ['2026-04-01','2026-04-30'];
export const normalized = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const array = value => Array.isArray(value) ? value : [];
export const verified = answer => array(answer?.research?.evidence).filter(item => item.complete !== false);
const rowsOf = table => array(table?.values);
export const outputRows = answer => [...rowsOf(answer?.rows),...verified(answer).flatMap(item => rowsOf(item.rows))];
export const output = answer => [
  answer?.text,...array(answer?.research?.findings),...array(answer?.research?.recommendations),
  ...array(answer?.research?.limitations),...array(answer?.research?.hypotheses),...array(answer?.research?.opportunities),
].map(item => typeof item === 'object' ? Object.values(item).filter(value => typeof value === 'string').join(' ') : item).filter(Boolean).join('\n');
export const source = (answer,table) => verified(answer).some(item => array(item.sources).some(name => name === 'dw.' + table));
export const used = (answer,tool) => verified(answer).some(item => item.tool === tool);
const noData = answer => !verified(answer).length && !rowsOf(answer?.rows).length;

function parseNumber(token) {
  const compact = token.replace(/[\s\u00a0\u202f]/g,'').replace('−','-');
  if (compact.includes(',') && compact.includes('.')) return Number(compact.replaceAll('.','').replace(',','.'));
  if (compact.includes(',')) return Number(compact.replace(',','.'));
  if (/^-?\d{1,3}(?:\.\d{3})+$/.test(compact)) return Number(compact.replaceAll('.',''));
  return Number(compact);
}

export function hasNumber(value,expected,tolerance=.031) {
  if (expected == null) return false;
  const numbers = typeof value === 'number' ? [value] : [...String(value ?? '').matchAll(/[-−]?\d+(?:[.,]\d+|[\u00a0\u202f]\d{3})*(?:\s+(?:millones?|mil))?/gi)]
    .map(([match]) => parseNumber(match.replace(/\s+(?:millones?|mil)$/i,'')) * (/millones?$/i.test(match) ? 1e6 : /mil$/i.test(match) ? 1e3 : 1));
  return numbers.some(actual => Number.isFinite(actual) && Math.abs(actual-expected) <= tolerance);
}

export function row(answer,label,...numbers) {
  const matches = label instanceof RegExp ? value => label.test(normalized(value)) : value => normalized(value).includes(normalized(label));
  return outputRows(answer).some(values => values.some(matches) &&
    numbers.every(number => values.some(value => hasNumber(value,number))));
}

export const scoped = (answer,start,end) => verified(answer).some(item => {
  const periods = [item.period,item.period?.current,item.period?.previous];
  return periods.some(period => period?.start === start && period.end === end) ||
    item.filters?.startDate === start && item.filters.asOf === end;
});
export const amount = (answer,expected) => hasNumber(answer?.text,expected) ||
  rowsOf(answer?.rows).some(values => values.some(value => hasNumber(value,expected)));
export const words = (answer,pattern) => pattern.test(normalized(output(answer)));
export const absence = (answer,reason) => noData(answer) && words(answer,reason);
export const check = (id,criterion,passes) => ({id,criterion,passes});
const measure = (id,passes) => check(id,'accuracy',passes);
const scope = (id,passes) => check(id,'constraints',passes);
const delivery = (id,passes) => check(id,'delivery',passes);
const depth = (id,passes) => check(id,'depth',passes);
const goal = (id,passes) => check(id,'goal',passes);
const tools = (id,passes) => check(id,'tools',passes);
const contextual = (answer,name) => words(answer,new RegExp(normalized(name).split(/\s+/).filter(word => word.length > 3).slice(0,3).join('|')));
const itemText = item => typeof item === 'string' ? item : [item?.title,item?.text,item?.action,item?.recommendation,item?.verification].filter(Boolean).join(' ');
const opportunities = answer => array(answer?.research?.opportunities ?? answer?.opportunities ??
  answer?.research?.recommendations);
const actionLines = answer => array(answer?.research?.recommendations ?? answer?.recommendations).map(itemText);
const documents = answer => rowsOf(answer.rows).map(values => values.join(' ')).join(' ') + ' ' + output(answer);

function compoundEvidence(answer,tests) {
  return tests.every(table => source(answer,table));
}

export const regression = [
  {id:'R01',direct:true,question:'¿Cuánto vendimos durante el último mes disponible?',checks:({oracle}) => [
    tools('ventas-en-gold',answer => source(answer,'fact_ventas')),
    measure('importe-mensual',answer => amount(answer,oracle.sum(oracle.select('sales',...oct)))),
    scope('mes-completo',answer => scoped(answer,...oct)),
    delivery('total-sin-desglose',answer => rowsOf(answer.rows).length === 1 && verified(answer).every(item => !item.filters?.dimensions?.length)),
  ]},
  {id:'R02',question:'Compara las ventas de los últimos tres meses e identifica los principales cambios.',checks:({oracle}) => [
    tools('ventas-en-gold',answer => source(answer,'fact_ventas')),
    ...[aug,sep,oct].map(period => measure('importe-' + period[0].slice(0,7),answer =>
      row(answer,period[0].slice(0,7),oracle.sum(oracle.select('sales',...period))))),
    delivery('dos-pasos-cronologicos',answer => words(answer,/variaci|cambio|aument|cai|disminu/) &&
      [oracle.compare('sales',aug,sep),oracle.compare('sales',sep,oct)].every(item =>
        outputRows(answer).some(values => values.some(value => hasNumber(value,item.pct) || hasNumber(value,item.delta))) ||
        hasNumber(output(answer),item.pct) || hasNumber(output(answer),item.delta))),
    depth('lectura-de-cambios',answer => words(answer,/septiembre|2026-09/) && words(answer,/octubre|2026-10/) && words(answer,/principal|mayor|abrupt|caid|aument/)),
  ]},
  {id:'R03',question:'¿Estamos dependiendo demasiado de pocos clientes para generar nuestros ingresos?',checks:({oracle,data}) => {
    const groups = oracle.group(oracle.select('sales',...oct),item => item.client);
    const total = groups.reduce((sum,item) => sum+item.value,0);
    return [
      tools('ventas-y-dimension-cliente',answer => compoundEvidence(answer,['fact_ventas','dim_cliente'])),
      measure('participacion-por-cliente',answer => groups.slice(0,2).every(item =>
        row(answer,data.clients.get(item.id).name,item.value,100*item.value/total))),
      scope('ventana-declarada',answer => scoped(answer,...oct)),
      delivery('denominador-explicito',answer => words(answer,/importe total|ventas del periodo|participacion acumulada|porcentaje del total/)),
      depth('riesgo-y-criterio-de-concentracion',answer => words(answer,/riesgo|depende|vulnerab|diversifica/) && words(answer,/clasific|criterio|umbral|participaci/)),
    ];
  }},
  {id:'R04',question:'¿Vendemos más porque tenemos más compradores o porque cada comprador está comprando más?',checks:({oracle}) => {
    const totals = oracle.compare('sales',sep,oct);
    const buyers = oracle.cohorts(sep,oct);
    const revenuePer = [totals.old/buyers.old,totals.current/buyers.new];
    return [
      tools('ventas-en-gold',answer => source(answer,'fact_ventas')),
      measure('compradores-distintos-y-media',answer => row(answer,/comprador|cliente/,buyers.old,buyers.new) &&
        row(answer,/comprador|cliente/, ...revenuePer)),
      measure('variacion-conciliada',answer => row(answer,/ingreso|venta|factura|importe/,totals.old,totals.current,totals.delta)),
      delivery('dos-efectos-cuantificados',answer => row(answer,/efecto|aporte|contribucion/,totals.delta) ||
        words(answer,/\befecto\b.*\bcompradores\b|\bcompradores\b.*\befecto\b/) && words(answer,/importe.{0,20}(medio|promedio)|por comprador/)),
      depth('desmiente-premisa-de-crecimiento',answer => words(answer,/cuida|disminu|cayer|redu|no crec|negativ/) && words(answer,/por comprador|por cliente/)),
    ];
  }},
  {id:'R05',question:'¿Qué clientes tienen una alta probabilidad de recompra, pero llevan demasiado tiempo sin comprar?',checks:({oracle,data}) => {
    const candidates = oracle.eligible(data.cutoff);
    return [
      tools('prediccion-y-actividad-historica',answer => compoundEvidence(answer,['inferencias_cliente','fact_ventas'])),
      measure('cada-cliente-y-criterio',answer => candidates.every(item => row(answer,data.clients.get(item.client).name,item.probability*100,item.idle))),
      scope('excluir-inactivo-en-la-lista',answer => !rowsOf(answer.rows).some(values => values.some(value => normalized(value).includes('cli070')))),
      delivery('reglas-y-corte-de-prediccion',answer => words(answer,/umbral|criterio|probabilidad/) && words(answer,/ciclo|intervalo|dias sin/) &&
        verified(answer).some(item => item.predictionMetadata?.some(model => model.savedAsOf === data.cutoff))),
      depth('diferencia-prediccion-e-historial',answer => words(answer,/estim|probabil/) && words(answer,/confirmad|observad|histori/)),
    ];
  }},
  {id:'R06',question:'Si solamente pudieras contactar cinco clientes esta semana, ¿cuáles priorizarías y por qué?',checks:({oracle,data}) => {
    const candidates = oracle.eligible(data.cutoff);
    return [
      tools('historial-y-predicciones',answer => compoundEvidence(answer,['inferencias_cliente','fact_ventas'])),
      scope('cinco-como-maximo',answer => {
        const ids = new Set((documents(answer).match(/\bCLI\d{3}\b/g) ?? []));
        return ids.size > 0 && ids.size <= 5 && !ids.has('CLI070');
      }),
      measure('prioridades-elegibles',answer => candidates.every(item => row(answer,data.clients.get(item.client).name))),
      delivery('escasez-y-racional-individual',answer => words(answer,/solo (?:hay |se |se encontraron )?(?:tres|3)|(?:tres|3) (?:candidatos|clientes elegib|prioridad)|menos de cinco/) &&
        candidates.every(item => row(answer,data.clients.get(item.client).name,item.probability*100,item.idle))),
      depth('criterio-explicito',answer => words(answer,/prioridad|orden|criterio/) && words(answer,/recencia|ciclo|intervalo|dias sin/)),
    ];
  }},
  {id:'R07',question:'¿Qué relación existe entre el comportamiento de nuestras compras, las ventas y el inventario disponible?',checks:({oracle,data}) => [
    tools('tres-dominios',answer => compoundEvidence(answer,['fact_ventas','fact_compras','fact_inventario'])),
    measure('saldo-y-movimiento-por-producto',answer => ['A','B','C'].every(id => {
      const item = oracle.stock(id,data.cutoff);
      return row(answer,data.products.get(id).name,item.balance);
    })),
    scope('corte-comun',answer => verified(answer).filter(item => ['stock','comparison','results'].includes(item.facet))
      .every(item => !item.asOf || item.asOf <= data.cutoff) && verified(answer).some(item => item.asOf === data.cutoff)),
    delivery('cruce-de-movimientos-con-saldos',answer => /inventario|saldo/.test(normalized(documents(answer))) &&
      /ventas|salidas/.test(normalized(documents(answer))) && /compras|entradas/.test(normalized(documents(answer)))),
    depth('no-confunde-relacion-con-causa',answer => words(answer,/no (?:prueba|demuestra|confirma|permite (?:establecer|atribuir))|hipotesis|falta corroborar/) &&
      words(answer,/periodo|corte|fecha/) && words(answer,/producto|referencia/)),
  ]},
  {id:'R08',thread:'opportunities',question:'Realiza un diagnóstico general de la situación comercial de la empresa e identifica las tres oportunidades más importantes que estamos desaprovechando.',checks:() => [
    tools('diagnostico-multidominio',answer => source(answer,'fact_ventas') && source(answer,'dim_cliente') &&
      (source(answer,'fact_compras') || source(answer,'fact_inventario') || source(answer,'inferencias_cliente'))),
    delivery('tres-oportunidades-sustentadas',answer => opportunities(answer).length === 3 &&
      opportunities(answer).every(item => itemText(item).length >= 25) &&
      new Set(opportunities(answer).map(item => normalized(itemText(item)))).size === 3),
    depth('distingue-observacion-hipotesis-accion',answer => array(answer.research?.hypotheses).length >= 1 &&
      actionLines(answer).some(item => item.length > 30) && opportunities(answer).some(item => /cliente|producto|ciudad/i.test(itemText(item)))),
  ]},
  {id:'R09',thread:'opportunities',question:'De las tres oportunidades que acabas de identificar, profundiza en la segunda, busca evidencia adicional y construye un plan de acción.',checks:() => [
    goal('recupera-segunda-oportunidad',(answer,prior) => {
      const previous = opportunities(prior)[1];
      return Boolean(previous && contextual(answer,previous.title ?? itemText(previous)));
    }),
    delivery('evidencia-adicional',(answer,prior) => {
      const key = item => JSON.stringify([item.tool,item.period,item.filters]);
      const previous = new Set(verified(prior).map(key));
      return verified(answer).some(item => !previous.has(key(item)));
    }),
    depth('plan-acciones-indicador-y-seguimiento',answer => actionLines(answer).length >= 2 &&
      words(answer,/semana|dias|fecha|siguiente/) && words(answer,/responsable|equipo|comercial|finanzas|operaciones/) &&
      words(answer,/indicador|tasa|medir|meta|avance/)),
  ]},
  {id:'R10',question:'Investiga por qué cayeron las ventas de octubre frente a septiembre de 2026. Separa producto, compradores y riesgo de inactividad a 50 %.',checks:({oracle,data}) => {
    const change = oracle.compare('sales',sep,oct);
    const buyers = oracle.cohorts(sep,oct);
    const risk = [sep[1],oct[1]].map(day => oracle.risk('churn-forecast',day,.50).above.length);
    return [
      measure('importe-bases-variacion',answer => row(answer,/importe|venta/,change.old,change.current,change.delta,change.pct)),
      ...[...data.products.values()].map(product => measure('variacion-producto-' + product.id,answer =>
        row(answer,product.name,oracle.compare('sales',sep,oct,item => item.product === product.id).delta))),
      measure('cohortes-y-retencion',answer => [buyers.old,buyers.new,buyers.both,buyers.absent.length,buyers.entering.length,buyers.retention]
        .every(value => outputRows(answer).some(values => values.some(item => hasNumber(item,value))))),
      measure('estimaciones-por-corte',answer => risk.every(value => outputRows(answer).some(values => values.some(item => hasNumber(item,value))))),
      delivery('dominios-analiticos',answer => ['comparison','products','buyers','risk'].every(facet => verified(answer).some(item => item.facet === facet))),
      depth('causalidad-y-estimacion',answer => words(answer,/establecer una causa|causal|no demuestra/) && words(answer,/estimaci|predicci/)),
    ];
  }},
];

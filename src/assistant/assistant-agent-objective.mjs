import { civil, comparesPeriods, explicitSpan, months as monthNames, normalize, purchaseActivity, saleActivity } from './assistant-query.mjs';
import { isCoverageQuestion, isDetailedPeriodAnalysis, isExecutiveSummaryQuestion } from './assistant-agent-scope.mjs';

const levels = {directa:1,comparacion:2,diagnostico_ventas:3,analisis:2,investigacion:3,seguimiento:3,
  definicion:1,saludo:1,capacidades:1,conversacion:1,fuera_de_alcance:1,aclaracion:1};
const labels = {
  results:'resultado solicitado', comparison:'comparación de periodos', products:'aporte por producto',
  buyers:'comportamiento de compradores', risk:'estimaciones de riesgo', cities:'variación por ciudad',
  stock:'existencias', forecast:'pronósticos', concentration:'participación individual y acumulada',
  trend:'evolución de los periodos', knowledge:'definición documentada', decomposition:'descomposición de ingresos',
  flow:'relación entre compras, ventas e inventario', priority:'clientes elegibles y criterios de prioridad',
  profit:'resultados y ganancia bruta estimada',
  coverage:'cobertura temporal de datos en Gold',
  summary:'resumen ejecutivo del negocio',
  sales:'indicadores de ventas', purchases:'indicadores de compras', investigation:'evidencia complementaria',
};
const toolFor = {
  comparison:['comparar_periodos'], products:['comparar_periodos'], buyers:['comparar_cohortes','analizar_reactivacion','consultar_actividad_clientes'],
  cities:['comparar_periodos'], risk:['comparar_riesgo','priorizar_clientes'], stock:['consultar_gold'],
  forecast:['consultar_gold','ficha_producto'], concentration:['analizar_concentracion'], trend:['analizar_tendencia','consultar_gold'],
  knowledge:['consultar_documentacion'], decomposition:['descomponer_ingresos'], flow:['analizar_flujo_producto'],
  priority:['priorizar_clientes'], profit:['analizar_resultados_mensuales'],
  coverage:['consultar_cobertura_datos'],
  summary:['analizar_resumen_negocio'],
  sales:['consultar_gold','comparar_periodos'], purchases:['consultar_gold','comparar_periodos'],
};
const list = value => Array.isArray(value) ? value : [];
const distinct = value => [...new Set(value)];
const domains = ['sales','purchases','stock','clients','forecast','knowledge'];
const counts = ['','un','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce'];
const countOf = value => Number.isInteger(Number(value)) ? Number(value) : counts.indexOf(value);
const monthStart = day => day.slice(0,7) + '-01';
const dateAt = (day,offset,last=false) => {
  const [year,month] = day.split('-').map(Number);
  return new Date(Date.UTC(year,month - 1 + offset + Number(last),last ? 0 : 1)).toISOString().slice(0,10);
};
const currentDate = () => new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

export const objectiveTool = {
  type:'function',function:{name:'definir_objetivo',
    description:'Primero declara qué necesita comprobar el usuario. Si la herramienta de datos está clara, puedes llamarla en el mismo turno. directas: un dato acotado. Análisis: comparaciones o patrones. Investigación: diagnóstico, estrategia, decisiones o relaciones. Facetas = entregables verificables.',
    parameters:{type:'object',additionalProperties:false,required:['nivel','familia','facetas'],
      properties:{nivel:{type:'integer',enum:[1,2,3]},familia:{type:'string',enum:Object.keys(levels)},
        objetivo:{type:'string',maxLength:260},dominios:{type:'array',maxItems:6,items:{type:'string',enum:domains}},
        facetas:{type:'array',maxItems:8,items:{type:'string',enum:Object.keys(labels)}},
        conclusiones:{type:'boolean'},recomendaciones:{type:'boolean'}}}},
};

export function objectiveScope(question,cutoff,reference) {
  if (!cutoff) return {};
  const text = normalize(question).replace(/["«“][^"»”]+["»”]/g,' ');
  const literalDay=new RegExp('\\b(\\d{1,2})\\s+de\\s+(' + monthNames.join('|') + ')(?:\\s+(?:de\\s+)?(\\d{4}))?\\b','g');
  const dayMatches=[...text.matchAll(literalDay)];
  if (dayMatches.length===1) {
    const [,day,month,year]=dayMatches[0];
    const exact=civil((year??cutoff.slice(0,4))+'-'+String(monthNames.indexOf(month)+1).padStart(2,'0')+'-'+day.padStart(2,'0'));
    if (!exact) return {invalidDate:true};
    return {startDate:exact,asOf:exact,period:'all',basis:'corte diario explícito'};
  }
  if (dayMatches.length===2) {
    const dates=dayMatches.map(([,day,month,year])=>civil((year??dayMatches[1][3]??cutoff.slice(0,4))+'-'+
      String(monthNames.indexOf(month)+1).padStart(2,'0')+'-'+day.padStart(2,'0')));
    if (dates.some(date=>!date)) return {invalidDate:true};
    if (dates[0]>dates[1]) return {invalidRange:true};
    return {startDate:dates[0],asOf:dates[1],period:'all',basis:'fechas diarias explícitas'};
  }
  const sameMonthDay=/\bdia\s+(\d{1,2})\s+de\s+(?:ese|el mismo|aquel|este mismo)\s+mes\b/.exec(text);
  if (sameMonthDay && civil(reference)) {
    const exact=civil(reference.slice(0,7)+'-'+sameMonthDay[1].padStart(2,'0'));
    return exact ? {startDate:exact,asOf:exact,period:'all',basis:'día del mes del corte anterior'} : {invalidDate:true};
  }
  const recommendationWindow=/\b(?:contact\w*|interven\w*|prioriz\w*|probar|poner a prueba|implementar|decidir)\b.*\b(?:(?:esta|la proxima|la siguiente) semana|(?:el )?(?:mes|cierre) siguiente|(?:el )?proximo (?:mes|cierre))\b/.test(text);
  if (recommendationWindow && !/\b(?:ventas|compras|historial|datos)\b.*\b(?:hasta|desde|durante|de la)\b/.test(text)) {
    return {asOf:cutoff,recommendationWindow:true,basis:'el plazo para actuar se distingue del historial disponible al corte de Gold'};
  }
  const span = explicitSpan(text,cutoff);
  if (span.invalidDate || span.invalidRange || span.comparison) return span;
  const sequence=/\b(?:volvi\w*|regres\w*|reactiv\w*|retom\w*)\b/.test(text) && text.split(/\b(?:despues de|tras|luego de)\b/,2);
  if (sequence?.length===2) {
    const current=explicitSpan(sequence[0],cutoff);
    const previous=explicitSpan(sequence[1],cutoff,current.asOf??cutoff);
    if (current.startDate && previous.startDate && previous.asOf<current.startDate) {
      return {...current,comparison:previous};
    }
  }
  if (span.ambiguousDates) {
    const hasLiteralDate = /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{1,4})?)\b/.test(text);
    const hasNamedMonth = new RegExp('\\b(?:' + monthNames.join('|') + ')\\b').test(text);
    const yearPair = !hasLiteralDate && !hasNamedMonth && !comparesPeriods(text)
      && /\b((?:19|20)\d{2})\s+(?:y|a|hasta|con(?:\s+el\s+ano)?)\s+((?:19|20)\d{2})\b/.exec(text);
    if (yearPair) {
      const y1 = Number(yearPair[1]), y2 = Number(yearPair[2]);
      if (y1 < y2 && y2 - y1 <= 2) {
        const startDate = `${y1}-01-01`;
        const rawEnd = `${y2}-12-31`;
        return {
          startDate,
          asOf:startDate <= cutoff && rawEnd > cutoff ? cutoff : rawEnd,
          period:'all',
          basis:`años ${y1} y ${y2} hasta el corte de Gold`,
        };
      }
    }
    return span;
  }
  const comparisonCue=comparesPeriods(text) || /\b(?:creci\w*|cayo|se movio|diferencia|se redujo|cambio|subio|bajo)\b/.test(text);
  const monthMention='(' + monthNames.join('|') + ')(?:\\s+(?:de\\s+)?(\\d{4}))?';
  const twoMonths=new RegExp('\\b(?:entre|de|desde)\\s+' + monthMention + '\\s+(?:y|a|hasta)\\s+' + monthMention);
  const pair=comparisonCue && twoMonths.exec(text);
  if (pair) {
    const [,left,leftYear,right,rightYear]=pair;
    const year=rightYear ?? leftYear ?? cutoff.slice(0,4);
    const periods=[explicitSpan(left+' '+(leftYear??year),cutoff),explicitSpan(right+' '+year,cutoff)];
    if (periods.every(item=>item.startDate && item.asOf)) {
      periods.sort((a,b)=>a.asOf.localeCompare(b.asOf));
      if (periods[0].asOf < periods[1].startDate) return {...periods[1],comparison:periods[0]};
    }
  }
  if (span.startDate && span.asOf && /\b(?:mes a mes|por mes|mensual\w*|cada mes)\b/.test(text)
      && span.startDate.endsWith('-01') && dateAt(span.asOf,0,true)===span.asOf) {
    const [sy,sm]=span.startDate.split('-').map(Number), [ey,em]=span.asOf.split('-').map(Number);
    const months=12*(ey-sy)+em-sm+1;
    if (months>1 && months<=12) return {...span,months,individually:true,basis:'meses calendario del periodo solicitado'};
  }
  const latest = /\b(?:ultimo|mas reciente) mes (?:disponible|observado|registrado|con (?:datos|operaciones|registros))\b|\bmes mas reciente (?:disponible|con datos)\b/.test(text);
  const closed = /\b(?:ultimo|mas reciente) mes (?:cerrado|completo|consolidado)\b|\bmes (?:pasado|anterior)\b/.test(text);
  const absoluteCurrent = /\b(?:este mes|mes actual|mes en curso)\b/.test(text);
  const closedCut = dateAt(cutoff,0,true) === cutoff ? cutoff : dateAt(cutoff,-1,true);
  if (latest) return {startDate:monthStart(cutoff),asOf:cutoff,period:'month',basis:'mes disponible según el corte de Gold'};
  if (closed) return {startDate:monthStart(closedCut),asOf:closedCut,period:'month',basis:'último mes cerrado en Gold'};
  if (absoluteCurrent) {
    const now=currentDate();
    const asOf=now < cutoff ? now : cutoff;
    return asOf < monthStart(now) ? {unavailable:true,period:'month',startDate:monthStart(now),asOf}
      : {startDate:monthStart(now),asOf,period:'month',basis:'mes actual con operaciones disponibles'};
  }
  const relative = /\b(?:(?:ultimos|pasados|recientes)\s+(\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\s+meses|(\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)\s+meses (?:recientes|anteriores|previos))\b/.exec(text);
  if (relative) {
    const months=countOf(relative[1] ?? relative[2]);
    if (months < 1 || months > 12) return {...span,unsupportedMonths:true};
    const individually=comparesPeriods(text) || /\b(?:tendencia|evolucion|mes a mes|mensual|cada mes|desglos\w*|completos|cerrados)\b/.test(text);
    const asOf=individually ? closedCut : cutoff;
    return {startDate:dateAt(asOf,1-months),asOf,period:'all',months,individually,
      basis:individually ? 'meses calendario cerrados en Gold' : 'ventana mensual hasta el corte de Gold'};
  }
  return span;
}

function semanticHints(text,scope) {
  const explicitDateOrSpan = Boolean(scope.startDate || scope.comparison
    || /\b(?:cuant[oa]s?|dame|muestrame|grafic\w*|dibuja\w*|listado|ranking|top)\b/.test(text)
    || new RegExp('\\b(?:' + monthNames.join('|') + '|\\d{4}-\\d{2}|\\d{1,2}/\\d{1,2})\\b').test(text));
  const documentationAsk = !explicitDateOrSpan
    && /\b(?:como se calcula|como se vuelve a calcular|de que manera se vuelve a calcular|de que manera se calcula|como funciona|que significa|que variables usa|cuales son los pasos)\b/.test(text);
  if (documentationAsk) {
    return {
      facets:['knowledge'],goalLevel:1,follow:false,open:false,predictions:false,scope,returning:false,
      firstObserved:false,domains:['knowledge'],advisory:false,retention:false,experimental:false,
      documentationAsk:true,concentrationDimension:'client',
    };
  }
  const sales=saleActivity.test(text) || /\b(?:colocacion|despachos comerciales|facturada)\b/.test(text);
  const purchases=purchaseActivity.test(text) || /\b(?:abastecim\w*|desembolso)\b/.test(text);
  const supplierSide=/\b(?:proveedor(?:es)?|abastecim\w*|adquisicion\w*|compramos|desembolso)\b/.test(text);
  const stock=/\b(?:inventario|existencias|stock|almacen|saldos?|faltante)\b|\b(?:muestra\w*|consulta\w*) disponible\b/.test(text);
  const clients=/\b(?:clientes?|compradores?|cuentas?)\b/.test(text);
  const predictions=/\b(?:predec\w*|predic\w*|probabilidad|pronostic\w*|recompra|riesgo de inactividad|(?:chance|probabilidad) de compra|estimad\w* semanal)\b/.test(text);
  const netProfitDetail=/\b(?:utilidad(?:es)? neta(?:s)?|beneficios? netos?|margen (?:real|neto)|ganancia neta)\b/.test(text)
    && /\b(?:costos?|fletes?|comisiones?|devoluciones?|gastos?|vendi\w*|ventas?)\b/.test(text);
  const profitLoss=!netProfitDetail && !/\b(?:top|ranking|clientes? que mayor|productos? que mayor)\b/.test(text)
    && /\b(?:ganancias? y perdidas?|perdidas? y ganancias?|estado de resultados|ganancias?|perdidas?|margen(?:es)? brut[oa]s?|rentabilidad|utilidad(?:es)? brut[ao]s?|balance (?:mensual|financiero|de ventas y compras))\b/.test(text);
  const commercial=/\b(?:comercial\w*|factur\w*|ingresos?|negocio|ventas?|mercado)\b/.test(text);
  const advisory=/\b(?:prioriz\w*|contact\w*|oportunidad\w*|estrategi\w*|recomend\w*|plan de accion|interven\w*|aconsej\w*|retomar la conversacion|decision comercial|poner a prueba)\b/.test(text);
  const investigation=/\b(?:investig\w*|diagnost\w*|explic\w*|analiz\w*|analisis|que paso|por que|causas?|impacto|relacion\w*)\b/.test(text);
  const follow=(/\b(?:acab\w*\s+de\s+(?:identificar|senalar|encontrar|proponer)|identificaste|anterior)\b/.test(text)
      && /\b(?:hallazgo\w*|oportunidad\w*|hipotesis|recomendacion\w*|estrategia\w*|investigacion|segund[oa]|tercer[oa]|primer[ao]?)\b/.test(text))
    || /\b(?:ese|esa|este|esta|el anterior|la anterior|primer[ao]?|segund[oa]|tercer[oa]?)\s+(?:hallazgo|oportunidad|hipotesis|estrategia|recomendacion)\b/.test(text)
    || /\b(?:profundiz\w*|ampli\w*|desarroll\w*|retom\w*|indag\w*)\s+(?:en\s+)?(?:el|la|ese|esa|este|esta|su|esa misma|la misma|el anterior|la anterior|la segunda|la tercera|la primera)\s+(?:hallazgo\w*|oportunidad\w*|hipotesis|estrategia\w*|recomendacion\w*|evidencia|investigacion)\b/.test(text)
    || /\b(?:analiz\w*|interpret\w*|explic\w*|resum\w*|conclusiones?|recomendaciones?|que (?:significan?|concluy\w*|recomiend\w*|me aconsej\w*|hacemos con))\b.*\b(?:estos?|esos?|los anteriores?|anteriores?)\s+(?:hallazgos?|resultados?|datos?|cifras?|numeros?|indicadores?|graficos?|tablas?)\b/.test(text)
    || /\b(?:que conclusiones(?: sacas)?|que recomiendas|que significa esto|analiza estos hallazgos|interpreta estos resultados)\b/.test(text);
  const compose=/\b(?:compradores?|frecuencia|ticket|importe promedio|gasto medio)\b/.test(text)
    && /\b(?:porque|por que|o porque|descompon\w*|contribu\w*|factor\w*|tiene que ver|cuanto aporta)\b/.test(text) && (sales || commercial);
  const supplierConcentration = supplierSide && !sales && /\b(?:comportamiento|desempeno|ranking|top|peso|dependencia|concentracion|participacion|como van|principales)\b/.test(text);
  const concentration=(supplierConcentration || /\b(?:concentraci\w*|pareto|depend\w*|participacion acumulada|peso acumulado|dominante|pocos (?:clientes|compradores|productos|proveedores))\b/.test(text)
    || /\b(?:cuota|participacion)\b/.test(text) && /\b(?:sobre el (?:total|gasto total)|todas las (?:compras|ventas)|denominador|universo|de cada 100)\b/.test(text))
    && (sales || purchases || supplierSide || clients || commercial || /\b(?:producto|proveedor)\w*\b/.test(text));
  const flow=sales && purchases && stock || stock &&
    /\b(?:entradas|recibidas|recepciones)\b/.test(text) && /\b(?:salidas|despachos|entregadas)\b/.test(text);
  const firstObserved=(clients || sales || /\bcompraron\b/.test(text))
    && /\b(?:por primera vez|primera compra|primer registro)\b/.test(text);
  const returning=/\b(?:volvi\w*|retom\w*|regres\w*|reactiv\w*)\b.*\b(?:compr\w*|pedidos?)\b/.test(text)
    && /\b(?:tras|despues|luego|ausen\w*|retom\w*)\b/.test(text);
  const priority=clients && (advisory || predictions && /\b(?:recencia|dias|tiempo|historial|sin comprar|rezag\w*|actividad|ciclos?|pausa)\b/.test(text));
  const stockOnly=stock && !flow && /\b(?:saldo|inventario|existencias|disponible|faltante)\b/.test(text);
  const coverage=isCoverageQuestion(text);
  const summary=isExecutiveSummaryQuestion(text);
  const detailedPeriod=!follow && !coverage && !summary && !profitLoss && isDetailedPeriodAnalysis(text,scope);
  const multiMonth=Boolean(scope.startDate && scope.asOf && scope.startDate.slice(0,7) !== scope.asOf.slice(0,7));
  const multi=(scope.months ?? 0) > 1 && scope.individually && !profitLoss && !coverage && !summary;
  const facets=distinct([
    ...(detailedPeriod ? ['summary',...(multiMonth ? ['profit'] : []),'concentration'] : []),
    ...(summary?['summary']:[]),...(coverage?['coverage']:[]),...(profitLoss?['profit']:[]),...(multi?['trend']:[]),...(concentration?['concentration']:[]),...(compose?['decomposition']:[]),
    ...(flow?['flow']:[]),...(priority?['priority']:[]),...(stockOnly?['stock']:[]),
    ...(returning || firstObserved?['buyers']:[]),...(scope.comparison && !compose && !flow && !returning && !firstObserved && !profitLoss && !coverage && !summary ? ['comparison']:[])]);
  const namedBusiness= commercial || sales || purchases || supplierSide || clients || stock || profitLoss || coverage || summary || detailedPeriod;
  const open= !summary && (follow || detailedPeriod || (investigation || advisory) && namedBusiness);
  const goalLevel=follow || flow || priority || detailedPeriod || open && !scope.comparison && (advisory || /\b(?:diagnost\w*|investig\w*)\b/.test(text)) ? 3
    : profitLoss || facets.some(f => f !== 'coverage' && f !== 'summary') || scope.comparison || open ? 2 : 1;
  const limit = /\b(?:top|prioriz\w*|contact\w*|elegir|seleccion\w*|hasta|solo|dispone de|dedicar)\s+(?:a\s+)?(\d{1,2}|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/.exec(text);
  const minimum=/\b(\d{1,4})\s+dias\b/.exec(text)?.[1];
  const probability=/\b(\d{1,3}(?:[.,]\d+)?)\s*%/.exec(text)?.[1];
  return {facets,goalLevel,follow,open,predictions,scope,returning,firstObserved,profitLoss,detailedPeriod,
    domains:distinct([
      ...(detailedPeriod ? ['sales','purchases','clients','stock'] : []),
      ...(sales || profitLoss || commercial && !purchases && !supplierSide ? ['sales'] : []),
      ...((purchases || supplierSide) && (!clients || sales || stock || supplierSide) || profitLoss ? ['purchases'] : []),
      ...(clients ? ['clients'] : []),...(stock ? ['stock'] : []),...(predictions ? ['forecast'] : [])]),
    advisory, retention:/\b(?:retencion|retener|conservar compradores|recuperacion de clientes)\b/.test(text),limit:limit ? countOf(limit[1]) : undefined,
    minimum:minimum ? Number(minimum) : undefined,
    threshold:probability ? Number(probability.replace(',','.')) : priority && predictions && /\b(?:alt[ao]|elevad[ao])\s+(?:probabilidad|riesgo)\b/.test(text) ? 70 : undefined,
    experimental:priority && predictions && (!minimum || !probability),
    model: /\b(?:fuga|inactividad|abandono)\b/.test(text) ? 'churn-forecast' : /\b(?:recompra|volver a comprar|(?:chance|probabilidad) de compra)\b/.test(text) ? 'purchase-forecast' : undefined,
    concentrationDimension:/\bproveedor\w*\b/.test(text) ? 'supplier' : clients ? 'client'
      : /\bproducto\w*\b/.test(text) ? 'product' : /\b(?:ciudad|ubicacion)\w*\b/.test(text) ? 'city' : 'client'};
}

export function beginObjective(question,scope,forced) {
  const hints=semanticHints(normalize(question),scope ?? {});
  const level=hints.documentationAsk && !forced ? 1 : Math.max(hints.goalLevel,forced ? 3 : 1);
  const family=hints.documentationAsk && !forced ? 'definicion' : hints.follow?'seguimiento':level === 3?'investigacion':level === 2?'analisis':'directa';
  return {family,level,facets:hints.facets,hints,domains:hints.domains,question,
    scope:hints.scope,goal:question,conclusions:level>1,recommendations:hints.advisory};
}

export function acceptObjective(value,target,force) {
  if (!value || !Object.hasOwn(levels,value.familia) || ![1,2,3].includes(value.nivel)) return null;
  const limited = ['saludo','capacidades','conversacion','fuera_de_alcance','aclaracion'].includes(value.familia);
  const keepAnalytical = target.hints.open || target.hints.facets.length > 0;
  const text=normalize(target.question);
  const supportsDiagnosis=target.scope.comparison || /\b(?:cai[du]\w*|baj\w*|disminu\w*|variaci\w*|creci\w*|aument\w*)\b/.test(text);
  const family=target.hints.follow ? 'seguimiento'
    : keepAnalytical && (limited || value.familia === 'directa') || force && value.familia === 'directa' ? target.family
    : value.familia === 'diagnostico_ventas' && !supportsDiagnosis ? target.family
    : (target.scope.individually || target.hints.facets.some(facet=>['concentration','flow','priority','decomposition'].includes(facet)))
      && value.familia === 'comparacion' ? target.family : value.familia;
  const level=limited && !keepAnalytical && !force ? 1 : Math.max(target.level,levels[family],value.nivel,force ? 3 : 1);
  const relevant = {products:/\bproductos?\b/,buyers:/\b(?:compradores?|cohortes?|retencion|reactivacion)\b/,
    risk:/\b(?:riesgos?|inactividad|fuga|predic\w*)\b/,cities:/\b(?:ciudades?|ubicacion|region)\b/,stock:/\b(?:inventario|stock|existencias)\b/,
    forecast:/\b(?:predic\w*|recompra|pronostic\w*)\b/, comparison:/\b(?:frente|versus|respecto|contra|compara\w*)\b/,
    profit:/\b(?:ganancias?|perdidas?|margen|rentabilidad|utilidad|resultados?)\b/};
  const assessed = list(value.facetas).filter(facet=>Object.hasOwn(labels,facet) && (
    !target.hints.facets.length || target.hints.facets.includes(facet) ||
    relevant[facet]?.test(text) && !(facet==='comparison' && target.scope.individually) &&
      !(facet==='buyers' && target.hints.facets.some(f=>['decomposition','priority'].includes(f))) &&
      !(facet==='forecast' && target.hints.facets.includes('priority')) &&
      !(facet==='stock' && target.hints.facets.includes('flow'))));
  const facets=distinct([...target.facets,...assessed]).slice(0,6);
  if (family === 'investigacion' && target.hints.advisory && !target.hints.facets.length && facets.length < 2 && !facets.includes('investigation')) {
    facets.push('investigation');
  }
  const stated=typeof value.objetivo === 'string' && /^[^\x00-\x1f]{1,260}$/u.test(value.objetivo) ? value.objetivo.trim().slice(0,100) : target.goal;
  return {...target,family,level,facets,goal:stated,domains:distinct([...target.domains,...list(value.dominios).filter(d=>domains.includes(d))]),
    conclusions:target.conclusions || value.conclusiones === true,recommendations:target.recommendations || value.recomendaciones === true};
}

export const facetLabel = key => labels[key] ?? key;

export function objectiveTools(target,definitions,missing,declared) {
  const known = definitions.filter(tool=>missing.some(facet=>toolFor[facet]?.includes(tool.function.name)));
  if (!declared) {
    if (known.length) return distinct([...known.slice(0,3),objectiveTool]);
    if (target.level > 1) return [objectiveTool];
    const compactNames = ['consultar_gold','consultar_cobertura_datos','consultar_documentacion','ficha_cliente'];
    const compact = definitions.filter(tool => compactNames.includes(tool.function.name));
    return distinct([...(compact.length ? compact : definitions.slice(0,4)),objectiveTool]);
  }
  if (known.length) return known.slice(0,6);
  const hasDataDomains = target.domains?.some(domain => ['sales','purchases','stock','clients','forecast'].includes(domain));
  const pool = definitions.filter(tool => {
    const name = tool.function.name;
    if (name === 'consultar_cobertura_datos') return true;
    if (!hasDataDomains) {
      return ['consultar_gold','consultar_cobertura_datos','comparar_periodos','analizar_tendencia','analizar_concentracion','consultar_documentacion'].includes(name);
    }
    if (['consultar_gold','comparar_periodos','analizar_tendencia','analizar_concentracion'].includes(name)) return true;
    if (['comparar_cohortes','analizar_reactivacion','consultar_actividad_clientes','ficha_cliente'].includes(name)) {
      return target.domains.includes('clients') || target.domains.includes('sales');
    }
    if (name === 'analizar_resultados_mensuales') return target.domains.includes('sales') && target.domains.includes('purchases');
    if (name === 'ficha_producto') return ['sales','purchases','stock','forecast'].some(d => target.domains.includes(d));
    return target.domains.includes('knowledge') && name === 'consultar_documentacion';
  });
  return (pool.length ? pool : definitions).slice(0,6);
}

export function facetRequests(target,byName,missing,evidence,cutoff) {
  if (!cutoff || !target.hints) return [];
  const {hints,scope}=target;
  const dataset=target.domains.includes('purchases') && !target.domains.includes('sales') ? 'purchases' : 'sales';
  const end=scope.asOf ?? cutoff;
  const window={asOf:end,...(scope.startDate ? {startDate:scope.startDate}:{})};
  const comparison=scope.comparison ? {previousAsOf:scope.comparison.asOf,previousStartDate:scope.comparison.startDate} : {};
  const activeFacet = missing.length === 1 && missing[0] === 'investigation' && evidence.length
    ? ['concentration','buyers','trend'].find(f=> !evidence.some(e=>e.facet===f) && (!target.domains.includes('purchases') || f === 'trend')) : null;
  const scopedMetric= /\b(?:cuantas?|cantidad de (?:operaciones|ventas|compras)|numero de (?:ventas|compras|operaciones))\b/.test(normalize(target.question)) ? 'count' : 'amount';
  const limit=Number.isInteger(hints.limit) && hints.limit >= 1 && hints.limit <= 30 ? hints.limit : undefined;
  const explicitFilter=/\b(?:en|para|de)\s+(?:(?:el|la|los|las)\s+)?(?:ciudad|sector|segmento|cliente|producto|proveedor)\b/.test(normalize(target.question));
  const productId=/\bPRO[- ]?\d+\b/i.exec(target.question)?.[0]?.replace(' ','').toUpperCase();
  const models=byName.get('priorizar_clientes')?.function.parameters?.properties?.model?.enum ?? [];
  const actionModel=!hints.model && hints.advisory && (scope.recommendationWindow || hints.retention) &&
    models.includes('purchase-forecast') ? 'purchase-forecast' : undefined;
  const model=hints.model ?? actionModel;
  const threshold=hints.threshold ?? (actionModel ? 70 : undefined);
  const minimumCycles=model && hints.minimum === undefined && (hints.predictions || actionModel) ? 2 : undefined;
  const preferred = {
    trend:['analizar_tendencia',{dataset,asOf:end,months:scope.months ?? 3,metric:scopedMetric,
      ...(/\b(?:huecos|vacios|sin (?:operaciones|datos|ventas|compras)|no hay operaciones)\b/.test(normalize(target.question)) ? {showGaps:true}:{})}],
    concentration:['analizar_concentracion',{dataset,groupBy:hints.concentrationDimension,asOf:end,
      startDate:scope.startDate ?? (scope.months ? dateAt(end,1-scope.months) : monthStart(end)),limit:limit ?? 10,
      ...(scope.individually && scope.months > 1 ? {months:scope.months} : {})}],
    decomposition:['descomponer_ingresos',{...window,...comparison}],
    flow:['analizar_flujo_producto',{...window,startDate:scope.startDate ?? dateAt(end,-2),grain:productId && scope.individually?'month':'product',
      ...(productId?{productId}:{}),limit:limit ?? 12}],
    priority:['priorizar_clientes',{...window,...(model ? {model} : {}),...(hints.minimum ? {minimumDays:hints.minimum}:{}),
      ...(threshold !== undefined && threshold <= 100 ? {threshold}:{}),...(minimumCycles ? {minimumCycles}:{}),limit:limit ?? 10,
      ...(productId?{productId}:{}),orderBy:model ? 'probability':'value'}],
    comparison:['comparar_periodos',{...window,...comparison,dataset,metric:scopedMetric}],
    profit:['analizar_resultados_mensuales',{asOf:end,...(scope.startDate ? {startDate:scope.startDate} : {months:scope.months ?? 6})}],
    coverage:['consultar_cobertura_datos',{...(scope.startDate && scope.asOf && !scope.comparison ? {startDate:scope.startDate,asOf:scope.asOf} : {})}],
    summary:['analizar_resumen_negocio',{asOf:end,...(scope.startDate && !scope.comparison ? {startDate:scope.startDate} : {})}],
    stock:['consultar_gold',{dataset:'stock',measures:['quantity'],dimensions:['product'],asOf:end,
      filters:productId ? [{field:'product_id',op:'eq',value:productId}] : []}],
    products:['comparar_periodos',{...window,...comparison,dataset,metric:scopedMetric,groupBy:'product'}],
    cities:['comparar_periodos',{...window,...comparison,dataset,metric:scopedMetric,groupBy:'city'}],
  };
  if (evidence.length && activeFacet) {
    preferred.buyers=['comparar_cohortes',{...window,...comparison}];
  }
  if (hints.returning || hints.firstObserved) preferred.buyers=['analizar_reactivacion',{...window,...comparison,
    mode:hints.firstObserved ? 'first_observed' : 'returning',limit:limit??12}];
  if (target.level === 3 && missing.includes('investigation') && target.domains.includes('sales') && evidence.length === 0) {
    const specs = [preferred.trend,preferred.concentration,['comparar_cohortes',{...window,...comparison}],
      ...(byName.has('analizar_flujo_producto') && !explicitFilter ? [preferred.flow] : [])];
    return specs.filter(([name])=>byName.has(name)).map(([name,args])=>({function:{name,arguments:args}}));
  }
  if (hints.detailedPeriod) {
    preferred.concentration = ['analizar_concentracion',{dataset:'sales',groupBy:'client',asOf:end,startDate:scope.startDate,limit:10}];
  }
  return (activeFacet?[activeFacet]:missing).flatMap(facet => {
    const spec=preferred[facet];
    if (!spec || !byName.has(spec[0]) || explicitFilter && !productId && ['flow','priority'].includes(facet)) return [];
    const [name,args]=spec;
    const parameters=byName.get(name)?.function.parameters?.properties;
    if (name === 'analizar_concentracion' && parameters && !parameters.months) delete args.months;
    if (name === 'priorizar_clientes' && hints.model && !parameters?.model?.enum?.includes(hints.model)) return [];
    return [{function:{name,arguments:args}}];
  });
}

export function evidenceMatchesObjective(facet,item,target) {
  const {scope,domains}=target;
  const filter=item.filters ?? {};
  const source=item.sources ?? [];
  const range=item.period?.current ?? item.period;
  if (scope.asOf && (facet==='stock' || facet==='results' && filter.dataset==='stock') && item.asOf!==scope.asOf) return false;
  const requiresWindow=Boolean(scope.startDate && scope.asOf && ['results','trend','comparison','decomposition','flow','concentration','products','buyers','cities','sales','purchases','profit'].includes(facet)
    && (['sales','purchases'].includes(filter.dataset) || facet !== 'results'));
  if (requiresWindow && range?.end !== undefined && (range.end !== scope.asOf || range.start !== scope.startDate)) return false;
  if (requiresWindow && !range && ['sales','purchases'].includes(filter.dataset) && item.tool === 'consultar_gold'
    && (filter.asOf !== scope.asOf || filter.startDate !== scope.startDate)) return false;
  if (scope.comparison && item.period?.previous && ['comparison','decomposition','products','buyers'].includes(facet)
      && (item.period.previous.end !== scope.comparison.asOf || item.period.previous.start !== scope.comparison.startDate)) return false;
  if ((facet === 'trend' || facet === 'results' && scope.individually) && scope.months > 1 && item.facet === 'trend'
      && (item.rows?.values?.length ?? 0) < scope.months) return false;
  if ((facet === 'sales' || facet === 'purchases') && filter.dataset !== facet && !source.includes(facet==='sales'?'dw.fact_ventas':'dw.fact_compras')) return false;
  if (facet === 'results' && domains.includes('sales') && !domains.includes('purchases') && filter.dataset === 'purchases') return false;
  if (facet === 'priority' && target.hints?.model && (filter.model !== target.hints.model || !item.predictionMetadata?.length)) return false;
  return true;
}

export function outcomeForObjective(target,missing,evidence) {
  const keys=distinct([...target.facets,...missing,...evidence.map(item=>item.facet)].filter(key=>Object.hasOwn(labels,key))).slice(0,9);
  return {tipo:target.family,nivel:target.level,dominios:target.domains,
    periodo:target.scope?.startDate ? {inicio:target.scope.startDate,fin:target.scope.asOf,
      ...(target.scope.comparison ? {anterior:{inicio:target.scope.comparison.startDate,fin:target.scope.comparison.asOf}}:{})} : undefined,
    supuestos:[...(target.scope?.basis ? [target.scope.basis] : []),
      ...(target.hints?.experimental ? ['Los umbrales de recencia o probabilidad omitidos se usan como criterios exploratorios.'] : [])],
    entregables:keys.map(id=>({id,estado:missing.includes(id) ? evidence.some(e=>e.facet===id) ? 'partially_supported' : 'pending' : 'supported'}))};
}

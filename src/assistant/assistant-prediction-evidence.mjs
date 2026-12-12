import { civil } from './assistant-query.mjs';

const definitions = {
  forecast:{label:'Pronóstico de ventas',version:'media12-ventas-v3',weeks:4,variables:[
    'Cantidades semanales vendidas durante las 12 semanas observables más recientes',
    'En la alternativa de Gradient Boosting: rezagos, medias móviles, frecuencia de semanas con ventas, horizonte y estacionalidad semanal',
  ]},
  'purchase-forecast':{label:'Recompra',version:'bosque-recompra-v2',days:30,variables:[
    'Días desde la última compra', 'Días con compras en las últimas ventanas de 30, 90 y 180 días',
    'Intervalos entre compras y duración del historial observado',
  ]},
  'churn-forecast':{label:'Inactividad comercial',version:'inactividad-ciclo-v1',variables:[
    'Días transcurridos desde la última compra', 'Ciclo típico, relación entre tiempo transcurrido y ciclo, y días restantes al umbral',
    'Dispersión de intervalos, días con compras recientes y cantidad de intervalos observados',
  ]},
};

export const predictionVersion = name => definitions[name]?.version;

function isoTimestamp(value) {
  if (!value) return undefined;
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.valueOf()) ? timestamp.toISOString() : undefined;
}

export function shiftPredictionDate(value,days) {
  if (!civil(value)) return undefined;
  return civil(new Date(Date.parse(value) + days * 86_400_000).toISOString().slice(0,10));
}

export function describePrediction(row,requestedAsOf) {
  const definition = definitions[row.model];
  if (!definition || !row.version || !civil(row.savedAsOf)) return null;
  const documented = definition.version === row.version;
  const generatedAt = isoTimestamp(row.generatedAt);
  const horizon = row.model === 'forecast' ? {
    unit:'weeks', ...(documented ? {length:definition.weeks} : {}),
    ...(civil(row.windowStart) ? {windowStart:row.windowStart} : {}),
    ...(civil(row.windowEnd) ? {windowEnd:row.windowEnd} : {}),
  } : row.model === 'purchase-forecast' && documented ? {
    unit:'days',length:definition.days,through:shiftPredictionDate(row.savedAsOf,definition.days),
  } : row.model === 'churn-forecast' ? {
    unit:'days',type:'individual',
    ...(row.minimumDays != null && row.maximumDays != null ? {minimum:Number(row.minimumDays),maximum:Number(row.maximumDays)} : {}),
    ...(civil(row.targetDate) ? {through:row.targetDate} : {}),
  } : undefined;
  const coverage = Object.fromEntries(['records','entities','scored'].filter(key => row[key] != null).map(key => [key,Number(row[key])]));
  return {model:row.model,identifier:`${row.model}:${row.version}:${row.savedAsOf}`,label:definition.label,version:row.version,savedAsOf:row.savedAsOf,
    ...(generatedAt ? {generatedAt} : {}), ...(horizon ? {horizon} : {}),
    ...(civil(row.trainedAsOf) ? {trainedAsOf:row.trainedAsOf} : {}),
    validity:{requestedAsOf,relation:row.savedAsOf === requestedAsOf ? 'exact' : 'prior'},
    coverage,...(documented ? {variables:[...definition.variables]} : {})};
}

export function predictionFindings(metadata) {
  return metadata.map(({label,version,savedAsOf,generatedAt,horizon,coverage}) => {
    const precision = horizon?.length ? ` Horizonte documentado de ${horizon.length} ${horizon.unit === 'weeks' ? 'semanas' : 'días'}.`
      : horizon?.minimum != null && horizon?.maximum != null ? ` Horizontes individuales entre ${horizon.minimum} y ${horizon.maximum} días.` : '';
    const count = coverage.scored != null ? ` ${coverage.scored} probabilidades disponibles.` : coverage.entities != null ? ` ${coverage.entities} entidades en la selección.` : '';
    return `${label} ${version} con corte guardado ${savedAsOf}.${generatedAt ? ` Última generación registrada ${generatedAt}.` : ''}${precision}${count}`;
  });
}

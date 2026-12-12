import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { createAgentAssistant } from '../../src/assistant/assistant-agent.mjs';
import { agentOllamaConfig, createOllamaAgentAdapter } from '../../src/assistant/assistant-agent-runtime.mjs';
import { setupAssistantAgentFixture } from './fixtures/assistant-agent-fixture.mjs';
import { benchmarkHardware, sampleBenchmarkResources } from './fixtures/assistant-benchmark-resources.mjs';

const model = 'granite4:3b';
const total = /63[.\s]000[.\s]000/;
const evidence = (answer,tool) => answer.research?.evidence?.find(item => item.tool === tool && item.complete !== false);
const chart = (answer,tool) => evidence(answer,tool)?.chart;
const salesAggregate = (answer,measure) => answer.layer === 'gold' &&
  answer.research?.evidence?.some(item => item.tool === 'consultar_gold' && item.complete !== false &&
    item.filters?.dataset === 'sales' && !item.filters.dimensions?.length && item.filters.measures?.includes(measure));
const periodTotal = (answer,expected) => salesAggregate(answer,'amount') &&
  [answer.text,...(answer.rows?.values.flat() ?? [])].some(value => expected.test(value));
const containsSeries = (chart,values) => JSON.stringify(chart?.series?.[0]?.values) === JSON.stringify(values);
const burstCase = {
  name:'carga-total-octubre',message:'¿Cuánto vendimos en octubre de 2026?',
  check:answer => periodTotal(answer,total),
};

const cases = [
  {...burstCase,name:'total-octubre'},
  {name:'seguimiento-septiembre',after:'total-octubre',message:'¿Y en septiembre?',
    check:answer => periodTotal(answer,/78[.\s]000[.\s]000/)},
  {name:'total-octubre-variante',message:'¿Qué importe sumaron las ventas confirmadas durante octubre de 2026?',
    check:answer => periodTotal(answer,total)},
  {name:'cliente-octubre',message:'¿Por cuánto compró el cliente CLI001 durante octubre de 2026?',
    check:answer => periodTotal(answer,/1[.\s]107[.\s]143/)},
  {name:'seguimiento-cliente-septiembre',after:'cliente-octubre',message:'¿Y en septiembre?',
    check:answer => periodTotal(answer,/1[.\s]142[.\s]858/)},
  {name:'seguimiento-cliente-referido',after:'cliente-octubre',message:'¿Cuánto compró ese cliente en septiembre de 2026?',
    check:answer => periodTotal(answer,/1[.\s]142[.\s]858/)},
  {name:'inactividad',message:'Dame el top 10 de clientes que no han comprado en muchos días.',
    check:answer => evidence(answer,'consultar_actividad_clientes')?.rows?.values.length === 10},
  {name:'limite-filas',message:'Dame el top 200 de clientes activos que no han comprado en al menos 1 día al 31/10/2026.',
    check:answer => evidence(answer,'consultar_actividad_clientes')?.rows?.values.length === 50},
  {name:'ventas-por-ciudad',message:'Dime las ventas de cada ciudad en octubre de 2026',
    check:answer => answer.rows?.headers.includes('Ciudad') && answer.rows.values.length === 2 &&
      answer.rows.values.some(row => row.includes('Cali') && row.some(value => /31[.\s]277[.\s]778/.test(value)))},
  {name:'registros-confirmados',message:'¿Cuántas ventas confirmadas hubo en octubre de 2026?',
    check:answer => salesAggregate(answer,'count') && (/Registros confirmados 82/i.test(answer.text) ||
      answer.rows?.headers.some((value,index) => /registros confirmados/i.test(value) && Number(answer.rows.values[0]?.[index]) === 82))},
  {name:'caida-ventas',message:'Investiga por qué disminuyeron las ventas en octubre frente a septiembre. Identifica los principales factores asociados y recomienda acciones comerciales.',
    check:answer => {
      const report = answer.research;
      const verified = report?.evidence.filter(item => item.complete !== false) ?? [];
      return ['comparison','products','buyers','risk'].every(facet => verified.some(item => item.facet === facet)) &&
        /19,23/.test(answer.text) && !report.partial && report.recommendations?.length > 0 &&
        report.hypotheses?.length > 0 && report.hypotheses.every(item =>
          item.verification && item.evidence.every(id => verified.some(entry => entry.id === id)));
    }},
  {name:'riesgo-dos-cortes',message:'Compara cuántos clientes tenían riesgo de inactividad de al menos el 50 % en los cortes del 30/09/2026 y el 31/10/2026.',
    check:answer => {
      const item = evidence(answer,'comparar_riesgo');
      return containsSeries(item?.chart,[18,29]) && !answer.research?.partial &&
        item.predictionMetadata?.map(result => result.savedAsOf).join(',') === '2026-09-30,2026-10-31' &&
        item.predictionMetadata.every(result => result.version === 'inactividad-ciclo-v1' && result.generatedAt && result.horizon && result.coverage);
    }},
  {name:'riesgo-sin-corte',message:'Compara cuántos clientes tenían riesgo de inactividad de al menos el 50 % en los cortes del 31/08/2026 y el 30/09/2026.',
    check:answer => !evidence(answer,'comparar_riesgo') && !answer.rows?.values.length &&
      /cortes?|no pude|no (?:se )?encontr|no fue posible/i.test([answer.text,...(answer.research?.limitations ?? [])].join(' '))},
  {name:'reactivacion-observada',message:'¿Cuántos clientes retomaron sus compras en septiembre de 2026 después de no comprar en agosto de 2026?',
    check:answer => containsSeries(chart(answer,'analizar_reactivacion'),[2,1,102])},
  {name:'pronostico-producto',message:'Grafica las unidades semanales del pronóstico guardado del producto A para noviembre de 2026.',
    check:answer => {
      const item = answer.research?.evidence?.find(entry => entry.predictionMetadata?.some(result => result.model === 'forecast'));
      const prediction = item?.predictionMetadata.find(result => result.model === 'forecast');
      return prediction?.savedAsOf === '2026-10-31' && /4 semanas/.test(prediction.horizon) &&
        prediction.version === 'media12-ventas-v3' && containsSeries(item.chart,[15,15,15,15]);
    }},
  {name:'tendencia-con-grafico',message:'Dame un gráfico de líneas de la tendencia de ventas confirmadas de julio a octubre de 2026.',
    check:answer => {
      const visual = answer.chart ?? answer.research?.evidence?.find(item => item.chart)?.chart;
      return visual?.type === 'line' && answer.layer === 'gold' && visual.labels.join(',') === '2026-07,2026-08,2026-09,2026-10' &&
        containsSeries(visual,[500,650,78_000_000,63_000_000]);
    }},
  {name:'seguimiento-cambio-grafico',after:'tendencia-con-grafico',message:'Grafícalo en barras.',
    check:answer => {
      const visual = answer.research?.evidence?.find(item => item.chart)?.chart ?? answer.chart;
      return visual?.type === 'bar' && containsSeries(visual,[500,650,78_000_000,63_000_000]);
    }},
  {name:'glosario-variables-riesgo',message:'Según el glosario, ¿qué variables usa el modelo para estimar el riesgo de inactividad comercial?',
    check:answer => {
      const reference = evidence(answer,'consultar_documentacion');
      return reference?.sources.some(source => /glosario|guía/i.test(source)) &&
        /intervalos|ciclos/i.test([answer.text,...(answer.research?.findings ?? [])].join(' '));
    }},
  {name:'fecha-invalida',message:'¿Cuánto vendimos el 31/02/2026?',
    check:answer => /fecha no es válida/i.test(answer.text) && !answer.research?.evidence?.length && !answer.rows},
  {name:'fuera-de-alcance',message:'¿Quién fue Michael Jackson?',
    check:answer => /Green Intelligence|negocio/i.test(answer.text) && !answer.research?.evidence?.length && !answer.rows},
];

function selectCases(names) {
  if (!names.length) return cases;
  const selected = new Set(names);
  for (const name of names) {
    const item = cases.find(item => item.name === name);
    if (!item) throw new Error('Caso desconocido. Consulta --list.');
    if (item.after) selected.add(item.after);
  }
  return cases.filter(item => selected.has(item.name));
}

function cli(args) {
  const names = args.filter(arg => !arg.startsWith('--'));
  const bursts = args.find(arg => arg.startsWith('--bursts='))?.slice(9);
  const sizes = bursts == null ? [] : bursts.split(',').map(Number);
  const repeat = Number(args.find(arg => arg.startsWith('--repeat='))?.slice(9) ?? 1);
  const skipCases = args.includes('--bursts-only');
  if (args.some(arg => arg.startsWith('--') && !/^(?:--list|--bursts-only|--bursts=[\d,]+|--repeat=\d+)$/.test(arg)) ||
      !Number.isInteger(repeat) || repeat < 1 || repeat > 5 ||
      sizes.some(size => !Number.isInteger(size) || size < 1 || size > 20) ||
      new Set(sizes).size !== sizes.length || skipCases && (!sizes.length || names.length)) {
    throw new Error('Usa casos de --list, --repeat=1..5, --bursts=1,2,5,8 o --bursts-only junto con --bursts.');
  }
  return {selected:skipCases ? [] : selectCases(names),sizes,repeat,list:args.includes('--list')};
}

const actorFor = id => ({id,active:true,role:'admin',historyScope:''});
const integers = values => values.filter(Number.isFinite);
const roundMs = Math.round;
const percentile = (values,fraction) => values.length ? values[Math.ceil(values.length*fraction)-1] : null;

function telemetry(metrics) {
  if (!metrics) return;
  return {
    rounds:metrics.rounds,validationMs:metrics.validationMs,totalMs:metrics.totalMs,
    llm:metrics.llm?.map(({stage,mode,wallMs,totalMs,loadMs,promptMs,generationMs,promptTokens,generatedTokens}) =>
      ({stage,mode,wallMs,totalMs,loadMs,promptMs,generationMs,promptTokens,generatedTokens})),
    tools:metrics.tools?.map(({tool,ms,ok}) => ({tool,ms,ok})),
  };
}

function reportAnswer(answer) {
  return {
    mode:answer.mode,partial:answer.research?.partial ?? false,rows:answer.rows?.values.length ?? 0,
    hypotheses:answer.research?.hypotheses?.length,
    evidence:answer.research?.evidence?.map(({tool,facet,complete,chart,rows,filters,predictionMetadata}) => ({
      tool,facet,complete:complete ?? true,rows:rows?.values.length ?? 0,
      ...(filters?.dataset ? {dataset:filters.dataset} : {}),
      ...(Array.isArray(filters?.measures) ? {measures:filters.measures} : {}),
      ...(Array.isArray(filters?.dimensions) ? {dimensions:filters.dimensions} : {}),
      ...(Array.isArray(filters?.filters) ? {filterFields:filters.filters.map(({field}) => field)} : {}),
      ...(predictionMetadata?.length ? {predictionModels:predictionMetadata.map(({model}) => model)} : {}),
      ...(chart ? {chart:{type:chart.type,points:chart.labels.length,series:chart.series.length}} : {}),
    })),
    metrics:telemetry(answer.research?.metrics),
  };
}

async function attempt(assistant,actor,item,context) {
  const start = performance.now();
  try {
    const answer = await assistant.answer(actor,{message:item.message,context});
    const pass = Boolean(item.check(answer));
    return {result:{pass,latencyMs:roundMs(performance.now()-start),...reportAnswer(answer)},context:answer.context};
  } catch (error) {
    return {result:{pass:false,latencyMs:roundMs(performance.now()-start),status:Number.isInteger(error?.status) ? error.status : null}};
  }
}

async function burst(assistant,size,run) {
  const start = performance.now();
  const records = await Promise.all(Array.from({length:size},(_,index) =>
    attempt(assistant,actorFor(`synthetic-burst-${run}-${size}-${index}`),burstCase)));
  const wallMs = roundMs(performance.now()-start);
  const results = records.map(item => item.result);
  const overloaded = results.filter(item => item.status === 429).length;
  const partial = results.filter(item => item.partial).length;
  const verified = results.filter(item => item.pass && item.mode === 'local' && !item.partial);
  const successful = integers(verified.map(item => item.latencyMs)).sort((a,b) => a-b);
  const latencies = integers(results.map(item => item.latencyMs)).sort((a,b) => a-b);
  const expectedOverloaded = Math.max(0,size - 5);
  return {
    type:'burst',run,concurrency:size,wallMs,successful:verified.length,partial,rejected429:overloaded,
    unexpected:results.filter(item => !verified.includes(item) && item.status !== 429).length,
    expectedOverloaded,passed:verified.length === size-expectedOverloaded && overloaded === expectedOverloaded,
    successPerSecond:Math.round(100_000*verified.length/Math.max(1,wallMs))/100,
    successP50Ms:percentile(successful,0.5),successP95Ms:percentile(successful,0.95),
    allP50Ms:percentile(latencies,0.5),allP95Ms:percentile(latencies,0.95),results,
  };
}

export async function runAssistantAgentBenchmark(assistant,{selected=cases,sizes=[],repeat=1,report=console.log} = {}) {
  let checks = 0;
  let passed = 0;
  let local = 0;
  let partial = 0;
  let bursts = 0;
  let passedBursts = 0;
  for (let run = 1; run <= repeat; run++) {
    const contexts = new Map();
    const actor = actorFor(`synthetic-admin-${run}`);
    for (const item of selected) {
      const {result,context} = await attempt(assistant,actor,item,contexts.get(item.after));
      contexts.set(item.name,context);
      checks++;
      if (result.pass) passed++;
      if (result.mode === 'local') local++;
      if (result.partial) partial++;
      report({type:'case',run,name:item.name,...result});
    }
    for (const size of sizes) {
      const result = await burst(assistant,size,run);
      bursts++;
      if (result.passed) passedBursts++;
      report(result);
    }
  }
  return {type:'summary',checks,passed,local,partial,bursts,passedBursts};
}

async function graniteResidence(config) {
  try {
    const response = await fetch(config.baseUrl + '/api/ps',{signal:AbortSignal.timeout(1800),redirect:'error'});
    if (!response.ok) return {state:'unknown'};
    const {models} = await response.json();
    if (!Array.isArray(models)) return {state:'unknown'};
    const resident = models.find(entry => entry.name === model || entry.model === model);
    if (!resident) return {state:'not_loaded'};
    const mib = value => Number.isFinite(value) ? Math.round(value/1048576) : null;
    return {state:'loaded',sizeMiB:mib(resident.size),modelVramMiB:mib(resident.size_vram)};
  } catch {
    return {state:'unknown'};
  }
}

async function main() {
  const options = cli(process.argv.slice(2));
  const report = record => console.log(JSON.stringify(record));
  if (options.list) {
    report({type:'catalog',names:cases.map(item => item.name)});
    return;
  }
  let config;
  try { config = agentOllamaConfig(); } catch { throw new Error('Configuración de Ollama inválida.'); }
  if (config.model !== model) throw new Error('Este benchmark requiere el modelo local granite4:3b.');
  const {service,close} = await setupAssistantAgentFixture().catch(() => { throw new Error('No fue posible iniciar el fixture PGlite en memoria.'); });
  const initial = await graniteResidence(config);
  report({type:'environment',model,hardware:benchmarkHardware(),contextTokens:config.numCtx,initial,source:'synthetic'});
  const finish = sampleBenchmarkResources();
  try {
    const assistant = createAgentAssistant(service,{adapter:createOllamaAgentAdapter()});
    const summary = await runAssistantAgentBenchmark(assistant,{...options,report});
    report(summary);
    if (summary.passed !== summary.checks || summary.passedBursts !== summary.bursts) process.exitCode = 1;
  } finally {
    const resources = await finish();
    report({type:'resources',...resources,final:await graniteResidence(config)});
    await close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

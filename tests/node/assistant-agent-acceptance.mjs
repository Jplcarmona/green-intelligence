import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { createAgentAssistant } from '../../src/assistant/assistant-agent.mjs';
import { agentOllamaConfig, createOllamaAgentAdapter } from '../../src/assistant/assistant-agent-runtime.mjs';
import { sampleBenchmarkResources, benchmarkHardware } from './fixtures/assistant-benchmark-resources.mjs';
import { prepareAcceptanceFixture } from './assistant-agent-acceptance-fixture.mjs';
import { regression, output, verified, sep, oct, apr, may } from './assistant-agent-acceptance-spec.mjs';
import { holdout, conversation } from './assistant-agent-acceptance-holdout.mjs';
import { fresh } from './assistant-agent-acceptance-fresh.mjs';
import { finalHoldout } from './assistant-agent-acceptance-final-holdout.mjs';
import { startAcceptanceWeb } from './assistant-agent-acceptance-web.mjs';

const weights = {goal:15,tools:15,accuracy:20,delivery:20,depth:15,grounding:10,clarity:5};
const rubric = {
  goal:'Interpreta el objetivo de este turno y conserva solo la referencia aplicable.',
  tools:'Obtiene evidencia autorizada de los dominios necesarios y combina los resultados cuando corresponde.',
  accuracy:'Concilia todas las cifras, entidades, monedas, filtros, permisos y periodos exigidos.',
  delivery:'Cubre cada entregable de la pregunta o expone una ausencia comprobada en el fixture.',
  depth:'Explica la interpretación y las incertidumbres pertinentes, con análisis o acciones cuando se piden.',
  grounding:'Las referencias resuelven a evidencia válida del mismo turno y las afirmaciones analíticas tienen sustento.',
  clarity:'La respuesta principal es legible y diferencia resultados parciales o límites reales.',
};
const packs = {regression,holdout,conversation,fresh,'final-holdout':finalHoldout};
const list = value => Array.isArray(value) ? value : [];
const clamp = fraction => Math.round(fraction*1000)/1000;
const sum = values => values.reduce((total,value) => total+value,0);

function parseArgs(args) {
  const options = {pack:'all',route:'direct',ids:null,mock:false,oracleOnly:false,describe:false};
  for (const argument of args) {
    if (argument === '--mock') options.mock = true;
    else if (argument === '--oracle-only') options.oracleOnly = true;
    else if (argument === '--rubric') options.describe = true;
    else if (/^--pack=(all|regression|holdout|conversation|fresh|final-holdout)$/.test(argument)) options.pack = argument.slice(7);
    else if (/^--route=(web|direct)$/.test(argument)) options.route = argument.slice(8);
    else if (/^--ids=[RHLFU]\d{2}(?:,[RHLFU]\d{2})*$/.test(argument)) options.ids = new Set(argument.slice(6).split(','));
    else throw new Error('Usa --pack=all|regression|holdout|conversation|fresh|final-holdout, --route=direct|web, --ids=R01,R02, --rubric o --oracle-only.');
  }
  return options;
}

const emit = report => console.log(JSON.stringify(report));

function referenceIds(item) {
  if (typeof item === 'string') return [...item.matchAll(/\bE\d+\b/g)].map(([id]) => id);
  const refs = item?.evidence ?? item?.evidenceIds ?? item?.references;
  return list(refs).map(ref => typeof ref === 'object' ? ref.id : ref);
}

function evaluate(item,fixture,result,prior) {
  const answer = result.answer ?? {};
  const checked = item.checks(fixture).map(({id,criterion,passes}) => {
    let ok = false;
    try {ok = Boolean(passes(answer,prior));} catch {}
    return {id,criterion,ok};
  });
  const criterion = name => checked.filter(item => item.criterion === name);
  const ratio = (name,fallback) => {
    const items = Array.isArray(name) ? name.flatMap(criterion) : criterion(name);
    return items.length ? items.filter(item => item.ok).length/items.length : Number(fallback);
  };
  const functional = checked.length > 0 && checked.every(check => check.ok);
  const requirements = ratio(['accuracy','constraints'],functional);
  const qualified = verified(answer);
  const evidence = new Set(qualified.map(row => row.id).filter(Boolean));
  const claims = [...list(answer.research?.hypotheses),...list(answer.research?.opportunities),...list(answer.research?.recommendations)];
  const knownCitations = claims.every(entry => {
    const references = referenceIds(entry);
    return references.length > 0 && references.every(id => evidence.has(id));
  });
  const grounded = claims.length ? knownCitations : Boolean(qualified.length || functional);
  const limitations = list(answer.research?.limitations);
  const trace = answer.research?.trace;
  const readable = typeof answer.text === 'string' && answer.text.trim().length >= 12 &&
    !/^\s*[\[{]/.test(answer.text) && (!answer.research?.partial || limitations.some(line => typeof line === 'string' && line.trim()));
  const available = result.status === 200 && Boolean(output(answer));
  const sections = {
    goal:ratio('goal',functional && available),
    tools:ratio('tools',available && (qualified.length > 0 || functional)),
    accuracy:requirements,
    delivery:ratio('delivery',functional && available),
    depth:ratio('depth',functional && available),
    grounding:Number(grounded),
    clarity:Number(readable),
  };
  const points = clamp(sum(Object.entries(weights).map(([name,weight]) => weight*sections[name])));
  const critical = checked.filter(check => !check.ok && (check.criterion === 'constraints' || item.direct && check.criterion === 'accuracy'));
  return {
    id:item.id,category:item.category,latencyMs:Math.round(result.latencyMs),status:result.status,
    mode:answer.mode,partial:answer.research?.partial ?? null,points,sections,checks:checked,critical:critical.map(item => item.id),
    pass:Boolean(functional && available && grounded && readable),partialDeclared:Boolean(answer.research?.partial),
    evidence:qualified.map(item => ({tool:item.tool,facet:item.facet,rows:item.rows?.values?.length ?? 0})),
    model:list(answer.research?.metrics?.llm).map(({stage,mode,wallMs,promptTokens,generatedTokens}) =>
      ({stage,mode,wallMs:Math.round(wallMs),promptTokens,generatedTokens})),stages:result.stages,
    ...(trace ? {trace:{route:trace.route,termination:trace.termination,model:trace.model,
      chatCalls:trace.chatCalls,planning:trace.planCalls,synthesis:trace.synthesisCalls}} : {}),
  };
}

function mockAdapter() {
  return {
    async plan() {
      return {tool_calls:[{function:{name:'consultar_gold',arguments:{dataset:'sales',measures:['amount'],
        startDate:'2026-10-01',asOf:'2026-10-31',dimensions:[]}}}]};
    },
    async synthesize() { return {content:'{"hallazgos":[],"acciones":[],"hipotesis":[]}'}; },
  };
}

function verifyOracles(canonical,variant) {
  const total = canonical.oracle.compare('sales',sep,oct);
  assert.deepEqual([total.old,total.current,total.delta,total.oldCount,total.newCount],[78_000_000,63_000_000,-15_000_000,105,82]);
  const cohort = canonical.oracle.cohorts(sep,oct);
  assert.deepEqual([cohort.both,cohort.absent.length,cohort.entering.length],[65,40,17]);
  assert.deepEqual([sep[1],oct[1]].map(end => canonical.oracle.risk('churn-forecast',end,.50).above.length),[18,29]);
  assert.equal(canonical.oracle.eligible(oct[1]).length,3);
  const product = row => row.product === 'D';
  assert.deepEqual(variant.oracle.stock('D',oct[1]),{count:15,received:10,sold:36,balance:-11});
  assert.equal(variant.oracle.compare('sales',apr,may,product).pct,null);
  assert.equal(variant.oracle.compare('sales',sep,oct,product).delta,2800);
  assert.equal(variant.oracle.select('sales',...oct).filter(row => row.currency === 'USD').length,1);
  return {type:'oracles',checks:8,canonicalRows:canonical.data.sales.length,variantRows:variant.data.sales.length,source:'synthetic'};
}

async function runPack(name,items,fixture,{route,adapter}) {
  const assistant = createAgentAssistant(fixture.service,{adapter});
  const actor = {id:'acceptance-' + name,role:'admin',active:true,historyScope:''};
  const web = route === 'web' ? await startAcceptanceWeb(fixture,assistant) : null;
  const contexts = new Map();
  const results = [];
  try {
    if (web) emit({type:'web',pack:name,...web.metadata});
    for (const item of items) {
      const thread = item.thread ?? item.id;
      const previous = contexts.get(thread);
      const started = performance.now();
      let result;
      try {
        const pending = web ? web.answer(item.question,thread)
          : assistant.answer(actor,{message:item.question,context:previous?.context}).then(answer => ({status:200,answer}));
        result = await pending;
      } catch (error) {
        result = {status:Number.isInteger(error?.status) ? error.status : null};
      }
      const latencyMs = performance.now()-started;
      if (result.answer) contexts.set(thread,result.answer);
      const report = evaluate(item,fixture,{...result,latencyMs},previous);
      emit({type:'case',pack:name,...report});
      results.push({...report,direct:Boolean(item.direct)});
    }
    const security = web?.checks();
    if (security) emit({type:'security',pack:name,...security});
    return {results,security};
  } finally {
    await web?.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.describe) {
    emit({type:'rubric',weights,rubric,gates:{direct:1,explicitConstraints:1,original:1,holdout:.90,weighted:85,safety:1}});
    return;
  }
  const groups = Object.entries(packs).filter(([name]) => options.pack === name ||
    options.pack === 'all' && !['fresh','final-holdout'].includes(name));
  const selected = groups.map(([name,items]) => {
    const entries = options.ids ? new Set(items.filter(item => options.ids.has(item.id)).map(item => item.id)) : null;
    const selected = entries ? items.filter((item,index) =>
      entries.has(item.id) || item.thread && items.slice(index+1).some(next => next.thread === item.thread && entries.has(next.id))) : items;
    return [name,selected];
  }).filter(([,items]) => items.length);
  if (!selected.length && !options.oracleOnly) throw new Error('No se seleccionaron casos disponibles.');
  const canonical = await prepareAcceptanceFixture();
  let variant;
  try {
    variant = await prepareAcceptanceFixture(true);
    emit(verifyOracles(canonical,variant));
    if (options.oracleOnly) return;
    const config = options.mock ? null : agentOllamaConfig();
    if (config && config.model !== 'granite4:3b') throw new Error('Verifica que la evaluación use Granite 4 3B instalado localmente.');
    emit({type:'environment',route:options.route,model:config?.model ?? 'simulado',engine:config ? 'ollama' : 'simulated',
      contextTokens:config?.numCtx,hardware:benchmarkHardware(),source:'synthetic'});
    const adapter = options.mock ? mockAdapter() : createOllamaAgentAdapter();
    const finish = sampleBenchmarkResources();
    try {
      const completed = [];
      for (const [name,items] of selected) {
        const outcome = await runPack(name,items,name === 'regression' ? canonical : variant,{route:options.route,adapter});
        completed.push({name,...outcome});
      }
      const all = completed.flatMap(pack => pack.results);
      const direct = all.filter(item => item.direct);
      const holdoutResults = completed.find(pack => pack.name === 'holdout')?.results ?? [];
      const original = completed.find(pack => pack.name === 'regression')?.results.filter(item => item.id !== 'R10') ?? [];
      const blockers = all.flatMap(item => item.critical.map(id => ({case:item.id,check:id})));
      const average = clamp(sum(all.map(item => item.points))/all.length);
      const qualifiedCorpus = !options.mock && !options.ids && options.pack === 'all';
      const gates = {
        direct:direct.length > 0 && direct.every(item => item.pass),
        original:original.length === 9 && original.every(item => item.pass),
        holdout:holdoutResults.length === holdout.length && holdoutResults.filter(item => item.pass).length/holdout.length >= .9,
        weighted:average >= 85,
        constraints:blockers.length === 0,
        isolatedWeb:options.route === 'web' && completed.every(pack => pack.security?.crossAccount && pack.security?.unauthorized),
      };
      const automatedGatePass = qualifiedCorpus && Object.values(gates).every(Boolean);
      const freshGatePass = !options.mock && !options.ids && options.pack === 'fresh' &&
        all.length === fresh.length && all.filter(item => item.pass).length/fresh.length >= .9 &&
        gates.direct && gates.weighted && gates.constraints && gates.isolatedWeb;
      const finalHoldoutGatePass = !options.mock && !options.ids && options.pack === 'final-holdout' &&
        all.length === finalHoldout.length && all.filter(item => item.pass).length/finalHoldout.length >= .9 &&
        gates.direct && gates.weighted && gates.constraints && gates.isolatedWeb;
      emit({type:'summary',cases:all.length,passed:all.filter(item => item.pass).length,average,blockers,automatedGatePass,gates,
        ...(options.pack === 'fresh' ? {freshGatePass} : {}),
        ...(options.pack === 'final-holdout' ? {finalHoldoutGatePass} : {}),
        chatCalls:sum(all.map(item => item.trace?.chatCalls ?? 0)),scope:'synthetic-independent',
        packs:completed.map(pack => ({name:pack.name,total:pack.results.length,passed:pack.results.filter(item => item.pass).length}))});
      if (!all.every(item => item.pass) || options.route === 'web' && !gates.isolatedWeb) process.exitCode = 1;
    } finally {emit({type:'resources',...await finish()});}
  } finally {
    try {await variant?.close();} finally {await canonical.close();}
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {await main();} catch (error) {
    emit({type:'runner-error',name:error.name,message:error.message});
    process.exitCode = 1;
  }
}

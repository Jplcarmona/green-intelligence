import { canAccess } from '../core/auth.mjs';
import { goldCatalog } from './assistant-gold-analysis.mjs';
import { isGoldFollowUp, validGoldContext } from './assistant-gold-plan.mjs';
import { mayReadCustomerActivity, validCustomerActivityContext } from './assistant-customer-activity.mjs';
import { normalize } from './assistant-query.mjs';

const array = value => Array.isArray(value) ? value : [];
const bounded = (value,limit) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,limit) : '';
const safeId = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,79}$/u.test(value);
const subjectAccess = {client:'clients',product:'products'};
const subjectQuery = {client:'ficha_cliente',product:'ficha_producto'};
const idFields = {client:'client_id',product:'product_id'};
const refKey = ref => JSON.stringify([ref.tool,ref.filters]);
const subjectKey = ({kind,id,label}) => kind + ':' + normalize(id ?? label);
const permissionFor = (actor,kind) => Object.hasOwn(subjectAccess,kind) && canAccess(actor,subjectAccess[kind]);

function deduplicate(items,key,limit) {
  const included = new Set();
  return items.filter(item => {
    const value = key(item);
    if (included.has(value)) return false;
    included.add(value);
    return true;
  }).slice(0,limit);
}

function subjectsOf(items,actor) {
  return array(items).flatMap(item => {
    if (!permissionFor(actor,item?.kind)) return [];
    const label = bounded(item.label,120);
    const id = safeId(item.id) ? item.id : undefined;
    return label ? [{kind:item.kind,label,...(id ? {id} : {}),focus:item.focus === true}] : [];
  });
}

export function evidenceSubjects(item,actor) {
  const provided = array(item.entities);
  const stated = subjectsOf(provided.map(entry => ({...entry,focus:entry?.focus ?? provided.length === 1})),actor);
  const fromFilters = [];
  for (const kind of Object.keys(subjectAccess)) {
    if (!permissionFor(actor,kind)) continue;
    const filters = array(item.filters?.filters);
    const key = filters.find(filter => filter.field === idFields[kind] && filter.op === 'eq' && safeId(filter.value));
    const named = filters.find(filter => filter.field === kind && filter.op === 'eq' && typeof filter.value === 'string');
    if (key || named) fromFilters.push({kind,label:named?.value ?? key.value,id:key?.value,focus:true});
  }
  const inferred = [];
  for (const kind of Object.keys(subjectAccess)) {
    if (!permissionFor(actor,kind)) continue;
    const header = kind === 'client' ? 'cliente' : 'producto';
    const index = item.rows?.headers.findIndex(value => normalize(value) === header) ?? -1;
    if (index < 0) continue;
    const codeIndex = item.rows.headers.findIndex(value => {
      const column = normalize(value);
      return column === 'codigo' || column === 'codigo de ' + header;
    });
    const rows = item.rows.values.slice(0,5);
    const focused = item.rows.values.length === 1 || item.filters?.limit === 1;
    for (const row of rows) {
      const value = bounded(row[index],120);
      const match = /^(.*\S)\s+\(([^()]+)\)$/u.exec(value);
      const id = row[codeIndex] ?? match?.[2];
      if (value) inferred.push({kind,label:match?.[1] ?? value,id,focus:focused});
    }
  }
  return deduplicate(subjectsOf([...stated,...fromFilters,...inferred],actor),subjectKey,6);
}

export function readAgentMemory(context,actor,definitions) {
  const allowed = new Set(definitions.map(tool => tool.function.name));
  const catalog = goldCatalog(actor);
  const validRef = entry => entry?.filters && allowed.has(entry.tool) && JSON.stringify(entry).length <= 950 &&
    (entry.tool !== 'consultar_gold' || Boolean(validGoldContext({
      ...entry.filters,dimensions:entry.filters.dimensions ?? [],filters:entry.filters.filters ?? [],
    },catalog)));
  const source = context?.agent;
  const gold = validGoldContext(context?.gold,catalog);
  const activity = mayReadCustomerActivity(actor) ? validCustomerActivityContext(context?.customerActivity) : null;
  const existing = array(source?.refs);
  const refs = [...existing,...(gold ? [{tool:'consultar_gold',filters:gold}] : []),
    ...(activity ? [{tool:'consultar_actividad_clientes',filters:activity}] : [])].filter(validRef);
  const prefs = source?.preferences;
  const preferences = {...(['line','bar'].includes(prefs?.chartType) ? {chartType:prefs.chartType} : {}),
    ...(['brief','detailed'].includes(prefs?.responseStyle) ? {responseStyle:prefs.responseStyle} : {})};
  const investigations=array(source?.investigations).slice(0,3).flatMap(entry=>{
    const references=array(entry?.references).filter(validRef).slice(0,6);
    if (!references.length || references.length !== array(entry?.references).length) return [];
    const question=bounded(entry.question,220);
    if (!question) return [];
    const opportunities=array(entry.opportunities).slice(0,3).map(value=>bounded(value,280)).filter(Boolean);
    return [{question,references,opportunities}];
  });
  const turns = array(source?.turns).slice(0,4).flatMap(entry => {
    const q = bounded(entry?.q,140);
    const tools = array(entry?.tools).map(name => bounded(name,64)).filter(Boolean).slice(0,4);
    if (!q || !tools.length || tools.some(name => !allowed.has(name))) return [];
    const periods = array(entry?.periods).map(value => bounded(value,32)).filter(Boolean).slice(0,3);
    return [{q,tools,periods}];
  });
  return {refs:deduplicate(refs,refKey,16),subjects:deduplicate(subjectsOf(source?.subjects,actor),subjectKey,12),preferences,investigations,turns};
}

export function writeAgentMemory(memory,evidence,actor,definitions,asOf,investigation,question) {
  const refs = evidence.filter(item => item.complete !== false && Object.keys(item.filters ?? {}).length)
    .map(({tool,filters}) => ({tool,filters}));
  const subjects = evidence.filter(item => item.complete !== false).flatMap(item => evidenceSubjects(item,actor));
  const turnTools = [...new Set(evidence.map(item => item.tool).filter(Boolean))].slice(0,4);
  const turnEntry = question && evidence.length && turnTools.length ? [{
    q:bounded(question,140),
    tools:turnTools,
    periods:[...new Set(evidence.map(item => item.period?.start && item.period?.end ? `${item.period.start}..${item.period.end}` : item.asOf).filter(Boolean))].slice(0,3),
  }] : [];
  const candidate = readAgentMemory({agent:{
    ...memory,refs:[...refs,...memory.refs],subjects:[...subjects,...memory.subjects],
    turns:[...turnEntry,...array(memory.turns)].slice(0,4),
    investigations:investigation && refs.length && !investigation.follow ? [{
      ...investigation,references:evidence.filter(item=>item.complete !== false && Object.keys(item.filters ?? {}).length)
        .slice(0,6).map(({tool,filters,id})=>({tool,filters,id})),
    },...memory.investigations] : memory.investigations,
  }},actor,definitions);
  return candidate.refs.length || candidate.subjects.length || candidate.investigations.length || candidate.turns.length || Object.keys(candidate.preferences).length
    ? {agent:{...candidate,asOf}} : null;
}

const referenceKinds = [
  ['product',/\b(?:ese|este|aquel|dicho|mismo) producto\b|\b(?:esa|esta|dicha)(?: misma)? referencia\b/],
  ['client',/\b(?:ese|este|aquel|dicho|mismo) cliente\b|\b(?:(?:esa|esta|dicha)(?: misma)?|la misma) cuenta\b/],
];

export function referencedSubject(question,memory) {
  const text = normalize(question);
  if (/\b(?:dejemos|olvida|descarta|quita el filtro|toda la empresa)\b/.test(text)) return;
  const kind = referenceKinds.find(([,pattern]) => {
    const mention = pattern.exec(text);
    if (!mention) return false;
    const rest = text.slice(mention.index + mention[0].length).trim();
    return !rest || /^[?.,!]|^(?:al|en|durante|desde|hasta|para|con|por|este|esta|el|la|comparado|frente|hoy|ayer)\b/.test(rest)
      || /\b(?:como quedo|cuanto (?:compro|facturo|vendimos))\b/.test(text);
  })?.[0];
  if (!kind) return;
  return {kind,subject:memory.subjects.find(item => item.kind === kind && item.focus)};
}

export function boundSubjectArgs(name,args,reference) {
  if (!reference) return args;
  const {kind,subject} = reference;
  if (!subject) return {notice:'¿Qué ' + (kind === 'client' ? 'cliente' : 'producto') + ' de la conversación quieres consultar? Indica su nombre o código.'};
  if (name === subjectQuery[kind]) return {...args,query:subject.id ?? subject.label};
  if (name === 'consultar_gold' || name === 'comparar_periodos' || name === 'analizar_tendencia') {
    const field = subject.id ? idFields[kind] : kind;
    return {...args,filters:[...array(args.filters).filter(filter => ![kind,idFields[kind]].includes(filter.field)),
      {field,op:'eq',value:subject.id ?? subject.label}]};
  }
  return {notice:'La herramienta elegida no permite filtrar por ese registro de la conversación.'};
}

export function referencedBuyerGroup(question,memory) {
  if (!/\b(?:cuales|quienes)\b.*\b(?:esos|aquellos|dichos) (?:clientes|compradores)\b/.test(normalize(question))) return;
  const latest = memory.refs[0];
  if (latest?.tool === 'consultar_actividad_clientes') return {...latest,filters:{...latest.filters,count:false}};
  if (latest?.tool === 'analizar_reactivacion' && latest.filters.mode && latest.filters.mode !== 'all') return latest;
  return {ambiguous:true};
}

export function investigationReference(question,memory) {
  const text=normalize(question);
  const ordinal=/\b(primer[ao]?|segund[oa]|tercer[ao]?)\s+(?:de (?:las|los) |(?:oportunidad|estrategia|hipotesis|recomendacion|hallazgo)\b)/.exec(text)?.[1];
  const index=ordinal?.startsWith('segund') ? 1 : ordinal?.startsWith('tercer') ? 2 : ordinal ? 0 : undefined;
  const latest=memory.investigations[0];
  if (!latest) {
    const refAnchor = index === undefined && !/\boportunidad(?:es)?\b/.test(text) && memory.refs[0];
    return refAnchor
      ? { question:'Resultados de la consulta anterior', references:[refAnchor], opportunities:[], anchor:refAnchor, fromLastRef:true }
      : { missing:true };
  }
  const item=index === undefined ? undefined : latest.opportunities[index];
  const citations=item?.match(/\bE[1-8]\b/g) ?? [];
  const anchor=latest.references.find(ref=>citations.includes(ref.id)) ?? latest.references[0];
  return {...latest,item,anchor,missing:index !== undefined && !item};
}

export function memoryForModel(memory,reference,question,investigation) {
  const refs = [];
  let size = 0;
  const useRefs=question === undefined || reference || isGoldFollowUp(normalize(question)) || /^(?:¿|¡)?\s*(?:graf[ií]cal[oa]|muestra el mismo|ese |esa )/i.test(question);
  for (const ref of useRefs ? memory.refs : []) {
    const bytes = JSON.stringify(ref).length;
    if (size + bytes > 650 || refs.length >= 4) break;
    refs.push(ref);
    size += bytes;
  }
  const subject = reference?.subject;
  const turns = array(memory.turns).slice(0,3).map(({q,tools,periods}) => ({pregunta:q,herramientas:tools,periodos:periods}));
  return {...(refs.length ? {filtros_previos:refs} : {}),
    ...(turns.length ? {conversacion_reciente:turns} : {}),
    ...(investigation && !investigation.missing ? {investigacion_previa:{objetivo:investigation.question,
      referencia:investigation.item,fuentes:investigation.references.map(({tool})=>tool),vigencia:'Debe reconsultarse con permisos actuales'}} : {}),
    ...(subject ? {entidad_referida:{tipo:subject.kind === 'client' ? 'cliente' : 'producto',nombre:subject.label,
      ...(subject.id ? {codigo:subject.id} : {})}} : {})};
}

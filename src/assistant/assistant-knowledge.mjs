import { projectUrl } from '../project-paths.mjs';
import { readFile } from 'node:fs/promises';
import { canAccess } from '../core/auth.mjs';

const rules = projectUrl('docs/REGLAS_Y_ACEPTACION.md');
const guide = projectUrl('README.md');
const glossary = projectUrl('docs/CONOCIMIENTO_ASISTENTE.md');
const entries = [
  { match:/inactividad|fuga|churn/, file:guide, starts:'- **Riesgo de inactividad comercial**', access:'churn-forecast',
    label:'README · Riesgo de inactividad comercial', href:'#predictions' },
  { match:/frecuen|frio|clasifica/, file:rules, starts:'| R04 |', access:'clients',
    label:'Reglas y aceptación · R04', href:'#clients' },
  { match:/trm|moneda|conver|redonde/, file:rules, starts:'| Monedas |', access:'rates',
    introduction:'TRM significa tasa representativa del mercado. ',
    label:'Reglas y aceptación · Prueba local de monedas', href:'#sales' },
  { match:/inventario|existencia|stock/, file:rules, starts:'| Existencias |', access:'stock',
    label:'Reglas y aceptación · Existencias', href:'#stock' },
  { match:/sugeren|pedido/, file:rules, starts:'| R06 |', access:'suggestions',
    label:'Reglas y aceptación · R06', href:'#suggestions' },
  { match:/acumulad|mes|ventas/, file:rules, starts:'| R02 |', access:'dashboard',
    label:'Reglas y aceptación · R02', href:'#reports' },
];

export async function findAssistantReference(question, actor) {
  const entry = entries.find(item => item.match.test(question) && canAccess(actor, item.access));
  if (!entry) return null;
  const line = (await readFile(entry.file,'utf8')).split(/\r?\n/).find(line => line.startsWith(entry.starts));
  if (!line) return null;
  const clean = value => value.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '');
  const text = line.startsWith('|') ? clean(line.split('|')[2].trim())
    : clean(line.slice(2));
  return { text:(entry.introduction ?? '') + text, label:entry.label, href:entry.href };
}

const authorizedSections = [
  { file:rules, label:'Reglas y aceptación', start:'## Reglas empresariales', end:'## ', row:/^\| R\d+ \|/,
    permissions:{ R01:['clients','products','sales','purchases','stock'], R02:['dashboard'], R03:['clients','sales'],
      R04:['clients'], R05:['suggestions'], R06:['suggestions'], R07:['rates'], R08:['reports'] } },
  { file:rules, label:'Reglas y aceptación · Transformaciones', start:'## Decisiones provisionales', end:'## ',
    row:/^\| (?:Monedas|Inventario|Recurrencia y cantidad) \|/,
    permissions:{ Monedas:['rates'], Inventario:['stock'], 'Recurrencia y cantidad':['suggestions'] } },
  { file:guide, label:'Guía · Data Warehouse', start:'## Data Warehouse y pronóstico', end:'\nInstala las dependencias',
    access:['reports'], row:/^(?:\| `(?:bronze|silver|dw)`|Al arrancar con PostgreSQL)/ },
  { file:guide, label:'Guía · Modelos', start:'## Data Warehouse y pronóstico', end:'### Monitoreo y reentrenamiento',
    row:/^- \*\*/, permissions:{ 'Ventas por producto':['forecast'], 'Recompra a 30 días':['purchase-forecast'],
      'Riesgo de inactividad comercial':['churn-forecast'] } },
];
const authorizedTopics = new Map([
  ['Facturación confirmada y ticket promedio',['sales','reports']],
  ['Compradores, recencia y reactivación',['clients','sales']],
  ['Saldo de inventario y conteo',['stock']],
  ['Variables de recompra a 30 días',['purchase-forecast']],
  ['Variables de riesgo de inactividad comercial',['churn-forecast']],
  ['Variables y horizonte del pronóstico de ventas',['forecast']],
  ['Consultar y conciliar un informe',['reports']],
  ['Revisar una sugerencia comercial',['suggestions']],
  ['Validar el Excel consolidado',['imports']],
  ['Revisar el monitoreo de modelos',['model-monitoring']],
  ['Medir la concentración comercial',['sales','clients']],
  ['Descomponer la variación de ingresos',['sales','clients']],
  ['Conciliar compras ventas y saldos',['stock','sales','purchases','products']],
  ['Priorizar contactos con recompra',['clients','sales','purchase-forecast']],
]);

const paragraphs = new Map();
const normalize = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
const words = value => normalize(value).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const stop = new Set(['que','del','las','los','una','por','para','esta','este','con','como','cual','cuales','segun','dice','define','dime',
  'guia','significa','documentacion','documentado','explica','pasos','puedo']);
const aliases = { fuga:['inactividad','umbral'], trm:['tasa','moneda'], stock:['inventario','existencia','saldo'],
  gold:['dw','hecho','analitico'], warehouse:['bronze','silver','dw','esquema'], glosario:['regla','criterio'],
  insumos:['variables','caracteristicas'], features:['variables','caracteristicas'], recaida:['inactividad','ciclo'],
  regreso:['reactivacion','compradores'], ausentes:['retencion','reactivacion'], carga:['importacion','excel'],
  imprimir:['informe','dialogo'], probabilidad:['estimacion','pronostico'],
  dependencia:['concentracion','participacion'], pareto:['concentracion','cuota'],
  ticket:['importe','promedio'], shapley:['descomposicion','aporte'],
  quiebre:['saldo','inventario','conteo'], rezago:['recencia','intervalo'] };
const plain = line => line.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[*`]/g,'');

async function sections(file) {
  if (!paragraphs.has(file)) {
    const content = readFile(file,'utf8').catch(error => { paragraphs.delete(file); throw error; });
    paragraphs.set(file,content);
  }
  return paragraphs.get(file);
}

export function mayReadAgentKnowledge(actor) {
  return authorizedSections.some(entry => entry.access?.every(resource => canAccess(actor,resource))
    || Object.values(entry.permissions ?? {}).some(resources => resources.every(resource => canAccess(actor,resource))))
    || [...authorizedTopics.values()].some(resources => resources.every(resource => canAccess(actor,resource)));
}

async function glossaryPassages(actor) {
  if (![...authorizedTopics.values()].some(resources => resources.every(resource => canAccess(actor,resource)))) return [];
  const content = await sections(glossary);
  return content.split(/^## /m).slice(1).flatMap(section => {
    const [heading,...lines] = section.split(/\r?\n/);
    if (!authorizedTopics.get(heading.trim())?.every(resource => canAccess(actor,resource))) return [];
    return lines.join('\n').trim().split(/\n{2,}/).filter(text => text && !text.startsWith('Las reglas de origen'))
      .map(text => ({label:'Glosario y procedimientos · ' + heading.trim(),title:heading.trim(),text:plain(text).replace(/\s+/g,' ')}));
  });
}

export async function retrieveAgentKnowledge(query,actor) {
  const tokens = [...new Set(words(query).filter(word => !stop.has(word)))].slice(0,18);
  const search = [...new Set([...tokens,...tokens.flatMap(word => aliases[word] ?? [])])];
  if (!search.length) return [];
  const candidates = await Promise.all(authorizedSections.map(async entry => {
    if (entry.access && !entry.access.every(resource => canAccess(actor,resource))) return [];
    if (entry.permissions && !Object.values(entry.permissions).some(resources => resources.every(resource => canAccess(actor,resource)))) return [];
    const content = await sections(entry.file);
    const start = content.indexOf(entry.start);
    if (start < 0) return [];
    const end = entry.end && content.indexOf(entry.end,start + entry.start.length);
    return content.slice(start,end > 0 ? end : undefined).split(/\r?\n/).filter(line => entry.row.test(line)).flatMap(line => {
      const key = line.startsWith('|') ? line.split('|')[1].trim() : line.match(/^- \*\*(.+?)\*\*/)?.[1];
      if (entry.permissions && !entry.permissions[key]?.every(resource => canAccess(actor,resource))) return [];
      const text = plain(line.startsWith('|') ? line.split('|').slice(1,-1).map(part => part.trim()).join(' — ') : line.replace(/^- /,''));
      return [{label:entry.label,title:key ?? '',text}];
    });
  }));
  const passages = [...candidates.flat(),...await glossaryPassages(actor)];
  const ranked = passages.map(({label,title,text}) => {
    const terms = new Set(words(text));
    const headings = new Set(words(title));
    const matches = (set,word) => set.has(word) || word.length > 5 && [...set].some(term => term.startsWith(word) || word.startsWith(term) && term.length > 5);
    const score = search.reduce((total,word) => total + (matches(terms,word) ? (tokens.includes(word) ? 3 : 1) : 0)
      + (matches(headings,word) ? (tokens.includes(word) ? 3 : 1) : 0),0);
    return {label,text:text.slice(0,750),score};
  }).filter(item => item.score >= 3).sort((a,b) => b.score - a.score);
  return ranked.slice(0,4).map(({label,text}) => ({label,text}));
}

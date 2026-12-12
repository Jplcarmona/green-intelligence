import { projectUrl } from '../project-paths.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { dimensions, metrics, periods } from './assistant-query.mjs';

const kinds = ['sales', 'purchases', 'client', 'product', 'stock', 'suggestions', 'directory', 'unknown'];
const querySchema = {
  type:'object',
  properties:{
    kind:{ type:'string', enum:kinds },
    period:{ type:'string', enum:periods },
    compare:{ type:'boolean' },
    query:{ type:'string' },
    city:{ type:'string' },
    groupBy:{ type:'string', enum:dimensions },
    metric:{ type:'string', enum:metrics },
    limit:{ type:'integer', minimum:1, maximum:50 },
    order:{ type:'string', enum:['asc','desc'] },
    entity:{ type:'string', enum:['clients','products'] },
    active:{ type:'boolean' },
  },
  required:['kind'],
  additionalProperties:false,
};
export const semanticDatasets = ['sales','purchases','customers','products','stock','forecast','risk','suggestions'];
const interpretationKinds = ['capabilities','social','out_of_scope','business','clarify'];
const interpretationSchema = {
  type:'object',
  properties:{
    intent:{ type:'string', enum:interpretationKinds },
    dataset:{ type:'string', enum:[...semanticDatasets,'unknown'] },
  },
  required:['intent'],
  additionalProperties:false,
};
const interpretationPrompt = [
  'Clasifica en JSON. capabilities: uso del asistente. social: cortesía. clarify: petición incompleta. out_of_scope: tema externo a Green Services.',
  'business: pide datos de Green Services. dataset: sales ventas, purchases compras, customers clientes, products productos, stock existencias, forecast previsión, risk recompra/inactividad, suggestions propuestas. Omite dataset si no es claro.',
  '«¿Qué tanto colocamos en el mercado este trimestre?» → {"intent":"business","dataset":"sales"}. «¿Por qué brilla el Sol?» → {"intent":"out_of_scope"}.',
].join('\n');
const activityModes = ['recency','period','never'];
const activitySchema = {
  type:'object', properties:{mode:{type:'string',enum:[...activityModes,'other']}},
  required:['mode'], additionalProperties:false,
};
const activityPrompt = [
  'Clasifica la consulta. Devuelve solo JSON con mode.',
  'recency: ordenar clientes por tiempo sin actividad, o priorizar cuentas para retomarlas, recontactarlas o reactivarlas.',
  'period: encontrar clientes sin compras durante un intervalo concreto. never: clientes que nunca compraron.',
  'other: cualquier otro cálculo, una modificación o un pronóstico.',
  '«¿A qué cuentas comerciales deberíamos volver a contactar?» → {"mode":"recency"}.',
].join('\n');
const goldPlanPrompt = 'Convierte la pregunta en un plan JSON para el catálogo autorizado de Green Intelligence. '
  + 'Elige dataset según lo que se quiere medir. Elige measures para los indicadores y dimensions para los grupos de la respuesta, aunque se describan con otras palabras. '
  + 'En dimensions escribe solo las características pedidas por el usuario. Las relaciones se aplican automáticamente. '
  + 'Usa filters [] salvo que se pida un valor concreto para filtrar. '
  + 'La aplicación aplica el periodo. Por ejemplo, durante octubre indica el periodo, y solo se añade month a dimensions si se piden filas mes a mes. '
  + 'Cuando se pide cuánto se vendió o compró sin otra medida, usa amount. Usa limit y orderBy solo si se solicita una selección u orden. '
  + 'Respeta los indicadores, grupos y filtros de la pregunta y del contexto aplicable. Usa valores de filtro mencionados. Usa dataset unknown si faltan los datos o la relación.';
const queryPlanPrompt = 'Planea una consulta de Green Intelligence. Usa JSON y herramientas disponibles. '
  + 'sales: ventas, facturación y rankings de clientes/productos/ciudades. purchases: adquisiciones confirmadas a proveedores. '
  + 'client: un cliente específico. product: pronóstico de un producto. stock: existencias. suggestions: pedidos sugeridos. '
  + 'directory: cuántos clientes o productos hay en el catálogo. '
  + 'Agrupa por la entidad del ranking en groupBy; limit es el top N. metric: amount importe, units volumen, count transacciones, average ticket promedio, profit ganancia. '
  + 'query solo es un nombre o código literal. city solo una ciudad solicitada. Conserva filtros en seguimientos. '
  + 'unknown: consulta fuera del alcance. Omite campos no solicitados.';
const cacheTtl = 120_000;
const cacheLimit = 96;

function goldSchema(catalog) {
  const ids = key => [...new Set(catalog.flatMap(dataset => dataset[key]))];
  const value = allowed => ({ type:'string', enum:allowed });
  const list = (key,count,minimum = 0) => ({ type:'array', items:value(ids(key)), minItems:minimum, maxItems:count });
  const fields = {
    dataset:value([...catalog.map(dataset => dataset.dataset),'unknown']),
    measures:list('measures',3,1),
    dimensions:list('dimensions',3),
  };
  const filterFields = [...new Set(catalog.flatMap(dataset => dataset.filters.map(([field]) => field)))];
  if (filterFields.length) {
    const operators = [...new Set(catalog.flatMap(dataset => dataset.filters.flatMap(([,ops]) => ops)))];
    fields.filters = { type:'array', maxItems:8, items:{
        type:'object',
        properties:{ field:value(filterFields), op:value(operators),
          value:{ anyOf:[{ type:'string' },{ type:'number' },{ type:'boolean' }] } },
        required:['field','op','value'], additionalProperties:false,
    } };
  }
  fields.orderBy = value([...new Set([...ids('measures'),...ids('dimensions')])]);
  fields.order = value(['asc','desc']);
  fields.limit = { type:'integer', minimum:1, maximum:50 };
  return { type:'object', properties:fields, required:['dataset','measures'], additionalProperties:false };
}

function goldCatalogPrompt(catalog) {
  return catalog.map(dataset => {
    const fields = ids => ids.map(id => `${id} (${dataset.labels[id]})`).join(', ');
    return `${dataset.dataset} — ${dataset.label}\nMedidas: ${fields(dataset.measures)}\nDesgloses: ${fields(dataset.dimensions) || 'ninguno'}\n`
      + `Filtros: ${dataset.filters.map(([field]) => field).join(', ')}.`;
  }).join('\n');
}

function goldExamples(catalog) {
  const sales = catalog.find(dataset => dataset.dataset === 'sales');
  const examples = [];
  if (sales) {
    examples.push('«Total facturado el trimestre pasado» → {"dataset":"sales","measures":["amount"],"dimensions":[],"filters":[]}');
    if (sales.dimensions.includes('city')) {
      examples.push('«¿Cuánto se facturó según la localidad de los compradores?» → {"dataset":"sales","measures":["amount"],"dimensions":["city"],"filters":[]}');
    }
  }
  if (catalog.some(dataset => dataset.dataset === 'purchases')) {
    examples.push('«¿Cuánto registramos en compras a proveedores el mes pasado?» → {"dataset":"purchases","measures":["amount"],"dimensions":[],"filters":[]}');
  }
  return examples.length ? '\nEjemplos:\n' + examples.join('\n') : '';
}

export function localPlanner({ engine, baseUrl, model, apiKey } = {}) {
  if (!['ollama', 'llama'].includes(engine)) return null;
  const endpoint = new URL(baseUrl || (engine === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:3211'));
  if (endpoint.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)
      || endpoint.username || endpoint.password) throw new Error('El motor del asistente requiere una dirección HTTP local.');
  const ollama = engine === 'ollama';
  const url = new URL(ollama ? '/api/chat' : '/v1/chat/completions', endpoint);
  const modelName = model || (ollama ? 'qwen2.5:0.5b' : 'green-instruct');
  const cache = new Map();
  let pending;
  let retryAfter = 0;

  async function request({ message, context, summary, available, catalog, interpret, customerActivity }) {
    try {
      const format = customerActivity ? activitySchema : interpret ? interpretationSchema : catalog ? goldSchema(catalog) : { ...querySchema, properties:{ ...querySchema.properties,
        kind:{ ...querySchema.properties.kind, enum:kinds.filter(kind => kind === 'unknown' || available.includes(kind)) } } };
      let systemPrompt = customerActivity ? activityPrompt : interpretationPrompt;
      let userPrompt = message;
      if (!interpret && catalog) {
        systemPrompt = goldPlanPrompt + '\n' + goldCatalogPrompt(catalog) + goldExamples(catalog);
        if (context || summary) userPrompt = JSON.stringify({ question:message, prior:context ?? undefined, interpretation:summary });
      } else if (!interpret) {
        systemPrompt = queryPlanPrompt;
        userPrompt = JSON.stringify({ question:message, context, tools:available });
      }
      const messages = [{ role:'system', content:systemPrompt }, { role:'user', content:userPrompt }];
      const budget = customerActivity ? 36 : interpret ? 48 : catalog ? 230 : 160;
      const body = ollama
        ? { model:modelName, messages, stream:false, format, think:false, options:{ temperature:0, num_predict:budget } }
        : { model:modelName, messages, stream:false, response_format:{ type:'json_schema', schema:format },
          temperature:0, max_tokens:budget };
      const response = await fetch(url, {
        method:'POST', redirect:'error',
        headers:{ 'Content-Type':'application/json', ...(apiKey ? { Authorization:'Bearer ' + apiKey } : {}) },
        body:JSON.stringify(body), signal:AbortSignal.timeout(interpret ? 7500 : 12000),
      });
      if (!response.ok) throw new Error('Motor local no disponible.');
      const data = await response.json();
      const content = ollama ? data.message?.content : data.choices?.[0]?.message?.content;
      let result;
      try {
        result = JSON.parse(content);
      } catch {
        return null;
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
      if (customerActivity) {
        return activityModes.includes(result.mode) ? {intent:'business',dataset:'customer_activity',activityMode:result.mode} : null;
      }
      if (interpret) {
        if (!interpretationKinds.includes(result.intent)) return null;
        const dataset = result.intent === 'business' && semanticDatasets.includes(result.dataset) ? result.dataset : undefined;
        return { intent:result.intent, ...(dataset ? { dataset } : {}) };
      }
      const accepted = catalog ? Array.isArray(result.measures) && catalog.some(dataset => dataset.dataset === result.dataset)
        : kinds.includes(result.kind) && result.kind !== 'unknown' && available.includes(result.kind);
      if (!accepted) return null;
      return Object.fromEntries(Object.keys(format.properties).filter(key => Object.hasOwn(result,key)).map(key => [key,result[key]]));
    } catch {
      retryAfter = Date.now() + 5000;
      return null;
    }
  }

  return async ({ message, context, summary, available = [], catalog, general = false, interpret = false, customerActivity = false }) => {
    if (general) return null;
    const permitted = available.filter(kind => kinds.includes(kind) && kind !== 'unknown');
    if (!interpret && !(catalog ? catalog.length : permitted.length)) return null;
    const input = { message, context, summary, available:permitted, catalog, interpret, customerActivity:interpret && customerActivity };
    const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      if (cached.expires > Date.now()) {
        cache.set(key,cached);
        return structuredClone(cached.value);
      }
    }
    if (pending?.key === key) return structuredClone(await pending.work);
    if (pending || retryAfter > Date.now()) return null;

    const work = request(input);
    pending = { key, work };
    try {
      const result = await work;
      if (result) {
        if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value);
        cache.set(key,{ value:result, expires:Date.now() + cacheTtl });
      }
      return structuredClone(result);
    } finally {
      pending = undefined;
    }
  };
}
export async function startBundledPlanner({explicit = false} = {}) {
  if (process.platform !== 'win32' || (!explicit && process.env.GREEN_ASSISTANT_ENGINE)) return;
  const root = projectUrl('.local/assistant-runtime/');
  const executable = fileURLToPath(new URL('bin/llama-server.exe',root));
  const defaultWeights = fileURLToPath(new URL('qwen2.5-0.5b-instruct-q4_k_m.gguf',root));
  const preferredWeights = fileURLToPath(new URL('qwen2.5-1.5b-instruct-q4_k_m.gguf',root));
  const keyPath = fileURLToPath(new URL('api-key.txt',root));
  try {
    await access(executable);
    const weights = await access(preferredWeights).then(() => preferredWeights, () => defaultWeights);
    await access(weights);
    await writeFile(keyPath, randomBytes(32).toString('hex'), { flag:'wx', mode:0o600 })
      .catch(error => { if (error.code !== 'EEXIST') throw error; });
    const apiKey = (await readFile(keyPath,'utf8')).trim();
    const baseUrl = 'http://127.0.0.1:3211';
    const config = { engine:'llama', baseUrl, model:'green-instruct', apiKey };
    const probe = async () => {
      try {
        const result = await fetch(baseUrl + '/v1/models', { signal:AbortSignal.timeout(700), redirect:'error',
          headers:{ Authorization:'Bearer ' + apiKey } });
        if (!result.ok) return false;
        const models = (await result.json()).data;
        return Array.isArray(models) && models.some(model => model.id === config.model);
      } catch {
        return null;
      }
    };
    const existing = await probe();
    if (existing) return localPlanner(config);
    if (existing === false) return;

    const child = spawn(executable, ['-m',weights,'--alias',config.model,'--host','127.0.0.1','--port','3211',
      '--parallel','1','--ctx-size','2048','--threads','3','--n-gpu-layers','0','--no-ui','--api-key-file',keyPath],
    { cwd:fileURLToPath(root), windowsHide:true, detached:true, stdio:'ignore' });
    let failed = false;
    child.once('error', () => { failed = true; });
    child.unref();
    for (let attempt = 0; attempt < 16 && !failed && child.exitCode === null; attempt += 1) {
      await delay(400);
      if (await probe()) return localPlanner(config);
    }
  } catch {
    return;
  }
}

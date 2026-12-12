const localHosts = new Set(['127.0.0.1','localhost','[::1]']);
const planLimits = [[36_000,320],[28_000,500],[36_000,720]];
const synthesisLimits = [[8_000,140],[18_000,310],[18_000,520]];
const capacity = 4;
const waiting = [];
let running = false;

const errorMessages = {
  invalid_config:'La configuración local de Ollama no es válida.',
  invalid_request:'La solicitud al modelo excede los límites o tiene un formato inválido.',
  unavailable:'Ollama no está disponible.',
  timeout:'Ollama alcanzó el límite de tiempo.',
  cancelled:'Se canceló la solicitud a Ollama.',
  model_missing:'El modelo configurado no está instalado.',
  unsupported_tools:'El modelo no admite herramientas nativas.',
  invalid_response:'Ollama devolvió una respuesta inválida.',
  context_exhausted:'El contexto del modelo alcanzó su límite.',
  truncated:'El modelo agotó el presupuesto de generación.',
  busy:'El motor local alcanzó su capacidad de inferencia.',
};

class OllamaAgentError extends Error {
  constructor(code, metrics) {
    super(errorMessages[code]);
    this.name = 'OllamaAgentError';
    this.code = code;
    if (metrics) this.metrics = metrics;
  }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const roleNames = new Set(['system','user','assistant','tool']);
const toolName = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const maxTools = 24;
const maxToolCalls = 8;
const maxBodyBytes = 96_000;
const maxReplyBytes = 192_000;
const capabilityTimeout = 1_500;
const capabilityTtl = 300_000;
const responseSchema = {
  type:'object',additionalProperties:false,required:['respuesta'],
  properties:{respuesta:{type:'string',minLength:1}},
};

export function agentOllamaConfig(env = process.env) {
  let url;
  try {
    url = new URL(env.GREEN_ASSISTANT_URL || 'http://127.0.0.1:11434');
  } catch {
    throw new OllamaAgentError('invalid_config');
  }
  const engine = env.GREEN_ASSISTANT_ENGINE || 'ollama';
  const model = env.GREEN_ASSISTANT_MODEL || 'granite4:3b';
  const numCtx = Number(env.GREEN_ASSISTANT_CONTEXT || 4096);
  const keepAlive = env.GREEN_ASSISTANT_KEEP_ALIVE || '30m';
  if (engine !== 'ollama' || url.protocol !== 'http:' || !localHosts.has(url.hostname)
      || url.username || url.password || url.search || url.hash
      || !['/','/api/chat'].includes(url.pathname) || typeof model !== 'string'
      || !/^[a-zA-Z0-9][\w./:-]{0,127}$/.test(model) || /[:/-]cloud(?:$|[:/])/i.test(model)
      || !Number.isInteger(numCtx) || numCtx < 512 || numCtx > 32_768
      || !/^(?:0|-1|(?:\d+(?:ms|s|m|h))+)$/.test(keepAlive)) {
    throw new OllamaAgentError('invalid_config');
  }
  return {baseUrl:url.origin,model,numCtx,keepAlive};
}

function abortError(signal) {
  return new OllamaAgentError(signal?.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
}

// The local GPU handles one generation at a time. Queued requests can expire or cancel independently.
function runInference(work, signal) {
  if (signal.aborted) return Promise.reject(abortError(signal));
  if (waiting.length >= capacity) return Promise.reject(new OllamaAgentError('busy'));
  return new Promise((resolve,reject) => {
    const onAbort = () => {
      const position = waiting.indexOf(entry);
      if (position !== -1) waiting.splice(position,1);
      reject(abortError(signal));
    };
    const entry = async () => {
      signal.removeEventListener('abort',onAbort);
      try {
        if (signal.aborted) throw abortError(signal);
        resolve(await work());
      } catch (error) {
        reject(error);
      } finally {
        running = false;
        startNext();
      }
    };
    waiting.push(entry);
    signal.addEventListener('abort',onAbort,{once:true});
    startNext();
  });
}

function startNext() {
  if (running || !waiting.length) return;
  running = true;
  void waiting.shift()();
}

async function ollamaPost(url, payload, signal, attempt) {
  let body;
  try {
    body = JSON.stringify(payload);
  } catch {
    throw new OllamaAgentError('invalid_request');
  }
  if (Buffer.byteLength(body) > maxBodyBytes) throw new OllamaAgentError('invalid_request');
  try {
    signal.throwIfAborted();
    attempt?.();
    return await fetch(url,{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body,signal,
    });
  } catch {
    throw signal.aborted ? abortError(signal) : new OllamaAgentError('unavailable');
  }
}

async function readResult(response, signal) {
  try {
    const reader = response.body?.getReader();
    if (!reader) throw new OllamaAgentError('invalid_response');
    const chunks = [];
    let bytes = 0;
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxReplyBytes) {
          await reader.cancel();
          throw new OllamaAgentError('invalid_response');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));
  } catch {
    if (signal.aborted) throw abortError(signal);
    if (response.ok) throw new OllamaAgentError('invalid_response');
    return undefined;
  }
}

function throwHttpError(status, payload) {
  const cause = typeof payload?.error === 'string' ? payload.error : '';
  if (status === 404 && /model|modelo/i.test(cause)) throw new OllamaAgentError('model_missing');
  if (/does not support tools|does not support tool calling|tools are not supported/i.test(cause)) {
    throw new OllamaAgentError('unsupported_tools');
  }
  if (/context (?:length|window)|input too long/i.test(cause)) throw new OllamaAgentError('context_exhausted');
  if (status === 429 || status === 503) throw new OllamaAgentError('busy');
  throw new OllamaAgentError('unavailable');
}

function normalizeToolCalls(calls = []) {
  if (!Array.isArray(calls) || calls.length > maxToolCalls) throw new OllamaAgentError('invalid_response');
  return calls.map(call => {
    const { name, arguments:args } = call?.function ?? {};
    if (typeof name !== 'string' || !toolName.test(name) || !record(args)) {
      throw new OllamaAgentError('invalid_response');
    }
    return {function:{name,arguments:args}};
  });
}

function jsonObject(value) {
  try {
    const trimmed = typeof value === 'string' ? value.trim() : value;
    const unwrapped = typeof trimmed === 'string'
      ? trimmed.replace(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i,'$1').trim()
      : trimmed;
    const data = JSON.parse(unwrapped);
    if (record(data)) return data;
  } catch {
    // Malformed model output is handled like any other invalid response.
  }
  throw new OllamaAgentError('invalid_response');
}

function allowsNull(schema) {
  return schema?.type === 'null' || (Array.isArray(schema?.anyOf) && schema.anyOf.some(allowsNull));
}

function invalidResponse(reason) {
  return Object.assign(new OllamaAgentError('invalid_response'), { reason });
}

function schemaMismatchKeys(value, schema) {
  if (!record(value) || schema?.type !== 'object' || !record(schema.properties)) return 'root';
  const keys = [];
  for (const req of schema.required ?? []) {
    if (!Object.hasOwn(value,req)) keys.push('missing:' + req);
  }
  for (const [key,item] of Object.entries(value)) {
    if (!Object.hasOwn(schema.properties,key)) {
      if (schema.additionalProperties === false) keys.push('extra:' + key);
    } else if (!matchesSchema(item,schema.properties[key])) {
      keys.push(key);
    }
  }
  return keys.slice(0,5).join(',') || 'schema';
}

function stripNullOptionals(value, schema) {
  if (schema?.type === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  if ((schema?.type === 'integer' || schema?.type === 'number') && typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  }
  if (schema?.type === 'string' && typeof value === 'string' && schema.maxLength && !schema.pattern && !schema.enum) {
    return value.length > schema.maxLength ? value.slice(0,schema.maxLength) : value;
  }
  if (Array.isArray(value)) {
    const mapped = schema?.items ? value.map(item => stripNullOptionals(item,schema.items)) : value;
    if (!schema?.uniqueItems) return mapped;
    const seen = new Set();
    return mapped.filter(item => {
      const key = JSON.stringify(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (!record(value) || !record(schema?.properties)) return value;
  const required = new Set(schema.required ?? []);
  const cleaned = {};
  for (const [key,item] of Object.entries(value)) {
    const propSchema = schema.properties[key];
    const emptyInvalid = item === '' && propSchema && ((propSchema.minLength ?? 0) > 0 || propSchema.pattern || propSchema.enum
      || (propSchema.type && propSchema.type !== 'string'));
    if ((item === null || item === undefined || emptyInvalid) && !required.has(key) && !allowsNull(propSchema)) continue;
    cleaned[key] = propSchema ? stripNullOptionals(item,propSchema) : item;
  }
  return cleaned;
}

// The response contract uses the subset of JSON Schema declared by the agent's output schemas.
function matchesSchema(value, schema) {
  if (schema.anyOf) return schema.anyOf.some(option => matchesSchema(value,option));
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'object') {
    return record(value) && (schema.required ?? []).every(key => Object.hasOwn(value,key))
      && Object.entries(value).every(([key,item]) => Object.hasOwn(schema.properties ?? {},key)
        ? matchesSchema(item,schema.properties[key]) : schema.additionalProperties !== false);
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.length >= (schema.minItems ?? 0)
      && value.length <= (schema.maxItems ?? Infinity)
      && (!schema.items || value.every(item => matchesSchema(item,schema.items)));
  }
  if (schema.type === 'string') {
    return typeof value === 'string' && value.length >= (schema.minLength ?? 0)
      && value.length <= (schema.maxLength ?? Infinity) && (!schema.pattern || new RegExp(schema.pattern).test(value));
  }
  if (schema.type === 'integer' && !Number.isInteger(value)) return false;
  if (schema.type === 'integer' || schema.type === 'number') {
    return Number.isFinite(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  }
  if (schema.type === 'boolean') return typeof value === 'boolean';
  return schema.type === undefined;
}

function fallbackMessages(messages,tools) {
  const instruction = 'Entrega solamente el objeto JSON del esquema. Las herramientas disponibles y sus argumentos son '
    + JSON.stringify(tools.map(tool => tool.function))
    + '. Propón las consultas necesarias en tool_calls usando la forma {"function":{"name":"...","arguments":{}}}. '
    + 'Si no hace falta consultar una herramienta, usa tool_calls vacío y escribe la respuesta en content.';
  const [first,...remaining] = messages;
  const system = first.role === 'system' ? first.content + '\n' + instruction : instruction;
  const dialogue = first.role === 'system' ? remaining : messages;
  return [{role:'system',content:system},...dialogue.map(message => {
    if (message.role === 'tool') {
      return {role:'user',content:JSON.stringify({resultado_herramienta:message.tool_name,datos:message.content})};
    }
    if (message.role === 'assistant' && message.tool_calls?.length) {
      return {role:'assistant',content:JSON.stringify({content:message.content,tool_calls:message.tool_calls})};
    }
    return message;
  })];
}

function fallbackSchema(tools) {
  return {
    type:'object',additionalProperties:false,required:['content','tool_calls'],
    properties:{
      content:{type:'string'},
      tool_calls:{type:'array',maxItems:maxToolCalls,items:{
        type:'object',additionalProperties:false,required:['function'],properties:{function:{
          type:'object',additionalProperties:false,required:['name','arguments'],properties:{
            name:{type:'string',enum:tools.map(tool => tool.function.name)},
            arguments:{type:'object',additionalProperties:true},
          },
        }},
      }},
    },
  };
}

function outputMetrics(result, started, stage, mode) {
  const milliseconds = value => Number.isFinite(value) && value >= 0 ? value / 1e6 : undefined;
  const tokens = value => Number.isInteger(value) && value >= 0 ? value : undefined;
  return {
    stage,mode,wallMs:performance.now() - started,
    totalMs:milliseconds(result.total_duration),loadMs:milliseconds(result.load_duration),
    promptMs:milliseconds(result.prompt_eval_duration),generationMs:milliseconds(result.eval_duration),
    promptTokens:tokens(result.prompt_eval_count),generatedTokens:tokens(result.eval_count),
  };
}

export function createOllamaAgentAdapter(env = process.env, { autoDiscoverModel = false } = {}) {
  let config;
  let configError;
  try {
    config = agentOllamaConfig(env);
  } catch (error) {
    configError = error;
  }
  let capabilities;
  let activeModel = config?.model;

  const modelPriority = name => {
    if (/^granite4/i.test(name)) return 0;
    if (/^qwen(?:3|2\.5)/i.test(name)) return 1;
    if (/^llama3/i.test(name)) return 2;
    if (/^(?:mistral|ministral|gemma)/i.test(name)) return 3;
    return 4;
  };

  async function probeModel(modelName, probeSignal) {
    const response = await ollamaPost(config.baseUrl + '/api/show',{model:modelName},probeSignal);
    const result = await readResult(response,probeSignal);
    if (!response.ok) throwHttpError(response.status,result);
    if (!record(result)) throw new OllamaAgentError('invalid_response');
    if (result?.remote_host || result?.remote_model || result?.details?.remote_host || result?.details?.remote_model) {
      return {remote:true,until:Date.now() + capabilityTtl};
    }
    const declared = Array.isArray(result.capabilities) ? result.capabilities : undefined;
    if (declared && !declared.includes('completion') && !declared.includes('tools')) {
      throw new OllamaAgentError('invalid_config');
    }
    // When older Ollama versions only return local model metadata, try native tools once.
    return {tools:declared?.includes('tools'),until:Date.now() + capabilityTtl};
  }

  async function discoverLocalModel(probeSignal) {
    let tagsResponse;
    try {
      probeSignal.throwIfAborted();
      tagsResponse = await fetch(config.baseUrl + '/api/tags',{method:'GET',redirect:'error',signal:probeSignal});
    } catch (error) {
      if (probeSignal.aborted) throw abortError(probeSignal);
      throw new OllamaAgentError('unavailable');
    }
    if (!tagsResponse.ok) throw new OllamaAgentError('model_missing');
    const payload = await readResult(tagsResponse,probeSignal).catch(() => undefined);
    const candidates = (Array.isArray(payload?.models) ? payload.models : [])
      .filter(entry => {
        const name = entry?.name ?? entry?.model;
        return typeof name === 'string' && name !== activeModel
          && /^[a-zA-Z0-9][\w./:-]{0,127}$/.test(name)
          && !/[:/-]cloud(?:$|[:/])/i.test(name)
          && !/embed|bge-|nomic-embed|mxbai-embed|snowflake-arctic-embed/i.test(name)
          && !entry?.remote_host && !entry?.remote_model;
      })
      .map(entry => ({name:entry.name ?? entry.model,size:Number(entry.size) || Infinity}))
      .sort((a,b) => modelPriority(a.name) - modelPriority(b.name) || a.size - b.size)
      .slice(0,3);

    for (const candidate of candidates) {
      try {
        const probed = await probeModel(candidate.name,probeSignal);
        if (probed?.remote) continue;
        activeModel = candidate.name;
        capabilities = {...probed,until:Date.now() + capabilityTtl};
        if (!process.env.NODE_TEST_CONTEXT) {
          console.error(`[assistant-provider] ollama (${config.model}) no instalado; usando modelo local disponible: ${activeModel}`);
        }
        return capabilities;
      } catch (error) {
        if (probeSignal.aborted) throw abortError(probeSignal);
        if (error?.code === 'unavailable') throw error;
      }
    }
    if (!process.env.NODE_TEST_CONTEXT) {
      console.error(`[assistant-provider] ollama (${config.baseUrl}) sin modelos locales disponibles (esperado: ${config.model}). Ejecuta "ollama pull ${config.model}" o revisa OLLAMA_MODELS.`);
    }
    throw new OllamaAgentError('model_missing');
  }

  async function detectCapabilities(signal) {
    if (capabilities?.until > Date.now()) return capabilities;
    const probeSignal = AbortSignal.any([signal,AbortSignal.timeout(capabilityTimeout)]);
    try {
      capabilities = await probeModel(activeModel,probeSignal);
      return capabilities;
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      if (error?.code === 'model_missing' && autoDiscoverModel) {
        return discoverLocalModel(probeSignal);
      }
      throw error;
    }
  }

  async function chat({ messages, tools, format, numPredict, signal, stage, mode, started, tracker }) {
    const modelName = activeModel;
    const response = await ollamaPost(config.baseUrl + '/api/chat',{
      model:modelName,messages,stream:false,think:false,keep_alive:config.keepAlive,
      options:{num_ctx:config.numCtx,num_predict:numPredict,temperature:0},
      ...(tools?.length ? {tools} : {}),...(format ? {format} : {}),
    },signal,()=>{
      tracker.calls += 1;
      tracker.onChat?.({stage,mode,model:modelName});
    });
    const result = await readResult(response,signal);
    if (!response.ok) {
      try {
        throwHttpError(response.status,result);
      } catch (httpError) {
        if (httpError?.code === 'model_missing') {
          capabilities = undefined;
          activeModel = config.model;
        }
        throw httpError;
      }
    }
    if (!record(result)) throw new OllamaAgentError('invalid_response');
    const metrics = {...outputMetrics(result,started,stage,mode),model:modelName,chatCalls:tracker.calls,retries:Math.max(0,tracker.calls-1)};
    if (result.done_reason === 'length' || result.done === false) throw new OllamaAgentError('truncated',metrics);
    if (metrics.promptTokens >= config.numCtx - 8) throw new OllamaAgentError('context_exhausted',metrics);
    const responseMessage = result.message;
    if (!record(responseMessage) || typeof responseMessage.content !== 'string'
        || (responseMessage.role && responseMessage.role !== 'assistant')) {
      throw new OllamaAgentError('invalid_response',metrics);
    }
    try {
      const nativeCalls = normalizeToolCalls(responseMessage.tool_calls);
      if (format) {
        const value = jsonObject(responseMessage.content);
        if (nativeCalls.length || !matchesSchema(value,format)) throw new OllamaAgentError('invalid_response');
        if (mode === 'fallback') {
          const toolCalls = normalizeToolCalls(value.tool_calls);
          if (!value.content.trim() && !toolCalls.length) throw new OllamaAgentError('invalid_response');
          return {role:'assistant',content:value.content,tool_calls:toolCalls,metrics};
        }
      }
      if (!responseMessage.content.trim() && !nativeCalls.length) throw new OllamaAgentError('invalid_response');
      return {role:'assistant',content:responseMessage.content,tool_calls:nativeCalls,metrics};
    } catch {
      throw new OllamaAgentError('invalid_response',metrics);
    }
  }

  async function run(stage,{ messages, tools = [], schema = responseSchema, signal, level = 1, onChat } = {}) {
    if (configError) throw configError;
    if (!Array.isArray(messages) || !messages.length || messages.length > 48
        || !messages.every(message => roleNames.has(message?.role) && typeof message.content === 'string')
        || !Array.isArray(tools) || tools.length > maxTools
        || !tools.every(tool => tool?.type === 'function' && typeof tool.function?.name === 'string'
          && toolName.test(tool.function.name) && record(tool.function.parameters))
        || (stage === 'synthesis' && (!record(schema) || schema.type !== 'object'))) {
      throw new OllamaAgentError('invalid_request');
    }
    const limits = stage === 'plan' ? planLimits : synthesisLimits;
    const [timeout,numPredict] = limits[level - 1] ?? limits[0];
    const deadline = AbortSignal.timeout(timeout);
    const abort = signal ? AbortSignal.any([signal,deadline]) : deadline;
    const started = performance.now();
    const tracker={calls:0,onChat};
    const telemetry=()=>({model:activeModel,chatCalls:tracker.calls,retries:Math.max(0,tracker.calls-1)});
    try {
      return await runInference(async () => {
        const detected = await detectCapabilities(abort);
        if (detected?.remote) throw new OllamaAgentError('invalid_config');
        if (abort.aborted) throw abortError(abort);
        const input = {messages,numPredict,signal:abort,stage,started,tracker};
        if (stage === 'synthesis') return chat({...input,format:schema,mode:'structured'});
        if (!tools.length || detected?.tools !== false) {
          try {
            return await chat({...input,tools,mode:'native'});
          } catch (error) {
            if (!tools.length || !['unsupported_tools','invalid_response'].includes(error.code)) throw error;
            if (error.code === 'unsupported_tools') capabilities = {tools:false,until:Date.now() + capabilityTtl};
          }
        }
        return chat({...input,messages:fallbackMessages(messages,tools),format:fallbackSchema(tools),mode:'fallback'});
      },abort);
    } catch (error) {
      if (error instanceof OllamaAgentError) {
        error.metrics ??= {...outputMetrics({},started,stage,'unavailable'),...telemetry()};
        error.metrics.error=error.code;
        throw error;
      }
      throw new OllamaAgentError('unavailable',{...outputMetrics({},started,stage,'unavailable'),...telemetry()});
    }
  }

  return {plan:input => run('plan',input),synthesize:input => run('synthesis',input)};
}

const chatProviders = new Map([
  ['openai',{
    url:'https://api.openai.com/v1/chat/completions',timeout:8_000,
    options:{store:false,max_completion_tokens:900},toolOptions:{parallel_tool_calls:false},
  }],
  ['gemini',{
    url:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',timeout:22_000,synthesisTimeout:26_000,
    options:{max_tokens:2048},toolOptions:{},synthesisOptions:{reasoning_effort:'low',max_tokens:4096},
  }],
]);

const primitiveTypes = new Set(['string','number','integer','boolean']);

function sanitizeGeminiSchema(node) {
  if (!record(node)) return node;
  if (Array.isArray(node.anyOf) && node.anyOf.length > 0 && node.anyOf.every(opt => record(opt) && primitiveTypes.has(opt.type))
      && node.anyOf.some(opt => opt.type === 'string')) {
    return {
      type:'string',
      description:node.description ?? 'Valor de filtro en texto, número o booleano (true/false).',
    };
  }
  const clean = {};
  for (const [key,value] of Object.entries(node)) {
    if (['additionalProperties','uniqueItems','minLength','maxLength','pattern'].includes(key)) continue;
    if (key === 'properties' && record(value)) {
      clean.properties = Object.fromEntries(Object.entries(value).map(([propKey,propSchema]) => [propKey,sanitizeGeminiSchema(propSchema)]));
    } else if (key === 'items') {
      clean.items = sanitizeGeminiSchema(value);
    } else if (key === 'anyOf' && Array.isArray(value)) {
      clean.anyOf = value.map(sanitizeGeminiSchema);
    } else {
      clean[key] = value;
    }
  }
  if ((clean.type === 'integer' || clean.type === 'number') && Array.isArray(clean.enum) && clean.enum.every(Number.isFinite)) {
    const allowed = [...clean.enum];
    delete clean.enum;
    clean.minimum = Math.min(...allowed);
    clean.maximum = Math.max(...allowed);
    if (!clean.description) clean.description = `Valores permitidos: ${allowed.join(', ')}.`;
  }
  return clean;
}

function geminiTools(tools) {
  return tools.map(item => ({
    ...item,
    function:{
      ...item.function,
      parameters:sanitizeGeminiSchema(item.function.parameters),
    },
  }));
}

async function readErrorDetail(response, signal, secret) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let bytes = 0;
  try {
    while (bytes < 4096) {
      const {done,value} = await reader.read();
      if (done) break;
      const room = 4096 - bytes;
      const slice = value.byteLength > room ? value.subarray(0,room) : value;
      chunks.push(slice);
      bytes += slice.byteLength;
      if (bytes >= 4096) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } catch {
    if (signal?.aborted) return '';
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const raw = Buffer.concat(chunks,bytes).toString('utf8').trim();
  if (!raw) return '';
  let text = raw;
  try {
    const payload = JSON.parse(raw);
    const extracted = payload?.error?.message ?? payload?.[0]?.error?.message ?? payload?.error;
    if (typeof extracted === 'string') text = extracted;
  } catch {
    // Plain-text error bodies are sanitized directly.
  }
  const cleaned = text.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
  const redacted = secret ? cleaned.split(secret).join('[redacted]') : cleaned;
  return redacted.slice(0,240);
}

async function remoteChat(stage,{apiKey,model,provider:engine = 'openai'},{messages,tools = [],schema = responseSchema,signal,onChat}) {
  const provider = chatProviders.get(engine);
  if (!provider) throw new OllamaAgentError('invalid_config');
  const synthesis = stage === 'synthesis';
  const isGemini = engine === 'gemini';
  const deadline = AbortSignal.timeout(synthesis ? provider.synthesisTimeout ?? provider.timeout : provider.timeout);
  const requestSignal = signal ? AbortSignal.any([signal,deadline]) : deadline;
  const started = performance.now();
  const mode = synthesis ? 'structured' : 'native';
  const outboundSchema = isGemini ? sanitizeGeminiSchema(schema) : schema;
  const outboundTools = isGemini ? geminiTools(tools) : tools;
  const body = JSON.stringify({
    model,messages,...provider.options,
    ...(synthesis ? {...provider.synthesisOptions,response_format:{type:'json_schema',json_schema:{name:'respuesta_verificada',schema:outboundSchema,strict:false}}}
      : outboundTools.length ? {tools:outboundTools,tool_choice:'auto',...provider.toolOptions} : {}),
  });
  if (Buffer.byteLength(body) > maxBodyBytes) throw new OllamaAgentError('invalid_request');
  requestSignal.throwIfAborted();
  onChat?.({stage,mode,engine,model});
  const response = await fetch(provider.url,{
    method:'POST',headers:{'Authorization':`Bearer ${apiKey}`,'Content-Type':'application/json'},
    body,redirect:'error',signal:requestSignal,
  });
  if (!response.ok) {
    const detail = await readErrorDetail(response,requestSignal,apiKey);
    const statusCode = {400:'invalid_request',401:'authentication',403:'authentication',404:'model_missing',429:'busy'}[response.status] ?? 'unavailable';
    if (!process.env.NODE_TEST_CONTEXT) {
      console.error(`[assistant-provider] ${engine} (${model}) ${stage} HTTP ${response.status}${detail ? ': ' + detail : ''}`);
    }
    throw Object.assign(new Error('El proveedor externo no pudo completar la consulta.'), {
      code:statusCode,
      httpStatus:response.status,
      ...(detail ? {detail} : {}),
    });
  }
  const data = await readResult(response,requestSignal);
  const choice = data?.choices?.[0];
  const message = choice?.message;
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason.toLowerCase() : '';
  if (finishReason === 'length') throw new OllamaAgentError('truncated');
  if (!record(message) || message.role !== 'assistant' || !['stop','tool_calls','content_filter'].includes(finishReason)) {
    throw invalidResponse(`bad_choice:finish=${finishReason || 'none'},role=${String(message?.role ?? 'none')}`);
  }
  const offered = new Map(tools.map(tool => [tool.function.name,tool.function.parameters]));
  const calls = message.tool_calls ?? [];
  if (!Array.isArray(calls) || calls.length > maxToolCalls || synthesis && calls.length) {
    throw invalidResponse(`bad_tool_calls:count=${Array.isArray(calls) ? calls.length : 'nonarray'}`);
  }
  const toolCalls = normalizeToolCalls(calls.map(call => {
    const callName = call?.function?.name;
    const definition = offered.get(callName);
    const rawField = call?.function?.arguments;
    if (call?.type !== 'function' || !definition || (typeof rawField !== 'string' && !record(rawField))) {
      throw invalidResponse(`unknown_tool_or_args:${String(callName ?? 'none')}`);
    }
    let parsedArgs;
    if (record(rawField)) {
      parsedArgs = rawField;
    } else {
      const rawArgs = rawField.trim();
      try {
        parsedArgs = rawArgs ? jsonObject(rawArgs) : {};
      } catch {
        throw invalidResponse(`bad_args_json:${callName}`);
      }
    }
    const args = stripNullOptionals(parsedArgs,definition);
    if (!matchesSchema(args,definition)) {
      throw invalidResponse(`schema_mismatch:${callName}:${schemaMismatchKeys(args,definition)}`);
    }
    return {function:{name:callName,arguments:args}};
  }));
  const refused = Boolean(message.refusal || finishReason === 'content_filter');
  const joinedContent = Array.isArray(message.content)
    ? message.content.map(part => typeof part?.text === 'string' ? part.text : '').join('')
    : (message.content ?? '');
  const rawContent = refused ? '{}' : joinedContent;
  if (typeof rawContent !== 'string' || (!rawContent.trim() && !toolCalls.length)) {
    throw invalidResponse('empty_content');
  }
  let content = rawContent;
  if (synthesis && !refused) {
    let parsed;
    try {
      parsed = jsonObject(rawContent);
    } catch {
      throw invalidResponse('synthesis_json_parse');
    }
    if (!matchesSchema(parsed,schema)) {
      throw invalidResponse(`synthesis_schema_mismatch:${schemaMismatchKeys(parsed,schema)}`);
    }
    content = JSON.stringify(parsed);
  }
  return {role:'assistant',content,tool_calls:refused ? [] : toolCalls,metrics:{
    stage,mode,engine,model,wallMs:performance.now()-started,chatCalls:1,
    promptTokens:data.usage?.prompt_tokens,generatedTokens:data.usage?.completion_tokens,
  }};
}

export function createPreferredAgentAdapter(getProvider, local = createOllamaAgentAdapter()) {
  let previous;
  let retryAfter = 0;
  let lastFailure;

  async function run(stage,input) {
    input.signal?.throwIfAborted();
    const provider = await getProvider();
    if (provider !== previous) {
      previous = provider;
      retryAfter = 0;
      lastFailure = undefined;
    }
    let fallback = provider ? lastFailure : undefined;
    if (provider && performance.now() >= retryAfter) {
      try { return await remoteChat(stage,provider,input); }
      catch (error) {
        input.signal?.throwIfAborted();
        fallback = ['authentication','model_missing','busy','invalid_request','invalid_response','truncated'].includes(error?.code)
          ? error.code : error?.name === 'TimeoutError' || error?.code === 'timeout' ? 'timeout' : 'unavailable';
        if (!error?.httpStatus && !process.env.NODE_TEST_CONTEXT) {
          console.error(`[assistant-provider] ${provider.provider ?? 'openai'} (${provider.model}) ${stage} falló (${fallback}${error?.reason ? ': ' + error.reason : ''})`);
        }
        if (provider === previous) {
          lastFailure = fallback;
          retryAfter = performance.now() + (fallback === 'busy' ? 120_000 : 30_000);
        }
      }
    }
    try {
      const result = await (stage === 'plan' ? local.plan(input) : local.synthesize(input));
      return {...result,metrics:{...result.metrics,engine:'ollama',...(fallback ? {fallback} : {})}};
    } catch (localError) {
      if (!process.env.NODE_TEST_CONTEXT) {
        console.error(`[assistant-provider] ollama (${localError?.metrics?.model ?? 'local'}) ${stage} falló (${localError?.code ?? 'error'})`);
      }
      if (fallback && provider && localError && typeof localError === 'object') {
        localError.remoteFailure = fallback;
        localError.remoteProvider = provider.provider ?? 'openai';
      }
      throw localError;
    }
  }

  return {plan: input => run('plan',input),synthesize: input => run('synthesis',input)};
}

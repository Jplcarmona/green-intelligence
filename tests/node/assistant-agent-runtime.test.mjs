import assert from 'node:assert/strict';
import test from 'node:test';
import { agentOllamaConfig, createOllamaAgentAdapter, createPreferredAgentAdapter } from '../../src/assistant/assistant-agent-runtime.mjs';

const messages = [{role:'user',content:'Dame las ventas por ciudad.'}];
const tools = [{type:'function',function:{name:'consultar_ventas',parameters:{type:'object'}}}];
const calls = [{function:{name:'consultar_ventas',arguments:{dimension:'ciudad'}}}];
const schema = {
  type:'object',required:['evidencia'],additionalProperties:false,
  properties:{evidencia:{type:'array',maxItems:2,items:{type:'string',pattern:'^E[0-9]$'}}},
};

const reply = (data,status = 200) => Response.json(data,{status});
const metadata = (...capabilities) => reply({capabilities});
const chat = (message,metrics = {}) => reply({done:true,done_reason:'stop',message:{role:'assistant',...message},...metrics});

test('OpenAI se usa para planificar y sintetizar cuando hay una clave configurada',async t => {
  const config = {apiKey:'sk-prueba-configurada',model:'gpt-4.1-mini'};
  const telemetry = [];
  const requests = fakeOllama(t,(path,body) => {
    assert.equal(path,'/v1/chat/completions');
    const message = body.tools
      ? {content:null,tool_calls:calls.map(({function:fn}) => ({type:'function',function:{...fn,arguments:JSON.stringify(fn.arguments)}}))}
      : {content:'{"evidencia":["E1"]}'};
    return reply({choices:[{finish_reason:body.tools ? 'tool_calls' : 'stop',message:{role:'assistant',...message}}]});
  });
  const adapter = createPreferredAgentAdapter(() => config,{});
  assert.deepEqual((await adapter.plan({messages,tools,onChat:item=>telemetry.push(item)})).tool_calls,calls);
  const written = await adapter.synthesize({messages,schema});
  assert.equal(written.metrics.engine,'openai');
  assert.deepEqual(JSON.parse(written.content),{evidencia:['E1']});
  assert.equal(telemetry[0].engine,'openai');
  for (const request of requests) {
    assert.equal(request.url,'https://api.openai.com/v1/chat/completions');
    assert.equal(request.options.headers.Authorization,`Bearer ${config.apiKey}`);
    assert.equal(request.options.redirect,'error');
    assert.equal(request.body.store,false);
    assert.ok(!JSON.stringify(request.body).includes(config.apiKey));
  }
});

test('activa el respaldo Ollama ante fallos de OpenAI y conserva la clave fuera del motor local',async t => {
  let cloudReply;
  const requests = fakeOllama(t,(path,body) => {
    if (path === '/v1/chat/completions') return cloudReply();
    if (path === '/api/show') return metadata('tools');
    return body.tools ? chat({content:'',tool_calls:calls}) : chat({content:'{"evidencia":["E1"]}'});
  });
  const config = {apiKey:'sk-prueba-fallback',model:'gpt-4.1-mini'};
  for (const [expected,respond] of [
    ['authentication',() => reply({error:'clave incorrecta'},401)],
    ['busy',() => reply({},429)],
    ['unavailable',() => reply({},503)],
    ['invalid_response',() => reply({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
      {type:'function',function:{name:'fuera_del_catalogo',arguments:'{}'}},
    ]}}]})],
    ['timeout',() => { throw new DOMException('Tiempo agotado','TimeoutError'); }],
  ]) {
    cloudReply = respond;
    const start = requests.length;
    const adapter = createPreferredAgentAdapter(() => config,createOllamaAgentAdapter({}));
    const result = await adapter.plan({messages,tools});
    assert.equal(result.metrics.engine,'ollama');
    assert.equal(result.metrics.fallback,expected);
    assert.deepEqual(result.tool_calls,calls);
    assert.equal((await adapter.synthesize({messages,schema})).metrics.fallback,expected);
    const attempts = requests.slice(start);
    assert.equal(attempts.filter(item=>item.pathname==='/v1/chat/completions').length,1);
    assert.ok(attempts.slice(1).every(item => !JSON.stringify(item.options).includes(config.apiKey)));
  }
});

test('Gemini usa su propio endpoint y recurre a Ollama cuando Google limita las solicitudes',async t => {
  const config = {apiKey:'AIza-clave-de-prueba',model:'gemini-4-hydrogen',provider:'gemini'};
  let limited = false;
  const requests = fakeOllama(t,(path,body) => {
    if (path === '/api/show') return metadata('tools');
    if (path === '/api/chat') return chat({content:'',tool_calls:calls});
    if (limited) return reply({},429);
    assert.equal(body.max_tokens,body.tools ? 2048 : 4096);
    assert.equal(body.store,undefined);
    assert.equal(body.parallel_tool_calls,undefined);
    assert.equal(body.reasoning_effort,body.tools ? undefined : 'low');
    const message = body.tools
      ? {content:null,tool_calls:[{type:'function',function:{name:'consultar_ventas',arguments:'{"dimension":"ciudad"}'}}]}
      : {content:'{"evidencia":["E1"]}'};
    return reply({choices:[{finish_reason:body.tools ? 'tool_calls' : 'stop',message:{role:'assistant',...message}}]});
  });
  const adapter = createPreferredAgentAdapter(() => config,createOllamaAgentAdapter({}));
  const plan = await adapter.plan({messages,tools});
  assert.equal(plan.metrics.engine,'gemini');
  assert.deepEqual(plan.tool_calls,calls);
  const synthesis = await adapter.synthesize({messages,schema});
  assert.equal(synthesis.metrics.engine,'gemini');
  assert.deepEqual(JSON.parse(synthesis.content),{evidencia:['E1']});
  limited = true;
  const fallback = await adapter.plan({messages,tools});
  assert.equal(fallback.metrics.engine,'ollama');
  assert.equal(fallback.metrics.fallback,'busy');
  for (const request of requests.slice(0,3)) {
    assert.equal(request.url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    assert.equal(request.options.headers.Authorization,`Bearer ${config.apiKey}`);
    assert.equal(request.options.redirect,'error');
    assert.ok(!JSON.stringify(request.body).includes(config.apiKey));
  }
  assert.ok(requests.slice(3).every(request => !JSON.stringify(request.options).includes(config.apiKey)));
});

test('usa Ollama por defecto y respeta la cancelación sin recurrir al respaldo',async t => {
  let config;
  let localCalls = 0;
  const controller = new AbortController();
  const requests = fakeOllama(t,() => { controller.abort(); throw controller.signal.reason; });
  const adapter = createPreferredAgentAdapter(() => config,{async plan() { localCalls += 1;return {}; }});
  assert.equal((await adapter.plan({messages,tools})).metrics.engine,'ollama');
  assert.equal(requests.length,0);
  config = {apiKey:'sk-prueba-cancelacion',model:'gpt-4.1-mini'};
  await assert.rejects(adapter.plan({messages,tools,signal:controller.signal}),{name:'AbortError'});
  assert.equal(localCalls,1);
});

function fakeOllama(t, respond) {
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const pathname = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({url,pathname,body,options});
    return respond(pathname,body,options);
  });
  return requests;
}

test('acota el tamaño de datos recibidos del proceso local',async t => {
  fakeOllama(t,pathname => pathname === '/api/show'
    ? metadata('completion','tools') : reply({message:{content:'a'.repeat(200_000)}}));
  await assert.rejects(createOllamaAgentAdapter({}).plan({messages,tools}),{code:'invalid_response'});
});

test('usa una sola API local con configuración explícita y rechaza un motor fuera del contrato', async () => {
  assert.deepEqual(agentOllamaConfig({}),{
    baseUrl:'http://127.0.0.1:11434',model:'granite4:3b',numCtx:4096,keepAlive:'30m',
  });
  assert.deepEqual(agentOllamaConfig({
    GREEN_ASSISTANT_URL:'http://[::1]:11435/api/chat',GREEN_ASSISTANT_MODEL:'granite4:3b-h',
    GREEN_ASSISTANT_CONTEXT:'2048',GREEN_ASSISTANT_KEEP_ALIVE:'1h30m',
  }),{baseUrl:'http://[::1]:11435',model:'granite4:3b-h',numCtx:2048,keepAlive:'1h30m'});
  for (const env of [
    {GREEN_ASSISTANT_URL:'https://example.com'},
    {GREEN_ASSISTANT_ENGINE:'llama'},
    {GREEN_ASSISTANT_MODEL:'granite4:3b-cloud'},
    {GREEN_ASSISTANT_CONTEXT:'invalido'},
  ]) {
    await assert.rejects(createOllamaAgentAdapter(env).plan({messages,tools}),{code:'invalid_config'});
  }
});

test('detecta herramientas nativas, reutiliza el modelo y cuenta los tiempos y tokens por etapa', async t => {
  const data = {
    total_duration:9e6,load_duration:1e6,prompt_eval_duration:3e6,eval_duration:5e6,prompt_eval_count:50,eval_count:9,
  };
  const requests = fakeOllama(t,(path,body) => {
    if (path === '/api/show') return metadata('completion','tools');
    return body.tools ? chat({content:'',tool_calls:calls},data) : chat({content:'{"evidencia":["E1"]}'},data);
  });
  const adapter = createOllamaAgentAdapter({});
  const planned = await adapter.plan({messages,tools});
  const written = await adapter.synthesize({messages,schema,level:2});
  const {wallMs,...measured} = planned.metrics;
  assert.ok(wallMs >= 0);
  assert.deepEqual(measured,{
    stage:'plan',mode:'native',totalMs:9,loadMs:1,promptMs:3,generationMs:5,promptTokens:50,generatedTokens:9,
    model:'granite4:3b',chatCalls:1,retries:0,
  });
  assert.deepEqual(planned.tool_calls,calls);
  assert.equal(planned.content,'');
  assert.deepEqual(JSON.parse(written.content),{evidencia:['E1']});
  assert.deepEqual(written.tool_calls,[]);
  assert.equal(written.metrics.mode,'structured');
  assert.deepEqual(requests.map(request => request.pathname),['/api/show','/api/chat','/api/chat']);
  assert.deepEqual(requests[0].body,{model:'granite4:3b'});
  assert.deepEqual(requests[1].body,{
    model:'granite4:3b',messages,stream:false,think:false,keep_alive:'30m',
    options:{num_ctx:4096,num_predict:320,temperature:0},tools,
  });
  assert.deepEqual(requests[2].body.format,schema);
  assert.ok(requests[2].body.options.num_predict < requests[1].body.options.num_predict);
  assert.ok(requests.every(request => request.options.redirect === 'error'));
});

test('usa planificación estructurada con un modelo sin herramientas y representa las observaciones como datos', async t => {
  const requests = fakeOllama(t,path => path === '/api/show'
    ? metadata('completion') : chat({content:JSON.stringify({content:'',tool_calls:calls})}));
  const dialogue = [
    {role:'system',content:'Consulta solo fuentes autorizadas.'},...messages,
    {role:'assistant',content:'',tool_calls:calls},
    {role:'tool',tool_name:'consultar_ventas',content:'{"ciudad":"Pereira","valor":12}'},
  ];
  const planned = await createOllamaAgentAdapter({}).plan({messages:dialogue,tools});
  assert.deepEqual(planned.tool_calls,calls);
  assert.equal(planned.metrics.mode,'fallback');
  assert.deepEqual(requests.map(request => request.pathname),['/api/show','/api/chat']);
  const fallback = requests[1].body;
  assert.equal(fallback.tools,undefined);
  assert.match(fallback.messages[0].content,/Consulta solo fuentes autorizadas/);
  assert.equal(fallback.messages.filter(message => message.role === 'system').length,1);
  assert.equal(fallback.messages.at(-1).role,'user');
  assert.equal(JSON.parse(fallback.messages.at(-1).content).resultado_herramienta,'consultar_ventas');
  assert.deepEqual(fallback.format.properties.tool_calls.items.properties.function.properties.name.enum,['consultar_ventas']);
});

test('negocia el modo estructurado cuando Ollama antiguo informa que no soporta herramientas', async t => {
  const requests = fakeOllama(t,(path,body) => {
    if (path === '/api/show') return reply({modelfile:'MODELO LOCAL'});
    if (body.tools) return reply({error:'this model does not support tools'},400);
    return chat({content:JSON.stringify({content:'',tool_calls:calls})});
  });
  const adapter = createOllamaAgentAdapter({});
  assert.equal((await adapter.plan({messages,tools})).metrics.mode,'fallback');
  assert.equal((await adapter.plan({messages,tools})).metrics.mode,'fallback');
  assert.equal(requests.filter(request => request.pathname === '/api/show').length,1);
  assert.equal(requests.filter(request => request.body.tools).length,1);
});

test('valida las respuestas estructuradas e identifica el contexto agotado y el truncado', async t => {
  const answers = [
    chat({content:'{"evidencia":["X1"],"otro":1}'}),
    chat({content:'{"evidencia":["E1"]}'},{prompt_eval_count:4096}),
    chat({content:'{"evidencia":['},{done_reason:'length',eval_count:140}),
    chat({content:'',tool_calls:[{function:{name:'consultar_ventas',arguments:[]}}]}),
    chat({content:'{}'}),
  ];
  fakeOllama(t,path => path === '/api/show' ? metadata('completion','tools') : answers.shift());
  const adapter = createOllamaAgentAdapter({});
  await assert.rejects(adapter.synthesize({messages,schema}),{code:'invalid_response'});
  await assert.rejects(adapter.synthesize({messages,schema}),{code:'context_exhausted'});
  await assert.rejects(adapter.synthesize({messages,schema}), error =>
    error.code === 'truncated' && error.metrics.generatedTokens === 140);
  await assert.rejects(adapter.plan({messages,tools}),{code:'invalid_response'});
});

test('limita a un proceso, permite cancelar los turnos en cola y aplica el plazo del solicitante', async t => {
  const release = Promise.withResolvers();
  const reached = Promise.withResolvers();
  const requests = fakeOllama(t,async (path,body,options) => {
    if (path === '/api/show') return metadata('completion','tools');
    if (body.messages[0].content === 'primera') {
      reached.resolve();
      await release.promise;
      return chat({content:'LISTO'});
    }
    assert.equal(body.messages[0].content,'tercera');
    return new Promise((resolve,reject) => options.signal.addEventListener('abort',() => reject(options.signal.reason)));
  });
  const adapter = createOllamaAgentAdapter({});
  const first = adapter.plan({messages:[{role:'user',content:'primera'}]});
  await reached.promise;
  const ctl = new AbortController();
  const queued = adapter.plan({messages:[{role:'user',content:'segunda'}],signal:ctl.signal});
  ctl.abort();
  await assert.rejects(queued,{code:'cancelled'});
  const timer = setTimeout(() => {},100);
  const third = adapter.plan({messages:[{role:'user',content:'tercera'}],signal:AbortSignal.timeout(5)});
  release.resolve();
  try {
    assert.equal((await first).content,'LISTO');
    await assert.rejects(third,{code:'timeout'});
    assert.equal(requests.filter(request => request.pathname === '/api/chat').length,2);
  } finally {
    clearTimeout(timer);
  }
});

test('maneja un modelo ausente e impide enviar la conversación cuando Ollama reporta un modelo remoto', async t => {
  const requests = fakeOllama(t,(_path,body) => body.model === 'remoto'
    ? reply({remote_model:'otro',remote_host:'https://example.com',capabilities:['completion']})
    : reply({error:'model not found'},404));
  await assert.rejects(createOllamaAgentAdapter({}).plan({messages,tools}),{code:'model_missing'});
  const adapter = createOllamaAgentAdapter({GREEN_ASSISTANT_MODEL:'remoto'});
  await assert.rejects(adapter.plan({messages,tools}),{code:'invalid_config'});
  assert.deepEqual(requests.map(request => request.pathname),['/api/show','/api/show']);
  assert.ok(requests.every(request => Object.keys(request.body).length === 1));
});

test('limpia argumentos opcionales nulos, acepta cercas markdown y propaga el fallo remoto ante caída total', async t => {
  const optionalSchema = {
    type:'object',additionalProperties:false,required:['dataset'],
    properties:{dataset:{type:'string'},startDate:{type:'string'},limit:{type:'integer'}},
  };
  const optionalTools = [
    {type:'function',function:{name:'consultar_ventas',parameters:optionalSchema}},
    {type:'function',function:{name:'resumen_general',parameters:{type:'object',additionalProperties:false,properties:{}}}},
  ];
  const config = {apiKey:'AIza-clave-resiliente',model:'gemini-4-hydrogen',provider:'gemini'};
  let failAll = false;
  fakeOllama(t,(path,body) => {
    if (path === '/api/show' || path === '/api/chat') throw new Error('connect ECONNREFUSED');
    if (failAll) return reply({},503);
    const message = body.tools
      ? {content:null,tool_calls:[
        {type:'function',function:{name:'consultar_ventas',arguments:'{"dataset":"sales","startDate":null,"limit":null}'}},
        {type:'function',function:{name:'resumen_general',arguments:''}},
      ]}
      : {content:'```json\n{"evidencia":["E1"]}\n```'};
    return reply({choices:[{finish_reason:body.tools ? 'tool_calls' : 'stop',message:{role:'assistant',...message}}]});
  });
  const adapter = createPreferredAgentAdapter(() => config,createOllamaAgentAdapter({}));
  const planned = await adapter.plan({messages,tools:optionalTools});
  assert.deepEqual(planned.tool_calls,[
    {function:{name:'consultar_ventas',arguments:{dataset:'sales'}}},
    {function:{name:'resumen_general',arguments:{}}},
  ]);
  const written = await adapter.synthesize({messages,schema});
  assert.deepEqual(JSON.parse(written.content),{evidencia:['E1']});
  failAll = true;
  await assert.rejects(adapter.plan({messages,tools:optionalTools}),error =>
    error.code === 'unavailable' && error.remoteFailure === 'unavailable' && error.remoteProvider === 'gemini');
});

test('sanitiza esquemas de herramientas para Gemini, mantiene OpenAI intacto y clasifica HTTP 400 como invalid_request', async t => {
  const richTools = [{
    type:'function',
    function:{
      name:'consultar_complejo',
      parameters:{
        type:'object',
        additionalProperties:false,
        required:['nivel','filtros'],
        properties:{
          nivel:{type:'integer',enum:[1,2,3]},
          etiqueta:{type:'string',minLength:2,maxLength:20,pattern:'^[a-z]+$'},
          filtros:{
            type:'array',minItems:1,maxItems:3,uniqueItems:true,
            items:{
              type:'object',additionalProperties:false,required:['campo','valor'],
              properties:{
                campo:{type:'string',enum:['ciudad']},
                valor:{anyOf:[{type:'string',minLength:1,maxLength:80},{type:'number'},{type:'boolean'}]},
              },
            },
          },
        },
      },
    },
  }];
  let mode = 'ok';
  let invalidPayload = false;
  const requests = fakeOllama(t,(path,body) => {
    if (path === '/api/show') return metadata('tools');
    if (path === '/api/chat') return chat({content:'',tool_calls:[{function:{name:'consultar_complejo',arguments:{nivel:1,filtros:[{campo:'ciudad',valor:'Cali'}]}}}]});
    if (mode === '400') return reply({error:{message:`Unknown field for API key AIza-secreto-test`}},400);
    const args = invalidPayload
      ? '{"nivel":4,"filtros":[{"campo":"ciudad","valor":"Cali"}],"extra":true}'
      : '{"nivel":2,"etiqueta":"cali","filtros":[{"campo":"ciudad","valor":"Cali"}]}';
    return reply({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[{type:'function',function:{name:'consultar_complejo',arguments:args}}]}}]});
  });

  const gemini = {apiKey:'AIza-secreto-test',model:'gemini-4-hydrogen',provider:'gemini'};
  const geminiAdapter = createPreferredAgentAdapter(() => gemini,createOllamaAgentAdapter({}));
  const okPlan = await geminiAdapter.plan({messages,tools:richTools});
  assert.equal(okPlan.tool_calls[0].function.arguments.nivel,2);

  const sentParams = requests[0].body.tools[0].function.parameters;
  assert.equal(sentParams.additionalProperties,undefined);
  assert.equal(sentParams.properties.nivel.enum,undefined);
  assert.deepEqual(sentParams.properties.nivel,{type:'integer',minimum:1,maximum:3,description:'Valores permitidos: 1, 2, 3.'});
  assert.equal(sentParams.properties.etiqueta.minLength,undefined);
  assert.equal(sentParams.properties.etiqueta.maxLength,undefined);
  assert.equal(sentParams.properties.etiqueta.pattern,undefined);
  assert.equal(sentParams.properties.filtros.uniqueItems,undefined);
  assert.equal(sentParams.properties.filtros.items.additionalProperties,undefined);
  assert.equal(sentParams.properties.filtros.items.properties.valor.anyOf,undefined);
  assert.equal(sentParams.properties.filtros.items.properties.valor.type,'string');

  invalidPayload = true;
  const rejectedStrict = await geminiAdapter.plan({messages,tools:richTools});
  assert.equal(rejectedStrict.metrics.engine,'ollama');
  assert.equal(rejectedStrict.metrics.fallback,'invalid_response');

  const openai = {apiKey:'sk-openai-test',model:'gpt-4.1-mini',provider:'openai'};
  const openaiAdapter = createPreferredAgentAdapter(() => openai,createOllamaAgentAdapter({}));
  invalidPayload = false;
  await openaiAdapter.plan({messages,tools:richTools});
  const openaiParams = requests.at(-1).body.tools[0].function.parameters;
  assert.equal(openaiParams.additionalProperties,false);
  assert.deepEqual(openaiParams.properties.nivel.enum,[1,2,3]);
  assert.equal(openaiParams.properties.filtros.uniqueItems,true);
  assert.ok(Array.isArray(openaiParams.properties.filtros.items.properties.valor.anyOf));

  mode = '400';
  const badGemini = await createPreferredAgentAdapter(() => gemini,createOllamaAgentAdapter({})).plan({messages,tools:richTools});
  assert.equal(badGemini.metrics.engine,'ollama');
  assert.equal(badGemini.metrics.fallback,'invalid_request');
  assert.equal(requests.some(item => JSON.stringify(item.options).includes('AIza-secreto-test') && item.pathname !== '/v1beta/openai/chat/completions'),false);
});

test('normaliza respuestas válidas de Gemini (recorte maxLength, omisión de vacíos, deduplicación, coerción, partes y diagnóstico seguro)', async t => {
  const flexTools = [{
    type:'function',
    function:{
      name:'definir_objetivo',
      parameters:{
        type:'object',additionalProperties:false,required:['nivel','objetivo','facetas'],
        properties:{
          nivel:{type:'integer',enum:[1,2,3]},
          objetivo:{type:'string',maxLength:20},
          asOf:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'},
          confirmado:{type:'boolean'},
          facetas:{type:'array',minItems:1,maxItems:3,uniqueItems:true,items:{type:'string',enum:['summary','profit']}},
        },
      },
    },
  }];
  const gemini = {apiKey:'AIza-secreto-norm',model:'gemini-4-hydrogen',provider:'gemini'};
  let rejectArgs = false;
  fakeOllama(t,(path,body) => {
    if (path === '/api/show') return metadata('tools');
    if (path === '/api/chat') throw new Error('local offline');
    if (rejectArgs) {
      return reply({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[{
        type:'function',function:{name:'definir_objetivo',arguments:JSON.stringify({nivel:4,objetivo:'ok',facetas:['summary'],extra:'x'})},
      }]}}]});
    }
    if (body.tools) {
      return reply({choices:[{finish_reason:'STOP',message:{role:'assistant',tool_calls:[{
        type:'function',
        function:{
          name:'definir_objetivo',
          arguments:{
            nivel:'2',
            objetivo:'Análisis muy detallado del comportamiento comercial 2025',
            asOf:'',
            confirmado:'true',
            facetas:['summary','summary','profit'],
          },
        },
      }]}}]});
    }
    return reply({choices:[{finish_reason:'STOP',message:{role:'assistant',content:[{type:'text',text:'{"evidencia":["E1"]}'}]}}]});
  });

  const adapter = createPreferredAgentAdapter(() => gemini,createOllamaAgentAdapter({}));
  const planned = await adapter.plan({messages,tools:flexTools});
  assert.deepEqual(planned.tool_calls,[{
    function:{
      name:'definir_objetivo',
      arguments:{
        nivel:2,
        objetivo:'Análisis muy detalla',
        confirmado:true,
        facetas:['summary','profit'],
      },
    },
  }]);
  const synthesized = await adapter.synthesize({messages,schema});
  assert.deepEqual(JSON.parse(synthesized.content),{evidencia:['E1']});

  rejectArgs = true;
  await assert.rejects(
    createPreferredAgentAdapter(() => gemini,createOllamaAgentAdapter({})).plan({messages,tools:flexTools}),
    error => error.code === 'unavailable' && error.remoteFailure === 'invalid_response'
  );
});

test('autodescubre modelo local disponible en Ollama ante cuota agotada de Gemini y rechaza si no hay modelos', async t => {
  const gemini = {apiKey:'AIza-clave-quota',model:'gemini-4-hydrogen',provider:'gemini'};
  let availableTags = [
    {name:'qwen3:cloud',size:100},
    {name:'nomic-embed-text:latest',size:200},
    {name:'qwen2.5:3b',size:1_900_000_000},
  ];
  const requests = fakeOllama(t,(path,body,options) => {
    if (path === '/v1beta/openai/chat/completions') return reply({error:{message:'Quota exceeded'}},429);
    if (path === '/api/tags') {
      assert.equal(options.method,'GET');
      return reply({models:availableTags});
    }
    if (path === '/api/show') {
      if (body.model === 'granite4:3b') return reply({error:'model "granite4:3b" not found'},404);
      if (body.model === 'qwen2.5:3b') return metadata('completion','tools');
      return reply({error:'model not found'},404);
    }
    if (path === '/api/chat') {
      assert.equal(body.model,'qwen2.5:3b');
      return body.tools ? chat({content:'',tool_calls:calls}) : chat({content:'{"evidencia":["E1"]}'});
    }
    return reply({},404);
  });

  const adapter = createPreferredAgentAdapter(
    () => gemini,
    createOllamaAgentAdapter({},{autoDiscoverModel:true})
  );
  const planned = await adapter.plan({messages,tools});
  assert.equal(planned.metrics.engine,'ollama');
  assert.equal(planned.metrics.model,'qwen2.5:3b');
  assert.equal(planned.metrics.fallback,'busy');
  assert.deepEqual(planned.tool_calls,calls);

  const synthesized = await adapter.synthesize({messages,schema});
  assert.equal(synthesized.metrics.engine,'ollama');
  assert.equal(synthesized.metrics.model,'qwen2.5:3b');
  assert.equal(synthesized.metrics.fallback,'busy');
  assert.equal(requests.filter(r => r.pathname === '/v1beta/openai/chat/completions').length,1);

  availableTags = [];
  const emptyAdapter = createPreferredAgentAdapter(
    () => gemini,
    createOllamaAgentAdapter({},{autoDiscoverModel:true})
  );
  await assert.rejects(
    emptyAdapter.plan({messages,tools}),
    error => error.code === 'model_missing' && error.remoteFailure === 'busy' && error.remoteProvider === 'gemini'
  );
});

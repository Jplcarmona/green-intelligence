import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgentAssistant } from '../../src/assistant/assistant-agent.mjs';
import { retrieveAgentKnowledge } from '../../src/assistant/assistant-knowledge.mjs';
import { createServer } from '../../src/server.mjs';

const admin = {id:'one',role:'admin',historyScope:''};
const scoped = (...read) => ({id:'two',role:'commercial',scopedVisibility:true,historyScope:'restricted',access:{read,write:[],remove:[]}});
const call = (name,args) => ({function:{name,arguments:args}});
const goal = (familia,nivel,facetas = []) => call('definir_objetivo',{familia,nivel,facetas});
const plan = (...tool_calls) => ({tool_calls,metrics:{mode:'fixture'}});
const tool = name => ({type:'function',function:{name,parameters:{type:'object'}}});
const cut = '2026-10-31';
const previous = '2026-09-30';
const month = {dataset:'sales',asOf:cut,previousAsOf:previous};
const sources = ['dw.fact_ventas'];
const table = (headers,values) => ({headers,values});
const comparisons = {
  comparison:{summary:'Las ventas pasaron de 78.000.000 COP a 63.000.000 COP. Variación de −15.000.000 COP (−19,23 %).',
    rows:table(['Septiembre (COP)','Octubre (COP)','Variación (COP)','Variación (%)'],[[78000000,63000000,-15000000,-19.23]])},
  products:{summary:'El producto A concentra la mayor contribución a la caída.',
    findings:['Producto A: −9.000.000 COP (60 % de la caída).'],
    rows:table(['Producto','Diferencia (COP)','Contribución (%)'],[['Producto A',-9000000,60],['Producto B',-4000000,26.67],['Producto C',-2000000,13.33]])},
  buyers:{summary:'De 105 a 82 compradores (−21,90 %); 65 en ambos meses (retención de 61,90 %).',
    findings:['40 compradores de septiembre no compraron en octubre. Otros 17 compraron en octubre y no en septiembre.'],
    rows:table(['Septiembre','Octubre','En ambos','Ausentes en octubre','Ausentes en septiembre','Variación (%)','Retención (%)'],
      [[105,82,65,40,17,-21.9,61.9]])},
  risk:{summary:'Los clientes con riesgo estimado pasaron de 18 a 29 (+61,11 %).',
    rows:table(['Septiembre','Octubre','Variación (%)'],[[18,29,61.11]])},
};

function fixture(t, plans, { synthesize, result, registry } = {}) {
  const calls = [];
  const planned = [];
  const adapter = {
    async plan(input) {
      planned.push(input);
      assert.ok(plans.length,'Se agotaron las respuestas controladas del planificador');
      const next = plans.shift();
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(input) : next;
    },
    async synthesize(input) { return synthesize ? synthesize(input) : {content:'{"hallazgos":[],"acciones":[]}'}; },
  };
  const toolsFor = (_service,actor) => ({
    definitions:(actor.role === 'admin' ? ['comparar_periodos','cohortes','riesgo','consultar_gold'] : ['consultar_gold']).map(tool),
    facets:actor.role === 'admin' ? ['products','buyers','risk'] : [],
    async execute(name,args) {
      calls.push({name,args});
      if (result) return result(name,args);
      if (name !== 'consultar_gold') {
        assert.equal(args.asOf,cut);
        assert.equal(args.previousAsOf,previous);
      }
      const evidenceCategory = name === 'cohortes' ? 'buyers' : name === 'riesgo' ? 'risk' : args.groupBy === 'product' ? 'products' : 'comparison';
      return {...comparisons[evidenceCategory],asOf:args.asOf,source:'Escenario sintético',sources,evidenceCategory,
        period:{current:{start:'2026-10-01',end:args.asOf},previous:{start:'2026-09-01',end:args.previousAsOf}}};
    },
    ...registry,
  });
  const guided = {overview:() => ({examples:[]}),answer:async () => ({text:'Total de la consulta guiada.'})};
  return { assistant:createAgentAssistant({},{adapter,toolsFor,guided}), calls,planned };
}

test('responde al saludo sin planificar ni leer Gold y conserva el contexto comercial',async t => {
  let cutoffReads = 0;
  const {assistant,calls,planned} = fixture(t,[
    plan(call('consultar_gold',{dataset:'sales',measures:['amount'],dimensions:['city'],asOf:cut})),
  ],{registry:{getAsOf:async () => { cutoffReads += 1; return cut; }},
    result:() => ({summary:'Ventas por ciudad comprobadas.',asOf:cut,sources})});
  const filters = {dataset:'sales',measures:['amount'],dimensions:['city'],filters:[],asOf:cut};
  const context = {agent:{asOf:cut,refs:[{tool:'consultar_gold',filters}]}};

  for (const [message,text] of [
    ['Hola','¡Hola! ¿En qué te ayudo hoy?'],
    ['Hola como estas?','¡Bien, gracias por preguntar! ¿Y tú, cómo vas?'],
    ['Hola, ¿qué tal?','¡Bien, gracias por preguntar! ¿Y tú, cómo vas?'],
    ['¡Muchas gracias!','¡Con gusto!'],
    ['Hasta luego','¡Hasta luego!'],
  ]) {
    const answer = await assistant.answer(admin,{message,context,research:message === 'Hola como estas?'});
    assert.equal(answer.text,text);
    assert.equal(answer.mode,'conversation');
    assert.equal(answer.research.trace.chatCalls,0);
    assert.equal(answer.context.agent.asOf,cut);
    assert.deepEqual(answer.context.agent.refs,context.agent.refs);
  }
  assert.equal(planned.length,0);
  assert.equal(cutoffReads,0);
  assert.equal(calls.length,0);

  const mixed = await assistant.answer(admin,{message:'Hola, muéstrame las ventas por ciudad.'});
  assert.equal(mixed.text,'Ventas por ciudad comprobadas.');
  assert.equal(planned.length,1);
  assert.equal(cutoffReads,1);
  assert.equal(calls.length,1);
});

test('investigación sintética obligatoria replantea, verifica cifras, distingue cohortes y rechaza texto inventado',async t => {
  const initial = call('comparar_periodos',month);
  const {assistant,calls,planned} = fixture(t,[
    plan(goal('diagnostico_ventas',3),initial),
    input => {
      const missing = JSON.parse(input.messages.at(-1).content).pendiente;
      assert.deepEqual(missing,['products','buyers','risk']);
      return plan(initial,call('comparar_periodos',{...month,groupBy:'product'}),call('cohortes',month),call('riesgo',month));
    },
  ],{synthesize:async () => ({content:JSON.stringify({
    hallazgos:['E9','E4','E3','E2'],acciones:['buyers','risk','stock'],texto:'El descuento del 90 % causó la caída.',
  })})});
  const progress = [];
  const answer = await assistant.answer(admin,{message:'Investiga por qué disminuyeron las ventas en octubre frente a septiembre. Identifica los principales factores asociados y recomienda acciones comerciales.'},
    {onProgress:event => progress.push(event.stage)});
  assert.equal(planned.length,2);
  assert.equal(calls.length,4);
  assert.ok(progress.includes('replanning'));
  assert.ok(progress.includes('validating'));
  assert.equal(answer.research.partial,false);
  assert.match(answer.text,/−15\.000\.000 COP \(−19,23 %\)/);
  assert.ok(answer.research.evidence.some(({rows}) => rows?.values[0][0] === 'Producto A'));
  assert.ok(answer.research.evidence.some(({rows}) => rows?.values[0].join(',') === '105,82,65,40,17,-21.9,61.9'));
  assert.ok(answer.research.evidence.some(({rows}) => rows?.values[0].join(',') === '18,29,61.11'));
  assert.match(answer.research.findings.join(' '),/−9\.000\.000 COP \(60 %/);
  assert.match(answer.research.limitations.join(' '),/intersección.*ausentes/);
  assert.match(answer.research.limitations.join(' '),/establecer una causa/);
  assert.doesNotMatch(JSON.stringify(answer),/descuento del 90|abandonaron|clientes nuevos/);
  assert.ok(answer.research.recommendations.some(value => value.includes('ciclo habitual')));
  assert.ok(answer.research.recommendations.every(value => / \[E[1-4]\]$/.test(value)));
});

test('consulta directa conserva el filtro, hace una sola llamada y retoma filtros sin arrastrar cifras',async t => {
  const first = {dataset:'sales',measures:['amount'],asOf:cut,dimensions:['city'],filters:[{field:'city',op:'eq',value:'Medellín'}]};
  const next = {...first,asOf:previous};
  const {assistant,calls,planned} = fixture(t,[
    plan(goal('directa',1),call('consultar_gold',first)),
    input => {
      const {filtros_previos} = JSON.parse(input.messages[1].content);
      assert.deepEqual(filtros_previos,[{tool:'consultar_gold',filters:first}]);
      return plan(goal('directa',1),call('consultar_gold',next));
    },
  ],{result:(_name,args) => ({summary:'Importe consultado.',asOf:args.asOf,sources})});
  const answer = await assistant.answer(admin,{message:'Dame la facturación de Medellín en octubre'});
  const continued = await assistant.answer(admin,{message:'¿Y en septiembre?',context:answer.context});
  assert.equal(continued.asOf,previous);
  assert.equal(continued.research.partial,false);
  assert.equal(planned.length,2);
  assert.deepEqual(calls.map(row => row.args),[first,next]);
  assert.equal(continued.research.metrics.rounds,1);
});

test('impide herramientas ajenas al rol, elimina memoria de herramientas revocadas e informa evidencia incompleta',async t => {
  const {assistant,calls,planned} = fixture(t,[
    plan(goal('analisis',2,['risk']),call('riesgo',month),call('shell',{command:'test'})),
    plan(call('riesgo',month)),
    plan(),
  ]);
  const answer = await assistant.answer(scoped('assistant','sales'),{message:'Prueba controlada',
    context:{agent:{refs:[{tool:'riesgo',filters:month}]}}});
  assert.equal(calls.length,0);
  assert.doesNotMatch(JSON.stringify(planned[0].messages[1]),/filtros_previos/);
  assert.equal(answer.research.partial,true);
  assert.match(answer.research.limitations.join(' '),/riesgo/);
  assert.ok(!JSON.stringify(answer).includes('shell'));
});

test('respeta la revocación de permisos en mitad de la planificación',async t => {
  const {assistant,calls} = fixture(t,[plan(goal('directa',1),call('consultar_gold',{dataset:'sales',asOf:cut}))]);
  let checks = 0;
  await assert.rejects(assistant.answer(admin,{message:'Importe de octubre'},{
    reauthorize:async () => { if (++checks === 2) throw Object.assign(new Error('Acceso revocado'),{status:403}); },
  }),{status:403});
  assert.equal(calls.length,0);
});

test('grafica series verificadas, ordena el tiempo y vuelve a consultar al pedir «grafícalo»',async t => {
  const query = {dataset:'sales',measures:['amount','count'],dimensions:['month']};
  let fetched = 0;
  const {assistant,calls,planned} = fixture(t,[plan(call('consultar_gold',query))],{
    result:() => {
      fetched += 1;
      return {summary:'Serie verificada.',asOf:cut,sources,
        rows:{headers:['Mes','Facturación (COP)','Registros'],values:[['2026-10','300,50','4'],['2026-09','100,25','2']]},
        chartFrame:{columns:[{label:'Mes',role:'dimension',temporal:true},{label:'Facturación',role:'metric',unit:'COP'},
          {label:'Registros',role:'metric',unit:'registros'}],rows:[['2026-10',300.5*fetched,4],['2026-09',100.25,2]]}};
    },
  });
  const preference = await assistant.answer(admin,{message:'Prefiero gráficos de líneas'});
  const answer = await assistant.answer(admin,{message:'Grafica la facturación y el número de ventas por mes',context:preference.context});
  assert.equal(answer.chart.type,'line');
  assert.equal(answer.chart.unit,'COP');
  assert.deepEqual(answer.chart.labels,['2026-09','2026-10']);
  assert.deepEqual(answer.chart.series,[{label:'Facturación',values:[100.25,300.5]}]);
  assert.equal(answer.rows.values[0][1],'300,50');
  const again = await assistant.answer(admin,{message:'Grafícalo en barras',context:answer.context});
  assert.equal(again.chart.type,'bar');
  assert.deepEqual(again.chart.series[0].values,[100.25,601]);
  assert.equal(again.context.agent.preferences.chartType,'line');
  assert.equal(calls.length,2);
  assert.equal(planned.length,1);
});

test('conserva una entidad identificada después de otros turnos y vuelve a filtrar en Gold',async t => {
  const {assistant,calls} = fixture(t,[
    plan(call('ficha_producto',{query:'Producto A'})),
    plan(call('consultar_gold',{dataset:'sales',measures:['count']})),
    input => {
      const remembered = JSON.parse(input.messages[1].content).entidad_referida;
      assert.deepEqual(remembered,{tipo:'producto',nombre:'Producto A',codigo:'PRO001'});
      return plan(call('consultar_gold',{dataset:'sales',measures:['amount']}));
    },
  ],{
    registry:{definitions:['ficha_producto','consultar_gold'].map(tool),getAsOf:async () => cut},
    result:(name,args) => ({summary:'Consulta verificada.',asOf:args.asOf ?? cut,sources,
      ...(name === 'ficha_producto' ? {entities:[{kind:'product',id:'PRO001',label:'Producto A'}]} : {})}),
  });
  const first = await assistant.answer(admin,{message:'Consulta el producto Producto A'});
  const intervening = await assistant.answer(admin,{message:'¿Cuántas ventas confirmadas hubo en octubre?',context:first.context});
  const social = await assistant.answer(admin,{message:'¿Qué puedes hacer?',context:intervening.context});
  assert.equal(social.mode,'conversation');
  assert.match(social.text,/asistente de Green Intelligence/i);
  const answer = await assistant.answer(admin,{message:'¿Cuánto vendimos de ese producto en septiembre?',context:social.context});
  assert.equal(answer.asOf,previous);
  assert.deepEqual(calls.at(-1).args.filters,[{field:'product_id',op:'eq',value:'PRO001'}]);
  const separate = await assistant.answer(admin,{message:'¿Y ese producto?'});
  assert.match(separate.text,/Qué producto/);
  assert.equal(calls.length,3);
});

test('prioriza acciones sobre entidades verificadas y muestra hipótesis comprobables con sus referencias',async t => {
  const statement = call('comparar_periodos',month);
  const {assistant} = fixture(t,[
    plan(goal('diagnostico_ventas',3),statement),
    plan(call('comparar_periodos',{...month,groupBy:'product'}),call('cohortes',month),call('riesgo',month)),
  ],{synthesize:async input => {
    const supplied = JSON.parse(input.messages[1].content);
    assert.ok(supplied.hipotesis.some(item => item.text.includes('Producto A')));
    return {content:JSON.stringify({hallazgos:['E1'],acciones:['products','buyers'],hipotesis:['H1','H99']})};
  }});
  const answer = await assistant.answer(admin,{message:'Investiga por qué disminuyeron las ventas.'});
  assert.ok(answer.research.recommendations.some(item => item.includes('Producto A')));
  assert.equal(answer.research.hypotheses.length,1);
  assert.deepEqual(answer.research.hypotheses[0].evidence,['E1','E2']);
  assert.match(answer.research.hypotheses[0].verification,/mismos periodos/);
  assert.doesNotMatch(JSON.stringify(answer.research.hypotheses),/H99/);
});

test('presenta metadatos predictivos tipados de Gold sin inventar cobertura o vigencia',async t => {
  const {assistant} = fixture(t,[plan(call('consultar_gold',{dataset:'risk',measures:['probability']}))],{
    result:() => ({summary:'Predicciones guardadas.',asOf:cut,sources:['dw.inferencias_cliente'],predictionMetadata:[
      {model:'Recompra',version:'bosque-recompra-v2',generatedAt:'2026-09-30T12:00:00.000Z',savedAsOf:previous,
        horizon:{unit:'days',length:30},coverage:{scored:2},validity:{requestedAsOf:cut,relation:'prior'},variables:['Recencia']},
    ]}),
  });
  const answer = await assistant.answer(admin,{message:'Consulta las estimaciones guardadas de recompra'});
  const metadata = answer.research.evidence[0].predictionMetadata[0];
  assert.equal(metadata.horizon,'30 días');
  assert.equal(metadata.coverage,'2 evaluados');
  assert.match(metadata.validity,/Corte anterior/);
  assert.equal(metadata.variables,'Recencia');
  assert.equal(metadata.version,'bosque-recompra-v2');
});

test('busca definiciones, variables y procedimientos solo en las secciones habilitadas',async () => {
  const variables = await retrieveAgentKnowledge('variables de recompra recencia mediana de intervalos',
    scoped('assistant','clients','sales','purchase-forecast'));
  assert.ok(variables.some(section => /Variables de recompra/.test(section.label) && /mediana/.test(section.text)));
  const unauthorized = await retrieveAgentKnowledge('validar, Excel consolidado e importación',scoped('assistant','sales'));
  assert.ok(unauthorized.every(section => !/Validar el Excel/.test(section.label)));
  const procedures = await retrieveAgentKnowledge('pasos para previsualizar y validar el Excel consolidado',admin);
  assert.ok(procedures.some(section => /Validar el Excel/.test(section.label) && /previsualizar/.test(section.text)));
});

test('informa Ollama ausente y conserva la consulta guiada si está disponible',async t => {
  const error = Object.assign(new Error('sensible'),{code:'unavailable'});
  const {assistant} = fixture(t,[error,error]);
  const answer = await assistant.answer(admin,{message:'Compras del mes'});
  assert.equal(answer.mode,'guided');
  assert.equal(answer.research.partial,true);
  assert.match(answer.research.limitations[0],/Ollama no está disponible/);
  assert.doesNotMatch(JSON.stringify(answer),/sensible/);
  const research = await assistant.answer(admin,{message:'Investiga ventas',research:true});
  assert.equal(research.research.partial,true);
  assert.equal(research.research.evidence.length,0);
});

test('interrumpe una herramienta pendiente sin presentar un resultado',async t => {
  const controller = new AbortController();
  const {assistant} = fixture(t,[plan(goal('directa',1),call('consultar_gold',{dataset:'sales',asOf:cut}))],{
    result:() => { controller.abort(); return new Promise(() => {}); },
  });
  await assert.rejects(assistant.answer(admin,{message:'Ventas del mes'},{signal:controller.signal}),{name:'AbortError'});
});

test('recupera definiciones contextuales según permisos y evita enviar documentos de otros dominios',async () => {
  const rates = await retrieveAgentKnowledge('Qué significa TRM y cómo se usa la tasa oficial',scoped('assistant','rates'));
  assert.ok(rates.some(item => /TRM oficial/.test(item.text)));
  assert.ok(rates.every(item => !/clasificar|regresión|pronóstico/i.test(item.text)));
  const stock = await retrieveAgentKnowledge('saldo y existencia del inventario',scoped('assistant','stock'));
  assert.ok(stock.some(item => /saldo por producto/i.test(item.text)));
  const forbidden = await retrieveAgentKnowledge('recompra bosque y horizonte',scoped('assistant','sales'));
  assert.deepEqual(forbidden,[]);
  const model = await retrieveAgentKnowledge('fuga ciclo y plazo',scoped('assistant','churn-forecast'));
  assert.ok(model.some(item => /dos ciclos/.test(item.text)));
});

test('HTTP transmite progreso y resultado verificado y mantiene la respuesta JSON',async t => {
  const monthPlan = () => plan(goal('directa',1),call('consultar_gold',{dataset:'sales',asOf:cut}));
  const {assistant} = fixture(t,[monthPlan(),monthPlan()]);
  const server = createServer({},{async authorize() { return admin; }},assistant);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const ask = (accept,message = 'Importe total de octubre') => fetch(origin + '/api/assistant',{
    method:'POST',headers:{accept,origin,'content-type':'application/json'},
    body:JSON.stringify({message,context:{agent:{refs:[{tool:'riesgo',filters:month}]}}}),
  });
  const streamed = await ask('application/x-ndjson');
  assert.equal(streamed.status,200);
  assert.match(streamed.headers.get('content-type'),/ndjson/);
  const lines = (await streamed.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.slice(0,-1).map(item => item.stage),['planning','querying','validating']);
  assert.equal(lines.at(-1).type,'result');
  assert.equal(lines.at(-1).result.asOf,cut);
  const regular = await ask('application/json');
  assert.match(regular.headers.get('content-type'),/application\/json/);
  assert.equal((await regular.json()).asOf,cut);
  const greeting = await ask('application/x-ndjson','Hola como estas?');
  assert.equal(greeting.status,200);
  const events = (await greeting.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.type),['result']);
  assert.equal(events[0].result.mode,'conversation');
  assert.equal(events[0].result.research.trace.chatCalls,0);
});

test('los filtros, medidas y desgloses explícitos prevalecen y no se pierden al retomar una consulta', async t => {
  const scopedPlan = () => plan(call('consultar_gold',{dataset:'sales',measures:['amount'],asOf:cut}));
  const {assistant,calls,planned} = fixture(t,Array.from({length:3},scopedPlan),{
    registry:{getAsOf:async () => cut},
    result:(_name,args) => ({summary:'Consulta verificada.',asOf:args.asOf,sources}),
  });
  const first = await assistant.answer(admin,{message:'¿Cuánto vendimos en Cali en octubre de 2026?'});
  await assistant.answer(admin,{message:'¿Y en septiembre?',context:first.context});
  await assistant.answer(admin,{message:'Ventas por ciudad en octubre de 2026'});
  await assistant.answer(admin,{message:'¿Cuántas ventas confirmadas hubo en octubre de 2026?'});
  assert.deepEqual(calls[0].args.filters,[{field:'city',op:'eq',value:'Cali'}]);
  assert.deepEqual(calls[1].args.filters,calls[0].args.filters);
  assert.equal(calls[1].args.asOf,previous);
  assert.deepEqual(calls[2].args.dimensions,['city']);
  assert.deepEqual(calls[3].args.measures,['count']);
  assert.equal(planned.length,3);

  const invalid = await assistant.answer(admin,{message:'Ventas con corte al 31/02/2026'});
  assert.match(invalid.text,/fecha no es válida/);
  const range = await assistant.answer(admin,{message:'Ventas del 21/10/2026 al 18/10/2026'});
  assert.match(range.text,/fecha inicial/);
  const outside = await assistant.answer(admin,{message:'¿Cuál es la capital de Francia?'});
  assert.match(outside.text,/datos y funciones disponibles/);
  assert.equal(calls.length,4);
});

test('la etiqueta directa no da por terminada una investigación con solo un indicador',async t => {
  const {assistant,calls} = fixture(t,[
    plan(goal('directa',1),call('consultar_gold',{dataset:'sales',asOf:cut})),plan(),plan(),
  ],{result:() => ({summary:'Importe consultado.',asOf:cut,sources})});
  const answer = await assistant.answer(admin,{message:'Investiga qué pasó con las ventas',research:true});
  assert.equal(calls.length,1);
  assert.equal(answer.research.partial,true);
  assert.match(answer.research.limitations.join(' '),/evidencia complementaria/);
});

test('una decisión fuera de alcance no consulta datos aunque el modelo también proponga hacerlo',async t => {
  const {assistant,calls} = fixture(t,[plan(goal('fuera_de_alcance',1),call('consultar_gold',{dataset:'sales'}))]);
  const answer = await assistant.answer(admin,{message:'¿Qué opinas de Marte?'});
  assert.match(answer.text,/Green Intelligence/);
  assert.equal(calls.length,0);
});

test('una respuesta completa prevalece sobre un intento sin cobertura',async t => {
  const {assistant} = fixture(t,[
    plan(goal('directa',1),call('consultar_gold',{dataset:'sales',measures:['amount'],dimensions:['city']})),
    plan(call('consultar_gold',{dataset:'sales',measures:['amount'],dimensions:[]})),
  ],{result:(_name,args) => ({summary:args.dimensions.length ? 'Sin filas.' : 'Total comprobado.',asOf:cut,sources,
    complete:args.dimensions.length === 0})});
  const answer = await assistant.answer(admin,{message:'Importe confirmado'});
  assert.equal(answer.text,'Total comprobado.');
  assert.equal(answer.research.partial,false);
});

test('un nuevo mes reemplaza los filtros temporales y conserva la entidad del turno anterior',async t => {
  const {assistant,calls} = fixture(t,[
    plan(call('consultar_gold',{dataset:'sales',measures:['amount'],dimensions:['date'],
      filters:[{field:'date',op:'eq',value:'2026-10-16'},{field:'city',op:'eq',value:'Cali'}]})),
  ],{registry:{getAsOf:async () => cut},result:(_name,args) => ({summary:'Total comprobado.',asOf:args.asOf ?? cut,sources})});
  const answer = await assistant.answer(admin,{message:'¿Cuánto vendimos en Cali en octubre de 2026?'});
  const following = await assistant.answer(admin,{message:'¿Y en septiembre?',context:answer.context});
  assert.equal(following.asOf,previous);
  assert.equal(calls[0].args.dimensions.length,0);
  assert.deepEqual(calls[1].args.filters,[{field:'city',op:'eq',value:'Cali'}]);
  assert.equal(calls[1].args.startDate,'2026-09-01');
});

test('atiende consultas de ganancias y pérdidas por mes con gráfico multiserie y recuperación determinista', async t => {
  const monthlyResult = {
    summary:'Resultados mensuales estimados de 01/05/2026 a 31/10/2026.',
    asOf:cut,sources:['dw.fact_ventas','dw.fact_compras'],evidenceCategory:'profit',
    period:{start:'2026-05-01',end:cut},
    chart:{title:'Resultados mensuales estimados (COP)',type:'bar',unit:'COP',labels:['2026-09','2026-10'],
      series:[{label:'Ventas (COP)',values:[78000000,63000000]},{label:'Compras (COP)',values:[30000000,25000000]},
        {label:'Costo estimado (COP)',values:[40000000,35000000]},{label:'Ganancia / pérdida bruta est. (COP)',values:[38000000,28000000]}]},
    rows:{headers:['Mes','Ventas (COP)','Compras (COP)','Costo estimado (COP)','Ganancia / pérdida bruta est. (COP)','Margen bruto est.'],
      values:[['2026-09','78.000.000,00 COP','30.000.000,00 COP','40.000.000,00 COP','38.000.000,00 COP','48,72 %'],
        ['2026-10','63.000.000,00 COP','25.000.000,00 COP','35.000.000,00 COP','28.000.000,00 COP','44,44 %']]},
    findings:['Mayor ganancia bruta estimada: 2026-09 con 38.000.000,00 COP.'],
    limitations:['La ganancia o pérdida bruta estimada no equivale a utilidad neta contable.'],
  };
  const err = Object.assign(new Error('fallo'),{code:'unavailable',remoteProvider:'gemini',remoteFailure:'unavailable'});
  const {assistant,calls} = fixture(t,[err],{
    registry:{
      definitions:['analizar_resultados_mensuales','consultar_gold'].map(tool),
      facets:['profit'],
      getAsOf:async () => cut,
      knownCities:async () => new Set(['cali','barranquilla','bogota']),
    },
    result:(name,args) => {
      assert.equal(name,'analizar_resultados_mensuales');
      assert.equal(args.asOf,cut);
      return monthlyResult;
    },
  });
  const answer = await assistant.answer(admin,{message:'Hazme un grafico con su respectivo analisis de nuestras ganancias y perdidas por mes'});
  assert.equal(calls.length,1);
  assert.equal(answer.chart.type,'bar');
  assert.equal(answer.chart.series.length,4);
  assert.equal(answer.rows.values.length,2);
  assert.match(answer.research.limitations.join(' '),/Gemini no estuvo disponible/);
  assert.match(answer.research.limitations.join(' '),/no equivale a utilidad neta/);
});

test('evita ciudades fantasma, falsos seguimientos, años inventados y preserva moneda original y denominador global', async t => {
  const {assistant,calls} = fixture(t,[
    plan(call('analizar_tendencia',{dataset:'sales',asOf:cut,months:4,metric:'amount'})),
    plan(call('descomponer_ingresos',{asOf:'2023-10-31',startDate:'2023-10-01',previousAsOf:'2022-10-31',previousStartDate:'2022-10-01'})),
    plan(call('consultar_documentacion',{consulta:'como se calcula inventario conteo fisico entradas salidas'})),
    plan(call('analizar_concentracion',{dataset:'purchases',groupBy:'product',asOf:cut,startDate:'2026-10-01',limit:10})),
  ],{
    registry:{
      definitions:['consultar_gold','comparar_periodos','analizar_tendencia','descomponer_ingresos','analizar_concentracion','analizar_flujo_producto'].map(tool),
      facets:['comparison','trend','decomposition','concentration','flow'],
      getAsOf:async () => cut,
      knownCities:async () => new Set(['cali','barranquilla','bogota']),
      resolveMentions:async q => /producto a/i.test(q) ? [{kind:'product',rows:[{id:'PRO001',name:'Producto A'}],byCode:false}] : [],
    },
    result:(name,args) => {
      if (name === 'analizar_tendencia') {
        return {summary:'Serie mensual.',asOf:cut,sources,evidenceCategory:'trend',period:{start:'2026-07-01',end:cut},
          rows:{headers:['Mes','Importe (COP)','Variación'],values:[['2026-07','100','—'],['2026-08','100','0 %'],['2026-09','100','0 %'],['2026-10','100','0 %']]},
          chart:{title:'Tendencia',type:'bar',unit:'COP',labels:['2026-07','2026-08','2026-09','2026-10'],series:[{label:'Ventas',values:[100,100,100,100]}]}};
      }
      if (name === 'descomponer_ingresos') {
        return {summary:'Descomposición.',asOf:args.asOf ?? cut,sources,evidenceCategory:'decomposition',
          period:{current:{start:'2026-10-01',end:'2026-10-31'},previous:{start:'2026-09-01',end:'2026-09-30'}}};
      }
      if (name === 'comparar_periodos') {
        return {summary:'Comparación.',asOf:args.asOf ?? cut,sources,evidenceCategory:'comparison',
          period:{current:{start:'2026-10-01',end:'2026-10-31'},previous:{start:'2026-09-01',end:'2026-09-30'}}};
      }
      return {summary:'Consulta verificada.',asOf:args.asOf ?? cut,sources,
        period:{start:args.startDate ?? '2026-10-01',end:args.asOf ?? cut}};
    },
  });

  await assistant.answer(admin,{message:'Dibuja en barras el importe de ventas confirmadas, un punto para cada mes desde julio hasta octubre de 2026.'});
  assert.equal(calls.at(-1).args.filters,undefined);

  const productContext = {agent:{asOf:cut,subjects:[{kind:'product',id:'PRO001',label:'Producto A',focus:true}]}};
  await assistant.answer(admin,{message:'En esa misma referencia, ahora solo quiero el importe de ventas confirmadas de octubre de 2026.',context:productContext});
  assert.deepEqual(calls.at(-1).args.filters,[{field:'status',op:'eq',value:'confirmed'},{field:'product_id',op:'eq',value:'PRO001'}]);

  const beforeN08 = calls.length;
  const n08 = await assistant.answer(admin,{message:'A la gerencia le extraña el cambio de ingresos entre septiembre y octubre de 2026. Examínalo y profundiza donde las cifras sugieran una explicación. ¿Qué evidencia adicional revisarías antes de actuar?'});
  assert.notEqual(n08.research.trace.termination,'missing_reference');
  const n08Decomp = calls.slice(beforeN08).find(item => item.name === 'descomponer_ingresos');
  assert.equal(n08Decomp.args.asOf,cut);
  assert.equal(n08Decomp.args.previousAsOf,previous);

  const doc = await assistant.answer(admin,{message:'En Green Intelligence, ¿de qué manera se vuelve a calcular el inventario después de cargar un conteo físico? Señala de dónde salen las entradas y las salidas.'});
  assert.equal(doc.research.evidence[0].tool,'consultar_documentacion');

  await assistant.answer(admin,{message:'Del total de ventas confirmadas de octubre de 2026, considera exclusivamente operaciones cuya moneda original fue USD.'});
  assert.deepEqual(calls.at(-1).args.filters,[{field:'status',op:'eq',value:'confirmed'},{field:'currency',op:'eq',value:'USD'}]);

  await assistant.answer(admin,{message:'Calcula la cuota del producto Producto A sobre el gasto total de compras de octubre de 2026.'});
  assert.equal(calls.at(-1).name,'analizar_concentracion');
  assert.equal(calls.at(-1).args.filters,undefined);
  assert.equal(calls.at(-1).args.limit,50);
});

test('despacha preguntas de cobertura temporal sin LLM y recurre al respaldo guiado si no hubo llamadas a datos', async t => {
  const timeoutErr = Object.assign(new Error('timeout'),{code:'timeout',remoteProvider:'gemini',remoteFailure:'invalid_request'});
  const {assistant,calls,planned} = fixture(t,[
    plan(goal('directa',1)),
    timeoutErr,
  ],{
    registry:{
      definitions:['consultar_cobertura_datos','consultar_gold'].map(tool),
      facets:['coverage'],
      getAsOf:async () => cut,
    },
    result:(name,args) => ({
      summary:`Cobertura verificada (${args.startDate ?? 'inicio'}..${args.asOf ?? cut}).`,
      asOf:cut,sources:['dw.fact_ventas'],evidenceCategory:'coverage',
      period:{start:args.startDate ?? '2025-01-06',end:args.asOf ?? cut},
    }),
  });

  const q2025 = await assistant.answer(admin,{message:'Tenemos datos del 2025?'});
  assert.equal(q2025.mode,'deterministic');
  assert.equal(q2025.research.partial,false);
  assert.equal(calls[0].name,'consultar_cobertura_datos');
  assert.deepEqual(calls[0].args,{startDate:'2025-01-01',asOf:'2025-12-31'});
  assert.equal(planned.length,0);

  const qRange = await assistant.answer(admin,{message:'¿Desde qué fecha tenemos datos?'});
  assert.equal(qRange.mode,'deterministic');
  assert.equal(calls[1].name,'consultar_cobertura_datos');
  assert.deepEqual(calls[1].args,{});
  assert.equal(planned.length,0);

  const q2024Sales = await assistant.answer(admin,{message:'¿Hay datos de ventas del 2024?'});
  assert.equal(q2024Sales.mode,'deterministic');
  assert.equal(calls[2].name,'consultar_cobertura_datos');
  assert.deepEqual(calls[2].args,{startDate:'2024-01-01',asOf:'2024-12-31'});
  assert.equal(planned.length,0);

  const fallback = await assistant.answer(admin,{message:'¿Cuántas operaciones se esperan la próxima semana con un criterio no definido?'});
  assert.equal(planned.length,2);
  assert.equal(fallback.mode,'guided');
  assert.match(fallback.research.limitations[0],/Gemini rechazó la solicitud y ollama alcanzó el límite de tiempo/i);
});

test('limita el alcance a la empresa, explica vacíos de datos o rol, ejecuta análisis rápido y analiza hallazgos previos', async t => {
  const {assistant,calls,planned} = fixture(t,[
    plan(goal('seguimiento',3)),
    plan(goal('analisis',2,['concentration']),call('analizar_concentracion',{dataset:'purchases',groupBy:'supplier',asOf:cut,startDate:'2026-10-01',limit:10})),
  ],{
    registry:{
      definitions:['analizar_resumen_negocio','analizar_concentracion','analizar_tendencia','consultar_gold'].map(tool),
      facets:['summary','concentration','trend'],
      getAsOf:async () => cut,
    },
    result:(name,args) => {
      if (name === 'analizar_resumen_negocio') {
        return {
          summary:'Resumen ejecutivo de octubre de 2026.',asOf:cut,sources:['dw.fact_ventas','dw.fact_compras'],evidenceCategory:'summary',
          period:{start:'2026-10-01',end:cut},findings:['Las ventas bajaron 19,23 % frente a septiembre.'],
          rows:{headers:['Indicador','Valor','Referencia / hallazgo'],values:[['Ventas confirmadas (COP)','63.000.000,00 COP','82 operaciones']]},
        };
      }
      if (name === 'analizar_concentracion') {
        return {
          summary:'Concentración de compras por proveedor.',asOf:cut,sources:['dw.fact_compras'],evidenceCategory:'concentration',
          period:{start:args.startDate ?? '2026-08-01',end:args.asOf ?? cut},
          findings:['Proveedor A concentró 60,00 % de las compras.'],
          rows:{headers:['Proveedor','Importe (COP)','Participación','Participación acumulada'],values:[['Proveedor A','450,00 COP','60,00 %','60,00 %']]},
        };
      }
      return {summary:'Ventas confirmadas consultadas.',asOf:cut,sources:['dw.fact_ventas'],period:{start:'2026-10-01',end:cut}};
    },
  });

  // 1. Bloqueo inmediato solo-empresa sin llamar al LLM
  for (const outsideMsg of [
    'Dame una receta de pizza casera',
    'Escríbeme un código en Python para ordenar listas',
    'Cuéntame un chiste corto',
  ]) {
    const out = await assistant.answer(admin,{message:outsideMsg});
    assert.equal(out.mode,'guided');
    assert.match(out.text,/Green Intelligence/);
  }
  assert.equal(planned.length,0);
  assert.equal(calls.length,0);

  // 2. Mensajes claros de «no tengo esa información» / alcance por rol
  const seller = await assistant.answer(admin,{message:'¿Cuáles fueron las ventas por vendedor en octubre?'});
  assert.equal(seller.mode,'deterministic');
  assert.equal(seller.research.trace.termination,'source_unavailable');
  assert.match(seller.text,/no tengo información de vendedores/i);

  const salesSupplier = await assistant.answer(admin,{message:'Muéstrame el comportamiento de las ventas por proveedor'});
  assert.equal(salesSupplier.mode,'deterministic');
  assert.equal(salesSupplier.research.trace.termination,'source_unavailable');
  assert.match(salesSupplier.text,/ventas atribuidas por proveedor/i);
  assert.match(salesSupplier.text,/compras por proveedor/i);

  const returns = await assistant.answer(admin,{message:'¿Cuánto sumaron las devoluciones y la cartera vencida?'});
  assert.equal(returns.mode,'deterministic');
  assert.match(returns.text,/no cuento con esa información/i);

  const commercialActor = {id:'com1',role:'commercial',historyScope:'restricted'};
  const denied = await assistant.answer(commercialActor,{message:'¿Cuánto compramos este mes?'});
  assert.equal(denied.mode,'deterministic');
  assert.match(denied.text,/no tiene permiso para consultar Compras/i);
  assert.equal(planned.length,0);
  assert.equal(calls.length,0);

  // 3. Análisis rápido del negocio (despacho directo)
  const quick = await assistant.answer(admin,{message:'Hazme un análisis rápido del negocio'});
  assert.equal(quick.mode,'deterministic');
  assert.equal(quick.research.partial,false);
  assert.equal(calls[0].name,'analizar_resumen_negocio');
  assert.equal(planned.length,0);

  // 4. Seguimiento de hallazgos sobre memoria previa (sin investigations previas)
  const priorOnly = {agent:{asOf:cut,refs:[{tool:'consultar_gold',filters:{dataset:'sales',measures:['amount'],asOf:cut,startDate:'2026-10-01'}}]}};
  const analyzed = await assistant.answer(admin,{message:'Analiza estos hallazgos y dime qué recomiendas',context:priorOnly});
  assert.equal(analyzed.research.partial,false);
  assert.ok(analyzed.research.recommendations.length >= 1);
  assert.equal(calls.some(c => c.name === 'consultar_gold'),true);
  assert.equal(calls.some(c => c.name === 'analizar_concentracion'),true);

  // 5. Comportamiento de proveedores en compras
  const beforeSup = calls.length;
  const suppliers = await assistant.answer(admin,{message:'Muéstrame el comportamiento de nuestros proveedores'});
  assert.equal(suppliers.research.partial,false);
  assert.equal(calls[beforeSup].name,'analizar_concentracion');
  assert.equal(calls[beforeSup].args.dataset,'purchases');
  assert.equal(calls[beforeSup].args.groupBy,'supplier');
});

test('atiende análisis detallado de un año completo por rol sin devolver «¿A qué te refieres?» incluso si falla el LLM', async t => {
  const err = Object.assign(new Error('fallo'),{code:'invalid_response',remoteProvider:'gemini',remoteFailure:'invalid_response'});
  const calls = [];
  const adapter = {
    async plan() { throw err; },
    async synthesize() { throw err; },
  };
  const toolsFor = (_service,actor) => {
    const allowed = actor.role === 'commercial'
      ? ['analizar_resumen_negocio','consultar_gold']
      : ['analizar_resumen_negocio','analizar_resultados_mensuales','analizar_concentracion','consultar_gold'];
    return {
      definitions:allowed.map(tool),
      facets:actor.role === 'commercial' ? ['summary'] : ['summary','profit','concentration'],
      getAsOf:async () => cut,
      async execute(name,args) {
        calls.push({role:actor.role,name,args});
        return {
          summary:`Resultado de ${name} para ${args.startDate ?? 'inicio'}..${args.asOf ?? cut}.`,
          asOf:cut,sources:['dw.fact_ventas'],evidenceCategory:name === 'analizar_resultados_mensuales' ? 'profit' : name === 'analizar_concentracion' ? 'concentration' : 'summary',
          period:{start:args.startDate ?? '2025-01-01',end:args.asOf ?? cut},
          findings:[`Hallazgo de ${name}`],
        };
      },
    };
  };
  const guided = {
    overview:() => ({examples:[]}),
    async answer() { return {text:'¿A qué te refieres? Indica el tema o el dato del negocio que quieres consultar.'}; },
  };
  const assistant = createAgentAssistant({},{adapter,toolsFor,guided});

  const full2025 = await assistant.answer(admin,{message:'Listo entonces necesito que me hagas un analisis bien detallado del año 2025'});
  assert.doesNotMatch(full2025.text,/¿A qué te refieres\?/);
  assert.deepEqual(
    calls.filter(c => c.role === 'admin').map(c => c.name),
    ['analizar_resumen_negocio','analizar_resultados_mensuales','analizar_concentracion']
  );
  assert.ok(calls.filter(c => c.role === 'admin').every(c => c.args.startDate === '2025-01-01' && c.args.asOf === '2025-12-31'));

  const commercialActor = {id:'com2',role:'commercial',historyScope:'restricted'};
  const commercial2025 = await assistant.answer(commercialActor,{message:'Hazme un análisis detallado de 2025'});
  assert.doesNotMatch(commercial2025.text,/¿A qué te refieres\?/);
  assert.deepEqual(calls.filter(c => c.role === 'commercial').map(c => c.name),['analizar_resumen_negocio']);

  const openFallback = await assistant.answer(admin,{message:'¿Qué deberíamos revisar primero ahora mismo en general?'});
  assert.doesNotMatch(openFallback.text,/¿A qué te refieres\?/);
  assert.match(openFallback.text,/Resultado de analizar_resumen_negocio/);
});

test('resuelve rango combinado 2025 y 2026 con gráfico mensual, explica fechas calendario vs observadas y conserva memoria reciente', async t => {
  const calls = [];
  const plannedInputs = [];
  const allowedTools = ['analizar_resumen_negocio','analizar_resultados_mensuales','analizar_concentracion','consultar_cobertura_datos','consultar_gold'];
  const {assistant} = fixture(t,[
    plan(goal('investigacion',3,['summary','profit','concentration'])),
    input => {
      plannedInputs.push(JSON.parse(input.messages[1].content));
      return plan(goal('directa',1),call('consultar_gold',{dataset:'sales',measures:['amount'],asOf:cut}));
    },
  ],{
    registry:{
      definitions:allowedTools.map(tool),
      facets:['summary','profit','concentration','coverage'],
      getAsOf:async () => cut,
    },
    result:(name,args) => {
      calls.push({name,args});
      if (name === 'consultar_cobertura_datos') {
        return {
          summary:'Cobertura disponible en Gold del 02/01/2025 al 31/10/2026.',
          asOf:cut,sources:['dw.fact_ventas','dw.fact_compras'],evidenceCategory:'coverage',
          period:{start:'2025-01-02',end:cut},
          rows:{headers:['Fuente','Registros totales','Primera fecha','Última fecha'],values:[['Compras confirmadas','241','02/01/2025','31/10/2026']]},
        };
      }
      if (name === 'analizar_resultados_mensuales') {
        return {
          summary:`Resultados mensuales (${args.startDate}..${args.asOf}).`,
          asOf:cut,sources:['dw.fact_ventas','dw.fact_compras'],evidenceCategory:'profit',
          period:{start:args.startDate,end:args.asOf},
          chart:{title:'Resultados mensuales (COP)',type:'bar',unit:'COP',labels:['2025-01','2026-10'],series:[{label:'Ventas',values:[100,200]}]},
          rows:{headers:['Mes','Ventas (COP)'],values:[['2025-01','100,00 COP'],['2026-10','200,00 COP']]},
        };
      }
      return {
        summary:`Resultado de ${name} (${args.startDate ?? 'inicio'}..${args.asOf ?? cut}).`,
        asOf:cut,sources:['dw.fact_ventas'],
        evidenceCategory:name === 'analizar_concentracion' ? 'concentration' : 'summary',
        period:{start:args.startDate ?? '2025-01-01',end:args.asOf ?? cut},
      };
    },
  });

  const combined = await assistant.answer(admin,{message:'Ahora el analisis detallado debe ser del año 2025 y 2026, añade graficos al analisis'});
  assert.equal(combined.research.partial,false);
  assert.deepEqual(
    calls.map(c => [c.name,c.args.startDate,c.args.asOf]),
    [
      ['analizar_resumen_negocio','2025-01-01',cut],
      ['analizar_resultados_mensuales','2025-01-01',cut],
      ['analizar_concentracion','2025-01-01',cut],
    ]
  );
  assert.equal(combined.chart.labels.length,2);
  assert.ok(combined.context.agent.turns.length >= 1);
  assert.deepEqual(combined.context.agent.turns[0].tools,['analizar_resumen_negocio','analizar_resultados_mensuales','analizar_concentracion']);

  const beforeBoundary = calls.length;
  const whyDates = await assistant.answer(admin,{
    message:'Porque el analisis del 2025 lo inicias desde el 01/01/2025 y cuando te pido combinar el analisis con el año 2026, el año 2025 inicia desde 02/01/2025?',
    context:combined.context,
  });
  assert.equal(whyDates.mode,'deterministic');
  assert.equal(calls.slice(beforeBoundary).length,1);
  assert.equal(calls.at(-1).name,'consultar_cobertura_datos');
  assert.deepEqual(calls.at(-1).args,{});
  assert.match(whyDates.text,/límite calendario solicitado/i);
  assert.match(whyDates.text,/primera fecha con registros reales/i);

  const next = await assistant.answer(admin,{message:'Importe confirmado',context:whyDates.context});
  assert.equal(next.research.partial,false);
  assert.ok(plannedInputs[0].conversacion_reciente.length >= 2);
  assert.equal(plannedInputs[0].conversacion_reciente[0].herramientas[0],'consultar_cobertura_datos');
});

test('conversa con normalidad, responde capacidades con muletillas y no vuelca resumen ejecutivo ante fallos de LLM', async t => {
  const err = Object.assign(new Error('fallo'),{code:'model_missing',remoteProvider:'gemini',remoteFailure:'busy'});
  const calls = [];
  let llmCalls = 0;
  let goldReads = 0;
  const adapter = {
    async plan() { llmCalls += 1; throw err; },
    async synthesize() { throw err; },
  };
  const toolsFor = (_service,actor) => ({
    definitions:(actor.role === 'commercial' ? ['consultar_gold'] : ['analizar_resumen_negocio','consultar_gold']).map(tool),
    facets:actor.role === 'commercial' ? [] : ['summary'],
    getAsOf:async () => { goldReads += 1; return cut; },
    async execute(name,args) {
      calls.push({name,args});
      return {
        summary:`Resultado de ${name}.`,asOf:cut,sources:['dw.fact_ventas'],evidenceCategory:'summary',
        period:{start:'2026-10-01',end:cut},
      };
    },
  });
  const guided = {
    overview:actor => ({examples:actor.role === 'admin' ? [{label:'Ventas del mes',question:'¿Cuánto vendimos este mes?'}] : []}),
    async answer() { return {text:'¿A qué te refieres? Indica el tema o el dato del negocio que quieres consultar.'}; },
  };
  const assistant = createAgentAssistant({},{adapter,toolsFor,guided});
  const priorContext = {agent:{asOf:cut,refs:[{tool:'consultar_gold',filters:{dataset:'sales',measures:['amount'],dimensions:[],filters:[],asOf:cut}}]}};

  for (const [message,pattern] of [
    ['Okey y que puedes hacer?',/asistente de Green Intelligence.*ventas/i],
    ['Okey',/Perfecto/i],
    ['Perfecto',/Perfecto/i],
    ['Todo bien gracias',/Me alegra/i],
    ['¿Podemos hablar normal?',/conversar con normalidad/i],
    ['¿Cómo te llamas?',/asistente de Green Intelligence/i],
  ]) {
    const res = await assistant.answer(admin,{message,context:priorContext});
    assert.equal(res.mode,'conversation');
    assert.match(res.text,pattern);
    assert.deepEqual(res.context.agent.refs,priorContext.agent.refs);
  }
  assert.equal(llmCalls,0);
  assert.equal(goldReads,0);
  assert.equal(calls.length,0);

  const commercialCaps = await assistant.answer({id:'com1',role:'commercial',historyScope:'restricted'},{message:'Okey y que puedes hacer?'});
  assert.equal(commercialCaps.mode,'conversation');
  assert.match(commercialCaps.text,/catálogo y estado de clientes/i);
  assert.doesNotMatch(commercialCaps.text,/compras \(por proveedor/i);

  const ambiguousDown = await assistant.answer(admin,{message:'Hmm interesante, déjame pensar'});
  assert.equal(ambiguousDown.mode,'conversation');
  assert.doesNotMatch(ambiguousDown.text,/Resultado de analizar_resumen_negocio/);
  assert.equal(calls.length,0);

  const reviewDown = await assistant.answer(admin,{message:'¿Qué deberíamos revisar primero ahora mismo en general?'});
  assert.match(reviewDown.text,/Resultado de analizar_resumen_negocio/);
  assert.equal(calls.length,1);

  const naturalLlm = fixture(t,[
    {content:'Con gusto podemos analizar primero cómo evolucionaron tus clientes antes de pasar a las cifras.',tool_calls:[]},
    {content:'Las ventas subieron $50.000 COP sin consultar herramientas.',tool_calls:[]},
  ],{registry:{definitions:['consultar_gold'].map(tool),getAsOf:async () => cut}});
  const freeChat = await naturalLlm.assistant.answer(admin,{message:'¿Cómo prefieres que abordemos la charla sobre la empresa?'});
  assert.equal(freeChat.mode,'conversation');
  assert.match(freeChat.text,/evolucionaron tus clientes/);
  assert.equal(naturalLlm.calls.length,0);

  const blockedNumbers = await naturalLlm.assistant.answer(admin,{message:'¿Cómo ves la situación actual?'});
  assert.doesNotMatch(blockedNumbers.text,/50\.000/);
});

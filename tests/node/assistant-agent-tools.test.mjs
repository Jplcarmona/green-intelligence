import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentTools } from '../../src/assistant/assistant-agent-tools.mjs';
import { setupAssistantAgentFixture } from './fixtures/assistant-agent-fixture.mjs';

const admin = {role:'admin',active:true};
const dates = {startDate:'2026-10-01',asOf:'2026-10-31',previousStartDate:'2026-09-01',previousAsOf:'2026-09-30'};

test('registra solo herramientas permitidas y rechaza argumentos ajenos sin leer datos', async () => {
  const service = {assistantGold() { assert.fail('Los argumentos no autorizados no llegan a Gold.'); }};
  const commercial = createAgentTools(service,{role:'commercial',active:true});
  assert.ok(commercial.definitions.every(item => item.type === 'function' && item.function.parameters.type === 'object'));
  assert.equal(commercial.definitions.some(item => item.function.name === 'comparar_periodos'),false);
  assert.equal(commercial.facets.includes('products'),false);
  assert.equal(commercial.facets.includes('stock'),true);
  assert.equal((await commercial.execute('consultar_gold',{dataset:'sales',measures:['amount']})).complete,false);
  const salesOnly = createAgentTools(service,{role:'custom',scopedVisibility:true,access:{read:['assistant','sales']}});
  assert.equal((await salesOnly.execute('comparar_periodos',{dataset:'sales',groupBy:'product'})).complete,false);
  assert.equal(salesOnly.facets.includes('buyers'),false);
  const allowed = createAgentTools(service,admin);
  assert.equal((await allowed.execute('sql',{query:'SELECT 1'})).complete,false);
  assert.equal((await allowed.execute('comparar_periodos',{dataset:'sales',asOf:'2026-02-30'})).complete,false);
  assert.equal((await allowed.execute('comparar_periodos',{dataset:'sales',filters:[{field:'currency',op:'eq',value:'COP',sql:'extra'}]})).complete,false);
  assert.deepEqual(createAgentTools(service,{role:'admin',active:false}).definitions,[]);
  assert.deepEqual(createAgentTools({},admin).definitions,[]);
  const aborted = AbortSignal.abort(new Error('Consulta cancelada'));
  await assert.rejects(allowed.execute('comparar_periodos',{dataset:'sales'},aborted),/Consulta cancelada/);
  const controller = new AbortController();
  const delayed = createAgentTools({assistantGold(work) {
    controller.abort(new Error('Consulta cancelada antes de consultar'));
    return work({query() { assert.fail('Una llamada cancelada no ejecuta SQL.'); }},{asOf:'2026-10-31'});
  }},admin);
  await assert.rejects(delayed.execute('comparar_periodos',{dataset:'sales'},controller.signal),/Consulta cancelada antes de consultar/);
});

test('reproduce importes, aportes, cohortes y riesgo del escenario sintético de diagnóstico', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,requests,close} = await setupAssistantAgentFixture();
  t.after(close);
  const tools = createAgentTools(service,admin);
  assert.equal(await tools.getAsOf(),'2026-10-31');
  assert.ok(['comparison','products','buyers','risk','cities','stock','forecast','concentration','trend'].every(item => tools.facets.includes(item)));
  const total = await tools.execute('comparar_periodos',{dataset:'sales',...dates});
  assert.equal(total.evidenceCategory,'comparison');
  assert.deepEqual(total.rows.values[0],['Importe (COP)','78.000.000,00 COP','63.000.000,00 COP','-15.000.000,00 COP','-19,23 %']);
  assert.deepEqual(total.sources,['dw.fact_ventas']);
  assert.deepEqual(total.period,{current:{start:dates.startDate,end:dates.asOf},previous:{start:dates.previousStartDate,end:dates.previousAsOf}});
  assert.deepEqual((await tools.execute('comparar_periodos',{dataset:'sales',startDate:dates.startDate,asOf:dates.asOf})).period,total.period);
  const groups = await tools.execute('comparar_periodos',{dataset:'sales',groupBy:'product',...dates});
  assert.equal(groups.evidenceCategory,'products');
  assert.deepEqual(groups.rows.values.map(row => [row[0],row[3],row[5]]),[
    ['Producto A','-9.000.000,00 COP','60,00 %'],['Producto B','-4.000.000,00 COP','26,67 %'],['Producto C','-2.000.000,00 COP','13,33 %'],
  ]);
  assert.match(groups.findings[0],/Producto A.*60,00 %/);
  assert.match(groups.limitations[0],/aporte contable/);
  const cohort = await tools.execute('comparar_cohortes',dates);
  assert.equal(cohort.evidenceCategory,'buyers');
  assert.deepEqual(cohort.rows.values.map(([,value]) => value),['105','82','65','40','17','-23','-21,90 %','61,90 %']);
  assert.match(cohort.limitations.join(' '),/no confirma un cliente nuevo/);
  const risk = await tools.execute('comparar_riesgo',{...dates,threshold:50});
  assert.equal(risk.evidenceCategory,'risk');
  assert.deepEqual(risk.rows.values.map(row => row.slice(-3,-1)),[['75','18'],['60','29']]);
  assert.match(risk.findings[0],/61,11 %/);
  assert.match(risk.limitations.join(' '),/no cruza clientes en riesgo con los compradores ausentes/);
  assert.ok(requests.every(request => Array.isArray(request.params) && /^\s*(WITH|SELECT)\b/i.test(request.sql)));
});

test('compara otros periodos y filtra de forma literal, e informa falta de cortes predictivos', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,requests,close} = await setupAssistantAgentFixture();
  t.after(close);
  const tools = createAgentTools(service,admin);
  const change = await tools.execute('comparar_periodos',{dataset:'sales',groupBy:'product',asOf:'2026-08-31'});
  assert.deepEqual(change.rows.values.map(row => [row[0],row[3],row[5]]),[
    ['Producto B','250,00 COP','166,67 %'],['Producto A','-100,00 COP','-66,67 %'],
  ]);
  const counted = await tools.execute('comparar_periodos',{dataset:'purchases',metric:'count',asOf:'2026-10-31'});
  assert.deepEqual(counted.rows.values[0],['Registros confirmados','1','2','1','100,00 %']);
  const input = "Bogotá' OR 1=1 --";
  const filtered = await tools.execute('comparar_cohortes',{...dates,filters:[{field:'city',op:'eq',value:input}]});
  assert.equal(filtered.complete,false);
  assert.match(filtered.summary,/No hay compradores/);
  assert.doesNotMatch(requests.at(-1).sql,/OR 1=1/);
  assert.ok(requests.at(-1).params.includes("bogota' or 1=1 --"));
  const risk = await tools.execute('comparar_riesgo',{asOf:'2026-09-30',threshold:50});
  assert.equal(risk.complete,false);
  assert.match(risk.limitations[0],/dos cortes/);
  const onePeriod = await tools.execute('comparar_periodos',{dataset:'sales',asOf:'2026-06-30'});
  assert.equal(onePeriod.complete,false);
  assert.match(onePeriod.limitations.join(' '),/carece de registros confirmados/);
  const top = await tools.execute('analizar_concentracion',{...{startDate:'2026-08-01',asOf:'2026-08-31'},dataset:'sales',groupBy:'product',limit:1});
  assert.deepEqual(top.rows.values[0],['Producto B','450,00 COP','69,23 %','69,23 %']);
  const direct = await tools.execute('consultar_gold',{dataset:'sales',measures:['buyers'],startDate:dates.startDate,asOf:dates.asOf});
  assert.deepEqual(direct.rows.values,[[82]]);
  const recency = await tools.execute('consultar_actividad_clientes',{mode:'period',count:true,startDate:dates.startDate,asOf:dates.asOf});
  assert.match(recency.summary,/40 clientes activos sin compras confirmadas/);
  const unusual = await tools.execute('analizar_tendencia',{dataset:'purchases',months:4});
  assert.equal(unusual.evidenceCategory,'trend');
  assert.deepEqual(unusual.rows.values.at(-1),['2026-10','750,00 COP','50,00 %']);
  assert.match(unusual.findings.at(-1),/mostró una señal atípica/);
  const gaps = await tools.execute('analizar_tendencia',{dataset:'purchases',asOf:'2026-10-15',months:4});
  assert.equal(gaps.complete,false);
  assert.deepEqual(gaps.period,{start:'2026-06-01',end:'2026-09-30'});
  assert.deepEqual(gaps.rows.values[0],['2026-06','Sin datos','—']);
  assert.match(gaps.limitations.join(' '),/serie con huecos/);
  assert.doesNotMatch(gaps.findings.join(' '),/mostró una señal atípica/);
  const constant = await tools.execute('analizar_tendencia',{dataset:'purchases',months:4,metric:'count'});
  assert.match(constant.limitations.join(' '),/no presenta dispersión suficiente/);
  const small = await tools.execute('analizar_tendencia',{dataset:'purchases',months:2});
  assert.equal(small.rows.values.length,2);
  assert.match(small.limitations.join(' '),/al menos tres meses anteriores/);
  const three = await tools.execute('analizar_tendencia',{dataset:'purchases',months:3});
  assert.deepEqual(three.findings,[
    '2026-09 frente a 2026-08: bajó de 550,00 COP a 500,00 COP (cambio -50,00 COP, -9,09 %).',
    'Mayor variación absoluta: 2026-10 frente a 2026-09: subió de 500,00 COP a 750,00 COP (cambio +250,00 COP, 50,00 %).',
  ]);
});

test('separa reactivación observada de primera compra y registra metadatos y cifras crudas verificables', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,close} = await setupAssistantAgentFixture();
  t.after(close);
  const tools = createAgentTools(service,admin);
  const returning = await tools.execute('analizar_reactivacion',{...dates,mode:'returning'});
  assert.deepEqual(returning.chart.series[0].values,[65,1,16]);
  assert.deepEqual(returning.rows.values,[['CLI106','Cliente CLI106','Retoma compra','12/06/2026','12/06/2026','16/10/2026']]);
  assert.match(returning.findings[1],/desde 12\/06\/2026/);
  assert.match(returning.limitations[1],/se limita al historial/);
  const missing = await tools.execute('analizar_reactivacion',{...dates,previousAsOf:'2026-09-29'});
  assert.equal(missing.complete,false);
  assert.match(missing.limitations[0],/periodos consecutivos/);
  const partial = await tools.execute('analizar_reactivacion',{asOf:'2026-10-20',mode:'first_observed',limit:2});
  assert.equal(partial.period.previous.end,'2026-09-30');
  assert.deepEqual(partial.chart.series[0].values,[65,1,16]);
  assert.equal(partial.rows.values.length,2);
  assert.equal(partial.rows.values[0][2],'Primera compra observada');

  const risk = await tools.execute('consultar_gold',{dataset:'risk',measures:['probability'],dimensions:['model']});
  assert.deepEqual(risk.predictionMetadata.map(item => [item.model,item.version,item.coverage.scored]),[
    ['churn-forecast','inactividad-ciclo-v1',60],['purchase-forecast','bosque-recompra-v2',1],
  ]);
  assert.equal(risk.predictionMetadata[0].horizon.minimum,61);
  assert.equal(risk.predictionMetadata[1].horizon.through,'2026-11-30');
  assert.equal(risk.predictionMetadata[1].generatedAt,'2026-10-31T07:00:00.000Z');
  assert.equal(risk.predictionMetadata[1].validity.relation,'exact');
  assert.ok(risk.predictionMetadata.every(item => item.variables.length));

  const forecast = await tools.execute('consultar_gold',{dataset:'forecast',measures:['units'],dimensions:['date']});
  assert.deepEqual(forecast.predictionMetadata[0].horizon,{unit:'weeks',length:4,windowStart:'2026-11-02',windowEnd:'2026-11-29'});
  assert.equal(forecast.predictionMetadata[0].model,'forecast');
  assert.equal(forecast.predictionMetadata[0].generatedAt,'2026-10-31T09:00:00.000Z');
  assert.deepEqual(forecast.chartFrame.columns[0],{label:'Fecha',role:'dimension',temporal:true});
  assert.ok(forecast.chartFrame.rows.every(row => row.at(-1) === 15));

  const customer = await tools.execute('ficha_cliente',{query:'CLI001'});
  assert.deepEqual(customer.entities,[{kind:'client',id:'CLI001',label:'Cliente CLI001'}]);
  assert.equal(customer.predictionMetadata.find(item => item.model === 'churn-forecast').trainedAsOf,'2026-08-31');
  assert.equal(customer.predictionMetadata.find(item => item.model === 'purchase-forecast').coverage.scored,1);
  const product = await tools.execute('ficha_producto',{query:'A'});
  assert.deepEqual(product.entities,[{kind:'product',id:'A',label:'Producto A'}]);
  assert.equal(product.predictionMetadata[0].horizon.windowEnd,'2026-11-29');
});

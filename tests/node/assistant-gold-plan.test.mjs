import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistant } from '../../src/assistant/assistant.mjs';
import { goldCatalog } from '../../src/assistant/assistant-gold-analysis.mjs';
import { composeGoldPlan, validGoldContext, validateModelGold } from '../../src/assistant/assistant-gold-plan.mjs';
import { explicitSpan, normalize } from '../../src/assistant/assistant-query.mjs';

const actor = { role:'admin', active:true };
const catalog = goldCatalog(actor);
const asOf = '2026-10-31';

test('reconoce «cada» como desglose de Gold en distintos ejes y conserva el periodo de seguimiento', () => {
  const sales = {kind:'sales',period:'month',asOf};
  for (const [question,dimensions] of [
    ['Dime las ventas de cada ciudad',['city']],
    ['Ventas en cada uno de los sectores',['segment']],
    ['Ventas de cada ciudad y producto en octubre',['city','product']],
    ['Ventas de cada día en octubre',['date']],
  ]) {
    const plan = composeGoldPlan(question,sales,null,catalog,asOf);
    assert.deepEqual(plan.dimensions,dimensions,question);
    assert.equal(plan.startDate,'2026-10-01');
    assert.equal(plan.limit,catalog.limits.rows);
  }
  const purchases = {kind:'purchases',period:'month',asOf};
  const provider = composeGoldPlan('Compras a cada proveedor',purchases,null,catalog,asOf);
  assert.deepEqual(provider.dimensions,['supplier']);
  assert.deepEqual(provider.filters,[]);
  const twoMetrics = composeGoldPlan('Número de ventas de cada ciudad y facturación',sales,null,catalog,asOf);
  assert.deepEqual(twoMetrics.measures,['amount','count']);
  assert.match(composeGoldPlan('Compras de cada ciudad',purchases,null,catalog,asOf).clarify,/ciudad del cliente para ventas/);
  assert.match(composeGoldPlan('Ventas de cada tienda',sales,null,catalog,asOf).interpretation[0],/Pediste un desglose/);

  const previous = { dataset:'sales', measures:['count'],dimensions:['product'],asOf:'2025-09-30',startDate:'2025-09-01',
    filters:[{field:'currency',op:'eq',value:'USD'}] };
  const follow = composeGoldPlan('De cada ciudad',null,previous,catalog,asOf);
  assert.deepEqual(follow.dimensions,['city']);
  assert.deepEqual(follow.filters,previous.filters);
  assert.deepEqual(follow.measures,previous.measures);
  assert.equal(follow.asOf,previous.asOf);
});

test('combina medidas y ejes sin tomar el periodo como otro eje', () => {
  const result = composeGoldPlan('Importe total y número de ventas por ciudad y mes este año',
    { kind:'sales', period:'year', asOf },null,catalog,asOf);
  assert.deepEqual(result.measures,['amount','count']);
  assert.deepEqual(result.dimensions,['month','city']);
  assert.equal(result.startDate,'2026-01-01');
});

test('la cortesía conserva el desglose explícito y pide precisión si el modelo está ocupado', async () => {
  const assistant = createAssistant({
    async assistantGold(work) {
      assert.equal(work,undefined,'Un desglose sin confirmar no debe ejecutar otra consulta.');
      return { revision:'1',asOf,source:'synthetic' };
    },
  },{plan:async()=>null});
  const intent = { kind:'sales',period:'month',asOf };
  for (const courtesy of ['Por favor, ','Por gentileza, ','Por  favor, ']) {
    const direct = composeGoldPlan(courtesy + 'ventas por ciudad en octubre',intent,null,catalog,asOf);
    assert.deepEqual(direct.dimensions,['city']);
    assert.deepEqual(direct.measures,['amount']);
    const answer = await assistant.answer(actor,{
      message:courtesy + 'desglosa lo vendido en octubre según el lugar de residencia de nuestros compradores',
    });
    assert.match(answer.text,/qué grupo/i);
    assert.equal(answer.rows,undefined);
  }
});

test('un filtro de seguimiento conserva el grupo, el periodo y las métricas', () => {
  const earlier = { dataset:'sales',measures:['amount','buyers'],dimensions:['city','month'],filters:[],asOf,startDate:'2026-09-01' };
  const result = composeGoldPlan('Solo moneda USD',null,validGoldContext(earlier,catalog),catalog,asOf);
  assert.deepEqual(result.measures,earlier.measures);
  assert.deepEqual(result.dimensions,earlier.dimensions);
  assert.equal(result.startDate,earlier.startDate);
  assert.deepEqual(result.filters,[{field:'currency',op:'eq',value:'USD'}]);
});

test('la consulta Gold conserva la entidad resuelta al agregar moneda', () => {
  const intent = { kind:'sales',period:'month',asOf,query:'CLIENTE-7',groupBy:'client',resolvedEntity:true };
  const result = composeGoldPlan('Solo moneda USD',intent,null,catalog,asOf);
  assert.ok(result.filters.some(filter => filter.field === 'client_id' && filter.value === 'CLIENTE-7'));
  assert.ok(result.filters.some(filter => filter.field === 'currency' && filter.value === 'USD'));
});

test('valida filtros concretos y no acepta fuentes distintas de las publicadas al rol', () => {
  const unauthorized = goldCatalog({ role:'commercial', active:true });
  const result = { dataset:'sales', measures:['amount'], dimensions:['city'], filters:[] };
  assert.equal(validGoldContext(result,unauthorized),null);
  const fabricated = { ...result, filters:[{field:'city',op:'eq',value:'Cartagena'}] };
  assert.equal(validateModelGold(fabricated,'Ventas en Medellín',null,null,catalog,asOf),null);
  assert.equal(validateModelGold({ ...result, dataset:'green_intelligence.users' },'Usuarios',null,null,catalog,asOf),null);
  const spend = validateModelGold({ dataset:'purchases', measures:['amount','count'], dimensions:['supplier'] },
    '¿Cuánto desembolsamos a nuestros abastecedores este mes?',{ asOf,period:'month' },null,catalog,asOf);
  assert.deepEqual(spend.measures,['amount']);
  assert.deepEqual(spend.dimensions,[]);
  assert.equal(spend.startDate,'2026-10-01');
});

test('separa días exactos, cortes acumulados y periodos de calendario', () => {
  const period = (question,reference) => explicitSpan(normalize(question),asOf,reference);
  assert.deepEqual(period('Ventas del 15/10/2026'),{ startDate:'2026-10-15',asOf:'2026-10-15',period:'all' });
  assert.deepEqual(period('Ventas con corte al 15/10/2026'),{ asOf:'2026-10-15',period:'month' });
  assert.deepEqual(period('Ventas el 15/10'),{ invalidDate:true });
  assert.deepEqual(period('Ventas de 2025'),{ startDate:'2025-01-01',asOf:'2025-12-31',period:'year' });
  assert.equal(period('Ventas de 2025 y 2026').ambiguousDates,true);
  assert.equal(period('Ventas del tercer trimestre de 2026').startDate,'2026-07-01');
  assert.equal(period('Ventas durante la primera quincena de octubre').asOf,'2026-10-15');
  assert.equal(period('Ventas de la semana pasada').startDate,'2026-10-19');
  assert.equal(period('Y el mes anterior','2025-09-30').startDate,'2025-08-01');
});

test('conserva desgloses y medidas al comparar periodos o tipos de operación', () => {
  const sales = { kind:'sales',period:'month',compare:true,asOf };
  const periods = composeGoldPlan('Compara facturación y compradores por ciudad de octubre frente al mes anterior',sales,null,catalog,asOf);
  assert.equal(periods.axis,'Periodo');
  assert.deepEqual(periods.parts.map(({startDate,asOf}) => [startDate,asOf]),[
    ['2026-10-01','2026-10-31'],['2026-09-01','2026-09-30'],
  ]);
  for (const part of periods.parts) {
    assert.deepEqual(part.measures,['amount','buyers']);
    assert.deepEqual(part.dimensions,['city']);
  }
  const operations = composeGoldPlan('Compara ventas y compras por mes este año',sales,null,catalog,asOf);
  assert.equal(operations.axis,'Operación');
  assert.deepEqual(operations.parts.map(({dataset,startDate,dimensions}) => [dataset,startDate,dimensions]),[
    ['sales','2026-01-01',['month']],['purchases','2026-01-01',['month']],
  ]);
  assert.match(composeGoldPlan('Compras por proveedor y ciudad',{ kind:'purchases' },null,catalog,asOf).clarify,/ciudad del cliente/);
});

test('distingue los filtros de moneda y estado de un eje y de un umbral estricto', () => {
  const intent = { kind:'sales',period:'month',asOf };
  const plan = question => composeGoldPlan(question,intent,null,catalog,asOf);
  assert.deepEqual(plan('Top 3 productos por facturación, solo moneda USD').dimensions,['product']);
  assert.deepEqual(plan('Ventas en COP y USD').dimensions,['currency']);
  assert.deepEqual(plan('Ventas en COP y USD').filters,[]);
  assert.deepEqual(plan('Ventas de más de 1 millón COP').filters,[{ field:'amount',op:'gt',value:1_000_000 }]);
  assert.deepEqual(plan('Ventas confirmadas sin contar las anuladas').filters,[{ field:'status',op:'eq',value:'confirmed' }]);
  assert.deepEqual(plan('Ventas sin descuento').filters,[{ field:'discount',op:'eq',value:0 }]);
  assert.deepEqual(plan('Ventas de clientes inactivos').filters,[{ field:'customer_active',op:'eq',value:false }]);
  const purchases = composeGoldPlan('Compras al menos 5 mil COP',{ ...intent,kind:'purchases' },null,catalog,asOf);
  assert.deepEqual(purchases.filters,[{ field:'amount',op:'gte',value:5_000 }]);
});

test('modifica una consulta anterior de Gold en lugar de restablecer los demás filtros', () => {
  const prior = { dataset:'sales',period:'year',asOf,startDate:'2026-01-01',dimensions:['month','city'],
    measures:['amount','count'],filters:[{field:'currency',op:'eq',value:'USD'}],limit:10 };
  const follow = question => composeGoldPlan(question,null,prior,catalog,asOf);
  assert.deepEqual(follow('Ahora sin filtro de moneda').filters,[]);
  assert.deepEqual(follow('Solo por ciudad').dimensions,['city']);
  assert.deepEqual(follow('Solo por ciudad').filters,prior.filters);
  assert.deepEqual(follow('Ahora sin ciudad').dimensions,['month']);
  assert.equal(follow('Top 3').limit,3);
  const months = follow('Y todos los meses');
  assert.equal(months.orderBy,'month');
  assert.equal(months.order,'asc');
  assert.deepEqual(months.dimensions,prior.dimensions);
});

test('una pregunta completa de ranking comienza su propia consulta', () => {
  const prior = { dataset:'sales', asOf, startDate:'2026-01-01', dimensions:['city'], measures:['amount'],
    filters:[{field:'currency',op:'eq',value:'USD'}],limit:10 };
  const result = composeGoldPlan('Top 2 productos por facturación, solo moneda COP',
    { kind:'sales',period:'all',groupBy:'product',limit:2,asOf },prior,catalog,asOf);
  assert.deepEqual(result.dimensions,['product']);
  assert.equal(result.startDate,undefined);
  assert.deepEqual(result.filters,[{field:'currency',op:'eq',value:'COP'}]);
});

test('el periodo de un pronóstico selecciona semanas y conserva el corte de datos', () => {
  const result = composeGoldPlan('¿Cuánto se espera vender en noviembre de 2026?',null,null,catalog,asOf);
  assert.equal(result.dataset,'forecast');
  assert.equal(result.asOf,'2026-10-31');
  assert.equal(result.startDate,'2026-11-01');
  assert.deepEqual(result.filters,[{field:'date',op:'lte',value:'2026-11-30'}]);
});

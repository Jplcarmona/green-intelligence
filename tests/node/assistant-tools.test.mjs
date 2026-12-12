import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantCapabilities, runAssistantTool } from '../../src/assistant/assistant-tools.mjs';

const admin = { role: 'admin', active: true };
const commercial = { role: 'commercial', active: true };
const cutoff = '2026-10-31';
const customers = [
  { id:'c1', name:'Comercial Norte', city:'Bogotá', segment:'Industria', active:true, lastPurchase:'2026-10-07', classification:'regular' },
  { id:'c2', name:'Comercial Sur', city:'Bogotá', segment:'Retail', active:true },
  { id:'c3', name:'Otro cliente', city:'Medellín', segment:'Industria', active:true },
];
const products = [{ id:'p1', name:'Caja ecológica', unit:'cajas', category:'Empaques', active:true }];

function fixture(collections = {}) {
  return {
    async health() { return { source:'synthetic', asOf:cutoff }; },
    async list(resource) {
      assert.ok(Object.hasOwn(collections, resource), `Consulta no prevista a ${resource}`);
      return collections[resource];
    },
  };
}

test('el alcance financiero se bloquea antes de consultar y la ficha comercial respeta predicciones autorizadas', async () => {
  assert.deepEqual(assistantCapabilities(commercial), ['client', 'product', 'stock', 'suggestions']);
  assert.deepEqual(assistantCapabilities({ ...admin, active:false }), []);
  assert.match((await runAssistantTool({}, commercial, { kind:'sales' })).text, /rol/i);
  assert.match((await runAssistantTool({}, commercial, { kind:'purchases' })).text, /rol/i);
  const service = {
    ...fixture({ clients:customers }),
    async predictionDetails(type, id, models, options) {
      assert.deepEqual([type, id, models, options], ['clients', 'c1', ['purchase-forecast', 'churn-forecast'], { asOf:cutoff, refresh:false }]);
      return { models:[{ name:'purchase-forecast', status:'predicted', rows:[{ probability:0.6 }] },
        { name:'churn-forecast', status:'inactivity-reached', inactivity:{ targetDate:'2026-10-27' } }] };
    },
  };
  const ambiguous = await runAssistantTool(service, commercial, { kind:'client', query:'comercial' });
  assert.equal(ambiguous.rows.values.length, 2);
  const customer = await runAssistantTool(service, commercial, { kind:'client', query:'c1' });
  assert.match(customer.text, /Recompra a 30 días · 60 %/);
  assert.match(customer.text, /Umbral alcanzado el 27\/10\/2026/);
  assert.doesNotMatch(customer.text, /COP/);
  assert.equal(customer.href, '#predictions');
});

test('el informe mensual compara con el mismo día posible del mes anterior', async () => {
  const dates = [];
  const result = await runAssistantTool({ ...fixture(), async dashboard({ asOf }) {
    dates.push(asOf);
    return { summary:{ salesCop:asOf.startsWith('2026-03') ? '1200.25' : '1000.00', salesCount:2 } };
  } }, admin, { kind:'sales', asOf:'2026-03-31', compare:true });
  assert.deepEqual(dates, ['2026-03-31', '2026-02-28']);
  assert.match(result.text, /subió 20,0 %/);
  assert.match(result.text, /TRM simulada guardada/);
  assert.equal(result.rows.values[1][0], '01/02/2026 al 28/02/2026');
});

test('el corte futuro devuelve la cobertura y el desglose por sector usa ventas confirmadas y conversión exacta', async () => {
  const future = await runAssistantTool(fixture(), admin, { kind:'sales', asOf:'2026-11-01' });
  assert.match(future.text, /último corte disponible es el 31\/10\/2026/);
  assert.equal(future.asOf, cutoff);
  const sale = { quantity:'1', unitPrice:'0.004', discount:'0', currency:'COP', status:'confirmed', date:'2026-10-20' };
  const result = await runAssistantTool(fixture({ clients:customers, sales:[
    { ...sale, clientId:'c1' }, { ...sale, clientId:'c1' },
    { ...sale, clientId:'c2', unitPrice:'1.5', rate:'4000', discount:'10', currency:'USD' },
    { ...sale, clientId:'c3', unitPrice:'1000' },
    { ...sale, clientId:'c1', unitPrice:'2000', status:'voided' },
    { ...sale, clientId:'c1', unitPrice:'3000', date:'2026-11-01' },
  ] }), admin, { kind:'sales', period:'year', city:'bogota', groupBy:'segment' });
  assert.match(result.text, /3 ventas en Bogotá confirmadas por 5\.400,01 COP/);
  assert.deepEqual(result.rows.values.map(row => row.slice(0, 2)), [['Retail', '5.400,00'], ['Industria', '0,01']]);
});

test('el desglose comparativo ordena por contribución a la caída y muestra ambas cifras y la variación', async () => {
  const items = [...products, { id:'p2', name:'Bolsa' }];
  const sale = (productId, date, amountCop) => ({ productId, date, amountCop, status:'confirmed' });
  const result = await runAssistantTool(fixture({ products:items, sales:[
    sale('p1', '2026-09-05', '70'), sale('p2', '2026-09-05', '20'),
    sale('p1', '2026-10-05', '10'), sale('p2', '2026-10-05', '70'),
  ] }), admin, { kind:'sales', groupBy:'product', compare:true });
  assert.match(result.text, /aporte a la caída/);
  assert.deepEqual(result.rows.headers, ['Producto', 'Importe actual (COP)', 'Aporte actual', 'Importe previo (COP)', 'Variación (COP)']);
  assert.deepEqual(result.rows.values, [
    ['Caja ecológica', '10,00', '12,5 %', '70,00', '-60,00'],
    ['Bolsa', '70,00', '87,5 %', '20,00', '+50,00'],
  ]);
});

test('el ranking de clientes admite límite y orden tanto en importe como en cantidad de registros', async () => {
  const sales = [
    { clientId:'c1', date:'2026-01-03', amountCop:'3', status:'confirmed' },
    { clientId:'c1', date:'2026-10-05', amountCop:'4', status:'confirmed' },
    { clientId:'c2', date:'2026-10-05', amountCop:'200', status:'confirmed' },
    { clientId:'c3', date:'2026-10-05', amountCop:'10', status:'voided' },
  ];
  const service = fixture({ clients:customers, sales });
  const intent = { kind:'sales', period:'all', groupBy:'client', limit:1 };
  const biggest = await runAssistantTool(service, admin, { ...intent, metric:'amount', order:'desc' });
  assert.equal(biggest.rows.values[0][0], 'Comercial Sur');
  assert.match(biggest.text, /Se muestran 1 de 2 grupos/);
  const smallest = await runAssistantTool(service, admin, { ...intent, metric:'amount', order:'asc' });
  assert.equal(smallest.rows.values[0][0], 'Comercial Norte');
  assert.equal(smallest.rows.values[0][1], '7,00');
  const mostRecords = await runAssistantTool(service, admin, { ...intent, metric:'count' });
  assert.deepEqual(mostRecords.rows.values, [['Comercial Norte', '2']]);
  assert.equal(mostRecords.context.limit, 1);
  assert.match((await runAssistantTool({}, admin, { ...intent, limit:51 })).text, /50 resultados/);
});

test('el ranking por cantidades separa unidades del catálogo por cliente', async () => {
  const items = [...products, { id:'p2', name:'Papel', unit:'kg' }];
  const record = (clientId, productId, quantity) => ({ clientId, productId, quantity, date:'2026-10-05', status:'confirmed' });
  const answer = await runAssistantTool(fixture({ clients:customers, products:items, sales:[
    record('c1', 'p1', '1.125'), record('c1', 'p1', '2'), record('c2', 'p1', '1'), record('c1', 'p2', '25'),
  ] }), admin, { kind:'sales', groupBy:'client', metric:'units' });
  assert.match(answer.text, /por unidad del catálogo/);
  assert.deepEqual(answer.rows.headers, ['Cliente', 'Unidad', 'Cantidad']);
  assert.deepEqual(answer.rows.values, [['Comercial Norte', 'cajas', '3,125'], ['Comercial Sur', 'cajas', '1'], ['Comercial Norte', 'kg', '25']]);
});

test('el ticket promedio usa el importe agregado por registro confirmado dentro del rango', async () => {
  const record = (date, unitPrice, status = 'confirmed') => ({ date, quantity:'1', unitPrice, status });
  const answer = await runAssistantTool(fixture({ sales:[
    record('2026-10-05', '100'), record('2026-10-11', '10.004'), record('2026-10-12', '10.012'),
    record('2026-10-12', '30', 'voided'), record('2026-10-13', '200'),
  ] }), admin, { kind:'sales', asOf:'2026-10-12', startDate:'2026-10-11', metric:'average' });
  assert.match(answer.text, /2 ventas confirmadas con un ticket promedio de 10,01 COP por registro/);
  assert.equal(answer.context.startDate, '2026-10-11');
});

test('el rango compara los mismos días anteriores y las compras se agrupan por proveedor o mes', async () => {
  const purchase = (date, supplier, amountCop) => ({ date, supplier, amountCop, status:'confirmed' });
  const service = fixture({ purchases:[
    purchase('2026-09-27', 'Fuera del rango', '1000'), purchase('2026-09-28', 'Proveedor A', '20'),
    purchase('2026-09-29', 'Proveedor A', '30'), purchase('2026-09-30', 'Proveedor B', '10'),
    purchase('2026-10-01', 'Proveedor A', '50'), purchase('2026-10-02', 'Fuera del corte', '1000'),
  ] });
  const intent = { kind:'purchases', startDate:'2026-09-30', asOf:'2026-10-01' };
  const suppliers = await runAssistantTool(service, admin, { ...intent, groupBy:'supplier', metric:'count', compare:true });
  assert.match(suppliers.text, /periodo comparable del 28\/09\/2026 al 29\/09\/2026/);
  assert.deepEqual(suppliers.rows.values, [['Proveedor A', '1', '2', '-1'], ['Proveedor B', '1', '0', '+1']]);
  const months = await runAssistantTool(service, admin, { ...intent, groupBy:'month', metric:'amount' });
  assert.deepEqual(months.rows.values.map(row => row.slice(0, 2)), [['2026-09', '10,00'], ['2026-10', '50,00']]);
});

test('la rentabilidad requiere costo de venta y devuelve facturación expresamente como referencia', async () => {
  const answer = await runAssistantTool(fixture({ clients:customers, sales:[
    { clientId:'c1', date:'2026-10-05', amountCop:'75', status:'confirmed' },
    { clientId:'c2', date:'2026-10-05', amountCop:'50', status:'confirmed' },
  ] }), admin, { kind:'sales', metric:'profit', groupBy:'client', limit:1 });
  assert.match(answer.text, /costo de venta validado.*facturación es una referencia/i);
  assert.equal(answer.context.metric, 'profit');
  assert.equal(answer.rows.headers[1], 'Facturación actual (COP)');
  assert.equal(answer.rows.values[0][0], 'Comercial Norte');
});

test('el pronóstico del producto solo lee el resultado guardado y el inventario distingue cero de ausencia', async () => {
  const service = { ...fixture({ products, stock:[
    { productId:'p1', date:'2026-10-02', quantity:'12' }, { productId:'p1', date:'2026-10-18', quantity:'0' },
    { productId:'p1', date:'2026-11-01', quantity:'40' },
  ] }), async predictionDetails(type, id, models, options) {
    assert.deepEqual([type, id, models, options], ['products', 'p1', ['forecast'], { asOf:cutoff, refresh:false }]);
    return { models:[{ name:'forecast', asOf:cutoff, rows:[{ week:'2026-11-02', quantity:'3' }, { week:'2026-11-09', quantity:'4' }] }] };
  } };
  const product = await runAssistantTool(service, admin, { kind:'product', query:'caja ecologica' });
  assert.match(product.text, /estima 7 cajas/);
  const stock = await runAssistantTool(service, commercial, { kind:'stock', query:'p1' });
  assert.match(stock.text, /saldo calculado.*0 cajas al 31\/10\/2026/);
  assert.equal(stock.rows.values[0][1], '0');
  assert.equal(stock.rows.values[0][3], '18/10/2026');
});

test('los pedidos sugeridos son propuestas registradas, con las decisiones previas fuera del conteo', async () => {
  const suggestion = { clientId:'c1', productId:'p1', expectedDate:'2026-11-03', lastDate:'2026-10-07', quantity:'4' };
  const service = fixture({ clients:customers, products, suggestions:[
    { ...suggestion, status:'suggested' }, { ...suggestion, status:'confirmed', quantity:'8' },
    { ...suggestion, status:'suggested', lastDate:'2026-11-01', quantity:'10' },
  ] });
  const result = await runAssistantTool(service, commercial, { kind:'suggestions', query:'c1' });
  assert.match(result.text, /propuesta comercial/);
  assert.deepEqual(result.rows.values, [['Comercial Norte', 'Caja ecológica', '4', '03/11/2026']]);
});

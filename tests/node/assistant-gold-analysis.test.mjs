import assert from 'node:assert/strict';
import test from 'node:test';
import { goldCatalog, queryGold } from '../../src/assistant/assistant-gold-analysis.mjs';

const meta = { asOf: '2026-10-31', source: 'synthetic', revision: '4' };
const admin = { role: 'admin' };
const commercial = { role: 'commercial' };

function connection(rows) {
  const requests = [];
  return { requests, async query(sql, params) {
    requests.push({ sql, params });
    return { rows };
  } };
}

test('el catálogo público omite SQL y respeta el alcance financiero del rol', async () => {
  assert.deepEqual(goldCatalog(admin).datasets.map(row => row.id), ['sales', 'purchases', 'customers', 'products', 'stock', 'forecast', 'risk']);
  assert.deepEqual(goldCatalog(commercial).datasets.map(row => row.id), ['customers', 'products', 'stock', 'risk']);
  assert.doesNotMatch(JSON.stringify(goldCatalog(admin)), /dw\.fact_ventas|COUNT\(/);
  const client = connection([]);
  await assert.rejects(queryGold(client, commercial, { dataset: 'sales', measures: ['amount'] }, meta), { status: 403 });
  assert.deepEqual(client.requests, []);
});

test('rankings de Gold combinan métricas y orden SQL, con filtros literalizados y límite', async () => {
  const client = connection([
    { d0: 'Cliente A (c1)', m0: '1250.50', m1: '4', matched_rows: '4' },
    { d0: 'Cliente B (c2)', m0: '800.12', m1: '2', matched_rows: '2' },
  ]);
  const filter = "BoGOTÁ' OR 1=1 --";
  const result = await queryGold(client, admin, {
    dataset: 'sales', measures: ['amount', 'count'], dimensions: ['client'], filters: [{ field: 'city', op: 'contains', value: filter }],
    startDate: '2026-10-01', orderBy: 'amount', order: 'desc', limit: 1,
  }, meta);
  assert.deepEqual(result.rows.values, [['Cliente A (c1)', '1.250,50', 4]]);
  assert.match(result.text, /Hay más resultados/);
  assert.match(result.interpretation[0], /Ventas confirmadas por cliente, con Facturación \(COP\) y Registros confirmados/);
  assert.ok(result.interpretation[0].includes('Ciudad contiene «' + filter + '»'));
  assert.match(result.interpretation[0], /Del 01\/10\/2026 al 31\/10\/2026.*Orden descendente por Facturación \(COP\).*Hasta 1 resultado/);
  assert.deepEqual(result.sources, ['dw.fact_ventas', 'dw.dim_cliente']);
  const [{ sql, params }] = client.requests;
  assert.match(sql, /^SELECT /);
  assert.match(sql, /ORDER BY m0 DESC NULLS LAST, d0 ASC NULLS LAST LIMIT \$5/);
  assert.match(sql, /f.estado = 'confirmed'/);
  assert.doesNotMatch(sql, /OR 1=1|silver\.|green_intelligence\./);
  assert.deepEqual(params, ['4', '2026-10-31', '2026-10-01', "bogota' or 1=1 --", 2]);
});

test('la unidad separa cantidades y los promedios de costo separan unidad y moneda original', async () => {
  const stock = connection([{ d0: 'kg', m0: '3.125000', matched_rows: '1' }]);
  const inventory = await queryGold(stock, commercial, { dataset: 'stock', measures: ['quantity'] }, meta);
  assert.deepEqual(inventory.rows, { headers: ['Unidad', 'Cantidad'], values: [['kg', '3,125']] });
  assert.match(stock.requests[0].sql, /dw\.saldo_inventario\(\$1::date\)/);
  assert.match(stock.requests[0].sql, /f\.cantidad IS NOT NULL/);

  const cost = connection([{ d0: 'cajas', d1: 'USD', m0: '9.87', m1: '0.00', matched_rows: '2' }]);
  const result = await queryGold(cost, admin, { dataset: 'purchases', measures: ['average_price', 'average_discount'] }, meta);
  assert.deepEqual(result.rows.headers, ['Unidad', 'Moneda original', 'Costo unitario promedio', 'Descuento promedio (%)']);
  assert.deepEqual(result.rows.values, [['cajas', 'USD', '9,87', '0,00']]);
  assert.match(cost.requests[0].sql, /ROUND\(AVG\(f.costo_unitario\), 2\)/);
  assert.match(cost.requests[0].sql, /ORDER BY d0 ASC NULLS LAST, d1 ASC NULLS LAST, m0 DESC/);
  assert.match(result.interpretation[0], /Orden descendente por Costo unitario promedio dentro de cada grupo de unidad y moneda original/);
  await assert.rejects(queryGold(cost, admin, { dataset: 'purchases', measures: ['average_price'], dimensions: ['month', 'product'] }, meta), { status: 422 });
});

test('una consulta explícita de anuladas excluye el default confirmado y usa etiquetas exactas', async () => {
  const client = connection([{ m0: '100.00', m1: '2', matched_rows: '2' }]);
  const result = await queryGold(client, admin, {
    dataset: 'sales', measures: ['amount', 'buyers'], filters: [{ field: 'status', op: 'eq', value: 'voided' }],
  }, meta);
  assert.equal(result.label, 'Ventas anuladas');
  assert.deepEqual(result.rows.headers, ['Importe de registros anulados (COP)', 'Clientes con registros anulados']);
  assert.match(client.requests[0].sql, /f.estado = \$3::text/);
  assert.doesNotMatch(client.requests[0].sql, /f.estado = 'confirmed'/);
  assert.deepEqual(client.requests[0].params, ['4', '2026-10-31', 'voided', 11]);
  await assert.rejects(queryGold(client, admin, {
    dataset: 'sales', measures: ['count'], filters: [{ field: 'status', op: 'contains', value: 'voided' }],
  }, meta), { status: 400 });
});

test('propiedades desconocidas se rechazan antes de SQL y el corte respeta cobertura y catálogos vigentes', async () => {
  const client = connection([]);
  await assert.rejects(queryGold(client, admin, { dataset: 'sales', measures: ['COUNT(*)'] }, meta), { status: 400 });
  await assert.rejects(queryGold(client, admin, { dataset: 'sales', measures: ['count'], orderBy: 'amount' }, meta), { status: 400 });
  await assert.rejects(queryGold(client, admin, { dataset: 'sales', measures: ['count'], asOf: '2026-11-01' }, meta), { status: 422 });
  await assert.rejects(queryGold(client, admin, { dataset: 'products', measures: ['count'], asOf: '2026-10-01' }, meta), { status: 422 });
  assert.deepEqual(client.requests, []);
});

test('risk separa modelos y reporta su corte y cobertura guardada sin cargar artefactos', async () => {
  const client = connection([{ d0: 'Inactividad comercial', m0: '61.00', m1: '1', matched_rows: '1', saved_cutoff: '2026-10-05' }]);
  await assert.rejects(queryGold(client, { role:'operations' }, { dataset:'risk', measures:['count'] }, meta), { status: 403 });
  assert.deepEqual(client.requests, []);
  const result = await queryGold(client, commercial, { dataset:'risk', measures:['probability', 'customers'] }, meta);
  assert.equal(result.context.savedCutoff, '2026-10-05');
  assert.match(result.text, /parte de los clientes activos/);
  assert.deepEqual(result.rows, { headers:['Modelo', 'Probabilidad guardada media (%)', 'Clientes con inferencia guardada'],
    values:[['Inactividad comercial', '61,00', 1]] });
  assert.deepEqual(result.sources, ['dw.inferencias_cliente', 'dw.dim_cliente']);
  const [{ sql, params }] = client.requests;
  assert.match(sql, /fecha_corte = saved_cutoff/);
  assert.match(sql, /DISTINCT ON \(cliente_id, modelo\)/);
  assert.doesNotMatch(sql, /artefacto|dw\.modelos_cliente|green_intelligence\.|silver\./);
  assert.ok(params.includes('bosque-recompra-v2') && params.includes('inactividad-ciclo-v1'));
});

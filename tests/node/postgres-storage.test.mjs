import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createService } from '../../src/core/service.mjs';
import { openRelationalStore } from '../../src/database/postgres-storage.mjs';
import { createAuth } from '../../src/core/auth.mjs';
import { warehouseChurnForecast } from '../../src/database/warehouse.mjs';

const modulePath = process.env.GREEN_PGLITE_MODULE;

function enginePool(db) {
  const query = async (sql, params) => sql.startsWith('BEGIN;') ? db.exec(sql) : db.query(sql, params);
  return { query, async connect() { return { query, release() {} }; }, end: () => db.close() };
}

test('enlaza proveedores y conserva las compras y los importes al migrar', { skip:!modulePath }, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite();
  t.after(() => db.close());
  const pool = enginePool(db);
  const service = await createService({ databasePool:pool });
  const originalPurchases = (await service.list('purchases')).length;
  const actor = {role:'admin'};
  const product = (await service.list('products'))[0];
  const entry = { productId:product.id, date:'2026-10-31', unitPrice:'2700', quantity:'2', currency:'COP' };
  const legacy = await service.create('purchases',{ ...entry, supplier:'Proveedor de catálogo' });
  assert.equal(legacy.supplierId,null);
  const supplier = await service.create('suppliers',{ id:'PRUEBA-PROVEEDOR', name:'Proveedor de catálogo' },actor);
  assert.equal((await service.list('purchases')).find(row => row.id === legacy.id).supplierId,supplier.id);
  await assert.rejects(service.create('suppliers',{ name:'  PROVEEDOR DE CATÁLOGO ' }), { status:409 });
  await assert.rejects(service.create('purchases',{ ...entry, supplierId:'inexistente' }), { status:422 });
  const purchase = await service.create('purchases',{ ...entry, supplierId:supplier.id });
  await service.update('suppliers',supplier.id,{ name:'Nombre actualizado' },actor);
  const corrected = await service.update('purchases',purchase.id,{ supplierId:supplier.id, quantity:'3' });
  assert.equal(corrected.supplier,'Proveedor de catálogo');
  assert.ok((await service.audit()).some(item => item.resource === 'suppliers' && item.recordId === supplier.id));
  const before = (await service.reports({},actor)).summary;

  await db.exec(`
    DROP VIEW silver.compras;
    ALTER TABLE green_intelligence.purchases DROP COLUMN supplier_id;
    DROP TABLE green_intelligence.suppliers;
    CREATE VIEW silver.compras AS
    SELECT b.revision, r.* FROM bronze.registros b
    CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.purchases, b.datos) r
    WHERE b.entidad = 'purchases';
  `);
  const migrated = await openRelationalStore(pool, () => assert.fail('La base existente debe conservar sus datos.'));
  const { state } = await migrated.read();
  const migratedPurchase = state.purchases.find(row => row.id === purchase.id);
  assert.equal(migratedPurchase.supplier,'Proveedor de catálogo');
  assert.equal(state.suppliers.find(row => row.id === migratedPurchase.supplierId).name,'Proveedor de catálogo');
  assert.equal(state.purchases.length,originalPurchases+2);
  const reopened = await createService({ databasePool:pool });
  assert.deepEqual((await reopened.reports({},actor)).summary,before);

  const supplierId = migratedPurchase.supplierId;
  const totals = (await reopened.reports({},actor)).summary;
  await reopened.remove('suppliers',supplierId,actor);
  await reopened.remove('suppliers',supplierId,actor);
  assert.ok(!(await reopened.list('suppliers')).some(row => row.id === supplierId));
  const historical = (await reopened.list('purchases')).find(row => row.id === purchase.id);
  assert.equal(historical.supplierId,supplierId);
  assert.equal(historical.supplier,'Proveedor de catálogo');
  assert.equal(historical.supplierArchived,true);
  assert.deepEqual((await reopened.reports({},actor)).summary,totals);
  assert.equal((await reopened.audit()).filter(row => row.action === 'delete' && row.recordId === supplierId).length,1);
  await assert.rejects(reopened.create('purchases',{ ...entry, supplierId }),{status:422});
  const kept = await reopened.update('purchases',purchase.id,{ supplierId, quantity:'3' });
  assert.equal(kept.supplierId,supplierId);
  const replacement = await reopened.create('suppliers',{ name:'Proveedor de catálogo' },actor);
  assert.ok(!(await reopened.list('purchases')).some(row => row.supplierId === replacement.id));
});

test('calcula faltantes, respeta el corte y recalcula al corregir movimientos o conteos', {
  skip: !modulePath,
}, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite();
  t.after(() => db.close());
  const service = await createService({ databasePool:enginePool(db) });
  const actor = { role:'admin' };
  const customer = await service.create('clients', { name:'Cliente de la prueba de inventario' });
  const product = await service.create('products', { name:'Producto de la prueba de inventario', unit:'unidad' });
  const balance = async (asOf, subject) => (await service.inventory({ asOf }, subject)).balances.find(row => row.productId === product.id);
  const operation = { productId:product.id, quantity:'22', date:'2026-10-10', unitPrice:'10', currency:'COP' };
  assert.equal((await balance()).quantity, null);
  await service.create('purchases', { ...operation, supplier:'Proveedor de prueba' });
  const sale = await service.create('sales', { ...operation, clientId:customer.id, date:'2026-10-11', quantity:'100' });
  assert.equal(Number((await balance('2026-10-10')).quantity), 22);
  assert.equal(Number((await balance()).quantity), -78);
  assert.equal(Number((await balance()).purchased), 22);
  assert.equal(Number((await balance()).sold), 100);
  assert.equal((await balance(undefined, { role:'commercial' })).purchased, undefined);
  const { inventory } = (await service.reports({ asOf:'2026-10-11' }, actor)).areas.operations;
  assert.equal(Number(inventory.recent.find(row => row.id === product.id).quantity), -78);
  const count = await service.create('stock', { productId:product.id, date:'2026-10-11', quantity:'5' });
  assert.equal(Number((await balance()).quantity), 5);
  await service.create('sales', { ...operation, clientId:customer.id, date:'2026-10-12', quantity:'5' });
  assert.equal(Number((await balance()).quantity), 0);
  await service.remove('stock', count.id);
  assert.equal(Number((await balance()).quantity), -83);
  await service.update('sales', sale.id, { status:'voided' });
  assert.equal(Number((await balance()).quantity), 17);
  const purchases = await service.customerPurchases(customer.id,{ from:'2026-10-11', asOf:'2026-10-12' });
  assert.deepEqual(purchases.rows.map(row => [row.date,row.status,row.amountCop]), [
    ['2026-10-12','confirmed','50.00'],['2026-10-11','voided','1000.00'],
  ]);
  assert.deepEqual([purchases.confirmed,purchases.voided,purchases.confirmedCop], [1,1,'50.00']);
  for (const date of ['2026-10-13','2026-10-14']) {
    await service.create('sales', { ...operation, clientId:customer.id, date, quantity:'10' });
  }
  const asOf = '2026-10-14';
  const suggestion = (await service.dashboard({ asOf })).suggestions.find(row => row.productId === product.id);
  assert.equal(suggestion.stock, '-3');
  await service.confirmSuggestion(suggestion.id, { asOf, status:'dismissed' });
  assert.equal((await service.dashboard({ asOf })).suggestions.find(row => row.id === suggestion.id).stock, '-3');
});

test('migra estado existente, comprueba claves foráneas, revierte una escritura inválida y restaura el respaldo', {
  skip: modulePath ? false : 'Configura GREEN_PGLITE_MODULE con la ruta del paquete PGlite para ejecutar esta prueba aislada.',
}, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const directory = await mkdtemp(join(tmpdir(), 'green-pg-test-'));
  const file = join(directory, 'state.json');
  t.after(async () => { await unlink(file); await rmdir(directory); });
  const local = await createService({ file, databaseUrl: '' });
  const customer = await local.create('clients',{name:'Cliente consolidado'});
  const product = await local.create('products',{name:'Producto consolidado',unit:'caja'});
  const sale = await local.create('sales',{
    clientId:customer.id, productId:product.id, date:'2026-10-12', quantity:'3',
    currency:'USD', unitPrice:'100',
  });
  const saved = await readFile(file,'utf8');
  const baseline = (await local.dashboard()).summary;

  const db = new PGlite();
  t.after(() => db.close());
  const pool = enginePool(db);
  const service = await createService({ file, databasePool:pool });
  assert.equal((await service.health()).storage,'postgresql');
  assert.deepEqual((await service.dashboard()).summary,baseline);
  const gold = await service.assistantGold();
  assert.equal(gold.asOf,baseline.asOf);
  assert.equal(await service.assistantGold(async client => (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only),'on');
  assert.equal(await readFile(file,'utf8'),saved);
  const { rows } = await db.query('SELECT client_id, product_id, rate::text FROM green_intelligence.sales WHERE id = $1',[sale.id]);
  assert.deepEqual(rows[0],{client_id:customer.id, product_id:product.id, rate:Number(sale.rate).toFixed(6)});
  assert.equal((await db.query('SELECT count(*)::int AS count FROM green_intelligence.sales')).rows[0].count,1408);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM green_intelligence.purchases')).rows[0].count,240);

  const store = await openRelationalStore(pool, () => { throw new Error('La migración ya está aplicada.'); });
  const before = await store.read();
  const invalid = structuredClone(before.state);
  invalid.sales.push({...invalid.sales[0],id:'invalid',clientId:'missing-foreign-key'});
  await assert.rejects(store.replace({ revision:before.revision,state:invalid },before.state), { code:'23503' });
  assert.equal((await store.read()).revision,before.revision);
  const initial = await createAuth(service).setup({headers:{},socket:{}},{setHeader() {}},{
    username:'admin-prueba', displayName:'Administración de prueba', password:'Contraseña sintética 2026',
  });
  const previousChat = randomUUID();
  await service.assistantHistory.append(initial.user,previousChat,{requestId:randomUUID(),version:0,message:'Conversación anterior'},
    async () => ({text:'Respuesta guardada antes de la migración.'}));
  await db.query('ALTER TABLE green_intelligence.assistant_conversations DROP COLUMN deleted_at, DROP COLUMN deleted_by');
  const migrated = await openRelationalStore(pool, () => assert.fail('La migración debe preservar los datos guardados.'));
  assert.equal((await migrated.assistantHistory.auditList({status:'active'})).conversations[0].id,previousChat);
  assert.equal((await migrated.assistantHistory.auditRead(previousChat)).messages[0].answer.text,'Respuesta guardada antes de la migración.');
  await service.update('clients',customer.id,{active:false},initial.user);
  await service.assistantGold(async (client,meta) => {
    const { rows:[row] } = await client.query('SELECT activo FROM dw.dim_cliente WHERE id = $1',[customer.id]);
    assert.equal(row.activo,false);
    assert.ok(Number(meta.revision) > Number(gold.revision));
  });
  await assert.rejects(store.replace(before,before.state), { status:409 });
  const backup = await db.dumpDataDir('none');
  const restoredDb = new PGlite({ loadDataDir:backup });
  t.after(() => restoredDb.close());
  const restored = await createService({ file, databasePool:enginePool(restoredDb) });
  assert.deepEqual((await restored.dashboard()).summary,baseline);
  assert.equal((await restored.list('clients')).find(row => row.id === customer.id).active,false);
  assert.ok((await restored.audit()).some(entry =>
    entry.recordId === customer.id && entry.action === 'update' && entry.actorId === initial.user.id,
  ));
  assert.equal((await restored.list('users'))[0].username,initial.user.username);

  assert.deepEqual(await service.searchPredictions(['clients','products'], 'Producto consolidado'), [
    { type:'products', id:product.id, name:product.name, active:true },
  ]);
  assert.equal((await service.predictionDetails('products', product.id, ['forecast'])).models[0].status, 'missing');
  assert.equal((await service.modelMonitoring()).productForecast.status, 'missing');
  assert.equal((await db.query('SELECT count(*)::int AS count FROM dw.ejecucion_pronostico')).rows[0].count, 0);
  await db.query('UPDATE green_intelligence.metadata SET revision = 9 WHERE id = 1');
  const forecast = await service.forecast();
  assert.equal(forecast.rows.length, 40);
  assert.equal(forecast.source, 'synthetic');
  assert.deepEqual(await service.forecast(), forecast);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM dw.ejecucion_pronostico')).rows[0].count, 1);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM dw.pronostico_ventas')).rows[0].count, 40);
  assert.ok(forecast.rows.every(row => row.week > forecast.asOf && Number(row.quantity) >= 0));
  assert.equal(forecast.version, 'media12-ventas-v3');
  assert.ok(forecast.rows.every(row => row.method === 'trailing-average-12' && row.modelQuantity !== null));
  assert.equal(forecast.evaluation.testStarts.length, 3);
  assert.equal(forecast.evaluation.overall.observations, 120);
  assert.ok(forecast.evaluation.overall.recommendedMae < forecast.evaluation.overall.modelMae);
  const monitoredForecast = (await service.modelMonitoring()).productForecast;
  assert.equal(monitoredForecast.status, 'current');
  assert.equal(monitoredForecast.run.asOf, forecast.asOf);
  assert.equal(monitoredForecast.run.productCount, 10);
  assert.deepEqual(monitoredForecast.run.evaluation, forecast.evaluation.overall);
  assert.equal(monitoredForecast.observed.observations, 0);
  const purchase = await service['purchase-forecast']();
  assert.equal(purchase.version, 'bosque-recompra-v2');
  assert.equal(purchase.evaluation.testCuts.length, 3);
  const { forest, recencyFrequency } = purchase.evaluation.comparison;
  assert.equal(forest.brier, purchase.evaluation.brier);
  assert.ok(forest.brier < recencyFrequency.brier);
  assert.deepEqual([forest.top20Hits, forest.top20Total], [34, 60]);
  assert.ok(purchase.rows.length > 0);
  assert.ok(purchase.rows.every(row => row.observedDays >= 3 && Number(row.probability) >= 0 && Number(row.probability) <= 1));
  assert.ok(purchase.rows.every((row, index) => index === 0 || Number(row.probability) <= Number(purchase.rows[index - 1].probability)));
  assert.deepEqual(await service['purchase-forecast'](), purchase);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM dw.pronostico_recompra')).rows[0].count, purchase.rows.length);
  const churn = await service['churn-forecast']();
  assert.equal(churn.version, 'fuga-90d-v1');
  assert.equal(churn.evaluation.through, '2027-01-29');
  assert.ok(churn.rows.length > 0);
  assert.equal(churn.rows.length,churn.evaluation.eligible);
  assert.ok(churn.rows.every(row => row.observedDays >= 3 && row.lastPurchase >= '2026-08-02' && row.lastPurchase <= churn.asOf));
  assert.ok(churn.rows.every((row, index) => Number(row.probability) >= 0 && Number(row.probability) <= 1
    && (index === 0 || Number(row.probability) <= Number(churn.rows[index - 1].probability))));
  assert.ok(churn.evaluation.testObservations > 0 && churn.evaluation.churnCases > 0);
  assert.deepEqual(await service['churn-forecast'](), churn);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM dw.pronostico_fuga')).rows[0].count, churn.rows.length);
  const productDetail = await service.predictionDetails('products', forecast.rows[0].productId, ['forecast']);
  assert.equal(productDetail.models[0].rows.length, 4);
  assert.ok(productDetail.models[0].rows.every(row => row.productId === productDetail.entity.id));
  assert.equal(productDetail.models[0].comparison.productId, productDetail.entity.id);
  const clientId = churn.rows[0].clientId;
  const clientModelNames = ['purchase-forecast', 'churn-forecast'];
  const clientDetail = await service.predictionDetails('clients', clientId, clientModelNames);
  assert.equal(clientDetail.models[0].rows[0].clientId, clientId);
  assert.equal(clientDetail.models[1].status, 'untrained');
  await service.create('clients', { name:'Cliente nuevo sin compras' }, initial.user);
  const savedDetail = await service.predictionDetails('clients', clientId, clientModelNames);
  assert.ok(savedDetail.models[0].status === 'saved' && savedDetail.models[0].outdated);
  assert.equal((await service.assistantGold()).revision,String(BigInt(churn.revision) + 1n));
  const reused = await warehouseChurnForecast(pool, churn.asOf, () => {
    assert.fail('El alta de un cliente sin compras debe reutilizar el cálculo guardado.');
  });
  assert.notEqual(reused.revision, churn.revision);
  assert.deepEqual(reused.generatedAt, churn.generatedAt);
  assert.deepEqual(reused.rows, churn.rows);
  assert.deepEqual(reused.evaluation,{...churn.evaluation,unscored:churn.evaluation.unscored+1});
  const recentDetail = await service.predictionDetails('clients', clientId, ['churn-forecast']);
  assert.equal(recentDetail.models[0].status, 'untrained');
  assert.equal((await service.archivedCustomerForecast('churn-forecast')).revision, reused.revision);
  await service.update('sales', sale.id, { status:'voided' }, initial.user);
  await assert.rejects(warehouseChurnForecast(pool, churn.asOf, async () => {
    throw new Error('El historial de compras cambió y requiere un cálculo nuevo.');
  }), { message:'El historial de compras cambió y requiere un cálculo nuevo.' });
  await local.update('sales', sale.id, { status:'voided' });
  await service.list('clients');
  assert.deepEqual((await service.dashboard()).summary, (await local.dashboard()).summary);
  const { rows: [currentSale] } = await db.query('SELECT estado, revision::text FROM dw.fact_ventas WHERE id = $1', [sale.id]);
  assert.equal(currentSale.estado, 'voided');
  const { rows: [archive] } = await db.query("SELECT status FROM silver.ventas WHERE revision = $1 AND id = $2", [forecast.revision, sale.id]);
  assert.equal(archive.status, 'confirmed');
  assert.equal((await service.modelMonitoring()).productForecast.status, 'outdated');
  assert.equal((await service.forecast()).revision, currentSale.revision);
  assert.equal((await service.modelMonitoring()).productForecast.status, 'current');
  assert.equal((await service.forecast({asOf:'2025-01-20'})).rows.length, 0);
  assert.equal((await service['purchase-forecast']({asOf:'2025-01-20'})).rows.length, 0);
  assert.equal((await service['churn-forecast']({asOf:'2025-01-20'})).rows.length, 0);
  for (const resource of ['forecast', 'purchase-forecast', 'churn-forecast']) {
    await assert.rejects(service[resource]({asOf:'2026-11-01'}), {
      status: 422, message: 'El último corte con datos es 31/10/2026. Selecciona esa fecha o una anterior.',
    });
  }
  assert.equal((await db.query("SELECT count(*)::int AS count FROM dw.ejecucion_pronostico WHERE fecha_corte > '2026-10-31'")).rows[0].count, 0);

  const trained = await service.trainCustomerModels({ asOf:churn.asOf });
  assert.deepEqual(trained.models.map(model => model.status), ['trained','trained']);
  const trainedCount = async () => (await db.query('SELECT count(*)::int AS total FROM dw.modelos_cliente')).rows[0].total;
  const runCount = async () => (await db.query('SELECT count(*)::int AS total FROM dw.ejecucion_pronostico')).rows[0].total;
  assert.equal(await trainedCount(), 2);
  const initialRuns = await runCount();

  const newClient = await service.create('clients', { name:'Cliente para inferencia' }, initial.user);
  for (const date of ['2026-11-01', '2026-11-03', '2026-11-05']) {
    await service.create('sales', { clientId:newClient.id, productId:product.id, date, quantity:'1',
      currency:'COP', unitPrice:'5000' }, initial.user);
  }
  const inferenceCount = async () => (await db.query('SELECT count(*)::int AS total FROM dw.inferencias_cliente')).rows[0].total;
  const previewInference = await service.predictionDetails('clients', newClient.id, clientModelNames, {persist:false});
  assert.equal(await inferenceCount(), 0);
  const inference = await service.predictionDetails('clients', newClient.id, clientModelNames);
  assert.deepEqual(previewInference,inference);
  assert.equal(inference.asOf, '2026-11-05');
  assert.ok(inference.models.every(model => model.status === 'predicted' && model.trainingAsOf === churn.asOf
    && model.rows.length === 1 && model.rows[0].clientId === newClient.id && model.rows[0].observedDays === 3
    && model.rows[0].probability >= 0 && model.rows[0].probability <= 1));
  assert.deepEqual(inference.models[1].inactivity, { cycleDays:2, daysUntil:4 });
  assert.equal(inference.models[1].through, '2026-11-09');
  assert.equal(inference.history.purchaseDays, undefined);
  assert.ok(inference.models.every(model => model.trained === undefined));
  assert.deepEqual(await service.predictionDetails('clients', newClient.id, clientModelNames, { refresh:true }), inference);
  assert.equal(await trainedCount(), 2);
  assert.equal(await runCount(), initialRuns);
  assert.equal(await inferenceCount(), 2);

  const restarted = await createService({ file, databasePool:pool, python:join(directory,'python-inaudito.exe') });
  assert.deepEqual(await restarted.predictionDetails('clients', newClient.id, clientModelNames), inference);
  await service.create('clients', { name:'Otro cliente sin operaciones' }, initial.user);
  const additionalSale = date => service.create('sales', { clientId:newClient.id, productId:product.id, date,
    quantity:'1', currency:'COP', unitPrice:'5000' }, initial.user);
  await additionalSale('2026-11-05');
  assert.deepEqual(await restarted.predictionDetails('clients', newClient.id, clientModelNames), inference);
  assert.equal(await inferenceCount(), 2);

  await additionalSale('2026-11-04');
  await assert.rejects(restarted.predictionDetails('clients', newClient.id, clientModelNames), { status:503 });
  const updatedInference = await service.predictionDetails('clients', newClient.id, clientModelNames);
  assert.ok(updatedInference.models.every(model => model.status === 'predicted' && model.rows[0].observedDays === 4));
  assert.deepEqual(updatedInference.models[1].inactivity, { cycleDays:1, daysUntil:2 });
  assert.equal(updatedInference.models[1].through, '2026-11-07');
  assert.deepEqual(await restarted.predictionDetails('clients', newClient.id, clientModelNames), updatedInference);
  assert.equal(await inferenceCount(), 4);
  assert.equal(await trainedCount(), 2);
  const older = await service.predictionDetails('clients', clientId, clientModelNames, { asOf:'2026-09-30' });
  assert.ok(older.models.every(model => model.status !== 'predicted'));

  const monitoring = await service.modelMonitoring();
  assert.deepEqual(monitoring.models.map(model => model.name), clientModelNames);
  assert.ok(monitoring.models.every(model => model.trained.asOf === churn.asOf && model.drift.referenceCount >= 30));
  assert.equal(monitoring.models[1].trained.version, 'inactividad-ciclo-v1');
  assert.ok(monitoring.models.every(model => model.performance.count === 0));
  const { rows: recordedEvaluations } = await db.query('SELECT modelo, evaluacion FROM dw.modelos_cliente');
  for (const model of monitoring.models) {
    const archived = recordedEvaluations.find(row => row.modelo === model.name).evaluacion;
    assert.ok(archived.testObservations > 0);
    assert.deepEqual(model.evaluation, { observations:archived.testObservations, cuts:archived.testCuts,
      positive:archived.churnCases ?? null, comparison:archived.comparison,
      longHorizonExclusions:archived.longHorizonExclusions ?? 0 });
  }
  assert.equal(await trainedCount(), 2);
  assert.equal(await inferenceCount(), 4);

  const retrained = await service.trainCustomerModels({ model:'churn-forecast' });
  assert.equal(retrained.asOf, '2026-11-05');
  assert.deepEqual(retrained.models, [{ name:'churn-forecast', status:'trained' }]);
  assert.equal(await trainedCount(), 3);
  assert.deepEqual((await service.trainCustomerModels({ model:'churn-forecast' })).models,
    [{ name:'churn-forecast', status:'trained', reused:true }]);
  await assert.rejects(service.trainCustomerModels({ model:'forecast' }), { status:400 });

  // Observe both types of label, independent of the host clock used by the tests.
  await service.predictionDetails('clients', newClient.id, ['churn-forecast']);
  await db.query(`UPDATE dw.inferencias_cliente SET inferido_en = '2026-11-06T12:00:00Z'
    WHERE cliente_id = $1`, [newClient.id]);
  await additionalSale('2026-11-20');
  await db.query("UPDATE green_intelligence.metadata SET as_of = '2026-12-10', revision = revision + 1 WHERE id = 1");
  await db.query(`UPDATE dw.ejecucion_pronostico SET generado_en = '2026-12-01T12:00:00Z'
    WHERE version = $1`, [forecast.version]);
  assert.equal((await service.modelMonitoring()).productForecast.observed.observations, 0);
  await db.query(`UPDATE dw.ejecucion_pronostico SET generado_en = '2026-11-01T12:00:00Z'
    WHERE version = $1 AND fecha_corte = $2 AND revision = $3`, [forecast.version, forecast.asOf, currentSale.revision]);
  const supervised = await service.modelMonitoring();
  assert.equal(supervised.productForecast.status, 'outdated');
  assert.equal(supervised.productForecast.observed.observations, 40);
  assert.ok(Number.isFinite(supervised.productForecast.observed.modelMae));
  assert.equal(supervised.models[0].performance.count, 1);
  assert.equal(supervised.models[0].performance.positive, 1);
  assert.equal(supervised.models[0].performance.comparable, false);
  assert.equal(supervised.models[1].performance.count, 1);
  assert.equal(supervised.models[1].performance.positive, 1);
  assert.equal(await trainedCount(), 3);
  const reached = await service.predictionDetails('clients', newClient.id, ['churn-forecast']);
  assert.equal(reached.models[0].status, 'inactivity-reached');
  assert.equal(reached.entity.active, true);
  assert.deepEqual(reached.models[0].rows, []);
  assert.deepEqual(await restarted.predictionDetails('clients', newClient.id, ['churn-forecast']), reached);
});

import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createService } from '../../src/core/service.mjs';

async function withFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'green-intelligence-test-'));
  const file = join(directory, 'state.json');
  t.after(async () => {
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  });
  const options = { file, databaseUrl: '' };
  const service = await createService(options);
  return { service, options };
}

const newSale = {
  clientId: 'TEST-NORTE', productId: 'TEST-CAJA', unitPrice: '10000',
  quantity: '10', currency: 'COP', date: '2026-10-12',
};

async function prepareCatalog(service) {
  await service.create('clients', { id: 'TEST-NORTE', name: 'Norte de prueba' });
  await service.create('products', { id: 'TEST-CAJA', name: 'Caja de prueba', unit: 'caja' });
}

test('seed, concurrent writes, repeat-safe create, monthly update and durable correction', async t => {
  const { service, options } = await withFixture(t);
  const baseline = (await service.dashboard()).summary;
  assert.equal(baseline.salesCop, '217155424.08');
  assert.equal(baseline.purchasesCop, '77547883.29');
  await prepareCatalog(service);
  const first = { ...newSale, requestId: 'one' };
  const second = { ...newSale, requestId: 'two', quantity: '5' };
  const [sale, same, another] = await Promise.all([
    service.create('sales', first), service.create('sales', first), service.create('sales', second),
  ]);
  assert.equal(sale.id, same.id);
  assert.notEqual(sale.id, another.id);
  const monthly = (await service.dashboard()).summary;
  assert.equal(monthly.salesCop, '217305424.08');
  assert.equal(monthly.salesCount, 55);

  await service.update('sales', sale.id, { status: 'voided' });
  const restarted = await createService(options);
  assert.equal((await restarted.dashboard()).summary.salesCop, '217205424.08');
  const history = await restarted.audit();
  assert.equal(history[0].before.status, 'confirmed');
  assert.equal(history[0].after.status, 'voided');
});

test('official-date behavior is simulated and an original USD rate stays fixed across corrections', async t => {
  const { service } = await withFixture(t);
  await prepareCatalog(service);
  const validDay = await service.create('sales', { ...newSale, currency: 'USD' });
  assert.ok(validDay.rate);
  await assert.rejects(service.create('sales', { ...newSale, currency: 'USD', date: '2027-01-12' }), { status: 422 });
  const manual = await service.create('sales', {
    ...newSale, currency: 'USD', date: '2027-01-12', quantity: '3',
    unitPrice: '100', manualRate: '4000', rateReason: 'Fecha fuera de la serie de prueba',
  });
  assert.equal(manual.rateSource, 'manual-test');
  assert.equal((await service.list('sales')).find(row => row.id === manual.id).amountCop, '1200000.00');
  const corrected = await service.update('sales', manual.id, { quantity: '4', manualRate: '5000' });
  assert.equal(corrected.rate, '4000');
  assert.equal((await service.list('sales')).find(row => row.id === manual.id).amountCop, '1600000.00');
});

test('three observations, stock shortage and an audited human decision', async t => {
  const { service } = await withFixture(t);
  await prepareCatalog(service);
  for (const date of ['2026-07-14','2026-08-28','2026-10-12']) {
    await service.create('sales', { ...newSale, date });
  }
  const at = { asOf: '2026-11-15' };
  const initial = (await service.dashboard(at)).suggestions.find(row => row.clientId === newSale.clientId);
  assert.equal(initial.stock, '-30');
  assert.equal(initial.stockStatus, 'insufficient');
  assert.equal(initial.expectedDate, '2026-11-26');
  assert.equal(Number(initial.quantity), 10);
  const stock = { productId: newSale.productId, date: '2026-11-15', quantity: '4' };
  const older = await service.create('stock', { ...stock, date: '2026-11-12', quantity: '15' });
  const latest = await service.create('stock', stock);
  await assert.rejects(service.create('stock', stock), { status: 409 });
  const short = (await service.dashboard(at)).suggestions.find(row => row.clientId === newSale.clientId);
  assert.equal(short.stockStatus, 'insufficient');

  await service.remove('stock', latest.id);
  await service.remove('stock', latest.id);
  assert.deepEqual((await service.list('stock')).map(row => row.id), [older.id]);
  assert.equal((await service.audit()).filter(entry => entry.recordId === latest.id && entry.action === 'delete').length, 1);
  assert.equal((await service.dashboard(at)).suggestions.find(row => row.id === short.id).stock, '15');
  await service.remove('stock', older.id);
  assert.equal((await service.dashboard(at)).suggestions.find(row => row.id === short.id).stock, '-30');
  await assert.rejects(service.update('stock', latest.id, { quantity: '12' }), { status: 404 });
  await service.create('stock', stock);

  const result = await service.confirmSuggestion(short.id, { ...at, status: 'confirmed', externalReference: 'MANUAL-TEST' });
  assert.equal(result.status, 'confirmed');
  assert.equal((await service.audit())[0].after.externalReference, 'MANUAL-TEST');
  assert.equal((await service.dashboard(at)).suggestions.find(row => row.id === short.id).status, 'confirmed');
});

test('estado del catálogo conserva el historial y habilita solo referencias activas en operaciones nuevas', async t => {
  const { service } = await withFixture(t);
  assert.equal((await service.list('clients'))[0].active, true);
  assert.equal((await service.list('products'))[0].active, true);
  const customer = await service.create('clients', { id: newSale.clientId, name: 'Norte', active: false });
  const product = await service.create('products', { id: newSale.productId, name: 'Caja', unit: 'caja' });
  assert.equal(customer.active, true);
  assert.equal(product.active, true);
  for (const date of ['2026-07-14','2026-08-28','2026-10-12']) await service.create('sales', { ...newSale, date });
  const at = { asOf: '2026-11-15' };
  const initial = await service.dashboard(at);
  assert.ok(initial.suggestions.some(row => row.clientId === customer.id && row.productId === product.id));

  await service.update('clients', customer.id, { active: false });
  assert.equal((await service.list('clients', at)).find(row => row.id === customer.id).active, false);
  await assert.rejects(service.create('sales', newSale), /cliente activo/);
  const after = await service.dashboard(at);
  assert.equal(after.suggestions.some(row => row.clientId === customer.id), false);
  assert.equal(after.clients.find(row => row.id === customer.id).totalCop, initial.clients.find(row => row.id === customer.id).totalCop);
  await service.update('clients', customer.id, { active: true });
  await service.update('products', product.id, { active: false });
  assert.equal((await service.list('products')).find(row => row.id === product.id).active, false);
  await assert.rejects(service.create('sales', newSale), /producto activo/);
  assert.equal((await service.dashboard(at)).suggestions.some(row => row.productId === product.id), false);
  await assert.rejects(service.remove('products', product.id), { status: 409 });
  const historicSale = (await service.list('sales')).find(row => row.productId === product.id);
  await service.update('sales', historicSale.id, { quantity: '11' });
  await service.update('products', product.id, { active: true });
  assert.equal((await service.create('sales', newSale)).productId, product.id);
});

test('un producto sin historial se puede eliminar y el retiro persiste y queda auditado', async t => {
  const { service, options } = await withFixture(t);
  const product = await service.create('products', { name: 'Producto temporal', unit: 'unidad' });
  await service.remove('products', product.id);
  const reopened = await createService(options);
  assert.equal((await reopened.list('products')).some(row => row.id === product.id), false);
  assert.equal((await reopened.audit())[0].action, 'delete');
  assert.equal((await reopened.audit())[0].before.name, product.name);
  await assert.rejects(reopened.create('stock', { productId: product.id, date: newSale.date, quantity: '5' }), { status: 422 });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, unlink, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createAssistant } from '../../src/assistant/assistant.mjs';
import { createAssistantProvider } from '../../src/assistant/assistant-provider.mjs';
import { createServer } from '../../src/server.mjs';
import { createService } from '../../src/core/service.mjs';

const password = 'Prueba temporal 2026';
const accounts = (username, role) => ({ username, displayName: username, role, password });

async function fixtureApi(t,service,cleanup,assistant,provider) {
  const server = createServer(service,undefined,assistant,provider).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await service.close();
    await cleanup();
  });
  return async (path, { cookie, method = 'GET', data, expected = 200, requestOrigin = origin } = {}) => {
    const response = await fetch(`${origin}/api/${path}`, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(data !== undefined ? { 'Content-Type': 'application/json', Origin: requestOrigin } : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${body.error ?? ''}`);
    const setCookie = response.headers.get('set-cookie');
    return { body, cookie: setCookie?.split(';')[0], setCookie };
  };
}

test('solo Administración configura el proveedor y las respuestas HTTP omiten la clave', async t => {
  const directory = await mkdtemp(join(tmpdir(),'green-provider-'));
  const file = join(directory,'state.json');
  const configuration = join(directory,'openai-provider.json');
  const service = await createService({file,databaseUrl:''});
  const provider = createAssistantProvider(configuration);
  const request = await fixtureApi(t,service,async () => {
    await provider.remove();
    await unlink(file);
    await rmdir(directory);
  },undefined,provider);
  const path = 'assistant/provider';
  const {cookie:admin} = await request('setup',{method:'POST',data:accounts('admin-ia','admin'),expected:201});
  const {body:member} = await request('users',{cookie:admin,method:'POST',data:accounts('comercial-ia','commercial'),expected:201});
  const {cookie:commercial} = await request('login',{method:'POST',data:{username:member.username,password}});
  const key = 'sk-credencial-de-prueba';
  const model = 'gpt-4.1-mini';
  const data = {apiKey:key,model};
  const change = (overrides = {}) => request(path,{cookie:admin,method:'PATCH',data,...overrides});
  await request(path,{expected:401});
  await request(path,{cookie:commercial,expected:403});
  await change({cookie:commercial,expected:403});
  await change({requestOrigin:'https://otro-origen.example',expected:403});
  await change({data:{...data,model:key},expected:400});
  await request('session/preview',{cookie:admin,method:'POST',data:{kind:'user',id:member.id}});
  await change({expected:403});
  await request('session/preview',{cookie:admin,method:'DELETE'});
  assert.deepEqual((await change()).body,{configured:true,model,provider:'openai'});
  assert.deepEqual((await request(path,{cookie:admin})).body,{configured:true,model,provider:'openai'});
  assert.deepEqual(await createAssistantProvider(configuration).config(),{...data,provider:'openai'});
  const updated = {model:'gpt-4.1',apiKey:''};
  assert.deepEqual((await change({data:updated})).body,{configured:true,model:updated.model,provider:'openai'});
  assert.equal((await provider.config()).apiKey,key);
  const gemini = {apiKey:'AIza-credencial-de-prueba',model:'gemini-4-hydrogen'};
  await change({data:{provider:'gemini'},expected:400});
  await change({data:{...gemini,provider:'openai'},expected:400});
  assert.deepEqual((await change({data:{...gemini,provider:'gemini'}})).body,{configured:true,model:gemini.model,provider:'gemini'});
  await writeFile(configuration,JSON.stringify(gemini));
  assert.deepEqual(await createAssistantProvider(configuration).config(),{...gemini,provider:'gemini'});
  await request(path,{cookie:commercial,method:'DELETE',expected:403});
  assert.deepEqual((await request(path,{cookie:admin,method:'DELETE'})).body,{configured:false,model,provider:'openai'});
  assert.equal(await createAssistantProvider(configuration).config(),null);
});

test('el perfil pertenece a la sesión activa y cambiar la contraseña revoca las demás sesiones', async t => {
  const directory = await mkdtemp(join(tmpdir(),'green-profile-'));
  const file = join(directory,'state.json');
  const service = await createService({file,databaseUrl:''});
  const request = await fixtureApi(t,service,async () => {
    await unlink(file);
    await rmdir(directory);
  });
  const {cookie:admin} = await request('setup',{method:'POST',data:accounts('admin-perfil','admin'),expected:201});
  const {body:member} = await request('users',{cookie:admin,method:'POST',data:accounts('mi-perfil','commercial'),expected:201});
  const login = (value = password, expected = 200) => request('login',{method:'POST',data:{username:member.username,password:value},expected});
  const {cookie:first} = await login();
  const {cookie:other} = await login();
  const change = (data, expected = 200, cookie = first) => request('profile',{cookie,method:'PATCH',data,expected});
  await request('profile/avatar',{expected:401});
  await request('profile/avatar',{cookie:first,expected:404});
  await change({role:'admin'},400);
  await change({id:'otro-perfil',displayName:'Cambio indebido'},400);
  await change({avatarJpeg:'aW1hZ2Vu'},400);
  await request('session/preview',{cookie:admin,method:'POST',data:{kind:'user',id:member.id}});
  await change({displayName:'Edición desde vista previa'},403,admin);
  await request('session/preview',{cookie:admin,method:'DELETE',data:{}});
  assert.equal((await change({displayName:'Perfil personalizado'})).body.user.displayName,'Perfil personalizado');
  assert.equal((await request('session',{cookie:other})).body.user.displayName,'Perfil personalizado');
  await change({currentPassword:'Contraseña equivocada',newPassword:'Contraseña de perfil nueva'},400);
  assert.equal((await request('session',{cookie:first})).body.user.id,member.id);
  const replacement = 'Contraseña de perfil nueva';
  const updated = await change({currentPassword:password,newPassword:replacement});
  assert.ok(updated.cookie && updated.cookie !== first);
  assert.equal(updated.body.user.role,'commercial');
  for (const cookie of [first,other]) assert.equal((await request('session',{cookie})).body.user,null);
  assert.equal((await request('session',{cookie:updated.cookie})).body.user.id,member.id);
  await login(password,401);
  assert.ok((await login(replacement)).cookie);
  const {body:audit} = await request('audit',{cookie:admin});
  const entry = audit.find(event => event.recordId === member.id && event.after?.passwordChanged);
  assert.equal(entry.actorId,member.id);
  assert.ok(!Object.hasOwn(entry.after,'passwordHash') && !Object.hasOwn(entry.after,'avatarJpeg'));
});

test('API con sesión, roles, contingencia de TRM limitada y auditoría por usuario', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'green-auth-test-'));
  const file = join(directory, 'state.json');
  const service = await createService({ file, databaseUrl: '' });
  const request = await fixtureApi(t,service,async () => {
    await unlink(file);
    await rmdir(directory);
  });
  await request('dashboard', { expected: 401 });
  await request('reports', { expected:401 });
  await request('assistant', { expected:401 });
  await request('assistant-audit', { expected:401 });
  assert.deepEqual((await request('session')).body, { user: null, setupRequired: true });
  const admin = await request('setup', { method: 'POST', data: accounts('admin-prueba','finance'), expected: 201 });
  assert.equal(admin.body.user.role, 'admin');
  assert.match(admin.setCookie, /HttpOnly; SameSite=Strict/);
  await request('setup', { method: 'POST', data: accounts('otro-admin','admin'), expected: 409 });
  const commercial = await request('users', { cookie: admin.cookie, method: 'POST', data: accounts('comercial','commercial'), expected: 201 });
  const operations = await request('users', { cookie: admin.cookie, method: 'POST', data: accounts('operaciones','operations'), expected: 201 });
  const finance = await request('users', { cookie: admin.cookie, method: 'POST', data: accounts('finanzas','finance'), expected: 201 });
  const login = async (username) => (await request('login', { method: 'POST', data: {username,password} })).cookie;
  const buyerCookie = await login(commercial.body.username);
  const opsCookie = await login(operations.body.username);
  const financeCookie = await login(finance.body.username);
  await request('assistant-audit', { cookie:financeCookie, expected:403 });
  await request('assistant-audit/00000000-0000-0000-0000-000000000001', { cookie:buyerCookie, expected:403 });
  await request('purchases', { cookie: buyerCookie, expected: 403 });
  await request('dashboard', { cookie: buyerCookie, expected: 403 });
  const commercialReport = (await request('reports?asOf=2026-10-31',{cookie:buyerCookie})).body;
  assert.equal(commercialReport.summary.salesCop,'217155424.08');
  assert.equal(commercialReport.areas.commercial.buyers,38);
  assert.equal(commercialReport.areas.commercial.byCity.length,4);
  assert.ok(commercialReport.areas.commercial.followUp);
  assert.ok(!Object.hasOwn(commercialReport.summary,'purchasesCop') && !commercialReport.areas.finance);
  assert.ok(!Object.hasOwn(commercialReport.areas.operations,'suppliers'));
  await request('suppliers',{ cookie:buyerCookie, expected:403 });
  const { body: [supplier] } = await request('suppliers',{ cookie:opsCookie });
  await request(`suppliers/${supplier.id}`,{ cookie:financeCookie, method:'DELETE',data:{},expected:403 });
  await request(`suppliers/${supplier.id}`,{ cookie:opsCookie, method:'DELETE',data:{},expected:403 });
  const costFields = ['costOfSalesCop','costOfSalesUsd','grossProfitCop','grossProfitUsd','salesWithoutCost','estimateMissingTrm'];
  assert.ok(commercialReport.trend.every(row => ['purchasesCop',...costFields].every(key => !Object.hasOwn(row,key))));
  const financeReport = (await request('reports?asOf=2026-10-31',{cookie:financeCookie})).body;
  assert.ok(financeReport.trend.every(row => costFields.every(key => Object.hasOwn(row,key))));
  assert.deepEqual(financeReport.areas.finance.map(row => [row.kind,row.count,row.amountCop,row.trm.usdCount]),
    [['sales',53,'217155424.08',22],['purchases',11,'77547883.29',4]]);
  const operationsReport = (await request('reports?asOf=2026-10-31',{cookie:opsCookie})).body;
  const inventory = operationsReport.areas.operations.inventory;
  assert.equal(inventory.activeProducts,inventory.observedProducts + inventory.missingProducts);
  assert.equal(operationsReport.areas.operations.suppliers.length,7);
  await request('reports?asOf=2026-02-30',{cookie:financeCookie,expected:400});
  await request('users', { cookie: opsCookie, expected: 403 });
  await request('purchase-forecast', { cookie: opsCookie, expected: 403 });
  await request('churn-forecast', { cookie: opsCookie, expected: 403 });
  await request('predictions?type=clients&q=Cliente', { cookie: opsCookie, expected: 403 });
  await request('predictions/products?id=PRO01', { cookie: buyerCookie, expected: 403 });
  await request('predictions/training', { cookie: buyerCookie, method:'POST', data:{}, expected:403 });
  await request('predictions/monitoring', { expected:401 });
  await request('predictions/monitoring', { cookie: buyerCookie, expected:403 });
  await request('predictions/forecast', { method:'POST', data:{}, expected:401 });
  await request('predictions/forecast', { cookie:opsCookie, method:'POST', data:{}, expected:403 });
  await request('predictions/clients?id=CLI01', { expected: 401 });
  const agentOverview = (await request('assistant',{ cookie:buyerCookie })).body;
  assert.equal(agentOverview.stats,undefined);
  const deniedRequest = await request('assistant',{
    cookie:buyerCookie, method:'POST', data:{ message:'Cuánto vendimos este mes' },
  });
  assert.match(deniedRequest.body.text,/rol no tiene acceso/);
  await request('assistant',{ cookie:buyerCookie, method:'POST', data:{ message:' ' }, expected:400 });
  await request('forecast', { cookie: buyerCookie, expected: 403 });
  const { body: buyerSession } = await request('session', { cookie: buyerCookie });
  assert.ok(buyerSession.access.read.includes('purchase-forecast'));
  assert.ok(buyerSession.access.read.includes('churn-forecast'));
  assert.ok(buyerSession.access.read.includes('predictions'));
  await request('clients', { cookie: financeCookie, method: 'POST', data: { name: 'No autorizado' }, expected: 403 });
  const client = await request('clients', { cookie: buyerCookie, method: 'POST', data: {name:'Cliente de prueba'}, expected: 201 });
  const { body: [product] } = await request('products',{ cookie: opsCookie });
  const sale = { clientId:client.body.id, productId:product.id, quantity:'3', unitPrice:'100', date:'2026-10-12', currency:'USD' };
  const applied = await request('sales',{ cookie:opsCookie, method:'POST', data:sale, expected:201 });
  assert.ok(applied.body.rate);
  const cancelled = await request('sales',{ cookie:opsCookie, method:'POST', expected:201,
    data:{ ...sale, date:'2026-10-11', status:'voided', currency:'COP' } });
  const customerHistory = `clients/${client.body.id}/purchases`;
  await request(customerHistory,{ expected:401 });
  const { body:history } = await request(customerHistory + '?from=2026-10-11&asOf=2026-10-12',{ cookie:buyerCookie });
  assert.deepEqual(history.rows.map(row => row.id),[applied.body.id,cancelled.body.id]);
  const confirmed = (await request('sales',{ cookie:buyerCookie })).body.find(row => row.id === applied.body.id);
  assert.deepEqual([history.confirmed,history.voided,history.confirmedCop],[1,1,confirmed.amountCop]);
  assert.ok(history.rows.every(row => !Object.hasOwn(row,'rate')));
  await request(customerHistory + '?from=2026-10-13&asOf=2026-10-12',{ cookie:buyerCookie, expected:400 });
  const correction = { ...sale, date:'2027-01-12', manualRate:'4000', rateReason:'Fecha fuera de la prueba' };
  await request('sales',{ cookie:opsCookie, method:'POST', data:correction, expected:403 });
  const manual = await request('sales',{ cookie:financeCookie, method:'POST', data:correction, expected:201 });
  assert.equal(manual.body.rateSource,'manual-test');
  const financeSales = (await request('sales',{cookie:financeCookie})).body;
  const manualSale = financeSales.find(row => row.id === manual.body.id);
  assert.equal(manualSale.rate,'4000');
  assert.equal(manualSale.rateReason,correction.rateReason);
  const { body: audit } = await request('audit', { cookie:financeCookie });
  assert.equal(audit.find(row => row.recordId === applied.body.id).actor,'operaciones');
  assert.equal(audit.find(row => row.recordId === manual.body.id).actorId,finance.body.id);
  const { body: users } = await request('users',{ cookie:admin.cookie });
  assert.ok(users.every(row => !Object.hasOwn(row,'passwordHash')));
  assert.ok(audit.every(row => !Object.hasOwn(row.after ?? {},'passwordHash')));

  await request('roles',{ cookie:buyerCookie,expected:403 });
  await request('roles',{ cookie:admin.cookie,method:'POST',data:{ name:'Inválido',readPermissions:['users'] },expected:400 });
  await request('roles',{ cookie:admin.cookie,method:'POST',data:{ name:'Inválido',readPermissions:['assistant-audit'] },expected:400 });
  await request('roles',{ cookie:admin.cookie,method:'POST',data:{ name:'Inválido',readPermissions:['follow-up'] },expected:400 });
  await request('roles/admin',{ cookie:admin.cookie,method:'PATCH',data:{ readPermissions:[] },expected:403 });
  const { body: role } = await request('roles',{ cookie:admin.cookie,method:'POST',expected:201,
    data:{ name:'Consulta de ventas',readPermissions:['dashboard','sales','assistant'] } });
  const {body:readerAccount} = await request('users',{ cookie:admin.cookie,method:'POST',data:accounts('lector',role.id),expected:201 });
  const reader = await login('lector');
  const session = (await request('session',{ cookie:reader })).body;
  assert.equal(session.user.roleName,'Consulta de ventas');
  assert.deepEqual(session.access.read,['dashboard','sales','assistant']);
  assert.deepEqual(session.access.write,[]);
  const beginPreview = (kind,id,cookie = admin.cookie,expected = 200) =>
    request('session/preview',{ cookie,method:'POST',data:{kind,id},expected });
  const endPreview = (cookie = admin.cookie) => request('session/preview',{cookie,method:'DELETE',data:{}});
  await beginPreview('role','finance',buyerCookie,403);
  await beginPreview('role','sin-rol',admin.cookie,404);
  await beginPreview('user',[],admin.cookie,400);
  const {body:preview} = await beginPreview('user',readerAccount.id);
  assert.equal(preview.user.id,admin.body.user.id);
  assert.deepEqual(preview.preview,{kind:'user',id:readerAccount.id,label:'lector',roleName:role.name});
  assert.deepEqual(preview.access.read,session.access.read);
  assert.deepEqual(preview.access.write,[]);
  assert.equal((await request('session',{cookie:admin.cookie})).body.preview.id,readerAccount.id);
  await request('sales',{cookie:admin.cookie});
  await request('purchases',{cookie:admin.cookie,expected:403});
  await request('assistant',{cookie:admin.cookie,method:'POST',data:{message:'Ventas'},expected:403});
  await request('sales',{cookie:admin.cookie,method:'POST',data:sale,expected:403});
  assert.equal((await endPreview()).body.user.role,'admin');

  const {body:roleView} = await beginPreview('role','operations');
  assert.equal(roleView.preview.roleName,'Operaciones');
  assert.deepEqual(roleView.access.remove,[]);
  await request('purchases',{cookie:admin.cookie});
  await request('forecast',{cookie:admin.cookie,expected:403});
  await request('assistant/conversations/00000000-0000-0000-0000-000000000001',{cookie:admin.cookie,expected:403});
  assert.ok(!Object.hasOwn((await endPreview()).body,'preview'));

  const distinctPassword = 'Otra clave de prueba 2026';
  const {body:mirrored} = await request('users',{cookie:admin.cookie,method:'POST',expected:201,data:{
    username:'cuenta-espejo',displayName:'Cuenta con acceso copiado',password:distinctPassword,copyRoleFrom:readerAccount.id,
  }});
  assert.equal(mirrored.role,role.id);
  assert.notEqual(mirrored.id,readerAccount.id);
  const {cookie:mirrorCookie} = await request('login',{method:'POST',data:{username:mirrored.username,password:distinctPassword}});
  assert.deepEqual((await request('session',{cookie:mirrorCookie})).body.access,session.access);
  await request(`users/${mirrored.id}`,{cookie:admin.cookie,method:'PATCH',data:{copyRoleFrom:mirrored.id},expected:400});
  await request(`users/${mirrored.id}`,{cookie:admin.cookie,method:'PATCH',data:{copyRoleFrom:'inexistente'},expected:404});
  const {body:changedMirror} = await request(`users/${mirrored.id}`,{cookie:admin.cookie,method:'PATCH',data:{copyRoleFrom:finance.body.id}});
  assert.equal(changedMirror.role,'finance');
  await request('sales',{cookie:mirrorCookie,expected:401});
  const readerSale = (await request('sales',{cookie:reader})).body.find(row => row.id === manual.body.id);
  assert.equal(readerSale.amountCop,manualSale.amountCop);
  assert.equal(readerSale.unitPrice,manualSale.unitPrice);
  assert.ok(['rate','rateSource','rateReason'].every(key => !Object.hasOwn(readerSale,key)));
  await request('rates',{cookie:reader,expected:403});
  await request('sales',{cookie:reader,method:'POST',data:sale,expected:403});
  await request('purchases',{cookie:reader,expected:403});
  await request(customerHistory,{cookie:reader,expected:403});
  const panel = (await request('dashboard',{cookie:reader})).body;
  assert.ok(Object.hasOwn(panel.summary,'salesCop'));
  assert.ok(!Object.hasOwn(panel.summary,'purchasesCop'));
  assert.ok(Object.hasOwn(panel.summary,'salesUsd'));
  assert.ok(!Object.hasOwn(panel.summary,'purchasesUsd'));
  assert.ok(!Object.hasOwn(panel.summary,'shortageProducts'));
  assert.equal(panel.suggestions.length,0);
  assert.ok(panel.trend.every(row => ['purchasesCop','costOfSalesCop','costOfSalesUsd','grossProfitCop','grossProfitUsd',
    'salesWithoutCost','estimateMissingTrm'].every(key => !Object.hasOwn(row,key))));
  const scopedReport = (await request('reports',{cookie:reader})).body;
  assert.deepEqual(Object.keys(scopedReport.areas),['commercial']);
  assert.deepEqual(Object.keys(scopedReport.areas.commercial),['averageCop','averageUsd','missingTrm']);
  const range = '?from=2026-09-20&asOf=2026-10-12';
  for (const cookie of [admin.cookie,reader]) {
    const { body: rangedPanel } = await request('dashboard' + range,{cookie});
    const { body: rangedReport } = await request('reports' + range,{cookie});
    assert.deepEqual(rangedReport.summary,rangedPanel.summary);
    assert.deepEqual(rangedReport.trend,rangedPanel.trend);
    assert.deepEqual(rangedReport.recentSales,rangedPanel.recentSales);
    assert.equal(rangedReport.summary.periodStart,'2026-09-20');
    assert.ok(rangedReport.recentSales.length > 0);
    if (cookie === reader) {
      assert.ok(rangedReport.recentSales.every(row => !Object.hasOwn(row,'clientName') && !Object.hasOwn(row,'productName')));
      assert.ok(['voidedPurchasesCount','availableProducts','stockAlerts'].every(key => !Object.hasOwn(rangedReport.summary,key)));
    } else {
      assert.ok(rangedReport.recentSales.every(row => Object.hasOwn(row,'clientName') && Object.hasOwn(row,'productName')));
      const salesInFinance = rangedReport.areas.finance.find(row => row.kind === 'sales');
      assert.equal(salesInFinance.byCurrency.reduce((total,row) => total + row.count,0),rangedReport.summary.salesCount);
      assert.equal(rangedReport.areas.operations.suggestions.insufficient,rangedPanel.summary.stockAlerts);
    }
  }
  const reply = (await request('assistant',{cookie:reader,method:'POST',data:{message:'¿Cuánto compramos en octubre?'}})).body;
  assert.match(reply.text,/rol no tiene acceso/);
  await request('roles/' + role.id,{cookie:admin.cookie,method:'PATCH',data:{name:role.name,readPermissions:['clients','products','forecast']}});
  await request('sales',{cookie:reader,expected:403});
  await request(customerHistory,{cookie:reader,expected:403});
  await request('reports',{cookie:reader,expected:403});
  await request('assistant',{cookie:reader,expected:403});
  const clientCatalog = (await request('clients',{cookie:reader})).body;
  assert.ok(clientCatalog.every(row => !Object.hasOwn(row,'totalCop')));
  await request('predictions/products?id=PRO01',{cookie:reader,method:'POST',data:{},expected:403});
  const defaults = (await request('roles',{cookie:admin.cookie})).body.roles;
  const financeRole = defaults.find(item => item.id === 'finance');
  await request('roles/finance',{cookie:admin.cookie,method:'PATCH',data:{readPermissions:financeRole.readPermissions.filter(id => id !== 'audit')}});
  await request('audit',{cookie:financeCookie,expected:403});

  await request(`users/${admin.body.user.id}`,{ cookie:admin.cookie, method:'PATCH', data:{active:false}, expected:409 });
  await request(`users/${commercial.body.id}`,{ cookie:admin.cookie, method:'PATCH', data:{active:false} });
  await request('clients',{ cookie:buyerCookie, expected:401 });
  await request('logout',{ cookie:opsCookie, method:'POST', data:{} });
  await request('sales',{ cookie:opsCookie, expected:401 });
});

const modulePath = process.env.GREEN_PGLITE_MODULE;

test('la API aísla chats por cuenta y permisos y reserva su auditoría a Administración', {skip:!modulePath}, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite();
  const query = (sql,params) => sql.startsWith('BEGIN;') ? db.exec(sql) : db.query(sql,params);
  const pool = {query,async connect() { return {query,release() {}}; },end:() => db.close()};
  const directory = await mkdtemp(join(tmpdir(),'green-auth-history-'));
  const service = await createService({file:join(directory,'state.json'),databasePool:pool});
  const assistant = createAssistant(service,{plan:null});
  let pendingAnswer;
  const request = await fixtureApi(t,service,() => rmdir(directory),{
    ...assistant,
    async answer(actor,payload) {
      const answer = await assistant.answer(actor,payload);
      if (pendingAnswer) {
        const { ready,finish } = pendingAnswer;
        ready.resolve();
        await finish.promise;
      }
      return answer;
    },
  });
  const admin = await request('setup',{method:'POST',data:accounts('admin-prueba','admin'),expected:201});
  const {body:role} = await request('roles',{cookie:admin.cookie,method:'POST',expected:201,
    data:{name:'Lector de historial',readPermissions:['assistant','reports','sales','purchases']}});
  for (const username of ['persona-uno','persona-dos']) {
    await request('users',{cookie:admin.cookie,method:'POST',data:accounts(username,role.id),expected:201});
  }
  const login = async username => (await request('login',{method:'POST',data:{username,password}})).cookie;
  const first = await login('persona-uno');
  const second = await login('persona-dos');

  const administratorPurchases = (await request('purchases',{cookie:admin.cookie})).body;
  const administratorPurchase = administratorPurchases.find(row => row.currency === 'USD');
  assert.ok(Number(administratorPurchase.rate) > 0);
  const purchase = (await request('purchases',{cookie:first})).body.find(row => row.id === administratorPurchase.id);
  assert.equal(purchase.amountCop,administratorPurchase.amountCop);
  assert.equal(purchase.unitPrice,administratorPurchase.unitPrice);
  assert.ok(['rate','rateSource','rateReason'].every(key => !Object.hasOwn(purchase,key)));
  const report = (await request('reports',{cookie:first})).body;
  assert.ok(report.areas.finance.every(area => !Object.hasOwn(area,'trm')));

  const id = randomUUID();
  const path = 'assistant/conversations/' + id;
  const message = 'Total de ventas de octubre';
  const {body:created} = await request(path,{cookie:first,method:'POST',data:{requestId:randomUUID(),version:0,message}});
  assert.equal(created.conversation.id,id);
  assert.equal(created.turn.answer.layer,'gold');
  assert.ok(Object.hasOwn(created.turn.answer,'context'));
  const {body:overview} = await request('assistant',{cookie:first});
  assert.deepEqual(overview.history.map(row => row.id),[id]);
  const salesCatalog = overview.gold.datasets.find(dataset => dataset.id === 'sales');
  assert.ok(!salesCatalog.dimensions.some(dimension => dimension.id === 'city'));
  assert.equal((await request('assistant',{cookie:second})).body.history.length,0);
  await request(path,{cookie:second,expected:404});
  await request(path,{cookie:second,method:'DELETE',expected:404});
  await request(path,{cookie:admin.cookie,expected:404});
  const {body:users} = await request('users',{cookie:admin.cookie});
  const source = users.find(account => account.username === 'persona-uno');
  await request('session/preview',{cookie:admin.cookie,method:'POST',data:{kind:'user',id:source.id}});
  const {body:previewOverview} = await request('assistant',{cookie:admin.cookie});
  assert.ok(!Object.hasOwn(previewOverview,'history'));
  await request(path,{cookie:admin.cookie,expected:403});
  await request('session/preview',{cookie:admin.cookie,method:'DELETE',data:{}});
  await request('assistant-audit',{cookie:first,expected:403});
  await request('assistant-audit/' + id,{cookie:first,expected:403});
  const sortedAudit = await request('assistant-audit?sort=1&direction=asc&sort=0&direction=desc',{cookie:admin.cookie});
  assert.deepEqual(sortedAudit.body.conversations.map(chat => chat.id),[id]);
  await request('assistant-audit?sort=0&direction=asc&sort=0&direction=desc',{cookie:admin.cookie,expected:400});
  await request('assistant-audit?sort=0&sort=1&direction=asc',{cookie:admin.cookie,expected:400});

  const {body:read} = await request(path,{cookie:first});
  assert.equal(read.messages[0].question,message);
  await request(path,{cookie:first,method:'DELETE'});
  await request(path,{cookie:first,expected:404});
  const {body:deleted} = await request('assistant-audit?status=deleted',{cookie:admin.cookie});
  assert.deepEqual(deleted.conversations.map(row => row.id),[id]);
  const {body:archived} = await request('assistant-audit/' + id,{cookie:admin.cookie});
  assert.equal(archived.messages[0].question,message);
  assert.ok(!Object.hasOwn(archived.messages[0].answer,'context'));

  const another = randomUUID();
  const anotherPath = 'assistant/conversations/' + another;
  await request(anotherPath,{cookie:first,method:'POST',data:{requestId:randomUUID(),version:0,message}});
  const pendingId = randomUUID();
  const { ready,finish } = pendingAnswer = { ready:Promise.withResolvers(),finish:Promise.withResolvers() };
  const inFlight = request('assistant/conversations/' + pendingId,{cookie:first,method:'POST',expected:403,
    data:{requestId:randomUUID(),version:0,message}});
  await Promise.race([ready.promise,inFlight]);
  try {
    await request('roles/' + role.id,{cookie:admin.cookie,method:'PATCH',
      data:{name:role.name,readPermissions:['assistant','reports']}});
  } finally {
    finish.resolve();
    pendingAnswer = undefined;
  }
  const {body:denied} = await inFlight;
  assert.match(denied.error,/permisos cambiaron durante la consulta/);
  const {body:restricted} = await request('assistant',{cookie:first});
  assert.deepEqual(restricted.history,[]);
  assert.deepEqual(restricted.gold.datasets,[]);
  await request(anotherPath,{cookie:first,expected:404});
  await request('assistant-audit/' + another,{cookie:admin.cookie});
  await request('assistant-audit/' + pendingId,{cookie:admin.cookie,expected:404});
});

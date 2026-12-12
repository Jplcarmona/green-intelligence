import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createServer } from '../../src/server.mjs';
import { conversationHistory } from '../../src/database/assistant-history.mjs';

export async function startAcceptanceWeb(fixture,assistant) {
  const localModule = process.env.GREEN_PGLITE_MODULE
    ? pathToFileURL(process.env.GREEN_PGLITE_MODULE)
    : new URL('../../.local/pglite-test/package/dist/index.js', import.meta.url);
  const {PGlite} = await import(localModule.href);
  const db = new PGlite();
  let server;
  async function close() {
    try {
      if (server?.listening) {
        const closed = once(server,'close');
        server.close();
        await closed;
      }
    } finally {
      await db.close();
    }
  }
  try {
    await db.exec(await readFile(new URL('../../database/postgres.sql',import.meta.url),'utf8'));
    const findAccount = async (field,value) => {
      const {rows} = await db.query(`SELECT id,username,display_name AS "displayName",role,active,password_hash AS "passwordHash"
        FROM green_intelligence.users WHERE ${field}=$1`,[value]);
      return rows[0];
    };
    const service = {
      ...fixture.service,
      assistantHistory:conversationHistory(db,work => db.transaction(work)),
      async hasAccounts() {
        return (await db.query('SELECT EXISTS(SELECT 1 FROM green_intelligence.users) AS present')).rows[0].present;
      },
      accountById:id => findAccount('id',id),
      accountByUsername:name => findAccount('username',name),
      async createAccount({username,displayName,role,active,passwordHash}) {
        const id = randomUUID();
        await db.query(`INSERT INTO green_intelligence.users (id,username,display_name,role,active,password_hash)
          VALUES ($1,$2,$3,$4,$5,$6)`,[id,username,displayName,role,active,passwordHash]);
        return {id,username,displayName,role,active};
      },
    };
    server = createServer(service,undefined,assistant).listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const request = (path,{cookie,payload,stream=false} = {}) => fetch(origin+path,{
      method:payload ? 'POST' : 'GET',
      headers:{...(payload ? {'Content-Type':'application/json',Origin:origin} : {}),
        ...(cookie ? {Cookie:cookie} : {}),...(stream ? {Accept:'application/x-ndjson'} : {})},
      ...(payload ? {body:JSON.stringify(payload)} : {}),
      redirect:'error',signal:AbortSignal.timeout(150_000),
    });
    async function account(username,setupCookie) {
      const password = 'Prueba-' + randomBytes(24).toString('base64url');
      const payload = {username,displayName:'Cuenta sintética QA',role:'admin',password};
      const registration = await request(setupCookie ? '/api/users' : '/api/setup',{cookie:setupCookie,payload});
      assert.equal(registration.status,201,'El alta de la cuenta aislada debe funcionar.');
      await registration.body.cancel();
      const login = await request('/api/login',{payload:{username,password}});
      assert.equal(login.status,200,'Debe iniciarse una sesión real en el entorno aislado.');
      const cookie = login.headers.get('set-cookie')?.split(';')[0];
      await login.body.cancel();
      assert.ok(cookie?.startsWith('green_session='),'La sesión necesita una cookie válida.');
      return cookie;
    }
    const cookie = await account('aceptacion');
    const otherCookie = await account('aceptacion-otro',cookie);
    const unauthorized = await request('/api/assistant',{payload:{message:'Ventas'}});
    assert.equal(unauthorized.status,401,'La ruta debe pedir autenticación.');
    await unauthorized.body.cancel();
    const overview = await request('/api/assistant',{cookie});
    assert.equal(overview.status,200,'La cuenta de QA debe poder consultar la aplicación.');
    const metadata = await overview.json();
    const threads = new Map();
    let isolated;

    async function answer(message,thread) {
      const previous = threads.get(thread) ?? {id:randomUUID(),version:0};
      const path = '/api/assistant/conversations/' + previous.id;
      const response = await request(path,{cookie,stream:true,payload:{message,version:previous.version,requestId:randomUUID()}});
      const type = response.headers.get('content-type');
      if (!response.ok) {
        await response.body.cancel();
        return {status:response.status};
      }
      assert.match(type,/application\/x-ndjson/);
      const events = (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line));
      const result = events.find(entry => entry.type === 'result')?.result;
      if (!result) return {status:events.find(entry => entry.type === 'error')?.status ?? response.status};
      threads.set(thread,{id:result.conversation.id,version:result.conversation.version});
      if (isolated === undefined) {
        const other = await request(path,{cookie:otherCookie});
        isolated = other.status === 404;
        await other.body.cancel();
      }
      return {status:response.status,answer:result.turn.answer,
        stages:events.filter(entry => entry.type === 'progress').map(entry => entry.stage)};
    }
    return {metadata:{version:metadata.agentVersion ?? assistant.agentVersion,pid:process.pid,
      startedAt:new Date(Date.now()-process.uptime()*1000).toISOString(),authenticated:true,scope:'isolated'},
      answer,checks:() => ({unauthorized:true,crossAccount:isolated ?? null}),close};
  } catch (error) {
    await close();
    throw error;
  }
}

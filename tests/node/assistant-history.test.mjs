import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { conversationHistory } from '../../src/database/assistant-history.mjs';

const modulePath = process.env.GREEN_PGLITE_MODULE;

test('guarda, pagina y retoma conversaciones aisladas por usuario y rol', { skip:!modulePath }, async t => {
  const { PGlite } = await import(pathToFileURL(modulePath).href);
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../../database/postgres.sql',import.meta.url),'utf8'));
  const history = conversationHistory(db,work => db.transaction(work));
  await db.query(`INSERT INTO green_intelligence.users (id,username,display_name,role,active,password_hash)
    VALUES ('one','usuario-uno','Usuario uno','admin',true,'test'),
           ('two','usuario-dos','Usuario dos','admin',true,'test')`);
  const actor = { id:'one',role:'admin' };
  const other = { id:'two',role:'admin' };
  const id = randomUUID();
  const first = { requestId:randomUUID(),version:0,message:'Ventas en Bogotá' };
  const second = { requestId:randomUUID(),version:1,message:'¿Y en octubre?',context:{ city:'Otro' } };
  const context = { kind:'sales',city:'Bogotá' };

  await assert.rejects(history.append(actor,randomUUID(),first,async () => { throw new Error('falló el modelo'); }),/falló el modelo/);
  assert.deepEqual(await history.list(actor),[]);
  const started = await history.append(actor,id,first,async draft => {
    assert.deepEqual(draft,{ message:first.message,context:null });
    return { text:'Respuesta de prueba.',context };
  });
  assert.equal(started.conversation.title,'Ventas en Bogotá');
  assert.deepEqual(await history.append(actor,id,first,async () => assert.fail('El reintento usa el turno guardado')),started);
  assert.deepEqual(await history.list(other),[]);
  await assert.rejects(history.read(other,id),{ status:404 });
  await assert.rejects(history.remove(other,id),{ status:404 });
  await assert.rejects(history.append(other,id,first,async () => assert.fail('Otra cuenta no debe acceder al chat')),{ status:404 });
  await assert.rejects(history.append(actor,id,{...second,version:0},async () => assert.fail('La versión anterior no se ejecuta')),{ status:409 });

  await history.append(actor,id,second,async draft => {
    assert.deepEqual(draft,{ message:second.message,context });
    return { text:'Respuesta de octubre.',context:{...context,asOf:'2026-10-31'} };
  });
  for (let version = 2; version < 27; version++) {
    await history.append(actor,id,{requestId:randomUUID(),version,message:'Seguimiento ' + version},
      async () => ({text:'Respuesta de seguimiento.'}));
  }
  const latest = await history.read(actor,id);
  assert.equal(latest.conversation.version,27);
  assert.equal(latest.messages.length,25);
  assert.equal(latest.messages.at(-1).sequence,27);
  const earlier = await history.read(actor,id,latest.before);
  assert.equal(earlier.before,null);
  assert.deepEqual(earlier.messages.map(({question}) => question),[first.message,second.message]);
  assert.equal(earlier.messages[1].answer.context.city,'Bogotá');
  const restricted = { ...actor,historyScope:'new-visibility' };
  assert.deepEqual(await history.list(restricted),[]);
  await assert.rejects(history.read(restricted,id),{ status:404 });
  await assert.rejects(history.remove(restricted,id),{ status:404 });

  const secondChat = randomUUID();
  await history.append(other,secondChat,first,async () => ({text:'Conversación en el historial.'}));
  const { conversations:active } = await history.auditList({status:'active'});
  assert.deepEqual(active.map(chat => chat.ownerId).sort(),['one','two']);

  const {promise:waiting,resolve:answerStarted} = Promise.withResolvers();
  const {promise:continueAnswer,resolve:finishAnswer} = Promise.withResolvers();
  const pending = history.append(actor,id,{requestId:randomUUID(),version:27,message:'Consulta desde otra pestaña'},async () => {
    answerStarted();
    await continueAnswer;
    return {text:'Respuesta en curso.'};
  });
  await waiting;
  const removed = await history.remove(actor,id);
  finishAnswer();
  await assert.rejects(pending,{status:404});
  assert.deepEqual(await history.remove(actor,id),removed);
  assert.deepEqual(await history.list(actor),[]);
  await assert.rejects(history.read(actor,id),{status:404});
  await assert.rejects(history.append(actor,id,first,async () => assert.fail('Un chat eliminado no se reabre')),{status:404});
  const { conversations:deleted } = await history.auditList({status:'deleted'});
  assert.deepEqual(deleted.map(chat => chat.id),[id]);
  assert.deepEqual(await history.auditList({status:'active',page:2}),{conversations:[],page:2,hasMore:false});
  await assert.rejects(history.auditList({status:'desconocido'}),{status:400});
  await assert.rejects(history.auditRead(id,0),{status:400});
  assert.equal(deleted[0].deletedById,actor.id);
  assert.equal(deleted[0].deletedBy,'usuario-uno');
  assert.deepEqual(deleted[0].deletedAt,removed.deletedAt);
  const archived = await history.auditRead(id);
  assert.equal(archived.conversation.version,27);
  assert.equal(archived.messages.length,25);
  const archiveBeginning = await history.auditRead(id,archived.before);
  assert.deepEqual(archiveBeginning.messages[0],{sequence:1,question:first.message,answer:{text:'Respuesta de prueba.'}});

  await db.query("UPDATE green_intelligence.users SET role='commercial', active=false WHERE id='one'");
  assert.deepEqual(await history.list({id:'one',role:'commercial'}),[]);
  await assert.rejects(history.read(actor,id),{status:404});
  assert.equal((await history.auditRead(id)).conversation.roleName,'Administración');

  await db.query(`INSERT INTO green_intelligence.assistant_conversations (id,owner_id,owner_role,title)
    SELECT md5(n::text)::uuid,'two','admin','Prueba ' || lpad(n::text,2,'0') FROM generate_series(1,26) n`);
  const byTitle = direction => [{column:0,direction}];
  const ascending = await history.auditList({status:'active',order:byTitle('asc')});
  assert.equal(ascending.conversations[0].title,'Prueba 01');
  assert.equal(ascending.conversations.at(-1).title,'Prueba 25');
  assert.equal(ascending.hasMore,true);
  const nextPage = await history.auditList({status:'active',page:2,order:byTitle('asc')});
  assert.deepEqual(nextPage.conversations.map(chat => chat.title),['Prueba 26',first.message]);
  const descending = await history.auditList({status:'active',order:byTitle('desc')});
  assert.equal(descending.conversations[0].title,first.message);
  assert.equal(descending.conversations[1].title,'Prueba 26');
  const order = [{column:1,direction:'asc'},{column:0,direction:'desc'}];
  const multiple = await history.auditList({order});
  assert.deepEqual(multiple.conversations.slice(0,2).map(chat => chat.id),[id,secondChat]);
  assert.equal(multiple.conversations[2].title,'Prueba 26');
  const multipleNext = await history.auditList({page:2,order});
  assert.deepEqual(multipleNext.conversations.map(chat => chat.title),['Prueba 03','Prueba 02','Prueba 01']);
  await assert.rejects(history.auditList({order:[{column:6,direction:'asc'}]}),{status:400});
  await assert.rejects(history.auditList({order:byTitle('invalid')}),{status:400});
  await assert.rejects(history.auditList({order:[...byTitle('asc'),...byTitle('desc')]}),{status:400});
});

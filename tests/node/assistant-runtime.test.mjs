import assert from 'node:assert/strict';
import test from 'node:test';
import { localPlanner } from '../../src/assistant/assistant-runtime.mjs';

const llama = { engine:'llama' };
const complete = value => ({ ok:true, async json() { return { choices:[{ message:{ content:JSON.stringify(value) } }] }; } });

function catalog(dataset) {
  return [{ dataset, label:dataset, measures:['count'], dimensions:[], filters:[], labels:{ count:'Registros' } }];
}

test('la clasificación es tipada, los planes no incluyen texto libre y cada ruta tiene su plazo', async t => {
  const deadlines = [];
  const bodies = [];
  t.mock.method(AbortSignal,'timeout',ms => {
    deadlines.push(ms);
    return new AbortController().signal;
  });
  t.mock.method(globalThis,'fetch',async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (body.response_format.schema.properties.mode) return complete({mode:'recency',explanation:'Se excluye del plan'});
    if (body.response_format.schema.properties.intent) return complete({ intent:'out_of_scope', text:'una biografía externa', dataset:'sales' });
    return complete({ kind:'sales', metric:'count', explanation:'texto ajeno al plan' });
  });
  const plan = localPlanner(llama);
  assert.deepEqual(await plan({ message:'¿Quién fue Michael Jackson?', interpret:true }), { intent:'out_of_scope' });
  assert.equal(await plan({ message:'¿Quién fue Michael Jackson?', general:true }), null);
  assert.equal(await plan({ message:'Explica el tema', available:['explain'] }), null);
  assert.deepEqual(await plan({ message:'Número de ventas', available:['sales','explain'] }), { kind:'sales', metric:'count' });
  assert.deepEqual(deadlines,[7500,12000]);
  assert.equal(bodies[0].max_tokens,48);
  assert.equal(bodies[0].response_format.schema.properties.text,undefined);
  assert.deepEqual(bodies[1].response_format.schema.properties.kind.enum,['sales','unknown']);
  assert.deepEqual(await plan({message:'Cuentas para reactivar',interpret:true,customerActivity:true}),
    {intent:'business',dataset:'customer_activity',activityMode:'recency'});
});

test('dos solicitudes iguales comparten una inferencia y una solicitud distinta no bloquea', async t => {
  let calls = 0;
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  t.mock.method(globalThis,'fetch',async () => {
    calls += 1;
    return calls === 1 ? complete({ intent:'capabilities' }) : gate;
  });
  const plan = localPlanner(llama);
  const preload = { message:'Ayuda interna', interpret:true };
  await plan(preload);
  const arguments1 = { message:'Necesito cifras de facturación', interpret:true };
  const first = plan(arguments1);
  const second = plan({ ...arguments1 });
  assert.equal(await plan({ message:'Otra consulta', interpret:true }),null);
  assert.deepEqual(await plan(preload),{ intent:'capabilities' });
  assert.equal(calls,2);
  finish(complete({ intent:'business', dataset:'sales' }));
  const [left,right] = await Promise.all([first,second]);
  assert.deepEqual(left,{ intent:'business', dataset:'sales' });
  assert.deepEqual(left,right);
  assert.notEqual(left,right);
  left.dataset = 'purchases';
  assert.deepEqual(await plan(arguments1),{ intent:'business', dataset:'sales' });
  assert.equal(calls,2);
});

test('la caché de planes separa permisos, catálogos y contexto', async t => {
  let calls = 0;
  t.mock.method(globalThis,'fetch',async (_url, options) => {
    calls += 1;
    const { properties } = JSON.parse(options.body).response_format.schema;
    return properties.dataset ? complete({ dataset:properties.dataset.enum[0], measures:['count'], text:'no va al resultado' })
      : complete({ kind:properties.kind.enum[0] });
  });
  const plan = localPlanner(llama);
  const message = 'Muéstrame el número';
  assert.deepEqual(await plan({ message, available:['sales'] }),{ kind:'sales' });
  assert.deepEqual(await plan({ message, available:['purchases'] }),{ kind:'purchases' });
  const gold = { message, catalog:catalog('sales'), context:{ asOf:'2026-10-31' } };
  assert.deepEqual(await plan(gold),{ dataset:'sales', measures:['count'] });
  assert.deepEqual(await plan({ ...gold, catalog:catalog('purchases') }),{ dataset:'purchases', measures:['count'] });
  assert.deepEqual(await plan({ ...gold, context:{ asOf:'2026-09-30' } }),{ dataset:'sales', measures:['count'] });
  assert.deepEqual(await plan(gold),{ dataset:'sales', measures:['count'] });
  assert.equal(calls,5);
});

test('la caché caduca en dos minutos y retiene como máximo 96 claves', async t => {
  let now = 1_000_000;
  let calls = 0;
  t.mock.method(Date,'now',() => now);
  t.mock.method(globalThis,'fetch',async () => {
    calls += 1;
    return complete({ intent:'out_of_scope' });
  });
  const plan = localPlanner(llama);
  const classify = message => plan({ message, interpret:true });
  await classify('primera');
  now += 119_999;
  await classify('primera');
  assert.equal(calls,1);
  now += 2;
  await classify('primera');
  assert.equal(calls,2);
  for (let i = 0; i < 96; i += 1) await classify(`pregunta ${i}`);
  await classify('pregunta 95');
  assert.equal(calls,98);
  await classify('primera');
  assert.equal(calls,99);
});

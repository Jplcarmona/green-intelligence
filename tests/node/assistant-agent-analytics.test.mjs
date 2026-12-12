import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAgentTools } from '../../src/assistant/assistant-agent-tools.mjs';

const admin = {role:'admin',active:true};
const scoped = (...read) => ({role:'custom',scopedVisibility:true,active:true,access:{read:['assistant',...read]}});
const meta = {asOf:'2026-10-31',source:'synthetic',revision:'7'};

async function fixture(t) {
  const {PGlite} = await import(pathToFileURL(process.env.GREEN_PGLITE_MODULE).href);
  const db = new PGlite();
  t.after(() => db.close());
  const warehouse = await readFile(new URL('../../database/warehouse.sql',import.meta.url),'utf8');
  const balance = warehouse.match(/CREATE OR REPLACE FUNCTION dw\.saldo_inventario\(p_corte date\)[\s\S]*?\$\$;/)?.[0];
  assert.ok(balance,'La prueba debe usar la fórmula vigente del saldo.');
  await db.exec(`CREATE SCHEMA dw;
    CREATE TABLE dw.dim_cliente(id text PRIMARY KEY,nombre text,ciudad text,segmento text,activo boolean);
    CREATE TABLE dw.dim_producto(id text PRIMARY KEY,nombre text,unidad text,categoria text,activo boolean,eliminado_en timestamptz);
    CREATE TABLE dw.fact_ventas(id text PRIMARY KEY,revision bigint,fecha date,cliente_id text,producto_id text,estado text,moneda text,cantidad numeric,importe_cop numeric);
    CREATE TABLE dw.fact_compras(id text PRIMARY KEY,revision bigint,fecha date,producto_id text,estado text,moneda text,proveedor text,cantidad numeric,importe_cop numeric);
    CREATE TABLE dw.fact_inventario(id text PRIMARY KEY,revision bigint,fecha date,producto_id text,cantidad numeric,eliminado_en timestamptz);
    CREATE TABLE dw.modelos_cliente(modelo text,version text,fecha_corte date,revision bigint);
    CREATE TABLE dw.inferencias_cliente(cliente_id text,fecha_corte date,modelo text,version text,fecha_corte_modelo date,revision_modelo bigint,
      huella_compras text,probabilidad numeric,inferido_en timestamptz,fecha_objetivo date);
    INSERT INTO dw.dim_cliente VALUES ('C1','Comercial Uno','Bogotá','Servicios',true),('C2','Comercial Uno','Cali','Servicios',true),
      ('C3','Taller','Cali','Servicios',true),('C4','Inactivo','Bogotá','Servicios',false);
    INSERT INTO dw.dim_producto VALUES ('A','Caja','caja','Prueba',true,NULL),('B','Etiqueta','unidad','Prueba',true,NULL),
      ('C','Producto sin registro','unidad','Prueba',true,NULL);
    INSERT INTO dw.fact_ventas VALUES
      ('s1',7,'2026-09-15','C1','A','confirmed','COP',2,100),('s2',7,'2026-09-12','C2','A','confirmed','COP',2,100),
      ('o1',7,'2026-10-01','C1','A','confirmed','COP',2,200),('o2',7,'2026-10-12','C1','A','confirmed','COP',3,200),
      ('o3',7,'2026-10-10','C2','A','confirmed','COP',2,200),('o4',7,'2026-10-18','C2','A','confirmed','COP',3,200),
      ('o5',7,'2026-10-05','C3','B','confirmed','COP',1,200),('o6',7,'2026-10-21','C3','B','confirmed','COP',2,200),
      ('voided',7,'2026-10-28','C1','A','voided','COP',99,1200);
    INSERT INTO dw.fact_compras VALUES
      ('q1',7,'2026-10-02','A','confirmed','COP','Proveedor Uno',3,300),
      ('q2',7,'2026-10-04','A','confirmed','COP','Proveedor Uno',5,500),
      ('q3',7,'2026-10-05','A','voided','COP','Proveedor Uno',10,1000);
    INSERT INTO dw.fact_inventario VALUES
      ('i1',7,'2026-09-30','A',4,NULL),('i2',7,'2026-10-20','A',9,NULL),('i3',7,'2026-10-22','A',21,'2026-10-23');
    INSERT INTO dw.modelos_cliente VALUES ('purchase-forecast','bosque-recompra-v2','2026-09-30',7),
      ('churn-forecast','incompatible-v0','2026-09-30',7);
    ${balance}`);
  const hash = dates => createHash('sha256').update(JSON.stringify(dates)).digest('hex');
  await db.query(`INSERT INTO dw.inferencias_cliente VALUES
    ('C1','2026-10-31','purchase-forecast','bosque-recompra-v2','2026-09-30',7,$1,0.75,'2026-10-31T08:00:00Z',NULL),
    ('C1','2026-10-31','purchase-forecast','bosque-recompra-v2','2026-09-30',7,repeat('f',64),0.99,'2026-10-31T09:00:00Z',NULL),
    ('C2','2026-10-31','purchase-forecast','bosque-recompra-v2','2026-09-30',7,$2,0.90,'2026-10-31T08:00:00Z',NULL),
    ('C3','2026-10-30','purchase-forecast','bosque-recompra-v2','2026-09-30',7,$3,0.99,'2026-10-30T08:00:00Z',NULL),
    ('C1','2026-10-31','churn-forecast','incompatible-v0','2026-09-30',7,$1,0.99,'2026-10-31T08:00:00Z','2026-11-30')`,[
    hash(['2026-09-15','2026-10-01','2026-10-12']),hash(['2026-09-12','2026-10-10','2026-10-18']),hash(['2026-10-05','2026-10-21']),
  ]);
  const calls = [];
  const service = {async assistantGold(work) {
    return work ? work({query(sql,params) { calls.push({sql,params}); return db.query(sql,params); }},meta) : meta;
  }};
  return {service,db,calls};
}

test('separa capacidades y protege cruces con campos de permisos adicionales',async () => {
  const service = {assistantGold() { assert.fail('Una herramienta o argumento no autorizado no llega a Gold.'); }};
  const buyer = createAgentTools(service,scoped('clients','sales'));
  assert.ok(buyer.facets.includes('decomposition') && buyer.facets.includes('priority'));
  assert.ok(!buyer.facets.includes('flow'));
  assert.equal((await buyer.execute('priorizar_clientes',{model:'purchase-forecast'})).complete,false);
  assert.equal((await buyer.execute('priorizar_clientes',{includeStock:true})).complete,false);
  const sales = createAgentTools(service,scoped('sales','products'));
  assert.equal((await sales.execute('descomponer_ingresos',{})).complete,false);
  assert.equal((await sales.execute('analizar_flujo_producto',{})).complete,false);
});

test('descompone ingresos con interacciones, redondeo y periodos sin operaciones', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,db} = await fixture(t);
  const tools = createAgentTools(service,admin);
  const result = await tools.execute('descomponer_ingresos',{});
  assert.equal(result.complete,true,result.summary);
  assert.deepEqual(result.rows.values[0],['Facturación','200,00 COP','1.200,00 COP','500,00 %','1.000,00 COP']);
  // Oráculo independiente: identidad 2×1×100 => 3×2×200 y promedio de efectos marginales de los cubos.
  assert.deepEqual(result.chart.series[0].values,[233.34,383.33,383.33]);
  assert.equal(Math.round(result.chart.series[0].values.reduce((sum,value) => sum + value,0)*100),100_000);
  const missing = await tools.execute('descomponer_ingresos',{asOf:'2026-09-30'});
  assert.equal(missing.complete,false);
  assert.equal(missing.rows.values[2][1],'—');
  assert.doesNotMatch(missing.summary,/NaN|Infinity/);
  await db.exec(`INSERT INTO dw.fact_ventas VALUES ('earlier1',7,'2026-08-12','C1','A','confirmed','COP',2,200),
    ('earlier2',7,'2026-08-15','C2','A','confirmed','COP',2,200)`);
  const drop = await tools.execute('descomponer_ingresos',{asOf:'2026-09-30'});
  assert.deepEqual(drop.chart.series[0].values,[0,0,-200]);
  assert.equal(drop.rows.values[0][3],'-50,00 %');
});

test('concilia flujo sin duplicar operaciones, calcula faltante de registro y evolución del Top N', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service} = await fixture(t);
  const tools = createAgentTools(service,admin);
  const flow = await tools.execute('analizar_flujo_producto',{});
  assert.equal(flow.complete,true,flow.summary);
  const a = flow.rows.values.find(row => row[0] === 'A');
  assert.deepEqual(a,['A','Caja','caja','4','8','10','-2','9','7','20/10/2026']);
  const b = flow.rows.values.find(row => row[0] === 'B');
  assert.equal(b[3],'Sin datos');
  assert.equal(b[7],'-3');
  assert.equal(flow.rows.values.find(row => row[0] === 'C')[7],'Sin datos');
  assert.match(flow.limitations.join(' '),/faltante.*físico/);
  const monthly = await tools.execute('analizar_flujo_producto',{productId:'A',grain:'month',startDate:'2026-09-01'});
  assert.deepEqual(monthly.chart.series[0].values,[4,9]);
  const shares = await tools.execute('analizar_concentracion',{dataset:'sales',groupBy:'product',months:2,limit:1});
  assert.deepEqual(shares.chart.series[0].values,[100,66.67]);
  assert.deepEqual(shares.rows.values.map(row => row[0]),['2026-09','2026-10']);
});

test('relaciona historial y probabilidades exactas por clave y muestra cobertura faltante', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,calls} = await fixture(t);
  const tools = createAgentTools(service,admin);
  const ranked = await tools.execute('priorizar_clientes',{model:'purchase-forecast',minimumDays:15,threshold:70,limit:5,includeStock:true});
  assert.equal(ranked.complete,true,ranked.summary);
  assert.deepEqual(ranked.rows.values.map(row => [row[0],row[1],row[3],row[6]]),[['C1','Comercial Uno','19','75,00 %']]);
  assert.match(ranked.rows.values[0].at(-1),/^9/);
  assert.equal(ranked.predictionMetadata[0].coverage.scored,1);
  assert.equal(ranked.predictionMetadata[0].horizon.length,30);
  const all = await tools.execute('priorizar_clientes',{orderBy:'recency',limit:5});
  assert.deepEqual(all.rows.values.map(row => row[0]),['C1','C2','C3']);
  const incompatible = await tools.execute('priorizar_clientes',{model:'churn-forecast',minimumDays:15,limit:5});
  assert.equal(incompatible.complete,false,incompatible.summary);
  assert.equal(incompatible.rows.values[0][6],'Sin predicción aplicable');
  assert.match(incompatible.limitations.join(' '),/solo con evidencia histórica/);
  assert.ok(calls.every(call => /^\s*(SELECT|WITH)\b/.test(call.sql) && Array.isArray(call.params)));
});

test('calcula resultados mensuales estimados con costo ponderado acumulado, pérdida bruta y permisos', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service,db} = await fixture(t);
  const salesOnly = createAgentTools(service,scoped('sales','products'));
  assert.equal(salesOnly.facets.includes('profit'),false);
  assert.equal((await salesOnly.execute('analizar_resultados_mensuales',{months:3})).complete,false);

  await db.exec(`
    INSERT INTO dw.fact_compras VALUES
      ('q_aug',7,'2026-08-01','C','confirmed','COP','Proveedor Uno',2,500);
    INSERT INTO dw.fact_ventas VALUES
      ('s_aug',7,'2026-08-10','C1','C','confirmed','COP',1,100);
  `);
  const tools = createAgentTools(service,admin);
  assert.equal(tools.facets.includes('profit'),true);
  const result = await tools.execute('analizar_resultados_mensuales',{months:3});
  assert.equal(result.complete,true,result.summary);
  assert.equal(result.evidenceCategory,'profit');
  assert.equal(result.chart.type,'bar');
  assert.equal(result.chart.unit,'COP');
  assert.equal(result.chart.series.length,4);
  assert.deepEqual(result.chart.labels,['2026-08','2026-09','2026-10']);
  // 2026-08: venta 100 - costo 250 = pérdida bruta -150
  assert.deepEqual(result.rows.values[0],['2026-08','100,00 COP','500,00 COP','250,00 COP','-150,00 COP','-150,00 %']);
  // 2026-09: ventas sin compras previas -> Sin costo base
  assert.deepEqual(result.rows.values[1],['2026-09','200,00 COP','0,00 COP','Sin costo base','Sin costo base','—']);
  // 2026-10: ventas de A (10u * 100 = 1000 costo vs 800 venta = -200) y ventas de B sin costo
  assert.equal(result.rows.values[2][0],'2026-10');
  assert.equal(result.rows.values[2][1],'1.200,00 COP');
  assert.equal(result.rows.values[2][2],'800,00 COP');
  assert.equal(result.rows.values[2][3],'800,00 COP');
  assert.equal(result.rows.values[2][4],'-200,00 COP');
  assert.match(result.limitations.join(' '),/no equivale a utilidad neta/);
  assert.match(result.limitations.join(' '),/cobertura de costo es parcial/);
});

test('verifica cobertura temporal de Gold por año, rango y permisos del rol', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service} = await fixture(t);
  const tools = createAgentTools(service,admin);
  assert.equal(tools.facets.includes('coverage'),true);

  const has2026 = await tools.execute('consultar_cobertura_datos',{startDate:'2026-01-01',asOf:'2026-12-31'});
  assert.equal(has2026.complete,true,has2026.summary);
  assert.equal(has2026.evidenceCategory,'coverage');
  assert.match(has2026.summary,/Sí, hay datos en Gold para el año 2026/);
  assert.match(has2026.summary,/Ventas confirmadas/);
  assert.equal(has2026.rows.headers.length,6);

  const no2024 = await tools.execute('consultar_cobertura_datos',{startDate:'2024-01-01',asOf:'2024-12-31'});
  assert.equal(no2024.complete,true);
  assert.match(no2024.summary,/No hay registros en Gold para el año 2024/);
  assert.match(no2024.summary,/cobertura disponible va del/);

  const no2027 = await tools.execute('consultar_cobertura_datos',{startDate:'2027-01-01',asOf:'2027-12-31'});
  assert.equal(no2027.complete,true);
  assert.match(no2027.summary,/No hay registros en Gold para el año 2027/);

  const full = await tools.execute('consultar_cobertura_datos',{});
  assert.equal(full.complete,true);
  assert.match(full.summary,/Cobertura disponible en Gold/);
  assert.equal(full.rows.headers.length,4);

  const salesOnly = createAgentTools(service,scoped('sales'));
  const salesCoverage = await salesOnly.execute('consultar_cobertura_datos',{});
  assert.equal(salesCoverage.complete,true);
  assert.deepEqual(salesCoverage.sources,['dw.fact_ventas']);
  const forbidden = await salesOnly.execute('consultar_cobertura_datos',{dataset:'purchases'});
  assert.equal(forbidden.complete,false);
});

test('genera resumen ejecutivo adaptado a cada rol (admin, commercial y operations)', {skip:!process.env.GREEN_PGLITE_MODULE}, async t => {
  const {service} = await fixture(t);
  const adminTools = createAgentTools(service,admin);
  assert.equal(adminTools.facets.includes('summary'),true);
  const fullSummary = await adminTools.execute('analizar_resumen_negocio',{});
  assert.equal(fullSummary.complete,true,fullSummary.summary);
  assert.equal(fullSummary.evidenceCategory,'summary');
  assert.match(fullSummary.summary,/Resumen ejecutivo/);
  assert.ok(fullSummary.sources.includes('dw.fact_ventas') && fullSummary.sources.includes('dw.fact_compras'));
  assert.equal(fullSummary.chart.type,'bar');
  assert.equal(fullSummary.chart.unit,'COP');
  assert.ok(fullSummary.rows.values.some(row => row[0] === 'Ventas confirmadas (COP)'));
  assert.ok(fullSummary.rows.values.some(row => row[0] === 'Principal proveedor'));

  const commercialTools = createAgentTools(service,{role:'commercial',active:true});
  const commercialSummary = await commercialTools.execute('analizar_resumen_negocio',{});
  assert.equal(commercialSummary.complete,true,commercialSummary.summary);
  assert.equal(commercialSummary.sources.includes('dw.fact_ventas'),false);
  assert.equal(commercialSummary.sources.includes('dw.fact_compras'),false);
  assert.ok(commercialSummary.sources.includes('dw.dim_cliente'));
  assert.ok(commercialSummary.rows.values.some(row => row[0] === 'Clientes en catálogo'));

  const opsTools = createAgentTools(service,{role:'operations',active:true});
  const opsSummary = await opsTools.execute('analizar_resumen_negocio',{});
  assert.equal(opsSummary.complete,true,opsSummary.summary);
  assert.equal(opsSummary.sources.includes('dw.inferencias_cliente'),false);
});

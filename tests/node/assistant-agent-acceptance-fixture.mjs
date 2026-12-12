import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setupAssistantAgentFixture } from './fixtures/assistant-agent-fixture.mjs';

const cutoff = '2026-10-31';
const inventoryFunction = (await readFile(new URL('../../database/warehouse.sql',import.meta.url),'utf8'))
  .match(/CREATE OR REPLACE FUNCTION dw\.saldo_inventario\(p_corte date\)[\s\S]*?\$\$;/)?.[0];

async function addInventory(db) {
  if (!inventoryFunction) throw new Error('Falta el contrato SQL del saldo de inventario.');
  await db.query(`CREATE TABLE dw.fact_inventario (
    id text PRIMARY KEY, revision bigint, fecha date, producto_id text, cantidad numeric, eliminado_en timestamptz)`);
  await db.query(inventoryFunction);
  await db.query(`INSERT INTO dw.fact_inventario VALUES
    ('base-a',7,'2026-09-30','A',12,NULL), ('base-b',7,'2026-09-30','B',50,NULL),
    ('base-c',7,'2026-09-30','C',40,NULL), ('next-c',7,'2026-10-26','C',4,NULL)`);
}

async function addBehavior(db) {
  const priorDates = ['2026-07-20','2026-07-27','2026-08-03','2026-08-10','2026-09-15'];
  const fingerprint = createHash('sha256').update(JSON.stringify(priorDates)).digest('hex');
  const external = [
    {id:'CLI066',p:0.91},{id:'CLI067',p:0.83},{id:'CLI068',p:0.77},
    {id:'CLI069',p:0.29},{id:'CLI070',p:0.96,active:false},
  ];
  for (const client of external) {
    await db.query(`INSERT INTO dw.fact_ventas
      (id,revision,fecha,estado,cliente_id,producto_id,moneda,importe_cop,cantidad,precio_unitario)
      SELECT $1 || d,'7',d::date,'confirmed',$1,'A','COP',100,1,100 FROM unnest($2::text[]) AS d`,
    [client.id,priorDates.slice(0,-1)]);
    if (client.active === false) await db.query('UPDATE dw.dim_cliente SET activo=false WHERE id=$1',[client.id]);
    await db.query(`INSERT INTO dw.inferencias_cliente
      (cliente_id,fecha_corte,modelo,version,fecha_corte_modelo,revision_modelo,probabilidad,inferido_en,huella_compras)
      VALUES ($1,$2,'purchase-forecast','bosque-recompra-v2','2026-08-31',7,$3,'2026-10-31T07:00:00Z',$4)`,
    [client.id,cutoff,client.p,fingerprint]);
  }
}

async function addVariants(db) {
  await db.query(`INSERT INTO dw.dim_cliente VALUES
    ('CLI201','Nácar del Norte','Barranquilla','Variantes',true),
    ('CLI202','Nacar Norte Industrial','Barranquilla','Variantes',true),
    ('CLI203','Río Libre','Cartagena','Variantes',true),
    ('CLI204','Punto Claro','Cartagena','Variantes',true),
    ('CLI205','Fondo Azul','Cali','Variantes',true)`);
  await db.query(`INSERT INTO dw.dim_producto VALUES
    ('D','Depósito Solar','Variantes','caja',true,NULL), ('E','Estuche Marino','Variantes','caja',true,NULL),
    ('F','Filtro Cobalto','Variantes','caja',true,NULL)`);
  await db.query(`INSERT INTO dw.fact_ventas
      (id,revision,fecha,estado,cliente_id,producto_id,moneda,importe_cop,cantidad,precio_unitario,descuento,trm_aplicada)
    VALUES
    ('qa1',7,'2026-03-14','confirmed','CLI201','E','COP',700,7,100,0,NULL),
    ('qa2',7,'2026-04-04','confirmed','CLI201','D','COP',0,1,0,0,NULL),
    ('qa3',7,'2026-05-05','confirmed','CLI201','D','COP',1300,13,100,0,NULL),
    ('qa4',7,'2026-05-17','confirmed','CLI202','D','COP',100,1,100,0,NULL),
    ('qa5',7,'2026-05-28','confirmed','CLI203','D','COP',100,1,100,0,NULL),
    ('qa6',7,'2026-06-04','confirmed','CLI201','E','COP',200,2,100,0,NULL),
    ('qa7',7,'2026-06-13','confirmed','CLI202','E','COP',200,2,100,0,NULL),
    ('qa8',7,'2026-06-17','confirmed','CLI203','E','COP',200,2,100,0,NULL),
    ('qa9',7,'2026-06-22','confirmed','CLI204','E','COP',200,2,100,0,NULL),
    ('qa10',7,'2026-08-21','confirmed','CLI201','D','COP',1000,10,100,0,NULL),
    ('qa11',7,'2026-09-12','confirmed','CLI202','D','COP',800,8,100,0,NULL),
    ('qa12',7,'2026-10-09','confirmed','CLI201','E','USD',8000,2,1,0,4000),
    ('qa13',7,'2026-10-15','confirmed','CLI201','E','COP',600,6,100,0,NULL),
    ('qa14',7,'2026-10-25','confirmed','CLI202','D','COP',2700,27,100,0,NULL),
    ('qa15',7,'2026-10-31','voided','CLI201','D','COP',9000,90,100,0,NULL),
    ('qa16',7,'2026-10-25','confirmed','CLI201','D','COP',500,5,100,0,NULL),
    ('qa17',7,'2026-10-28','confirmed','CLI203','D','COP',400,4,100,0,NULL)`);
  await db.query(`INSERT INTO dw.fact_compras
      (id,revision,fecha,estado,producto_id,moneda,proveedor,importe_cop,cantidad,costo_unitario)
    VALUES ('qa-q1',7,'2026-10-10','confirmed','D','COP','Suministros Arena',700,7,100),
           ('qa-q2',7,'2026-10-12','confirmed','D','COP','Suministros Arena',300,3,100),
           ('qa-q3',7,'2026-10-21','confirmed','E','COP','Cordillera',900,9,100)`);
  await db.query(`INSERT INTO dw.fact_inventario VALUES
    ('qa-base-d',7,'2026-09-30','D',15,NULL), ('qa-base-e',7,'2026-09-30','E',4,NULL)`);
  await db.query(`INSERT INTO dw.inferencias_cliente
     (cliente_id,fecha_corte,modelo,version,fecha_corte_modelo,revision_modelo,probabilidad,inferido_en,fecha_objetivo,huella_compras)
     VALUES ('CLI201','2026-08-31','churn-forecast','fixture-version-alt','2026-07-31',7,.87,'2026-08-31T09:00:00Z','2026-11-15',repeat('c',64))`);
}

const numbers = (row,keys) => Object.assign(row,Object.fromEntries(keys.map(key => [key,row[key] == null ? null : Number(row[key])])));

export async function prepareAcceptanceFixture(variant = false) {
  const fixture = await setupAssistantAgentFixture();
  try {
    const data = await fixture.service.assistantGold(async db => {
      await addInventory(db);
      await addBehavior(db);
      if (variant) await addVariants(db);
      const a = async sql => (await db.query(sql)).rows;
      const clients = new Map((await a('SELECT id,nombre AS name,ciudad AS city,activo AS active FROM dw.dim_cliente'))
        .map(row => [row.id,row]));
      const products = new Map((await a('SELECT id,nombre AS name,unidad AS unit FROM dw.dim_producto')).map(row => [row.id,row]));
      const sales = (await a(`SELECT id,fecha::text AS day,estado AS status,cliente_id AS client,producto_id AS product,
        moneda AS currency,importe_cop::text AS amount,cantidad::text AS quantity,revision FROM dw.fact_ventas`))
        .map(row => numbers(row,['amount','quantity','revision']));
      const purchases = (await a(`SELECT id,fecha::text AS day,estado AS status,producto_id AS product,
        moneda AS currency,importe_cop::text AS amount,cantidad::text AS quantity,revision FROM dw.fact_compras`))
        .map(row => numbers(row,['amount','quantity','revision']));
      const counts = (await a(`SELECT id,fecha::text AS day,producto_id AS product,cantidad::text AS quantity
        FROM dw.fact_inventario WHERE eliminado_en IS NULL`)).map(row => numbers(row,['quantity']));
      const predictions = (await a(`SELECT cliente_id AS client,fecha_corte::text AS day,modelo AS model,version,
        probabilidad::text AS probability,inferido_en::text AS generated,fecha_objetivo::text AS target
        FROM dw.inferencias_cliente`)).map(row => numbers(row,['probability']));
      const forecast = (await a(`SELECT producto_id AS product,fecha_corte::text AS day,semana_inicio::text AS week,
        version,cantidad::text AS quantity FROM dw.pronostico_ventas`)).map(row => numbers(row,['quantity']));
      return {cutoff,revision:7,clients,products,sales,purchases,counts,predictions,forecast};
    });
    return {...fixture,data,oracle:oracles(data)};
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

const sum = (rows,key = 'amount') => rows.reduce((total,row) => total + row[key],0);
const buyers = rows => new Set(rows.map(row => row.client));
const difference = (a,b) => [...a].filter(item => !b.has(item));
const days = (to,from) => (Date.parse(to)-Date.parse(from))/86_400_000;
const median = list => {
  const sorted = [...list].sort((a,b) => a-b);
  return sorted.length % 2 ? sorted[(sorted.length-1)/2] : (sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;
};

export function oracles(data) {
  const select = (domain,start,end,filter = () => true) => data[domain].filter(row =>
    row.revision === data.revision && row.status === 'confirmed' && row.day >= start && row.day <= end && filter(row));
  const group = (rows,key,quantity = 'amount') => [...Map.groupBy(rows,key)].map(([id,items]) => ({id,value:sum(items,quantity)}))
    .sort((a,b) => b.value-a.value || a.id.localeCompare(b.id));
  const cohorts = (periodA,periodB,filter) => {
    const a = buyers(select('sales',...periodA,filter));
    const b = buyers(select('sales',...periodB,filter));
    const absent = difference(a,b);
    return {old:a.size,new:b.size,both:a.size-absent.length,absent,entering:difference(b,a),retention:a.size ? 100*(a.size-absent.length)/a.size : null};
  };
  const compare = (domain,periodA,periodB,filter) => {
    const a = select(domain,...periodA,filter);
    const b = select(domain,...periodB,filter);
    const old = sum(a);
    const current = sum(b);
    const delta = current-old;
    return {old,current,delta,pct:old ? 100*delta/old : null,oldCount:a.length,newCount:b.length};
  };
  const stock = (product,date) => {
    const closed = data.counts.filter(row => row.product === product && row.day <= date)
      .sort((a,b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id))[0];
    const collect = domain => select(domain,'1900-01-01',date,row => row.product === product && (!closed || row.day>closed.day));
    const received = collect('purchases');
    const sold = collect('sales');
    return {count:closed?.quantity ?? null,received:sum(received,'quantity'),sold:sum(sold,'quantity'),
      balance:closed || received.length || sold.length ? (closed?.quantity ?? 0)+sum(received,'quantity')-sum(sold,'quantity') : null};
  };
  const risk = (model,date,threshold) => {
    const latest = new Map();
    for (const row of data.predictions.filter(item => item.model === model && item.day === date).sort((a,b) => a.generated.localeCompare(b.generated))) {
      latest.set(row.client,row);
    }
    const scored = [...latest.values()].filter(row => row.probability != null);
    return {scored:scored.length,above:scored.filter(row => row.probability >= threshold),versions:new Set(scored.map(row => row.version))};
  };
  const recency = (client,date) => {
    const dates = [...new Set(select('sales','1900-01-01',date,row => row.client === client).map(row => row.day))].sort();
    const intervals = dates.slice(1).map((date,index) => days(date,dates[index]));
    return {idle:dates.length ? days(date,dates.at(-1)) : null,cycle:intervals.length ? median(intervals.slice(-5)) : null,dates};
  };
  const eligible = (date,threshold = .70) => risk('purchase-forecast',date,threshold).above.flatMap(row => {
    if (!data.clients.get(row.client)?.active) return [];
    const activity = recency(row.client,date);
    return activity.cycle && activity.idle >= 2*activity.cycle ? [{...row,...activity}] : [];
  }).sort((a,b) => b.probability-a.probability);
  return {select,sum,group,buyers,cohorts,compare,stock,risk,recency,eligible};
}

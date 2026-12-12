import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const clients = Array.from({length:122},(_,index) => `CLI${String(index+1).padStart(3,'0')}`);
const current = [...clients.slice(0,65),...clients.slice(105)];
const products = ['A','B','C'];

function distribute(buyers,date,amounts) {
  return amounts.flatMap((total,index) => {
    const selected = buyers.filter((_,position) => position % products.length === index);
    const portion = Math.floor(total / selected.length);
    return selected.map((buyer,position) => ({id:`${date}-${buyer}`,buyer,product:products[index],date,status:'confirmed',
      amount:portion + Number(position < total % selected.length)}));
  });
}

const sales = [
  ...distribute(clients.slice(0,105),'2026-09-15',[40_000_000,26_000_000,12_000_000]),
  ...distribute(current,'2026-10-16',[31_000_000,22_000_000,10_000_000]),
  {id:'earlier-1',buyer:'CLI001',product:'A',date:'2026-07-13',status:'confirmed',amount:300},
  {id:'earlier-2',buyer:'CLI002',product:'B',date:'2026-07-13',status:'confirmed',amount:200},
  {id:'earlier-3',buyer:'CLI001',product:'A',date:'2026-08-13',status:'confirmed',amount:200},
  {id:'earlier-4',buyer:'CLI003',product:'B',date:'2026-08-13',status:'confirmed',amount:450},
  {id:'reactivated',buyer:'CLI106',product:'A',date:'2026-06-12',status:'confirmed',amount:150},
  {id:'voided',buyer:'CLI122',product:'C',date:'2026-09-22',status:'voided',amount:40_000_000},
];

export async function setupAssistantAgentFixture({modulePath = process.env.GREEN_PGLITE_MODULE} = {}) {
  const path = modulePath ? pathToFileURL(modulePath) : new URL('../../../.local/pglite-test/package/dist/index.js',import.meta.url);
  const { PGlite } = await import(path.href);
  const db = new PGlite();
  const meta = {asOf:'2026-10-31',source:'synthetic',revision:'7'};
  const requests = [];
  try {
    await db.exec(`CREATE SCHEMA dw;
      CREATE TABLE dw.dim_cliente (id text PRIMARY KEY,nombre text,ciudad text,segmento text,activo boolean);
      CREATE TABLE dw.dim_producto (id text PRIMARY KEY,nombre text,categoria text,unidad text,activo boolean,eliminado_en timestamptz);
      CREATE TABLE dw.fact_ventas (id text,revision bigint,fecha date,estado text,cliente_id text,producto_id text,moneda text,importe_cop numeric);
      CREATE TABLE dw.fact_compras (id text,revision bigint,fecha date,estado text,producto_id text,moneda text,proveedor text,importe_cop numeric);
      CREATE TABLE dw.inferencias_cliente (cliente_id text,fecha_corte date,modelo text,version text,fecha_corte_modelo date,
        revision_modelo bigint,probabilidad numeric,inferido_en timestamptz,fecha_objetivo date,huella_compras text);
      CREATE TABLE dw.modelos_cliente (modelo text,version text,fecha_corte date,revision bigint,entrenado_en timestamptz);
      CREATE TABLE dw.ejecucion_pronostico (revision bigint,fecha_corte date,version text,generado_en timestamptz,evaluacion jsonb);
      CREATE TABLE dw.pronostico_ventas (revision bigint,fecha_corte date,version text,producto_id text,semana_inicio date,
        cantidad numeric,cantidad_referencia numeric,cantidad_modelo numeric,metodo text);`);
    await db.query(`INSERT INTO dw.dim_cliente
      SELECT id,'Cliente ' || id,CASE WHEN row_number() OVER () % 2 = 0 THEN 'Bogotá' ELSE 'Cali' END,'Servicios',true
      FROM unnest($1::text[]) AS names(id)`,[clients]);
    await db.query(`INSERT INTO dw.dim_producto SELECT id,'Producto ' || id,'Prueba','caja',true,NULL FROM unnest($1::text[]) AS names(id)`,[products]);
    await db.query(`INSERT INTO dw.fact_ventas SELECT id,7,date,status,buyer,product,'COP',amount
      FROM jsonb_to_recordset($1::jsonb) AS data(id text,date date,status text,buyer text,product text,amount numeric)`,[JSON.stringify(sales)]);
    await db.exec(`INSERT INTO dw.fact_compras VALUES
      ('q0a',7,'2026-07-10','confirmed','A','COP','Proveedor A',450),
      ('q0b',7,'2026-08-10','confirmed','A','COP','Proveedor A',550),
      ('q1',7,'2026-09-12','confirmed','A','COP','Proveedor A',500),
      ('q2',7,'2026-10-12','confirmed','A','COP','Proveedor A',450),
      ('q3',7,'2026-10-13','confirmed','B','COP','Proveedor B',300);
      INSERT INTO dw.inferencias_cliente
      SELECT 'CLI'||lpad(i::text,3,'0'), day, 'churn-forecast','inactividad-ciclo-v1','2026-08-31',7,
        CASE WHEN i<=at_risk THEN 0.75 ELSE 0.25 END, day::timestamptz,day+60+i,repeat('a',64)
      FROM (VALUES ('2026-09-30'::date,18,75),('2026-10-31'::date,29,60)) AS cuts(day,at_risk,scored)
      CROSS JOIN LATERAL generate_series(1,scored) AS buyers(i);
      INSERT INTO dw.inferencias_cliente
      SELECT cliente_id,fecha_corte,modelo,version,fecha_corte_modelo,revision_modelo,0.90,inferido_en - INTERVAL '1 hour',fecha_objetivo,repeat('b',64)
      FROM dw.inferencias_cliente WHERE cliente_id='CLI060';
      ALTER TABLE dw.fact_ventas ADD COLUMN cantidad numeric DEFAULT 1, ADD COLUMN precio_unitario numeric,
        ADD COLUMN descuento numeric DEFAULT 0, ADD COLUMN trm_aplicada numeric;
      UPDATE dw.fact_ventas SET precio_unitario=importe_cop;
      ALTER TABLE dw.fact_compras ADD COLUMN cantidad numeric DEFAULT 1, ADD COLUMN costo_unitario numeric,
        ADD COLUMN descuento numeric DEFAULT 0, ADD COLUMN trm_aplicada numeric;
      UPDATE dw.fact_compras SET costo_unitario=importe_cop;
      INSERT INTO dw.modelos_cliente VALUES ('churn-forecast','inactividad-ciclo-v1','2026-08-31',7,'2026-09-01T08:00:00Z'),
        ('purchase-forecast','bosque-recompra-v2','2026-08-31',7,'2026-09-01T08:00:00Z');
      INSERT INTO dw.ejecucion_pronostico VALUES (7,'2026-10-31','media12-ventas-v3','2026-10-31T09:00:00Z','{}');
      INSERT INTO dw.pronostico_ventas SELECT 7,'2026-10-31','media12-ventas-v3','A',day::date,15,12,14,'trailing-average-12'
        FROM generate_series('2026-11-02'::date,'2026-11-23'::date,INTERVAL '1 week') AS dates(day);`);
    const fingerprint = createHash('sha256').update(JSON.stringify(['2026-07-13','2026-08-13','2026-09-15','2026-10-16'])).digest('hex');
    await db.query(`UPDATE dw.inferencias_cliente SET huella_compras=$1 WHERE cliente_id='CLI001' AND fecha_corte='2026-10-31'`,[fingerprint]);
    await db.query(`INSERT INTO dw.inferencias_cliente VALUES ('CLI001','2026-10-31','purchase-forecast','bosque-recompra-v2','2026-08-31',
      7,0.64,'2026-10-31T07:00:00Z',NULL,$1)`,[fingerprint]);
    const connection = { async query(sql,params) { requests.push({sql,params}); return db.query(sql,params); } };
    const service = { async assistantGold(work) { return work ? work(connection,meta) : meta; } };
    return {service,meta,requests,close:() => db.close()};
  } catch (error) {
    await db.close();
    throw error;
  }
}

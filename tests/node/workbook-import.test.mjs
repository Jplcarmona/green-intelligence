import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createServer } from '../../src/server.mjs';
import { createService } from '../../src/core/service.mjs';

const xlsx = `
import io, json, sys, zipfile
from xml.sax.saxutils import escape
rows = json.load(sys.stdin.buffer)
main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': f'<Relationships xmlns="{rels}"><Relationship Id="rId1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': f'<workbook xmlns="{main}" xmlns:r="{rel}"><sheets><sheet name="Ventas" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': f'<Relationships xmlns="{rels}"><Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
}
xml_rows = []
for number, row in enumerate(rows, 1):
    cells = []
    for i, value in enumerate(row):
        address = chr(65 + i) + str(number)
        cells.append(f'<c r="{address}" t="inlineStr"><is><t>{escape(str(value))}</t></is></c>')
    xml_rows.append(f'<row r="{number}">' + ''.join(cells) + '</row>')
files['xl/worksheets/sheet1.xml'] = f'<worksheet xmlns="{main}"><sheetData>' + ''.join(xml_rows) + '</sheetData></worksheet>'
content = io.BytesIO()
with zipfile.ZipFile(content, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name, data in files.items():
        archive.writestr(name, data)
sys.stdout.buffer.write(content.getvalue())
`;

function workbook(rows) {
  return new Promise((resolve,reject) => {
    const child = execFile(process.env.GREEN_PYTHON ?? 'python',['-B','-c',xlsx],{
      encoding:'buffer',windowsHide:true,
    },(error,data) => error ? reject(error) : resolve(data));
    child.stdin.end(JSON.stringify(rows));
  });
}

async function withApp(t, databasePool) {
  const dir = await mkdtemp(join(tmpdir(),'green-xlsx-'));
  const file = join(dir,'state.json');
  const service = await createService({file,databaseUrl:'',databasePool});
  const server = createServer(service).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    const closed = once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await service.close();
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(dir);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(path,{cookie, data, binary, status=200}={}) {
    const response = await fetch(`${origin}/api/${path}`,{
      method:data !== undefined || binary ? 'POST' : 'GET',
      headers:{
        Origin:origin, ...(cookie ? {Cookie:cookie} : {}),
        ...(binary ? {'Content-Type':'application/octet-stream','X-Workbook-Name':'ventas-prueba.xlsx'} : {'Content-Type':'application/json'}),
      },
      body:binary || (data === undefined ? undefined : JSON.stringify(data)),
    });
    const result = await response.json();
    assert.equal(response.status,status,`${path}: ${result.error ?? ''}`);
    return {result,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const {cookie} = await request('setup',{data:{ username:'importador',displayName:'Importación de prueba',password:'Temporal de prueba 2026' },status:201});
  return { request, cookie, service };
}

async function exerciseImport(t, databasePool) {
  const {request,cookie,service} = await withApp(t,databasePool);
  const [client] = await service.list('clients');
  const [product] = await service.list('products');
  const baseline = (await service.dashboard()).summary.salesCop;
  const headers = ['Código de venta','Fecha','Código del cliente','SKU','Cantidad','Tarifa ERP','Moneda'];
  const sale = ['EXCEL-1','31/10/2026',client.id,product.id,'2','50.000,00','cop'];
  const book = await workbook([headers,sale]);
  await request('imports/upload',{binary:book,status:401});
  await request('imports/upload',{cookie,binary:Buffer.from('sin libro'),status:422});
  const upload = async bytes => (await request('imports/upload',{cookie,binary:bytes,status:201})).result;
  const uploaded = await upload(book);
  const [sheet] = uploaded.sheets;
  const mapping = { ...sheet.mappings.sales, unitPrice:5 };
  assert.equal(mapping.id,0);
  assert.equal(mapping.clientId,2);
  assert.equal(sheet.mappings.sales.unitPrice,undefined);
  const data = {workbookId:uploaded.workbookId,sheet:sheet.name,resource:'sales',mapping};
  const preview = async (values=data) => (await request('imports/preview',{cookie,data:values})).result;
  async function confirm(review, workbookId=uploaded.workbookId, status=200) {
    return (await request('imports/confirm',{cookie,data:{workbookId,previewId:review.previewId},status})).result;
  }
  const review = await preview();
  assert.equal(review.added,1);
  assert.equal((await service.dashboard()).summary.salesCop,baseline);
  const stored = await confirm(review);
  assert.equal(stored.added,1);
  assert.equal((await service.dashboard()).summary.salesCop,'217255424.08');
  assert.equal((await service.list('sales')).find(row => row.id === sale[0]).amountCop,'100000.00');
  assert.ok((await service.audit()).some(row => row.recordId === sale[0] && row.actor === 'importador' && row.after.sourceRow === 2));
  assert.deepEqual(await confirm(review),stored);
  assert.equal((await preview()).unchanged,1);

  const invalid = await upload(await workbook([headers,['EXCEL-2',...sale.slice(1)],['EXCEL-3','30/02/2026',...sale.slice(2)]]));
  const invalidReview = await preview({...data,workbookId:invalid.workbookId});
  assert.equal(invalidReview.errors,1);
  assert.equal(invalidReview.issues[0].line,3);
  await confirm(invalidReview,invalid.workbookId,422);
  assert.ok(!(await service.list('sales')).some(row => row.id === 'EXCEL-2'));

  const revised = await upload(await workbook([headers,[...sale.slice(0,5),'40.000,00', 'COP']]));
  const newData = {...data,workbookId:revised.workbookId};
  assert.equal((await preview(newData)).errors,1);
  const change = await preview({...newData,updateExisting:true});
  assert.equal(change.updated,1);
  await service.settings({ coldDays:91 });
  await confirm(change,revised.workbookId,409);
  await confirm(await preview({...newData,updateExisting:true}),revised.workbookId);
  assert.equal((await service.list('sales')).find(row => row.id === sale[0]).amountCop,'80000.00');
}

test('carga Excel, sugiere columnas, valida, aplica y evita duplicados', t => exerciseImport(t));

test('importa clientes y productos antes de compras e inventario', async t => {
  const {request,cookie,service} = await withApp(t);
  async function save(resource,rows) {
    const {result:uploaded} = await request('imports/upload',{cookie,binary:await workbook(rows),status:201});
    const [sheet] = uploaded.sheets;
    const {result:review} = await request('imports/preview',{cookie,data:{
      workbookId:uploaded.workbookId,sheet:sheet.name,resource,mapping:sheet.mappings[resource],
    }});
    assert.equal(review.errors,0,JSON.stringify(review.issues));
    return (await request('imports/confirm',{cookie,data:{workbookId:uploaded.workbookId,previewId:review.previewId}})).result;
  }
  await save('clients',[['Código de cliente','Nombre'],['CLI-EXCEL','Cliente de Excel']]);
  await save('products',[['SKU','Nombre del producto','Unidad'],['PRO-EXCEL','Producto de Excel','caja']]);
  await save('purchases',[['ID compra','Fecha','SKU','Cantidad','Costo unitario','Moneda','Proveedor'],['COMPRA-EXCEL','1/10/2026','PRO-EXCEL','2','15000','COP','Proveedor de prueba']]);
  const inventory = [['SKU','Fecha','Cantidad disponible'],['PRO-EXCEL','31/10/2026','8']];
  assert.equal((await save('stock',inventory)).added,1);
  assert.equal((await save('stock',inventory)).unchanged,1);
  assert.equal((await service.list('clients')).find(row => row.id === 'CLI-EXCEL').active,true);
  assert.equal((await service.list('purchases')).find(row => row.id === 'COMPRA-EXCEL').amountCop,'30000.00');
  assert.equal((await service.list('stock')).filter(row => row.productId === 'PRO-EXCEL').length,1);
});

test('la carga Excel guarda en tablas relacionales y conserva la trazabilidad', {
  skip: !process.env.GREEN_PGLITE_MODULE,
}, async t => {
  const {PGlite} = await import(pathToFileURL(process.env.GREEN_PGLITE_MODULE).href);
  const db = new PGlite();
  const query = (sql,params) => sql.startsWith('BEGIN;') ? db.exec(sql) : db.query(sql,params);
  await exerciseImport(t,{query,async connect(){ return {query,release(){}}; },end:()=>db.close()});
  const result = await db.query('SELECT count(*)::int AS count FROM green_intelligence.sales WHERE id = $1',['EXCEL-1']);
  assert.equal(result.rows[0].count,1);
});

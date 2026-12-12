import { projectPath } from '../project-paths.mjs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const script = projectPath('src/python/workbook-import.py');
const required = (key, label, aliases) => ({ key, label, aliases, required: true });
const optional = (key, label, aliases) => ({ key, label, aliases, required: false });
const date = required('date', 'Fecha', ['fecha', 'date', 'fecha operación', 'fecha venta', 'fecha compra']);
const product = required('productId', 'Código de producto', ['producto id', 'id producto', 'codigo producto', 'sku', 'product id']);
const client = required('clientId', 'Código de cliente', ['cliente id', 'id cliente', 'codigo cliente', 'client id']);
const currency = required('currency', 'Moneda', ['moneda', 'currency', 'moneda original']);
const quantity = required('quantity', 'Cantidad', ['cantidad', 'quantity', 'unidades']);
const discount = optional('discount', 'Descuento (%)', ['descuento pct', 'descuento porcentaje', 'descuento %', 'discount']);
const status = optional('status', 'Estado de la operación', ['estado', 'status', 'estado venta', 'estado compra']);
const resources = {
  clients: { label: 'Clientes', fields: [
    required('id', 'Código de cliente', [...client.aliases, 'codigo', 'id']),
    required('name', 'Nombre', ['nombre', 'name', 'nombre cliente', 'razon social', 'nombre prueba']),
    optional('segment', 'Sector', ['sector', 'segmento', 'segment', 'sector prueba']),
    optional('city', 'Ciudad', ['ciudad', 'city', 'municipio', 'ciudad prueba']),
  ] },
  products: { label: 'Productos', fields: [
    required('id', 'Código de producto', [...product.aliases, 'codigo', 'id']),
    required('name', 'Nombre', ['nombre', 'name', 'nombre producto', 'descripcion', 'nombre prueba']),
    required('unit', 'Unidad', ['unidad', 'unit', 'unidad medida', 'unidad de medida']),
    optional('category', 'Categoría', ['categoria', 'category', 'familia', 'familia prueba']),
  ] },
  sales: { label: 'Ventas', fields: [
    required('id', 'Código de venta', ['venta id', 'id venta', 'codigo venta', 'sale id', 'id']),
    date, client, product, quantity,
    required('unitPrice', 'Precio unitario', ['precio unitario', 'valor unitario', 'unit price']),
    currency, discount, status,
  ] },
  purchases: { label: 'Compras', fields: [
    required('id', 'Código de compra', ['compra id', 'id compra', 'codigo compra', 'purchase id', 'id']),
    date, product, quantity,
    required('unitPrice', 'Costo unitario', ['costo unitario', 'valor unitario', 'precio unitario', 'unit price']),
    currency, discount, status, optional('supplier', 'Proveedor', ['proveedor', 'supplier', 'nombre proveedor']),
  ] },
  stock: { label: 'Inventario', fields: [
    date, product, required('quantity', 'Cantidad disponible', [...quantity.aliases, 'cantidad disponible', 'existencia']),
  ] },
};

function fail(message, status = 422) {
  throw Object.assign(new Error(message), { status });
}

const labelKey = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').replace(/\b(?:de|del)\b/g, ' ').replace(/\s+/g, ' ').trim();
const draftAge = 15 * 60 * 1000;

function readWorkbook(content, python) {
  return new Promise((resolve, reject) => {
    const child = execFile(python, [script], {
      encoding: 'utf8', timeout: 20000, maxBuffer: 12 * 1024 * 1024, windowsHide: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    }, (error, output) => {
      if (error) {
        const message = error.code === 'ENOENT' ? 'Configura el Python de Green Intelligence para importar Excel.' : 'No se pudo leer el libro. Comprueba que sea un .xlsx válido y que respete los límites de importación.';
        return reject(Object.assign(new Error(message), { status: error.code === 'ENOENT' ? 503 : 422 }));
      }
      try {
        const value = JSON.parse(output);
        if (value.error) fail(value.error, value.unavailable ? 503 : 422);
        resolve(value);
      } catch (cause) { reject(cause); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(content);
  });
}

function suggestedMapping(sheet, fields) {
  const headers = sheet.header.values.map(labelKey);
  const guessed = {};
  const used = new Set();
  for (const field of fields) {
    const matches = headers.flatMap((header, i) => field.aliases.some(alias => labelKey(alias) === header) ? [i] : []);
    if (matches.length === 1 && !used.has(matches[0])) {
      guessed[field.key] = matches[0];
      used.add(matches[0]);
    }
  }
  return guessed;
}

function convert(key, value) {
  if (value == null || value === '') return '';
  if (key === 'date' && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(value)) {
    const [day,month,year] = value.split('/');
    return `${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`;
  }
  if (key === 'currency') return value.toUpperCase();
  if (key === 'status') {
    const statuses = {
      confirmada:'confirmed', confirmado:'confirmed', confirmed:'confirmed',
      anulada:'voided', anulado:'voided', voided:'voided',
    };
    return statuses[labelKey(value)] ?? value;
  }
  if (['quantity','unitPrice','discount'].includes(key)) {
    const text = key === 'discount' ? value.replace(/%$/, '').trim() : value;
    if (/^\d+(?:\.\d{3})*,\d+$/.test(text)) return text.replaceAll('.', '').replace(',', '.');
    return text;
  }
  return value;
}

export function createWorkbookImport(service, python = process.env.GREEN_PYTHON ?? 'python') {
  const drafts = new Map();

  function find(actor, workbookId) {
    const draft = drafts.get(actor.id);
    if (!draft || draft.id !== workbookId || draft.expires <= Date.now()) {
      fail('El libro de trabajo caducó. Vuelve a cargarlo.', 409);
    }
    return draft;
  }

  return {
    async upload(actor, content, encodedName) {
      let name;
      try { name = decodeURIComponent(encodedName ?? ''); } catch { fail('Revisa el nombre del archivo.'); }
      if (!/^[^/\\\x00-\x1f]{1,180}\.xlsx$/i.test(name)) fail('Selecciona un archivo .xlsx con nombre válido.');
      const { sheets } = await readWorkbook(content, python);
      for (const [id, draft] of drafts) {
        if (draft.expires <= Date.now()) drafts.delete(id);
      }
      if (drafts.size >= 6 && !drafts.has(actor.id)) fail('Hay varias importaciones en curso. Intenta más tarde.', 429);
      const id = randomUUID();
      drafts.set(actor.id, { id, name, sheets, expires: Date.now() + draftAge });
      setTimeout(() => {
        if (drafts.get(actor.id)?.id === id) drafts.delete(actor.id);
      },draftAge).unref();
      return {
        workbookId: id, name,
        resources: Object.entries(resources).map(([key, resource]) => ({
          key, label:resource.label,
          fields:resource.fields.map(({key:field,label,required}) => ({key:field,label,required})),
        })),
        sheets: sheets.map(sheet => ({
          name:sheet.name, headerRow:sheet.header.line, headers:sheet.header.values, rowCount:sheet.rows.length,
          mappings:Object.fromEntries(Object.entries(resources).map(([key,resource]) => [key,suggestedMapping(sheet,resource.fields)])),
        })),
      };
    },
    async preview(actor, payload) {
      const draft = find(actor, payload.workbookId);
      draft.preview = null;
      const sheet = draft.sheets.find(item => item.name === payload.sheet);
      const resource = Object.hasOwn(resources, payload.resource) ? resources[payload.resource] : null;
      const mapping = payload.mapping;
      if (!sheet || !resource || !mapping || typeof mapping !== 'object' || Array.isArray(mapping)) fail('Selecciona la hoja, el destino y sus columnas.');
      const selected = new Set();
      const columns = [];
      for (const field of resource.fields) {
        const index = mapping[field.key];
        if (index === undefined && !field.required) continue;
        if (!Number.isInteger(index) || index < 0 || !sheet.header.values[index] || selected.has(index)) {
          fail(`Selecciona una columna distinta para ${field.label}.`);
        }
        selected.add(index);
        columns.push([field.key, index]);
      }
      const rows = sheet.rows.map(row => ({
        line: row.line,
        values: Object.fromEntries(columns.map(([field,index]) => [field, convert(field,row.values[index])])),
      }));
      if (!rows.length) fail('La hoja seleccionada no contiene registros.');
      const input = {
        resource:payload.resource, source:`${draft.name} / ${sheet.name}`, rows,
        updateExisting:payload.updateExisting === true,
      };
      const result = await service.previewImport(input, actor);
      const previewId = randomUUID();
      if (drafts.get(actor.id) === draft) draft.preview = { id:previewId, input, revision:result.revision };
      return { ...result, previewId };
    },
    async confirm(actor, payload) {
      const draft = find(actor, payload.workbookId);
      const preview = draft.preview;
      if (!preview || preview.id !== payload.previewId) fail('Genera una nueva vista previa antes de guardar.', 409);
      if (preview.result) return preview.result;
      if (!preview.work) {
        preview.work = service.commitImport(preview.input, actor, preview.revision);
      }
      try {
        preview.result = await preview.work;
        return preview.result;
      } catch (error) {
        draft.preview = null;
        throw error;
      }
    },
  };
}

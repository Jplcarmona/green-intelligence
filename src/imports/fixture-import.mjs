import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

function readRecords(contents, sourceFile) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let recordLine = 1;

  function endField() {
    record.push(field);
    field = '';
    closedQuote = false;
  }

  function endRecord() {
    endField();
    if (record.length > 1 || record[0] !== '') records.push({ values: record, sourceRow: recordLine });
    record = [];
  }

  const csv = contents.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += character;
        if (character === '\n') line += 1;
      }
    } else if (character === ',') {
      endField();
    } else if (character === '\n') {
      endRecord();
      line += 1;
      recordLine = line;
    } else if (character === '"' && field === '' && !closedQuote) {
      quoted = true;
    } else if (closedQuote || character === '"') {
      throw new Error(`${sourceFile}, línea ${line}: comillas inválidas.`);
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error(`${sourceFile}, línea ${recordLine}: campo sin cerrar.`);
  if (record.length || field || closedQuote) endRecord();
  return records;
}

async function loadTable(directory, filename, columns) {
  const sourceFile = `01_Datos/${filename}`;
  const contents = await readFile(join(directory, '01_Datos', filename), 'utf8');
  const [header, ...records] = readRecords(contents, sourceFile);
  const names = header?.values ?? [];
  if (new Set(names).size !== names.length || columns.some((column) => !names.includes(column))) {
    throw new Error(`${sourceFile}: faltan columnas esperadas o hay columnas duplicadas.`);
  }
  return records.map(({ values, sourceRow }) => {
    if (values.length !== names.length) throw new Error(`${sourceFile}, línea ${sourceRow}: número de campos inválido.`);
    return { ...Object.fromEntries(names.map((name, i) => [name, values[i]])), sourceFile, sourceRow };
  });
}

function requireValue(condition, record, message) {
  if (!condition) throw new Error(`${record.sourceFile}, línea ${record.sourceRow}: ${message}.`);
}

function byKey(records, field) {
  const index = new Map();
  for (const record of records) {
    const key = record[field];
    requireValue(key && !index.has(key), record, `clave ${field} ausente o duplicada`);
    index.set(key, record);
  }
  return index;
}

function dateIsValid(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function decimalText(value) {
  return /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value));
}

function provenance({ sourceFile, sourceRow }) {
  return { origin: 'synthetic', sourceFile, sourceRow };
}

export async function importFixtures(directory) {
  const [clientRows, productRows, supplierRows, salesRows, purchaseRows, rateRows] = await Promise.all([
    loadTable(directory, 'clientes.csv', ['cliente_id', 'nombre_prueba', 'sector_prueba', 'ciudad_prueba']),
    loadTable(directory, 'productos.csv', ['producto_id', 'nombre_prueba', 'familia_prueba']),
    loadTable(directory, 'proveedores.csv', ['proveedor_id', 'nombre_prueba']),
    loadTable(directory, 'ventas.csv', ['venta_id', 'fecha', 'cliente_id', 'producto_id', 'cantidad', 'moneda', 'precio_unitario', 'descuento_pct', 'estado']),
    loadTable(directory, 'compras.csv', ['compra_id', 'fecha', 'proveedor_id', 'producto_id', 'cantidad', 'moneda', 'costo_unitario']),
    loadTable(directory, 'trm_prueba.csv', ['fecha', 'cop_por_usd', 'origen']),
  ]);
  const clientIndex = byKey(clientRows, 'cliente_id');
  const productIndex = byKey(productRows, 'producto_id');
  const supplierIndex = byKey(supplierRows, 'proveedor_id');
  const rateIndex = byKey(rateRows, 'fecha');
  byKey(salesRows, 'venta_id');
  byKey(purchaseRows, 'compra_id');

  const rates = rateRows.map((record) => {
    requireValue(dateIsValid(record.fecha), record, 'fecha de tasa inválida');
    requireValue(decimalText(record.cop_por_usd) && Number(record.cop_por_usd) > 0, record, 'tasa inválida');
    return { date: record.fecha, rate: record.cop_por_usd, source: record.origen, ...provenance(record) };
  });
  const clients = clientRows.map((record) => ({
    id: record.cliente_id, name: record.nombre_prueba, segment: record.sector_prueba, city: record.ciudad_prueba, ...provenance(record),
  }));
  const products = productRows.map((record) => ({
    id: record.producto_id, name: record.nombre_prueba, unit: 'unidad', category: record.familia_prueba, ...provenance(record),
  }));

  function transaction(record, isSale) {
    const unitPrice = isSale ? record.precio_unitario : record.costo_unitario;
    const discount = isSale ? record.descuento_pct : '0';
    requireValue(dateIsValid(record.fecha), record, 'fecha de operación inválida');
    requireValue(productIndex.has(record.producto_id), record, 'producto sin correspondencia');
    requireValue(isSale ? clientIndex.has(record.cliente_id) : supplierIndex.has(record.proveedor_id), record, 'cliente o proveedor sin correspondencia');
    requireValue(decimalText(record.cantidad) && Number(record.cantidad) > 0, record, 'cantidad inválida');
    requireValue(decimalText(unitPrice), record, 'precio o costo inválido');
    requireValue(decimalText(discount) && Number(discount) <= 100, record, 'descuento inválido');
    requireValue(record.moneda === 'COP' || record.moneda === 'USD', record, 'moneda inválida');
    requireValue(!isSale || ['Confirmada', 'Anulada'].includes(record.estado), record, 'estado inválido');
    const appliedRate = record.moneda === 'USD' ? rateIndex.get(record.fecha) : null;
    requireValue(record.moneda !== 'USD' || appliedRate, record, 'falta la tasa simulada de la fecha');
    const result = {
      id: isSale ? record.venta_id : record.compra_id,
      date: record.fecha,
      clientId: isSale ? record.cliente_id : null,
      productId: record.producto_id,
      quantity: record.cantidad,
      unitPrice,
      currency: record.moneda,
      discount,
      status: record.estado === 'Anulada' ? 'voided' : 'confirmed',
      rate: appliedRate?.cop_por_usd ?? null,
      rateSource: appliedRate?.origen ?? null,
      ...provenance(record),
    };
    if (!isSale) {
      result.supplierId = record.proveedor_id;
      result.supplier = supplierIndex.get(record.proveedor_id).nombre_prueba;
    }
    return result;
  }

  return {
    clients,
    products,
    suppliers:supplierRows.map(record => ({ id:record.proveedor_id, name:record.nombre_prueba, ...provenance(record) })),
    sales: salesRows.map((record) => transaction(record, true)),
    purchases: purchaseRows.map((record) => transaction(record, false)),
    stock: [],
    rates,
    settings: { frequentMin: 3, coldDays: 90 },
    suggestions: [],
    audit: [],
    asOf: '2026-10-31',
    source: 'synthetic',
  };
}

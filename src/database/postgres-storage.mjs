import { projectUrl } from '../project-paths.mjs';
import { readFile } from 'node:fs/promises';
import { goldMetadata } from '../assistant/assistant-gold.mjs';
import { initializeSupplierCatalog } from '../core/suppliers.mjs';
import { conversationHistory } from './assistant-history.mjs';
import {
  readWarehouse, readWarehouseInventory, warehouseForecast, warehousePurchaseForecast, warehouseChurnForecast,
  searchWarehousePredictions, readPredictionDetails,
  trainWarehouseCustomerModels, readArchivedCustomerForecast, inferWarehouseCustomer, readModelMonitoring,
} from './warehouse.mjs';

const provenance = ['origin', 'sourceFile', 'sourceRow'];
const transaction = ['id', 'date', 'productId', 'quantity', 'unitPrice', 'currency', 'discount', 'status', 'rate', 'rateSource', 'rateReason', ...provenance];
const collections = {
  clients: { table: 'clients', fields: ['id', 'name', 'segment', 'city', 'active', ...provenance] },
  products: { table: 'products', fields: ['id', 'name', 'unit', 'category', 'active', 'deletedAt', ...provenance] },
  rates: { table: 'trm_rates', key: 'date', fields: ['date', 'rate', 'source', ...provenance] },
  sales: { table: 'sales', fields: [...transaction, 'clientId'] },
  suppliers: { table: 'suppliers', fields: ['id', 'name', 'deletedAt', ...provenance] },
  purchases: { table: 'purchases', fields: [...transaction, 'supplier', 'supplierId'] },
  stock: { table: 'stock', fields: ['id', 'date', 'productId', 'quantity', 'deletedAt', ...provenance] },
  roles: { table: 'roles', fields: ['id', 'name', 'readPermissions'] },
  users: { table: 'users', fields: ['id', 'username', 'displayName', 'role', 'active', 'passwordHash', 'avatarJpeg'] },
  suggestions: { table: 'suggestion_decisions', fields: [
    'id', 'clientId', 'productId', 'quantity', 'expectedDate', 'lastDate', 'salesCount', 'intervalDays',
    'stock', 'stockStatus', 'reason', 'status', 'decidedAt', 'externalReference',
  ] },
  audit: { table: 'audit', fields: ['id', 'date', 'action', 'resource', 'recordId', 'actor', 'actorId', 'requestId', 'before', 'after'] },
};
const textFields = new Set(['date', 'quantity', 'unitPrice', 'discount', 'rate', 'stock', 'lastDate', 'expectedDate']);

function column(field) {
  if (field === 'before' || field === 'after') return `${field}_data`;
  return field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
}

async function transact(pool, begin, work) {
  const client = await pool.connect();
  try {
    await client.query(begin);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function readCollection(client, collection) {
  const { table, fields, key = 'id' } = collections[collection];
  const columns = fields.map(field => {
    const name = column(field);
    const cast = textFields.has(field) && !(collection === 'audit' && field === 'date') ? '::text' : '';
    return `${name}${cast} AS "${field}"`;
  });
  const order = collection === 'audit' ? 'date DESC, id DESC' : column(key);
  const { rows } = await client.query(`SELECT ${columns.join(', ')} FROM green_intelligence.${table} ORDER BY ${order}`);
  return rows;
}

async function writeRows(client, state, previous = {}) {
  for (const [collection, { table, fields, key = 'id' }] of Object.entries(collections)) {
    const rows = state[collection] ?? [];
    const old = new Map((previous[collection] ?? []).map(row => [row[key], row]));
    const changes = rows.filter(row => JSON.stringify(row) !== JSON.stringify(old.get(row[key])));
    if (!changes.length) continue;
    const records = changes.map(row => Object.fromEntries(fields.map(field => [
      column(field), field === 'active' ? row.active !== false : row[field],
    ])));
    const columns = fields.map(column);
    const primaryKey = column(key);
    const updates = columns.filter(name => name !== primaryKey).map(name => `${name} = EXCLUDED.${name}`);
    await client.query(
      `INSERT INTO green_intelligence.${table} (${columns.join(', ')})
       SELECT ${columns.join(', ')} FROM jsonb_populate_recordset(NULL::green_intelligence.${table}, $1::jsonb)
       ON CONFLICT (${primaryKey}) DO UPDATE SET ${updates.join(', ')}`,
      [JSON.stringify(records)],
    );
  }
}

export async function openRelationalStore(pool, seed) {
  const { rows:[schema] } = await pool.query(`SELECT to_regclass('green_intelligence.metadata') AS metadata,
    to_regclass('green_intelligence.assistant_turns') AS assistant_history, to_regclass('green_intelligence.roles') AS roles,
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('green_intelligence.suppliers')
      AND NOT attisdropped AND attname = 'deleted_at') AS suppliers,
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('green_intelligence.purchases')
      AND NOT attisdropped AND attname = 'supplier_id') AS purchase_suppliers,
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('green_intelligence.users')
      AND NOT attisdropped AND attname = 'avatar_jpeg') AS profile_avatar,
    (SELECT count(*) = 3 FROM pg_attribute WHERE attrelid = to_regclass('green_intelligence.assistant_conversations')
      AND NOT attisdropped AND attname IN ('owner_scope','deleted_at','deleted_by')) AS assistant_audit`);
  if (!schema.metadata || !schema.assistant_history || !schema.roles || !schema.assistant_audit || !schema.suppliers || !schema.purchase_suppliers || !schema.profile_avatar) {
    await pool.query(await readFile(projectUrl('database/postgres.sql'), 'utf8'));
  }

  await transact(pool, 'BEGIN', async client => {
    await client.query('SELECT pg_advisory_xact_lock(91321510)');
    const existing = await client.query('SELECT revision FROM green_intelligence.metadata WHERE id = 1');
    if (existing.rows.length) return;

    const oldTable = await client.query("SELECT to_regclass('green_intelligence.mvp_state') AS table_name");
    const legacy = oldTable.rows[0].table_name
      ? (await client.query('SELECT revision, state FROM green_intelligence.mvp_state WHERE id = 1')).rows[0]
      : undefined;
    const { state, revision } = legacy ?? await seed();
    initializeSupplierCatalog(state);
    await writeRows(client, state);
    await client.query(
      `INSERT INTO green_intelligence.metadata (id, revision, as_of, source, frequent_min, cold_days)
       VALUES (1, $1, $2, $3, $4, $5)`,
      [revision, state.asOf, state.source, state.settings.frequentMin, state.settings.coldDays],
    );
  });

  await pool.query(await readFile(projectUrl('database/warehouse.sql'), 'utf8'));
  await pool.query('SELECT dw.refrescar()');

  return {
    kind: 'postgresql',
    assistantHistory:conversationHistory(pool, work => transact(pool,'BEGIN',work)),
    listRoles:() => readCollection(pool,'roles'),
    async roleById(id) {
      const { rows:[row] } = await pool.query(`SELECT id,name,read_permissions AS "readPermissions"
        FROM green_intelligence.roles WHERE id = $1`,[id]);
      return row;
    },
    changeRoles(actor,change) {
      return transact(pool,'BEGIN',async client => {
        await client.query('SELECT pg_advisory_xact_lock(91321511)');
        const admin = await client.query("SELECT id FROM green_intelligence.users WHERE id = $1 AND role = 'admin' AND active FOR SHARE",[actor.id]);
        if (!admin.rows.length) throw Object.assign(new Error('Tu cuenta requiere permiso de Administración.'),{status:403});
        const previous = { roles:await readCollection(client,'roles') };
        const state = structuredClone(previous);
        const output = await change(state);
        await writeRows(client,state,previous);
        return output.value;
      });
    },
    assistantGold(work = (_client,meta) => meta) {
      return transact(pool,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',async client => {
        await client.query("SET LOCAL statement_timeout = '5s'");
        return work(client,await goldMetadata(client));
      });
    },
    async accountById(id) {
      const { rows: [account] } = await pool.query(`
        SELECT id, username, display_name AS "displayName", role, active, password_hash AS "passwordHash",
               avatar_jpeg IS NOT NULL AS "hasAvatar"
        FROM green_intelligence.users WHERE id = $1
      `, [id]);
      return account;
    },
    async accountAvatar(id) {
      const { rows:[row] } = await pool.query('SELECT avatar_jpeg FROM green_intelligence.users WHERE id = $1 AND active',[id]);
      return row?.avatar_jpeg;
    },
    searchPredictions: (types, query) => searchWarehousePredictions(pool, types, query),
    predictionDetails(type, id, models, asOf) {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        client => readPredictionDetails(client, type, id, models, asOf));
    },
    inferCustomer(id, asOf, purchaseDays, models, calculate, {persist = true} = {}) {
      return transact(pool, persist ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        client => inferWarehouseCustomer(client, id, asOf, purchaseDays, models, calculate, {persist}));
    },
    trainCustomerModels: (cutoff, train, model) => trainWarehouseCustomerModels(pool, cutoff, train, model),
    modelMonitoring() {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', readModelMonitoring);
    },
    archivedCustomerForecast(name, asOf) {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
        client => readArchivedCustomerForecast(client, name, asOf));
    },
    inventory(cutoff) {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => {
        const meta = await goldMetadata(client);
        const asOf = cutoff ?? meta.asOf;
        return { asOf, balances: await readWarehouseInventory(client, asOf) };
      });
    },
    customerPurchases(id, from, cutoff) {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => {
        const { rows:[meta] } = await client.query(`
          SELECT m.as_of::text, EXISTS (SELECT 1 FROM dw.dim_cliente WHERE id = $1) AS found
          FROM green_intelligence.metadata m WHERE m.id = 1
        `, [id]);
        if (!meta.found) return null;
        const asOf = cutoff ?? meta.as_of;
        const { rows } = await client.query(`
          SELECT id, fecha::text AS date, producto_id AS "productId", cantidad::text AS quantity,
                 estado AS status, round(importe_cop, 2)::text AS "amountCop"
          FROM dw.fact_ventas
          WHERE cliente_id = $1 AND fecha BETWEEN coalesce($2::date, '-infinity'::date) AND $3::date
          ORDER BY fecha DESC, id
        `, [id, from ?? null, asOf]);
        return { asOf, rows };
      });
    },
    report(asOf) {
      return transact(pool, 'BEGIN', async client => {
        const stored = await readWarehouse(client, asOf);
        stored.state.suggestions = await readCollection(client, 'suggestions');
        return stored;
      });
    },
    forecast: (cutoff, calculate) => warehouseForecast(pool, cutoff, calculate),
    'purchase-forecast': (cutoff, calculate) => warehousePurchaseForecast(pool, cutoff, calculate),
    'churn-forecast': (cutoff, calculate) => warehouseChurnForecast(pool, cutoff, calculate),
    read() {
      return transact(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', async client => {
        const { rows: [meta] } = await client.query(
          'SELECT revision, as_of::text, source, frequent_min, cold_days FROM green_intelligence.metadata WHERE id = 1',
        );
        const state = {
          asOf: meta.as_of, source: meta.source,
          settings: { frequentMin: meta.frequent_min, coldDays: meta.cold_days },
        };
        for (const collection of Object.keys(collections)) {
          state[collection] = await readCollection(client, collection);
        }
        return { revision: Number(meta.revision), state };
      });
    },
    replace({ revision, state }, previous) {
      return transact(pool, 'BEGIN', async client => {
        // Lock before the metadata update, in the same order as a normal Gold refresh.
        await client.query('SELECT pg_advisory_xact_lock(91321530)');
        const changed = await client.query(
          `UPDATE green_intelligence.metadata
           SET revision = revision + 1, as_of = $1, source = $2, frequent_min = $3, cold_days = $4
           WHERE id = 1 AND revision = $5 RETURNING id`,
          [state.asOf, state.source, state.settings.frequentMin, state.settings.coldDays, revision],
        );
        if (changed.rows.length !== 1) {
          throw Object.assign(new Error('Los datos cambiaron. Vuelve a consultar y repite la operación.'), { status: 409 });
        }
        await writeRows(client, state, previous);
        await client.query('SELECT dw.refrescar()');
      });
    },
    close: () => pool.end(),
  };
}

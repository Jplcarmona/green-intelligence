import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export async function readWarehouseInventory(client, asOf) {
  const { rows } = await client.query(`
    SELECT i.producto_id AS "productId", p.nombre AS name, p.unidad AS unit, p.activo AS active,
           i.fecha::text AS date, i.cantidad::text AS quantity, i.base_fecha::text AS "baseDate",
           i.base_cantidad::text AS "baseQuantity", i.compras::text AS purchased, i.ventas::text AS sold
    FROM dw.saldo_inventario($1) i JOIN dw.dim_producto p ON p.id = i.producto_id
    ORDER BY p.nombre, p.id
  `, [asOf]);
  return rows;
}

export async function readWarehouse(client, asOf) {
  await client.query('SELECT dw.refrescar()');
  const { rows: [meta] } = await client.query(`
    SELECT revision::text, as_of::text, source, frequent_min, cold_days FROM green_intelligence.metadata WHERE id = 1
  `);
  const { rows: clients } = await client.query(`
    SELECT id, nombre AS name, ciudad AS city, activo AS active FROM dw.dim_cliente ORDER BY id
  `);
  const { rows: products } = await client.query(`
    SELECT id, nombre AS name, unidad AS unit, activo AS active, eliminado_en AS "deletedAt" FROM dw.dim_producto ORDER BY id
  `);
  const { rows: sales } = await client.query(`
    SELECT id, fecha::text AS date, cliente_id AS "clientId", producto_id AS "productId", cantidad::text AS quantity,
           estado AS status, moneda AS currency, trm_aplicada::text AS rate, importe_cop::text AS "amountCopExact" FROM dw.fact_ventas ORDER BY id
  `);
  const { rows: purchases } = await client.query(`
    SELECT id, fecha::text AS date, producto_id AS "productId", cantidad::text AS quantity,
           estado AS status, proveedor AS supplier, moneda AS currency,
           trm_aplicada::text AS rate, importe_cop::text AS "amountCopExact"
    FROM dw.fact_compras ORDER BY id
  `);
  const { rows: rates } = await client.query('SELECT date::text, rate::text FROM green_intelligence.trm_rates');
  const inventory = await readWarehouseInventory(client, asOf ?? meta.as_of);

  return {
    revision: Number(meta.revision),
    state: {
      asOf: meta.as_of, source: meta.source,
      settings: { frequentMin: meta.frequent_min, coldDays: meta.cold_days },
      clients, products, sales, purchases, rates, inventory,
    },
  };
}

async function predictionRun(pool, cutoff, calculate, definition) {
  const { version, lastCutoff, featuresSql, saveSql, resultsSql, reuseResults } = definition;
  const { rows: [{ revision }] } = await pool.query('SELECT dw.refrescar()::text AS revision');
  const { rows: [batch] } = await pool.query(`
    SELECT fecha_corte::text, fuente FROM bronze.cargas WHERE revision = $1
  `, [revision]);
  const asOf = cutoff ?? batch.fecha_corte;
  if (asOf > batch.fecha_corte) {
    const lastAvailable = batch.fecha_corte.split('-').reverse().join('/');
    throw Object.assign(new Error(`El último corte con datos es ${lastAvailable}. Selecciona esa fecha o una anterior.`), { status: 422 });
  }
  if (asOf > lastCutoff) {
    throw Object.assign(new Error('Selecciona una fecha que deje espacio para todo el periodo pronosticado.'), { status: 422 });
  }
  const key = [revision, asOf, version];
  const runQuery = `SELECT generado_en AS "generatedAt", evaluacion AS evaluation
                    FROM dw.ejecucion_pronostico WHERE revision = $1 AND fecha_corte = $2 AND version = $3`;
  let { rows: [run] } = await pool.query(runQuery, key);

  if (!run) {
    const { rows: [{ activeClients, ...data }] } = await pool.query(featuresSql, [revision, asOf]);
    const reused = await reuseResults?.(pool, key, data);
    const { rows, evaluation, generatedAt = null } = reused ?? await calculate({ ...data, asOf });
    if (activeClients !== undefined) evaluation.unscored = activeClients - rows.length;
    await pool.query(`
      WITH ejecucion AS (
          INSERT INTO dw.ejecucion_pronostico (revision, fecha_corte, version, evaluacion, generado_en)
          VALUES ($1, $2, $3, $4::jsonb, coalesce($6::timestamptz, statement_timestamp()))
          ON CONFLICT DO NOTHING RETURNING revision, fecha_corte, version
      )
      ${saveSql}
    `, [...key, JSON.stringify(evaluation), JSON.stringify(rows), generatedAt]);
    ({ rows: [run] } = await pool.query(runQuery, key));
  }

  const { rows } = await pool.query(resultsSql, [...key, null]);
  return { asOf, version, revision, source: batch.fuente, ...run, rows };
}

const salesModel = {
  version: 'media12-ventas-v3',
  lastCutoff: '9999-12-05',
  featuresSql: `
      WITH ventas AS (
          SELECT date, product_id, quantity FROM silver.ventas
          WHERE revision = $1 AND date <= $2 AND status = 'confirmed'
      ), semanales AS (
          SELECT product_id AS "productId", date_trunc('week', date::timestamp)::date::text AS week,
                 sum(quantity)::text AS quantity FROM ventas GROUP BY 1, 2
      )
      SELECT (SELECT min(date)::text FROM ventas) AS "firstSale",
             (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM silver.productos
              WHERE revision = $1 AND active AND deleted_at IS NULL) AS products,
             (SELECT coalesce(jsonb_agg(to_jsonb(semanales)), '[]'::jsonb) FROM semanales) AS sales
    `,
  saveSql: `
      INSERT INTO dw.pronostico_ventas (revision, fecha_corte, version, producto_id, semana_inicio,
                                      cantidad, cantidad_referencia, cantidad_modelo, metodo)
      SELECT e.revision, e.fecha_corte, e.version, r.producto_id, r.semana_inicio,
             r.cantidad, r.cantidad_referencia, r.cantidad_modelo, r.metodo
      FROM ejecucion e CROSS JOIN jsonb_populate_recordset(NULL::dw.pronostico_ventas, $5::jsonb) r
    `,
  resultsSql: `
    SELECT f.producto_id AS "productId", p.name, p.unit, f.semana_inicio::text AS week,
           f.cantidad::text AS quantity, f.cantidad_referencia::text AS "baselineQuantity",
           f.cantidad_modelo::text AS "modelQuantity", f.metodo AS method
    FROM dw.pronostico_ventas f
    JOIN silver.productos p ON p.revision = f.revision AND p.id = f.producto_id
    WHERE f.revision = $1 AND f.fecha_corte = $2 AND f.version = $3
      AND ($4::text IS NULL OR f.producto_id = $4)
    ORDER BY p.name, p.id, f.semana_inicio
  `,
};

const purchaseDaysSql = `
    WITH dias_compra AS (
        SELECT DISTINCT client_id AS "clientId", date FROM silver.ventas
        WHERE revision = $1 AND date <= $2 AND status = 'confirmed'
    )
`;

const purchaseHistorySql = `
    (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d."clientId", d.date), '[]'::jsonb)
     FROM dias_compra d) AS sales
`;

const customerFeaturesSql = `
    ${purchaseDaysSql}
    SELECT (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM silver.clientes
            WHERE revision = $1 AND active) AS clients,
           ${purchaseHistorySql}
`;

const churnFeaturesSql = `
    ${purchaseDaysSql}, elegibles AS (
        SELECT "clientId" FROM dias_compra GROUP BY "clientId"
        HAVING count(*) >= 3 AND max(date) >= $2::date - 90
    )
    SELECT (SELECT coalesce(jsonb_agg(c.id ORDER BY c.id), '[]'::jsonb) FROM silver.clientes c
            JOIN elegibles e ON e."clientId" = c.id WHERE c.revision = $1 AND c.active) AS clients,
           (SELECT count(*)::int FROM silver.clientes WHERE revision = $1 AND active) AS "activeClients",
           ${purchaseHistorySql}
`;

async function reuseChurnResults(pool, key, data) {
  const { rows: [prior] } = await pool.query(`
    SELECT e.revision::text, evaluacion AS evaluation, generado_en::text AS "generatedAt"
    FROM dw.ejecucion_pronostico e WHERE e.revision < $1 AND fecha_corte = $2 AND version = $3
    ORDER BY e.revision DESC LIMIT 1
  `, key);
  if (!prior) return;

  const { rows: [previous] } = await pool.query(churnFeaturesSql, [prior.revision, key[1]]);
  if (!isDeepStrictEqual(previous.clients, data.clients) || !isDeepStrictEqual(previous.sales, data.sales)) return;

  const { rows } = await pool.query(`
    SELECT cliente_id, probabilidad::text, ultima_compra::text, dias_con_compra
    FROM dw.pronostico_fuga WHERE revision = $1 AND fecha_corte = $2 AND version = $3
  `, [prior.revision, key[1], key[2]]);
  return { rows, evaluation: prior.evaluation, generatedAt: prior.generatedAt };
}

function customerModel(table, version, lastCutoff, tieOrder) {
  return {
    version,
    lastCutoff,
    featuresSql: customerFeaturesSql,
    saveSql: `
    INSERT INTO dw.${table} (revision, fecha_corte, version, cliente_id,
                                      probabilidad, ultima_compra, dias_con_compra)
    SELECT e.revision, e.fecha_corte, e.version, r.cliente_id,
           r.probabilidad, r.ultima_compra, r.dias_con_compra
    FROM ejecucion e CROSS JOIN jsonb_populate_recordset(NULL::dw.${table}, $5::jsonb) r
  `,
    resultsSql: `
    SELECT f.cliente_id AS "clientId", c.name, f.probabilidad::text AS probability,
           f.ultima_compra::text AS "lastPurchase", f.dias_con_compra AS "observedDays"
    FROM dw.${table} f
    JOIN silver.clientes c ON c.revision = f.revision AND c.id = f.cliente_id AND c.active
    WHERE f.revision = $1 AND f.fecha_corte = $2 AND f.version = $3
      AND ($4::text IS NULL OR f.cliente_id = $4)
    ORDER BY f.probabilidad DESC, ${tieOrder}
  `,
  };
}

const purchaseModel = customerModel('pronostico_recompra', 'bosque-recompra-v2', '9999-12-01', 'c.name, c.id');
const churnModel = {
  ...customerModel('pronostico_fuga', 'fuga-90d-v1', '9999-10-02', 'c.id'),
  featuresSql: churnFeaturesSql,
  reuseResults: reuseChurnResults,
};

const predictionModels = { forecast:salesModel, 'purchase-forecast':purchaseModel, 'churn-forecast':churnModel };
const trainedCustomerModels = {
  'purchase-forecast':purchaseModel,
  'churn-forecast':{ version:'inactividad-ciclo-v1', lastCutoff:'9999-12-31' },
};
const customerModelNames = Object.keys(trainedCustomerModels);
const predictionCatalogs = {
  clients: { table:'green_intelligence.clients', fields:'id, name, active, segment, city', visible:'TRUE' },
  products: { table:'green_intelligence.products', fields:'id, name, active, unit, category', visible:'deleted_at IS NULL' },
};

export async function searchWarehousePredictions(client, types, query) {
  const matches = types.map(type => {
    const { table, visible } = predictionCatalogs[type];
    return `SELECT '${type}' AS type, id, name, active FROM ${table} WHERE ${visible}
            AND (strpos(lower(id), lower($1)) > 0 OR strpos(lower(name), lower($1)) > 0)`;
  });
  const { rows } = await client.query(`
    SELECT * FROM (${matches.join(' UNION ALL ')}) catalog
    ORDER BY (lower(id) = lower($1)) DESC, (lower(name) = lower($1)) DESC, lower(name), type, id
    LIMIT 24
  `, [query]);
  return rows;
}

export async function trainWarehouseCustomerModels(pool, requestedCutoff, calculate, requestedModel) {
  if (requestedModel !== undefined && !customerModelNames.includes(requestedModel)) {
    throw Object.assign(new Error('Selecciona un modelo de clientes válido.'), { status:400 });
  }
  const names = requestedModel === undefined ? customerModelNames : [requestedModel];
  const { rows: [{ revision }] } = await pool.query('SELECT dw.refrescar()::text AS revision');
  const { rows: [batch] } = await pool.query('SELECT fecha_corte::text AS cutoff FROM bronze.cargas WHERE revision = $1', [revision]);
  const asOf = requestedCutoff ?? batch.cutoff;
  if (asOf > batch.cutoff || names.some(name => asOf > trainedCustomerModels[name].lastCutoff)) {
    throw Object.assign(new Error('Selecciona un corte disponible que deje espacio para el periodo pronosticado.'), { status:422 });
  }
  const { rows: [input] } = await pool.query(customerFeaturesSql, [revision, asOf]);
  const models = [];
  for (const name of names) {
    const { version } = trainedCustomerModels[name];
    const key = [name, version, asOf, revision];
    const existing = await pool.query(`SELECT 1 FROM dw.modelos_cliente
      WHERE modelo = $1 AND version = $2 AND fecha_corte = $3 AND revision = $4`, key);
    if (existing.rows.length) {
      models.push({ name, status:'trained', reused:true });
      continue;
    }
    const { artifact, evaluation } = await calculate(name, { ...input, asOf, trainOnly:true });
    if (artifact) {
      await pool.query(`INSERT INTO dw.modelos_cliente (modelo, version, fecha_corte, revision, artefacto, evaluacion)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb) ON CONFLICT DO NOTHING`,
      [...key, JSON.stringify(artifact), JSON.stringify(evaluation)]);
    }
    models.push({ name, status:artifact ? 'trained' : 'insufficient' });
  }
  return { asOf, models };
}

async function trainedCustomerModel(client, name, cutoff, revision) {
  const { rows: [model] } = await client.query(`
    SELECT e.revision::text, version, fecha_corte::text AS "asOf", entrenado_en AS "generatedAt"
    FROM dw.modelos_cliente e
    WHERE modelo = $1 AND version = $2 AND fecha_corte <= $3 AND e.revision <= $4
    ORDER BY fecha_corte DESC, e.revision DESC LIMIT 1
  `, [name, trainedCustomerModels[name].version, cutoff, revision]);
  return model;
}

async function monitoringObservations(client, name, trained, cutoff) {
  const horizon = name === 'churn-forecast' ? 90 : 30;
  const { rows } = await client.query(`
    WITH candidatos AS (
      SELECT cliente_id, fecha_corte, probabilidad, inferido_en, huella_compras,
             coalesce(fecha_objetivo, fecha_corte + $6::int) AS fecha_final
      FROM dw.inferencias_cliente
      WHERE modelo = $1 AND version = $2 AND fecha_corte_modelo = $3 AND revision_modelo = $4
        AND probabilidad IS NOT NULL
    ), maduros AS (
      SELECT DISTINCT ON (cliente_id) cliente_id, fecha_corte, fecha_final, probabilidad
      FROM candidatos WHERE fecha_final > $5::date - 120 AND fecha_final <= $5::date
        AND (inferido_en AT TIME ZONE 'America/Bogota')::date < fecha_final
      ORDER BY cliente_id, fecha_corte DESC, inferido_en DESC, huella_compras
    )
    SELECT m.probabilidad::float8 AS probability, EXISTS (
      SELECT 1 FROM green_intelligence.sales v WHERE v.client_id = m.cliente_id AND v.status = 'confirmed'
        AND v.date > m.fecha_corte AND v.date <= m.fecha_final
    ) AS purchased FROM maduros m
  `, [name, trained.version, trained.asOf, trained.revision, cutoff, horizon]);
  return rows;
}

export async function readModelMonitoring(client) {
  const { asOf, metadata } = await predictionReadContext(client);
  const { rows: [current] } = await client.query(`
    WITH dias_compra AS (
      SELECT DISTINCT client_id AS "clientId", date FROM green_intelligence.sales
      WHERE date <= $1 AND status = 'confirmed'
    )
    SELECT (SELECT coalesce(jsonb_agg(id ORDER BY id), '[]'::jsonb) FROM green_intelligence.clients
            WHERE active) AS clients, ${purchaseHistorySql}
  `, [asOf]);
  const models = [];
  const references = new Map();
  for (const name of customerModelNames) {
    const trained = await trainedCustomerModel(client, name, asOf, metadata.revision);
    if (!trained) {
      models.push({ name, trained:null });
      continue;
    }
    const key = `${trained.revision}/${trained.asOf}`;
    if (!references.has(key)) {
      const { rows: [reference] } = await client.query(customerFeaturesSql, [trained.revision, trained.asOf]);
      references.set(key, { ...reference, asOf:trained.asOf });
    }
    const { rows: [{ evaluation }] } = await client.query(`SELECT evaluacion AS evaluation FROM dw.modelos_cliente
      WHERE modelo = $1 AND version = $2 AND fecha_corte = $3 AND revision = $4`,
    [name, trained.version, trained.asOf, trained.revision]);
    const baseline = name === 'churn-forecast' ? evaluation.comparison?.model?.brier : evaluation.comparison?.forest?.brier;
    models.push({ name, trained, reference:references.get(key), baselineBrier:baseline ?? null,
      evaluation:{ observations:evaluation.testObservations ?? 0, cuts:evaluation.testCuts ?? [],
        positive:evaluation.churnCases ?? null, comparison:evaluation.comparison ?? {},
        longHorizonExclusions:evaluation.longHorizonExclusions ?? 0 },
      observations:await monitoringObservations(client, name, trained, asOf) });
  }
  return { source:metadata.source, current:{ ...current, asOf }, models,
    productForecast:await readProductMonitoring(client, asOf, metadata.revision) };
}

export async function inferWarehouseCustomer(client, customerId, asOf, purchaseDays, models, calculate, {persist = true} = {}) {
  const fingerprint = createHash('sha256').update(JSON.stringify(purchaseDays)).digest('hex');
  // Serialize misses for this customer's inputs, even if requests need different models.
  if (persist) await client.query('SELECT pg_advisory_xact_lock(91321531, hashtext($1))',
    [JSON.stringify([customerId, asOf, fingerprint])]);

  const scores = {};
  const missing = [];
  for (const { name, trained } of models) {
    const modelKey = [name, trained.version, trained.asOf, trained.revision];
    const key = [customerId, asOf, ...modelKey, fingerprint];
    const { rows: [saved] } = await client.query(`
      SELECT probabilidad::float8 AS probability, fecha_objetivo::text AS "targetDate", ciclo_dias::float8 AS "cycleDays"
      FROM dw.inferencias_cliente
      WHERE cliente_id = $1 AND fecha_corte = $2 AND modelo = $3 AND version = $4
        AND fecha_corte_modelo = $5 AND revision_modelo = $6 AND huella_compras = $7
    `, key);
    if (saved) scores[name] = saved.targetDate ? saved : saved.probability;
    else missing.push({ name, modelKey, key });
  }
  if (!missing.length) return scores;

  const artifacts = {};
  for (const { name, modelKey } of missing) {
    const { rows: [{ artifact }] } = await client.query(`
      SELECT artefacto AS artifact FROM dw.modelos_cliente
      WHERE modelo = $1 AND version = $2 AND fecha_corte = $3 AND revision = $4
    `, modelKey);
    artifacts[name] = artifact;
  }

  const inferred = await calculate({ asOf, purchaseDays, models: artifacts });
  for (const { name, key } of missing) {
    const prediction = inferred[name];
    if (prediction === undefined) continue;
    const { probability, targetDate = null, cycleDays = null } = typeof prediction === 'number'
      ? { probability:prediction } : prediction;
    if (persist) await client.query(`
      INSERT INTO dw.inferencias_cliente (cliente_id, fecha_corte, modelo, version, fecha_corte_modelo,
                                         revision_modelo, huella_compras, probabilidad, fecha_objetivo, ciclo_dias)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING
    `, [...key, probability, targetDate, cycleDays]);
    scores[name] = targetDate ? { probability, targetDate, cycleDays } : probability;
  }
  return scores;
}

async function storedRun(client, name, requestedCutoff, cutoff, revision) {
  const { version } = predictionModels[name];
  const { rows: [run] } = await client.query(`
    SELECT e.revision::text, fecha_corte::text AS "asOf", generado_en AS "generatedAt", evaluacion AS evaluation
    FROM dw.ejecucion_pronostico e
    WHERE version = $1 AND fecha_corte <= $2 AND e.revision <= $3 AND ($4::date IS NULL OR fecha_corte = $4)
    ORDER BY fecha_corte DESC, e.revision DESC LIMIT 1
  `, [version, cutoff, revision, requestedCutoff ?? null]);
  return run;
}

async function readProductMonitoring(client, asOf, revision) {
  const run = await storedRun(client, 'forecast', undefined, asOf, revision);
  const { rows:[observed] } = await client.query(`
    WITH ventana AS (
      SELECT date_trunc('week', ($1::date + 1)::timestamp)::date AS fin
    ), previstos AS (
      SELECT DISTINCT ON (f.producto_id, f.semana_inicio) f.*
      FROM dw.pronostico_ventas f
      JOIN dw.ejecucion_pronostico e USING (revision, fecha_corte, version)
      CROSS JOIN ventana w
      WHERE f.version = $2 AND f.revision <= $3 AND f.cantidad_modelo IS NOT NULL
        AND f.semana_inicio >= w.fin - 84 AND f.semana_inicio < w.fin
        AND e.generado_en < (f.semana_inicio::timestamp AT TIME ZONE 'America/Bogota')
      ORDER BY f.producto_id, f.semana_inicio, f.fecha_corte DESC, f.revision DESC
    ), ventas AS (
      SELECT product_id, date_trunc('week', date::timestamp)::date AS semana_inicio, sum(quantity) AS cantidad
      FROM green_intelligence.sales CROSS JOIN ventana w
      WHERE status = 'confirmed' AND date >= w.fin - 84 AND date < w.fin
      GROUP BY 1, 2
    )
    SELECT count(*)::int AS observations,
           avg(abs(p.cantidad_referencia - coalesce(v.cantidad, 0)))::float8 AS "baselineMae",
           avg(abs(p.cantidad - coalesce(v.cantidad, 0)))::float8 AS "recommendedMae",
           avg(abs(p.cantidad_modelo - coalesce(v.cantidad, 0)))::float8 AS "modelMae"
    FROM previstos p LEFT JOIN ventas v ON v.product_id = p.producto_id AND v.semana_inicio = p.semana_inicio
  `, [asOf, salesModel.version, revision]);
  if (!run) return { status:'missing', run:null, observed };

  const { evaluation, ...metadata } = run;
  const productCount = evaluation.products.length;
  const outdated = run.revision !== revision || run.asOf !== asOf;
  return {
    status:outdated ? 'outdated' : productCount ? 'current' : 'insufficient',
    run:{ ...metadata, version:salesModel.version, productCount,
      insufficientCount:evaluation.insufficientProducts.length, evaluation:evaluation.overall,
      testStarts:evaluation.testStarts },
    observed,
  };
}

async function storedPrediction(client, name, id, requestedCutoff, cutoff, revision) {
  const { version, resultsSql } = predictionModels[name];
  const run = await storedRun(client, name, requestedCutoff, cutoff, revision);
  if (!run) return { name, status:'missing', rows:[] };

  const { rows } = await client.query(resultsSql, [run.revision, run.asOf, version, id]);
  const outdated = run.revision !== revision || run.asOf !== cutoff;
  return {
    name, status: rows.length ? 'saved' : outdated ? 'missing' : 'insufficient', rows, outdated,
    asOf: run.asOf, generatedAt: run.generatedAt, through: run.evaluation.through,
    comparison: name === 'forecast' ? run.evaluation.products?.find(product => product.productId === id) : undefined,
  };
}

export async function readAssistantGoldPredictions(client, type, id, names, asOf, revision) {
  if (type === 'products') {
    if (!names.includes('forecast')) return { models:[] };
    const run = await storedRun(client,'forecast',asOf,asOf,revision);
    if (!run) return { models:[] };
    const { rows } = await client.query(`
      SELECT semana_inicio::text AS week, cantidad::text AS quantity FROM dw.pronostico_ventas
      WHERE revision = $1 AND fecha_corte = $2 AND version = $3 AND producto_id = $4
        AND EXISTS (SELECT 1 FROM dw.dim_producto WHERE id = $4 AND activo AND eliminado_en IS NULL)
      ORDER BY semana_inicio
    `, [run.revision,run.asOf,salesModel.version,id]);
    return { models:[{ name:'forecast', asOf:run.asOf, version:salesModel.version, generatedAt:run.generatedAt, rows }] };
  }

  const { rows:[{ days }] } = await client.query(`
    SELECT coalesce(array_agg(DISTINCT fecha::text ORDER BY fecha::text), ARRAY[]::text[]) AS days
    FROM dw.fact_ventas WHERE cliente_id = $1 AND fecha <= $2 AND estado = 'confirmed'
      AND EXISTS (SELECT 1 FROM dw.dim_cliente WHERE id = $1 AND activo)
  `, [id,asOf]);
  if (days.length < 3) return { models:[] };
  const fingerprint = createHash('sha256').update(JSON.stringify(days)).digest('hex');
  const models = [];
  for (const name of names.filter(name => Object.hasOwn(trainedCustomerModels,name))) {
    const trained = await trainedCustomerModel(client,name,asOf,revision);
    if (!trained) continue;
    const { rows:[saved] } = await client.query(`
      SELECT probabilidad::float8 AS probability, fecha_objetivo::text AS "targetDate",
             greatest(0, fecha_objetivo - fecha_corte) AS "daysUntil", inferido_en AS "generatedAt"
      FROM dw.inferencias_cliente
      WHERE cliente_id = $1 AND fecha_corte = $2 AND modelo = $3 AND version = $4
        AND fecha_corte_modelo = $5 AND revision_modelo = $6 AND huella_compras = $7
    `, [id,asOf,name,trained.version,trained.asOf,trained.revision,fingerprint]);
    if (!saved) continue;
    const { generatedAt, ...prediction } = saved;
    const reached = saved.probability === null && saved.targetDate;
    models.push({ name, asOf, version:trained.version, trainedAsOf:trained.asOf, generatedAt,
      status:reached ? 'inactivity-reached' : 'saved', rows:reached ? [] : [prediction],
      inactivity:saved.targetDate ? { targetDate:saved.targetDate, daysUntil:saved.daysUntil } : undefined });
  }
  return { models };
}

async function predictionReadContext(client, requestedCutoff) {
  const { rows: [metadata] } = await client.query('SELECT revision::text, as_of::text, source FROM green_intelligence.metadata WHERE id = 1');
  const asOf = requestedCutoff ?? metadata.as_of;
  if (asOf > metadata.as_of) {
    const lastAvailable = metadata.as_of.split('-').reverse().join('/');
    throw Object.assign(new Error(`El último corte con datos es ${lastAvailable}. Selecciona esa fecha o una anterior.`), { status:422 });
  }
  return { asOf, metadata };
}

export async function readArchivedCustomerForecast(client, name, requestedCutoff) {
  const { asOf, metadata } = await predictionReadContext(client, requestedCutoff);
  const run = await storedRun(client, name, requestedCutoff, asOf, metadata.revision);
  const { version, resultsSql } = predictionModels[name];
  const { rows } = run ? await client.query(resultsSql, [run.revision, run.asOf, version, null]) : { rows:[] };
  return { asOf, revision:metadata.revision, ...run, version, source:metadata.source, rows };
}

export async function readPredictionDetails(client, type, id, modelNames, requestedCutoff) {
  const { asOf, metadata } = await predictionReadContext(client, requestedCutoff);
  if (type === 'clients' && modelNames.some(name => asOf > trainedCustomerModels[name].lastCutoff)) {
    throw Object.assign(new Error('Selecciona un corte que deje espacio para el periodo pronosticado.'), { status:422 });
  }
  const { table, fields, visible } = predictionCatalogs[type];
  const { rows: [entity] } = await client.query(`SELECT ${fields} FROM ${table} WHERE id = $1 AND ${visible}`, [id]);
  if (!entity) throw Object.assign(new Error('No encontramos el registro seleccionado.'), { status:404 });

  let history;
  if (type === 'clients') {
    const { rows } = await client.query(`
      SELECT count(DISTINCT date)::int AS "observedDays", max(date)::text AS "lastPurchase",
             coalesce(array_agg(DISTINCT date::text ORDER BY date::text), ARRAY[]::text[]) AS "purchaseDays"
      FROM green_intelligence.sales WHERE client_id = $1 AND status = 'confirmed' AND date <= $2
    `, [id, asOf]);
    [history] = rows;
  }

  const models = [];
  for (const name of modelNames) {
    if (!entity.active || (history && history.observedDays < 3)) {
      models.push({ name, status:'ineligible', rows:[] });
      continue;
    }
    if (name === 'churn-forecast') {
      const trained = await trainedCustomerModel(client, name, asOf, metadata.revision);
      models.push({ name, status:'missing', rows:[], trained });
      continue;
    }
    const saved = await storedPrediction(client, name, id, requestedCutoff, asOf, metadata.revision);
    if (!history) {
      models.push(saved);
      continue;
    }
    const trained = await trainedCustomerModel(client, name, asOf, metadata.revision);
    models.push({ ...saved, trained });
  }
  return { entity:{ ...entity, type }, asOf, source:metadata.source, history, models };
}

export function warehouseForecast(pool, cutoff, calculate) {
  return predictionRun(pool, cutoff, calculate, salesModel);
}

export function warehousePurchaseForecast(pool, cutoff, calculate) {
  return predictionRun(pool, cutoff, calculate, purchaseModel);
}

export function warehouseChurnForecast(pool, cutoff, calculate) {
  return predictionRun(pool, cutoff, calculate, churnModel);
}

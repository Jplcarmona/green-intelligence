import { projectPath } from '../project-paths.mjs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { delimiter } from 'node:path';
import { importFixtures } from '../imports/fixture-import.mjs';
import { openStorage } from '../database/storage.mjs';
import { areaReports } from './reporting.mjs';
import { supplierKey } from './suppliers.mjs';
import { canAccess, describeRole, publicAccount, rolePermissions, systemRoleNames, validateRolePermissions } from './auth.mjs';

const resources = new Set(['clients', 'products', 'suppliers', 'sales', 'purchases', 'stock']);
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function roleFromAccount(accounts, sourceId, destinationId) {
  if (sourceId === destinationId) invalid('Selecciona otra cuenta para copiar su acceso.');
  const source = accounts.find(account => account.id === sourceId && account.active);
  if (!source) invalid('La cuenta de origen no está disponible.',404);
  return source.role;
}

function civilDate(value) {
  const date = typeof value === 'string' && datePattern.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(date) || new Date(date).toISOString().slice(0, 10) !== value || value < '1900-01-01') {
    invalid('Usa una fecha válida en formato AAAA-MM-DD.');
  }
  return value;
}

function checkPeriod(from, asOf) {
  if (from && asOf && from > asOf) invalid('La fecha Desde debe ser igual o anterior a Hasta.');
}

function text(value, label, required = true) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > 140 || (required && !value.trim())) invalid(`Revisa el campo ${label}.`);
  return value.trim();
}

function decimal(value, label, { zero = true, max = 100000000000 } = {}) {
  const representation = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const numeric = Number(representation);
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(representation) || numeric > max || (!zero && numeric === 0)) invalid(`Revisa el valor de ${label}.`);
  return representation;
}

function money(row) {
  const scale = 1000000n;
  const fixed = (value) => {
    const [head, fraction = ''] = String(value).split('.');
    return BigInt(head) * scale + BigInt(fraction.padEnd(6, '0'));
  };
  const numerator = fixed(row.quantity) * fixed(row.unitPrice) * (100n * scale - fixed(row.discount ?? '0')) * fixed(row.rate ?? '1');
  const denominator = scale ** 4n;
  const cents = (numerator + denominator / 2n) / denominator;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

const provenanceFields = new Set(['origin', 'sourceFile', 'sourceRow']);
const decimalFields = new Set(['quantity', 'unitPrice', 'discount', 'rate']);

function importValue(field, value) {
  if (field === 'active') return value !== false;
  if (value == null) return null;
  if (!decimalFields.has(field)) return value;
  const [whole, digits = ''] = String(value).split('.');
  const fraction = digits.replace(/0+$/, '');
  return `${whole.replace(/^0+(?=\d)/, '')}${fraction ? `.${fraction}` : ''}`;
}

function planImport(state, input, actor) {
  if (actor?.role !== 'admin') invalid('La importación requiere el rol de Administración.', 403);
  const { resource, rows, source, updateExisting } = input;
  if (!resources.has(resource)) invalid('Selecciona un destino de importación.');
  const stockKey = ({ productId, date }) => `${productId}\0${date}`;
  const existing = new Map(state[resource].flatMap((row, index) => {
    if (resource === 'stock' && row.deletedAt) return [];
    return [[resource === 'stock' ? stockKey(row) : row.id, { row, index }]];
  }));
  const seen = new Set();
  const changes = [];
  const report = { total:rows.length, added:0, updated:0, unchanged:0, errors:0, issues:[], examples:[] };
  for (const { line, values } of rows) {
    try {
      const mapped = { ...values };
      for (const key of ['status', 'discount']) {
        if (mapped[key] === '') delete mapped[key];
      }
      const key = resource === 'stock' ? stockKey(mapped) : text(mapped.id, 'código');
      if (seen.has(key)) invalid('La clave está repetida dentro de la hoja.', 409);
      seen.add(key);
      const match = existing.get(key);
      const previous = match?.row;
      if (previous?.deletedAt) invalid('El código corresponde a un registro eliminado.', 409);
      const value = normalize(resource, mapped, state, previous, actor);
      const same = previous && Object.entries(value).every(([field, item]) =>
        provenanceFields.has(field) || importValue(field, previous[field]) === importValue(field, item));
      if (same) {
        report.unchanged += 1;
        continue;
      }
      if (previous && !updateExisting) invalid('La clave ya existe con datos distintos. Marca Actualizar registros con la misma clave si corresponde.', 409);
      const action = previous ? 'update' : 'create';
      changes.push({
        action, previous, index:match?.index,
        value: { ...value, origin:'excel-import', sourceFile:source, sourceRow:line },
      });
      report[previous ? 'updated' : 'added'] += 1;
      if (report.examples.length < 8) report.examples.push({ line, action, values });
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      report.errors += 1;
      if (report.issues.length < 100) report.issues.push({ line, message:error.message });
    }
  }
  return { changes, report };
}

function purchaseSupplier(input, state, previous) {
  if (Object.hasOwn(input,'supplierId')) {
    const supplierId = text(input.supplierId,'proveedor',false) || null;
    if (previous && supplierId === (previous.supplierId ?? null)) return { supplierId, supplier:previous.supplier };
    if (!supplierId) return { supplierId:null, supplier:'' };
    const supplier = state.suppliers.find(row => row.id === supplierId && !row.deletedAt);
    if (!supplier) invalid('Selecciona un proveedor existente.',422);
    return { supplierId, supplier:supplier.name };
  }
  const supplier = text(Object.hasOwn(input,'supplier') ? input.supplier : previous?.supplier,'proveedor',false);
  const supplierId = previous?.supplierId && previous.supplier === supplier ? previous.supplierId
    : state.suppliers.find(row => !row.deletedAt && supplierKey(row.name) === supplierKey(supplier))?.id ?? null;
  return { supplierId, supplier };
}

function linkSupplierPurchases(state, supplier) {
  const key = supplierKey(supplier.name);
  for (const purchase of state.purchases) {
    if (!purchase.supplierId && supplierKey(purchase.supplier ?? '') === key) purchase.supplierId = supplier.id;
  }
}

function normalize(resource, input, state, previous, actor) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('La operación requiere un objeto de datos.');
  const data = { ...previous, ...input };
  const id = previous?.id ?? (input.id ? text(input.id, 'código') : randomUUID());
  if (!/^[\w.-]+$/.test(id) || id.length > 100) invalid('El código admite letras, números, puntos, guiones y guiones bajos.');
  const provenance = previous?.sourceFile ? { sourceFile: previous.sourceFile, sourceRow: previous.sourceRow } : {};
  provenance.origin = previous?.origin ?? 'local-test';
  if (resource === 'suppliers') {
    const name = text(data.name,'nombre');
    if (state.suppliers.some(row => row.id !== id && !row.deletedAt && supplierKey(row.name) === supplierKey(name))) {
      invalid('Ya existe un proveedor con ese nombre.',409);
    }
    return { id, name, ...provenance };
  }
  if (resource === 'clients' || resource === 'products') {
    if (data.active !== undefined && typeof data.active !== 'boolean') invalid('Selecciona Activo o Inactivo.');
    const active = !previous || data.active !== false;
    const base = { id, name: text(data.name, 'nombre'), active, ...provenance };
    if (resource === 'clients') return { ...base, segment: text(data.segment, 'sector', false), city: text(data.city, 'ciudad', false) };
    return { ...base, unit: text(data.unit, 'unidad'), category: text(data.category, 'categoría', false) };
  }
  const date = civilDate(data.date);
  const productId = text(data.productId, 'producto');
  const product = state.products.find(row => row.id === productId && !row.deletedAt);
  if (!product) invalid('Selecciona un producto existente.', 422);
  if (product.active === false && previous?.productId !== productId) invalid('Selecciona un producto activo.', 422);
  const quantity = decimal(data.quantity, 'cantidad', { zero: resource === 'stock' });

  if (resource === 'stock') {
    if (state.stock.some(row => !row.deletedAt && row.id !== id && row.productId === productId && row.date === date)) invalid('Ya hay una existencia para ese producto y fecha. Edítala desde Inventario.', 409);
    return { id, date, productId, quantity, ...provenance };
  }

  const status = data.status ?? 'confirmed';
  if (!['confirmed', 'voided'].includes(status)) invalid('Selecciona un estado válido.');
  const currency = data.currency ?? 'COP';
  if (!['COP', 'USD'].includes(currency)) invalid('Selecciona COP o USD.');
  const clientId = resource === 'sales' ? text(data.clientId, 'cliente') : null;
  if (clientId) {
    const client = state.clients.find(row => row.id === clientId);
    if (!client) invalid('Selecciona un cliente existente.', 422);
    if (client.active === false && previous?.clientId !== clientId) invalid('Selecciona un cliente activo.', 422);
  }
  const unitPrice = decimal(data.unitPrice, 'valor unitario');
  const discount = decimal(data.discount ?? '0', 'descuento', { max: 100 });
  let rate = null;
  let rateSource = null;
  let rateReason = null;
  if (currency === 'USD') {
    if (previous?.currency === 'USD' && previous.date === date && previous.rate) {
      ({ rate, rateSource, rateReason = null } = previous);
    } else {
      const matched = state.rates.find(row => row.date === date);
      if (matched) {
        rate = matched.rate;
        rateSource = matched.source || 'synthetic';
      } else if (input.manualRate) {
        if (actor && !actor.manualRate) invalid('Tu rol no permite registrar una TRM manual de prueba.', 403);
        rate = decimal(input.manualRate, 'tasa manual', { zero: false });
        rateReason = text(input.rateReason, 'motivo de contingencia');
        rateSource = 'manual-test';
      } else {
        invalid('La fuente de prueba no tiene TRM para esa fecha. Elige otra fecha o registra una tasa manual de prueba y su motivo.', 422);
      }
    }
  }
  return {
    id, date, clientId, productId, quantity, unitPrice, currency, discount, status, rate, rateSource, rateReason, ...provenance,
    ...(resource === 'purchases' ? purchaseSupplier(input,state,previous) : {}),
  };
}

function calculate(python, script, payload) {
  return new Promise((resolve, reject) => {
    const executable = python ?? 'python';
    const isModel = script !== 'analytics.py';
    const modelEnv = isModel ? {
      PYTHONPATH: [projectPath('.local/ml-packages'), process.env.PYTHONPATH].filter(Boolean).join(delimiter),
      OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '1',
    } : {};
    const child = execFile(executable, [projectPath(`src/python/${script}`)], {
      encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, timeout: isModel ? 45000 : 15000, windowsHide: true,
      env: { ...process.env, ...modelEnv, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
    }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        return reject(Object.assign(new Error(`El cálculo no está disponible. Revisa GREEN_PYTHON y ${script}.`), { status: 503, cause: error }));
      }
      try { resolve(JSON.parse(stdout)); }
      catch (cause) { reject(Object.assign(new Error('El proceso de cálculo devolvió una respuesta inválida.'), { status: 503, cause })); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function createService(options = {}) {
  const storage = await openStorage({
    file: options.file ?? process.env.GREEN_STATE_FILE ?? projectPath('.local/state.json'),
    databaseUrl: options.databaseUrl ?? process.env.GREEN_DB_URL,
    databasePool: options.databasePool,
    seed: () => importFixtures(options.fixtureDirectory ?? process.env.GREEN_FIXTURES ?? projectPath('data/fixtures')),
  });
  const python = options.python ?? process.env.GREEN_PYTHON;
  let pending = Promise.resolve();
  const cache = new Map();

  function prediction(resource, script) {
    return async ({ asOf } = {}) => {
      if (!storage[resource]) invalid('El pronóstico requiere el Data Warehouse en PostgreSQL.', 503);
      return storage[resource](asOf === undefined ? undefined : civilDate(asOf), data => calculate(python, script, data));
    };
  }

  const forecastScripts = {
    forecast:'forecast.py', 'purchase-forecast':'purchase_forecast.py', 'churn-forecast':'churn_forecast.py',
  };
  const forecasts = Object.fromEntries(Object.entries(forecastScripts).map(([name, script]) => [name, prediction(name, script)]));

  async function scoreCustomer(detail, persist) {
    const { purchaseDays, ...history } = detail.history;
    const trainedModels = detail.models.filter(model => model.trained);
    const scores = trainedModels.length
      ? await storage.inferCustomer(detail.entity.id, detail.asOf, purchaseDays, trainedModels,
        input => calculate(python, 'customer_model.py', input),{persist})
      : {};
    const models = detail.models.map(({ trained, ...model }) => {
      const score = scores[model.name];
      if (score === undefined) return model.status === 'missing'
        ? { ...model, status:trained ? 'insufficient' : 'untrained' } : model;
      const personalized = typeof score === 'object';
      const probability = personalized ? score.probability : score;
      const through = personalized ? score.targetDate
        : new Date(Date.parse(detail.asOf) + 30 * 86_400_000).toISOString().slice(0,10);
      const inactivity = personalized ? {
        cycleDays:score.cycleDays,
        daysUntil:Math.max(0, (Date.parse(through) - Date.parse(detail.asOf)) / 86_400_000),
      } : undefined;
      return { name:model.name, status:probability === null ? 'inactivity-reached' : 'predicted',
        asOf:detail.asOf, through, inactivity, trainingAsOf:trained.asOf, generatedAt:trained.generatedAt,
        rows:probability === null ? [] : [{ clientId:detail.entity.id, probability,
          observedDays:history.observedDays, lastPurchase:history.lastPurchase }] };
    });
    return { ...detail, history, models };
  }

  async function analytics({ revision, state }, cutoff, source = 'operations', { includeReport = false, includeInventory = false, from } = {}) {
    const asOf = civilDate(cutoff || state.asOf);
    checkPeriod(from, asOf);
    const key = `${revision}/${asOf}/${from ?? ''}`;
    let cached = cache.get(source);
    if (cached?.key !== key) {
      const { clients, products, sales, purchases, stock, rates, inventory, settings } = state;
      const result = calculate(python, 'analytics.py', {
        state: { clients, products, sales, purchases, stock, rates, inventory, settings }, asOf, from, includeReport, includeInventory,
      });
      cached = { key, result };
      cache.set(source, cached);
      result.catch(() => { if (cache.get(source) === cached) cache.delete(source); });
    }
    const result = await cached.result;
    const decisions = state.suggestions ?? [];
    const current = result.suggestions.map(item => ({ ...item, status: 'suggested', ...decisions.find(row => row.id === item.id) }));
    const historical = decisions.filter(row => !result.suggestions.some(item => item.id === row.id));
    const stockAlerts = current.filter(row => row.status === 'suggested' && row.stockStatus === 'insufficient').length;
    return { ...result, summary:{ ...result.summary, stockAlerts }, suggestions: [...current, ...historical],
      settings: state.settings, source: state.source };
  }

  function mutate(operation) {
    const work = pending.then(async () => {
      const stored = await storage.read();
      const next = structuredClone(stored.state);
      const output = await operation(next, stored.revision);
      if (!output.replayed) {
        await storage.replace({ revision: stored.revision, state: next }, stored.state);
        cache.clear();
      }
      return output.value;
    });
    pending = work.catch(() => {});
    return work;
  }

  function auditMutation(state, action, resource, id, before, after, actor, requestId = null) {
    state.audit.unshift({
      id: randomUUID(), date: new Date().toISOString(), action, resource, recordId: id,
      actor: actor?.username ?? 'local-test', actorId: actor?.id ?? null, requestId, before, after,
    });
  }

  function roleRecords(saved = []) {
    const defaults = Object.entries(systemRoleNames).map(([id,name]) => [id,{id,name,readPermissions:null}]);
    return [...new Map([...defaults,...saved.map(role => [role.id,role])]).values()];
  }

  return {
    async close() {
      await storage.close?.();
    },
    async hasAccounts() {
      return Boolean((await storage.read()).state.users?.length);
    },
    async accountByUsername(username) {
      return (await storage.read()).state.users?.find(account => account.username === username);
    },
    async accountById(id) {
      if (storage.accountById) return storage.accountById(id);
      return (await storage.read()).state.users?.find(account => account.id === id);
    },
    async accountAvatar(id) {
      if (storage.accountAvatar) return storage.accountAvatar(id);
      return (await storage.read()).state.users?.find(account => account.id === id && account.active)?.avatarJpeg;
    },
    async roleById(id) {
      if (storage.roleById) return storage.roleById(id);
      return roleRecords((await storage.read()).state.roles).find(role => role.id === id);
    },
    async listRoles() {
      const saved = storage.listRoles ? await storage.listRoles() : (await storage.read()).state.roles;
      return { roles:roleRecords(saved).map(describeRole), permissions:rolePermissions };
    },
    async saveRole(input,actor,id) {
      if (actor?.role !== 'admin' || id === 'admin') invalid('La administración de roles requiere una cuenta de Administración.',403);
      const readPermissions = validateRolePermissions(input.readPermissions);
      const change = state => {
        const roles = roleRecords(state.roles);
        const previous = id ? roles.find(role => role.id === id) : undefined;
        if (id && !previous) invalid('No encontramos el rol solicitado.',404);
        const name = previous && Object.hasOwn(systemRoleNames,previous.id) ? previous.name
          : typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) invalid('Ingresa un nombre de hasta 80 caracteres.');
        if (roles.some(role => role.id !== id && role.name.toLocaleLowerCase('es-CO') === name.toLocaleLowerCase('es-CO'))) {
          invalid('Ya existe un rol con ese nombre.',409);
        }
        const value = { id:id ?? randomUUID(),name,readPermissions };
        state.roles = [...roles.filter(role => role.id !== value.id),value];
        state.audit ??= [];
        auditMutation(state,previous ? 'update' : 'create','roles',value.id,previous ?? null,value,actor);
        return { value:describeRole(value) };
      };
      return storage.changeRoles ? storage.changeRoles(actor,change) : mutate(change);
    },
    async createAccount(values, actor, { initial = false, copyRoleFrom } = {}) {
      return mutate(state => {
        const accounts = state.users ??= [];
        if (initial && accounts.length) invalid('El administrador inicial ya está configurado.', 409);
        if (accounts.some(account => account.username === values.username)) invalid('Ese usuario ya existe.', 409);
        const role = copyRoleFrom ? roleFromAccount(accounts,copyRoleFrom) : values.role;
        const account = { id: randomUUID(), ...values, role };
        const value = publicAccount(account);
        accounts.push(account);
        auditMutation(state, 'create', 'users', value.id, null, value, initial ? value : actor);
        return { value };
      });
    },
    async updateAccount(id, values, actor, {copyRoleFrom,expectedPasswordHash} = {}) {
      return mutate(state => {
        const index = state.users.findIndex(account => account.id === id);
        if (index < 0) invalid('No encontramos el usuario solicitado.', 404);
        const previous = state.users[index];
        const profileEdit = expectedPasswordHash !== undefined;
        if (profileEdit && (!previous.active || previous.passwordHash !== expectedPasswordHash)) {
          invalid('La cuenta cambió. Vuelve a iniciar sesión.',401);
        }
        const next = { ...previous, ...values };
        if (copyRoleFrom) next.role = roleFromAccount(state.users,copyRoleFrom,id);
        if (state.users.some(account => account.id !== id && account.username === next.username)) invalid('Ese usuario ya existe.', 409);
        if (previous.role === 'admin' && previous.active && (next.role !== 'admin' || !next.active) &&
            !state.users.some(account => account.id !== id && account.role === 'admin' && account.active)) {
          invalid('Debe quedar al menos un administrador activo.', 409);
        }
        const value = publicAccount(next);
        state.users[index] = next;
        const auditDetails = profileEdit ? {
          avatarChanged:Object.hasOwn(values,'avatarJpeg'), passwordChanged:Object.hasOwn(values,'passwordHash'),
        } : {};
        auditMutation(state, 'update', 'users', id, publicAccount(previous), {...value,...auditDetails}, actor);
        return { value };
      });
    },
    async health() {
      const { state } = await storage.read();
      return { status: 'ok', source: state.source, storage: storage.kind, asOf: state.asOf };
    },
    assistantGold:storage.assistantGold,
    assistantHistory:storage.assistantHistory,
    async customerPurchases(id, { from, asOf } = {}) {
      const start = from === undefined ? undefined : civilDate(from);
      const cutoff = asOf === undefined ? undefined : civilDate(asOf);
      checkPeriod(start, cutoff);
      let result;
      if (storage.customerPurchases) {
        result = await storage.customerPurchases(id, start, cutoff);
      } else {
        const { state } = await storage.read();
        if (state.clients.some(row => row.id === id)) {
          const end = cutoff ?? state.asOf;
          const rows = state.sales.filter(row => row.clientId === id && row.date <= end && (!start || row.date >= start))
            .sort((a,b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
            .map(({id,date,productId,quantity,status,...fields}) => ({
              id,date,productId,quantity,status,amountCop:money({quantity,...fields}),
            }));
          result = { asOf:end, rows };
        }
      }
      if (!result) invalid('No encontramos el cliente solicitado.',404);
      checkPeriod(start, result.asOf);
      let confirmed = 0;
      let voided = 0;
      let cents = 0n;
      for (const row of result.rows) {
        if (row.status === 'confirmed') {
          confirmed++;
          cents += BigInt(row.amountCop.replace('.',''));
        } else if (row.status === 'voided') voided++;
      }
      return { ...result, from:start ?? null, confirmed, voided,
        confirmedCop:`${cents / 100n}.${String(cents % 100n).padStart(2,'0')}` };
    },
    async inventory({ asOf } = {}, actor) {
      const cutoff = asOf === undefined ? undefined : civilDate(asOf);
      const result = storage.inventory ? await storage.inventory(cutoff) : await (async () => {
        const analysis = await analytics(await storage.read(), cutoff, 'inventory', { includeInventory:true });
        return { asOf:analysis.summary.asOf, balances:analysis.inventory };
      })();
      if (!actor) return result;
      return { ...result, balances:result.balances.map(({ name, unit, purchased, sold, ...row }) => ({
        ...row,
        ...(canAccess(actor,'products') ? { name, unit } : {}),
        ...(canAccess(actor,'purchases') ? { purchased } : {}),
        ...(canAccess(actor,'sales') ? { sold } : {}),
      })) };
    },
    async dashboard({ asOf, from } = {}) {
      const cutoff = asOf === undefined ? undefined : civilDate(asOf);
      const start = from === undefined ? undefined : civilDate(from);
      checkPeriod(start, cutoff);
      if (storage.report) return analytics(await storage.report(cutoff), cutoff, 'warehouse', { from:start });
      return analytics(await storage.read(), cutoff, 'operations', { from:start });
    },
    async reports({ asOf, from } = {}, actor) {
      const cutoff = asOf === undefined ? undefined : civilDate(asOf);
      const start = from === undefined ? undefined : civilDate(from);
      checkPeriod(start, cutoff);
      const snapshot = await (storage.report ? storage.report(cutoff) : storage.read());
      const analysis = await analytics(snapshot,cutoff,'area-reports',{ includeReport:true, from:start });
      return { ...areaReports(analysis,snapshot.state,actor),layer:storage.report ? 'gold' : 'mvp' };
    },
    ...forecasts,
    async archivedCustomerForecast(name, { asOf } = {}) {
      if (!storage.archivedCustomerForecast) invalid('La consulta de predicciones requiere PostgreSQL.', 503);
      return storage.archivedCustomerForecast(name, asOf === undefined ? undefined : civilDate(asOf));
    },
    async trainCustomerModels({ asOf, model } = {}) {
      if (!storage.trainCustomerModels) invalid('El entrenamiento requiere PostgreSQL.', 503);
      return storage.trainCustomerModels(asOf === undefined ? undefined : civilDate(asOf),
        (name, data) => calculate(python, name === 'churn-forecast' ? 'inactivity_forecast.py' : forecastScripts[name], data), model);
    },
    async modelMonitoring() {
      if (!storage.modelMonitoring) invalid('El monitoreo de modelos requiere PostgreSQL.', 503);
      const { productForecast, ...customers } = await storage.modelMonitoring();
      const monitoring = await calculate(python, 'model_monitoring.py', customers);
      return { ...monitoring, productForecast };
    },
    async searchPredictions(types, value) {
      const query = text(value, 'búsqueda', false);
      if (/[\u0000-\u001f\u007f]/.test(query)) invalid('Ingresa un nombre o código válido.');
      if (!query || !types.length) return [];
      if (!storage.searchPredictions) invalid('La consulta de predicciones requiere PostgreSQL.', 503);
      return storage.searchPredictions(types, query);
    },
    async predictionDetails(type, value, models, { asOf, refresh, persist = true } = {}) {
      const id = text(value, 'código');
      if (/[\u0000-\u001f\u007f]/.test(id)) invalid('Ingresa un código válido.');
      if (!storage.predictionDetails) invalid('La consulta de predicciones requiere PostgreSQL.', 503);
      const cutoff = asOf === undefined ? undefined : civilDate(asOf);
      const detail = await storage.predictionDetails(type, id, models, cutoff);
      if (type === 'clients') return scoreCustomer(detail,persist);
      if (!refresh) return detail;

      const pendingModels = detail.models.filter(model => model.status === 'missing' || model.outdated);
      if (!pendingModels.length) return detail;
      await Promise.all(pendingModels.map(model => forecasts[model.name]({ asOf:detail.asOf })));
      return storage.predictionDetails(type, id, models, detail.asOf);
    },
    async list(resource, { asOf } = {}, actor) {
      const stored = await storage.read();
      const { state } = stored;
      if (resource === 'users') return (state.users ?? []).map(publicAccount);
      if (resource === 'clients' && actor && !canAccess(actor,'sales')) {
        return state.clients.map(row => ({ ...row,active:row.active !== false }));
      }
      if (resource === 'clients' || resource === 'suggestions' || resource === 'follow-up') {
        const result = await analytics(stored, asOf);
        if (resource === 'suggestions') return result.suggestions;
        if (resource === 'follow-up') return result.followUp;
        const byId = new Map(result.clients.map(row => [row.id, row]));
        return state.clients.map(row => ({ ...row, active: row.active !== false, ...byId.get(row.id) }));
      }
      if (resource === 'rates') return state.rates;
      if (resource === 'settings') return state.settings;
      if (resources.has(resource)) {
        if (resource === 'sales' || resource === 'purchases') {
          const showRate = !actor || canAccess(actor,'rates');
          const deletedSuppliers = resource === 'purchases'
            ? new Set(state.suppliers.filter(row => row.deletedAt).map(row => row.id)) : null;
          return state[resource].map(row => {
            const { rate,rateSource,rateReason,...transaction } = row;
            return { ...(showRate ? row : transaction), amountCop:money(row),
              ...(deletedSuppliers?.has(row.supplierId) ? { supplierArchived:true } : {}) };
          });
        }
        const rows = state[resource].filter(row => !row.deletedAt);
        return resource === 'products' ? rows.map(row => ({ ...row, active: row.active !== false })) : rows;
      }
      invalid('Consulta no disponible.', 404);
    },
    async previewImport(input, actor) {
      const { state, revision } = await storage.read();
      return { ...planImport(state,input,actor).report, revision };
    },
    async commitImport(input, actor, previewRevision) {
      return mutate((state, revision) => {
        if (revision !== previewRevision) invalid('Los datos cambiaron desde la vista previa. Vuelve a validarla.', 409);
        if (!state.users?.some(account => account.id === actor?.id && account.active && account.role === 'admin')) {
          invalid('Tu cuenta ya no está autorizada para importar.', 403);
        }
        const { report, changes } = planImport(state,input,actor);
        if (report.errors) invalid('La hoja contiene filas con errores. Corrígelas antes de importar.', 422);
        for (const { action, previous, index, value } of changes) {
          if (previous) state[input.resource][index] = value;
          else state[input.resource].push(value);
          if (value.date && value.date > state.asOf) state.asOf = value.date;
          auditMutation(state, action, input.resource, value.id, previous ?? null, value, actor);
        }
        return { value: { ...report, asOf:state.asOf }, replayed:!changes.length };
      });
    },
    async create(resource, input, actor) {
      if (!resources.has(resource)) invalid('Recurso no disponible.', 404);
      return mutate(state => {
        const requestId = text(input?.requestId, 'identificador de la operación', false) || null;
        const replay = requestId && state.audit.find(row => row.requestId === requestId && row.resource === resource && row.action === 'create' &&
          (row.actorId ?? null) === (actor?.id ?? null));
        if (replay) return { value: replay.after, replayed: true };
        const value = normalize(resource, input, state, undefined, actor);
        if (state[resource].some(row => row.id === value.id)) invalid('El código ya existe.', 409);
        state[resource].push(value);
        if (resource === 'suppliers') linkSupplierPurchases(state,value);
        if (value.date && value.date > state.asOf) state.asOf = value.date;
        auditMutation(state, 'create', resource, value.id, null, value, actor, requestId);
        return { value };
      });
    },
    async update(resource, id, input, actor) {
      if (!resources.has(resource)) invalid('Recurso no disponible.', 404);
      return mutate(state => {
        const index = state[resource].findIndex(row => row.id === id && !row.deletedAt);
        if (index < 0) invalid('No encontramos el registro solicitado.', 404);
        const previous = state[resource][index];
        const value = normalize(resource, input, state, previous, actor);
        state[resource][index] = value;
        if (resource === 'suppliers') linkSupplierPurchases(state,value);
        if (value.date && value.date > state.asOf) state.asOf = value.date;
        auditMutation(state, 'update', resource, id, previous, value, actor);
        return { value };
      });
    },
    async remove(resource, id, actor) {
      if (!['products', 'suppliers', 'stock'].includes(resource)) invalid('Recurso no disponible.', 404);
      return mutate(state => {
        const index = state[resource].findIndex(row => row.id === id);
        if (index < 0) invalid('No encontramos el registro solicitado.', 404);
        const previous = state[resource][index];
        const value = { id };
        if (previous.deletedAt) return { value, replayed: true };
        if (resource === 'products' && [state.sales, state.purchases, state.stock, state.suggestions].some(
          rows => rows.some(row => row.productId === id),
        )) invalid('Este producto tiene historial. Puedes inactivarlo desde Editar.', 409);

        const removed = { ...previous, deletedAt: new Date().toISOString() };
        state[resource][index] = removed;
        auditMutation(state, 'delete', resource, id, previous, removed, actor);
        return { value };
      });
    },
    async settings(input, actor) {
      return mutate(state => {
        const { frequentMin, coldDays } = { ...state.settings, ...input };
        if (!Number.isInteger(frequentMin) || frequentMin < 1 || frequentMin > 100 || !Number.isInteger(coldDays) || coldDays < 1 || coldDays > 730) {
          invalid('Usa entre 1 y 100 ventas y entre 1 y 730 días.');
        }
        const value = { frequentMin, coldDays };
        auditMutation(state, 'update', 'settings', 'settings', state.settings, value, actor);
        state.settings = value;
        return { value };
      });
    },
    async confirmSuggestion(id, input = {}, actor) {
      return mutate(async (state, revision) => {
        const status = input.status ?? 'confirmed';
        if (!['confirmed', 'dismissed'].includes(status)) invalid('Elige confirmar o descartar.');
        const view = await analytics({ state, revision }, input.asOf);
        const item = view.suggestions.find(row => row.id === id);
        if (!item) invalid('La sugerencia ya no está disponible para la fecha de corte.', 404);
        if (item.status !== 'suggested') {
          if (item.status === status) return { value: item, replayed: true };
          invalid('La sugerencia ya tiene una decisión registrada.', 409);
        }
        const value = { ...item, status, decidedAt: new Date().toISOString(), externalReference: text(input.externalReference, 'referencia externa', false) };
        state.suggestions.push(value);
        auditMutation(state, status, 'suggestions', id, item, value, actor);
        return { value };
      });
    },
    async audit() {
      return (await storage.read()).state.audit;
    },
  };
}

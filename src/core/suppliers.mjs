import { createHash } from 'node:crypto';

export const supplierKey = name => name.trim().toLowerCase();

export function initializeSupplierCatalog(state) {
  if (state.suppliers) return;
  const byName = new Map();
  for (const purchase of state.purchases) {
    const name = purchase.supplier?.trim();
    if (!name) continue;
    const key = supplierKey(name);
    if (!byName.has(key)) {
      const id = 'SUP-' + createHash('md5').update(key).digest('hex');
      byName.set(key, { id, name, origin:'legacy-purchase' });
    }
    purchase.supplierId = byName.get(key).id;
  }
  state.suppliers = [...byName.values()];
}

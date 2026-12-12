import { readAssistantGoldPredictions } from '../database/warehouse.mjs';
import { canAccess } from '../core/auth.mjs';

const collections = {
  clients:'SELECT id, nombre AS name, segmento AS segment, ciudad AS city, activo AS active FROM dw.dim_cliente ORDER BY id',
  products:'SELECT id, nombre AS name, unidad AS unit, categoria AS category, activo AS active FROM dw.dim_producto WHERE eliminado_en IS NULL ORDER BY id',
  sales:'SELECT id, fecha::text AS date, cliente_id AS "clientId", producto_id AS "productId", cantidad::text AS quantity, precio_unitario::text AS "unitPrice", moneda AS currency, descuento::text AS discount, estado AS status, trm_aplicada::text AS rate FROM dw.fact_ventas WHERE fecha <= $1 ORDER BY id',
  purchases:'SELECT id, fecha::text AS date, producto_id AS "productId", proveedor AS supplier, cantidad::text AS quantity, costo_unitario::text AS "unitPrice", moneda AS currency, descuento::text AS discount, estado AS status, trm_aplicada::text AS rate FROM dw.fact_compras WHERE fecha <= $1 ORDER BY id',
  stock:'SELECT fecha::text AS date, producto_id AS "productId", cantidad::text AS quantity FROM dw.saldo_inventario($1) WHERE cantidad IS NOT NULL ORDER BY producto_id',
};

export async function goldMetadata(client) {
  const { rows:[meta] } = await client.query(
    'SELECT a.revision::text, b.fecha_corte::text AS "asOf", b.fuente AS source FROM dw.actualizacion a JOIN bronze.cargas b USING (revision) WHERE a.id = 1',
  );
  if (!meta) throw Object.assign(new Error('Gold todavía no tiene una revisión disponible.'), { status:503 });
  return meta;
}

export function goldToolSources(kind, result, intent, actor) {
  const tables = {
    sales:['dw.fact_ventas'],
    purchases:['dw.fact_compras'],
    client:canAccess(actor,'sales') ? ['dw.dim_cliente','dw.fact_ventas'] : ['dw.dim_cliente'],
    product:['dw.dim_producto'],
    stock:['dw.fact_inventario','dw.fact_compras','dw.fact_ventas','dw.dim_producto'],
    directory:[result.href === '#products' ? 'dw.dim_producto' : 'dw.dim_cliente'],
  };
  const sources = tables[kind] ?? [];
  if (kind === 'sales' && (intent.city || ['client','city','segment'].includes(intent.groupBy))) sources.push('dw.dim_cliente');
  if (['sales','purchases'].includes(kind) && (intent.groupBy === 'product' || intent.metric === 'units')) sources.push('dw.dim_producto');
  if (kind === 'product' && result.href === '#predictions') sources.push('dw.pronostico_ventas');
  if (kind === 'client' && result.href === '#predictions') sources.push('dw.inferencias_cliente','dw.modelos_cliente');
  return sources;
}

export function goldReadTools(client, meta, actor) {
  return {
    async health() { return meta; },
    async catalog(resource) {
      if (!['clients','products'].includes(resource)) throw new Error('Catálogo de Gold desconocido.');
      return (await client.query(collections[resource])).rows;
    },
    async list(resource, { asOf = meta.asOf } = {}) {
      if (!Object.hasOwn(collections,resource)) throw Object.assign(new Error('Ese conjunto no está publicado en Gold.'), { status:422 });
      if (resource === 'clients' && canAccess(actor,'sales')) {
        return (await client.query(
          'SELECT c.id,c.nombre AS name,c.segmento AS segment,c.ciudad AS city,c.activo AS active, '
          + 'max(v.fecha)::text AS "lastPurchase" FROM dw.dim_cliente c '
          + "LEFT JOIN dw.fact_ventas v ON v.cliente_id = c.id AND v.fecha <= $1 AND v.estado = 'confirmed' "
          + 'GROUP BY c.id ORDER BY c.id', [asOf],
        )).rows;
      }
      return (await client.query(collections[resource], ['clients','products'].includes(resource) ? [] : [asOf])).rows;
    },
    async dashboard({ asOf = meta.asOf } = {}) {
      const { rows:[summary] } = await client.query(
        "WITH bounds AS (SELECT date_trunc('month', $1::date::timestamp)::date AS inicio) "
        + 'SELECT '
        + "(SELECT round(coalesce(sum(importe_cop),0),2)::text FROM dw.fact_ventas,bounds WHERE fecha BETWEEN inicio AND $1 AND estado = 'confirmed') AS \"salesCop\", "
        + "(SELECT count(*)::int FROM dw.fact_ventas,bounds WHERE fecha BETWEEN inicio AND $1 AND estado = 'confirmed') AS \"salesCount\", "
        + "(SELECT round(coalesce(sum(importe_cop),0),2)::text FROM dw.fact_compras,bounds WHERE fecha BETWEEN inicio AND $1 AND estado = 'confirmed') AS \"purchasesCop\", "
        + "(SELECT count(*)::int FROM dw.fact_compras,bounds WHERE fecha BETWEEN inicio AND $1 AND estado = 'confirmed') AS \"purchasesCount\"",
        [asOf],
      );
      return { summary };
    },
    predictionDetails(type,id,models,{ asOf = meta.asOf } = {}) {
      return readAssistantGoldPredictions(client,type,id,models,asOf,meta.revision);
    },
  };
}

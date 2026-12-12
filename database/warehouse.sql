BEGIN;

SELECT pg_advisory_xact_lock(91321530);
CREATE SCHEMA IF NOT EXISTS bronze;
CREATE SCHEMA IF NOT EXISTS silver;
CREATE SCHEMA IF NOT EXISTS dw;

CREATE TABLE IF NOT EXISTS bronze.cargas (
    revision bigint PRIMARY KEY,
    fecha_corte date NOT NULL,
    fuente text NOT NULL,
    extraido_en timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE IF NOT EXISTS bronze.registros (
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    entidad text NOT NULL,
    id text NOT NULL,
    datos jsonb NOT NULL,
    PRIMARY KEY (revision, entidad, id)
);

CREATE OR REPLACE VIEW silver.clientes AS
SELECT b.revision, r.* FROM bronze.registros b
CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.clients, b.datos) r
WHERE b.entidad = 'clients';

CREATE OR REPLACE VIEW silver.productos AS
SELECT b.revision, r.* FROM bronze.registros b
CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.products, b.datos) r
WHERE b.entidad = 'products';

CREATE OR REPLACE VIEW silver.ventas AS
SELECT b.revision, r.* FROM bronze.registros b
CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.sales, b.datos) r
WHERE b.entidad = 'sales';

CREATE OR REPLACE VIEW silver.compras AS
SELECT b.revision, r.* FROM bronze.registros b
CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.purchases, b.datos) r
WHERE b.entidad = 'purchases';

CREATE OR REPLACE VIEW silver.inventario AS
SELECT b.revision, r.* FROM bronze.registros b
CROSS JOIN LATERAL jsonb_populate_record(NULL::green_intelligence.stock, b.datos) r
WHERE b.entidad = 'stock';

CREATE TABLE IF NOT EXISTS dw.actualizacion (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL REFERENCES bronze.cargas (revision)
);

CREATE TABLE IF NOT EXISTS dw.dim_fecha (
    fecha date PRIMARY KEY,
    anio smallint NOT NULL,
    mes smallint NOT NULL,
    dia smallint NOT NULL
);

CREATE TABLE IF NOT EXISTS dw.dim_cliente (
    id text PRIMARY KEY,
    nombre text NOT NULL,
    segmento text NOT NULL,
    ciudad text NOT NULL,
    activo boolean NOT NULL
);

CREATE TABLE IF NOT EXISTS dw.dim_producto (
    id text PRIMARY KEY,
    nombre text NOT NULL,
    unidad text NOT NULL,
    categoria text NOT NULL,
    activo boolean NOT NULL,
    eliminado_en timestamptz
);

CREATE TABLE IF NOT EXISTS dw.fact_ventas (
    id text PRIMARY KEY,
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    fecha date NOT NULL REFERENCES dw.dim_fecha (fecha),
    cliente_id text NOT NULL REFERENCES dw.dim_cliente (id),
    producto_id text NOT NULL REFERENCES dw.dim_producto (id),
    cantidad numeric NOT NULL,
    precio_unitario numeric NOT NULL,
    moneda text NOT NULL,
    descuento numeric NOT NULL,
    estado text NOT NULL,
    trm_aplicada numeric,
    importe_cop numeric NOT NULL
);

CREATE TABLE IF NOT EXISTS dw.fact_compras (
    id text PRIMARY KEY,
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    fecha date NOT NULL REFERENCES dw.dim_fecha (fecha),
    producto_id text NOT NULL REFERENCES dw.dim_producto (id),
    proveedor text NOT NULL,
    cantidad numeric NOT NULL,
    costo_unitario numeric NOT NULL,
    moneda text NOT NULL,
    descuento numeric NOT NULL,
    estado text NOT NULL,
    trm_aplicada numeric,
    importe_cop numeric NOT NULL
);

CREATE TABLE IF NOT EXISTS dw.fact_inventario (
    id text PRIMARY KEY,
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    fecha date NOT NULL REFERENCES dw.dim_fecha (fecha),
    producto_id text NOT NULL REFERENCES dw.dim_producto (id),
    cantidad numeric NOT NULL,
    eliminado_en timestamptz
);

CREATE INDEX IF NOT EXISTS fact_ventas_fecha_idx ON dw.fact_ventas (fecha);
CREATE INDEX IF NOT EXISTS fact_ventas_cliente_fecha_idx ON dw.fact_ventas (cliente_id, fecha);
CREATE INDEX IF NOT EXISTS fact_compras_fecha_idx ON dw.fact_compras (fecha);
CREATE INDEX IF NOT EXISTS fact_inventario_producto_fecha_idx ON dw.fact_inventario (producto_id, fecha);

-- Cada conteo representa el saldo al cierre de su fecha.
CREATE OR REPLACE FUNCTION dw.saldo_inventario(p_corte date)
RETURNS TABLE (
    producto_id text, fecha date, cantidad numeric, base_fecha date,
    base_cantidad numeric, compras numeric, ventas numeric
) LANGUAGE sql STABLE AS $$
    WITH base AS (
        SELECT DISTINCT ON (s.producto_id) s.producto_id, s.fecha, s.cantidad
        FROM dw.fact_inventario s
        WHERE s.fecha <= p_corte AND s.eliminado_en IS NULL
        ORDER BY s.producto_id, s.fecha DESC, s.id DESC
    ), movimientos AS (
        SELECT c.producto_id, c.fecha, c.cantidad AS compras, 0::numeric AS ventas
        FROM dw.fact_compras c WHERE c.fecha <= p_corte AND c.estado = 'confirmed'
        UNION ALL
        SELECT v.producto_id, v.fecha, 0::numeric, v.cantidad
        FROM dw.fact_ventas v WHERE v.fecha <= p_corte AND v.estado = 'confirmed'
    ), totales AS (
        SELECT m.producto_id, max(m.fecha) AS fecha, sum(m.compras) AS compras, sum(m.ventas) AS ventas
        FROM movimientos m LEFT JOIN base b USING (producto_id)
        WHERE b.fecha IS NULL OR m.fecha > b.fecha
        GROUP BY m.producto_id
    )
    SELECT p.id, greatest(b.fecha, t.fecha),
           CASE WHEN b.fecha IS NOT NULL OR t.fecha IS NOT NULL
                THEN coalesce(b.cantidad, 0) + coalesce(t.compras, 0) - coalesce(t.ventas, 0) END,
           b.fecha, b.cantidad, coalesce(t.compras, 0), coalesce(t.ventas, 0)
    FROM dw.dim_producto p
    LEFT JOIN base b ON b.producto_id = p.id
    LEFT JOIN totales t ON t.producto_id = p.id
    WHERE p.eliminado_en IS NULL
$$;

CREATE TABLE IF NOT EXISTS dw.ejecucion_pronostico (
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    fecha_corte date NOT NULL,
    version text NOT NULL,
    generado_en timestamptz NOT NULL DEFAULT statement_timestamp(),
    evaluacion jsonb NOT NULL,
    PRIMARY KEY (revision, fecha_corte, version)
);

CREATE INDEX IF NOT EXISTS ejecucion_pronostico_busqueda_idx
    ON dw.ejecucion_pronostico (version, fecha_corte DESC, revision DESC);

CREATE TABLE IF NOT EXISTS dw.modelos_cliente (
    modelo text NOT NULL CHECK (modelo IN ('purchase-forecast', 'churn-forecast')),
    version text NOT NULL,
    fecha_corte date NOT NULL,
    revision bigint NOT NULL REFERENCES bronze.cargas (revision),
    entrenado_en timestamptz NOT NULL DEFAULT statement_timestamp(),
    artefacto jsonb NOT NULL,
    evaluacion jsonb NOT NULL,
    PRIMARY KEY (modelo, version, fecha_corte, revision)
);

CREATE TABLE IF NOT EXISTS dw.inferencias_cliente (
    cliente_id text NOT NULL,
    fecha_corte date NOT NULL,
    modelo text NOT NULL,
    version text NOT NULL,
    fecha_corte_modelo date NOT NULL,
    revision_modelo bigint NOT NULL,
    huella_compras text NOT NULL CHECK (huella_compras ~ '^[0-9a-f]{64}$'),
    probabilidad numeric NOT NULL CHECK (probabilidad BETWEEN 0 AND 1),
    inferido_en timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY (cliente_id, fecha_corte, modelo, version, fecha_corte_modelo, revision_modelo, huella_compras),
    FOREIGN KEY (modelo, version, fecha_corte_modelo, revision_modelo)
        REFERENCES dw.modelos_cliente (modelo, version, fecha_corte, revision),
    CHECK (fecha_corte_modelo <= fecha_corte)
);

ALTER TABLE dw.inferencias_cliente ADD COLUMN IF NOT EXISTS fecha_objetivo date;
ALTER TABLE dw.inferencias_cliente ADD COLUMN IF NOT EXISTS ciclo_dias numeric;
ALTER TABLE dw.inferencias_cliente ALTER COLUMN probabilidad DROP NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'dw.inferencias_cliente'::regclass
                   AND conname = 'inferencias_cliente_ciclo_check') THEN
        ALTER TABLE dw.inferencias_cliente ADD CONSTRAINT inferencias_cliente_ciclo_check CHECK (
            (fecha_objetivo IS NULL AND ciclo_dias IS NULL AND probabilidad IS NOT NULL)
            OR (modelo = 'churn-forecast' AND fecha_objetivo IS NOT NULL AND ciclo_dias IS NOT NULL AND ciclo_dias > 0
                AND ((probabilidad IS NULL AND fecha_objetivo <= fecha_corte)
                     OR (probabilidad IS NOT NULL AND fecha_objetivo > fecha_corte)))
        );
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS inferencias_cliente_monitoreo_idx
    ON dw.inferencias_cliente (modelo, version, fecha_corte_modelo, revision_modelo, fecha_corte);

CREATE TABLE IF NOT EXISTS dw.pronostico_ventas (
    revision bigint NOT NULL,
    fecha_corte date NOT NULL,
    version text NOT NULL,
    producto_id text NOT NULL,
    semana_inicio date NOT NULL CHECK (extract(isodow FROM semana_inicio) = 1),
    cantidad numeric NOT NULL CHECK (cantidad >= 0),
    cantidad_referencia numeric NOT NULL CHECK (cantidad_referencia >= 0),
    cantidad_modelo numeric CHECK (cantidad_modelo >= 0),
    metodo text NOT NULL,
    PRIMARY KEY (revision, fecha_corte, version, producto_id, semana_inicio),
    FOREIGN KEY (revision, fecha_corte, version) REFERENCES dw.ejecucion_pronostico (revision, fecha_corte, version),
    CHECK (semana_inicio > fecha_corte)
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'dw.pronostico_ventas'::regclass
                   AND conname = 'pronostico_ventas_metodo_v3_check') THEN
        ALTER TABLE dw.pronostico_ventas DROP CONSTRAINT IF EXISTS pronostico_ventas_metodo_check;
        ALTER TABLE dw.pronostico_ventas DROP CONSTRAINT IF EXISTS pronostico_ventas_metodo_versionado_check;
        ALTER TABLE dw.pronostico_ventas ADD CONSTRAINT pronostico_ventas_metodo_v3_check
            CHECK (metodo IN ('ridge', 'trailing-average', 'hist-gradient-boosting', 'trailing-average-12'));
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS dw.pronostico_recompra (
    revision bigint NOT NULL,
    fecha_corte date NOT NULL,
    version text NOT NULL,
    cliente_id text NOT NULL,
    probabilidad numeric NOT NULL CHECK (probabilidad BETWEEN 0 AND 1),
    ultima_compra date NOT NULL CHECK (ultima_compra <= fecha_corte),
    dias_con_compra integer NOT NULL CHECK (dias_con_compra >= 3),
    PRIMARY KEY (revision, fecha_corte, version, cliente_id),
    FOREIGN KEY (revision, fecha_corte, version) REFERENCES dw.ejecucion_pronostico (revision, fecha_corte, version)
);

CREATE TABLE IF NOT EXISTS dw.pronostico_fuga (
    revision bigint NOT NULL,
    fecha_corte date NOT NULL,
    version text NOT NULL,
    cliente_id text NOT NULL,
    probabilidad numeric NOT NULL CHECK (probabilidad BETWEEN 0 AND 1),
    ultima_compra date NOT NULL CHECK (ultima_compra BETWEEN fecha_corte - 90 AND fecha_corte),
    dias_con_compra integer NOT NULL CHECK (dias_con_compra >= 3),
    PRIMARY KEY (revision, fecha_corte, version, cliente_id),
    FOREIGN KEY (revision, fecha_corte, version) REFERENCES dw.ejecucion_pronostico (revision, fecha_corte, version)
);

CREATE OR REPLACE FUNCTION dw.refrescar() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    actual green_intelligence.metadata%ROWTYPE;
BEGIN
    PERFORM pg_advisory_xact_lock(91321530);
    SELECT * INTO STRICT actual FROM green_intelligence.metadata WHERE id = 1 FOR SHARE;
    IF (SELECT revision FROM dw.actualizacion WHERE id = 1) = actual.revision THEN
        RETURN actual.revision;
    END IF;

    INSERT INTO bronze.cargas (revision, fecha_corte, fuente)
    VALUES (actual.revision, actual.as_of, actual.source);

    INSERT INTO bronze.registros (revision, entidad, id, datos)
    SELECT actual.revision, 'clients', r.id, to_jsonb(r) FROM green_intelligence.clients r
    UNION ALL SELECT actual.revision, 'products', r.id, to_jsonb(r) FROM green_intelligence.products r
    UNION ALL SELECT actual.revision, 'sales', r.id, to_jsonb(r) FROM green_intelligence.sales r
    UNION ALL SELECT actual.revision, 'purchases', r.id, to_jsonb(r) FROM green_intelligence.purchases r
    UNION ALL SELECT actual.revision, 'stock', r.id, to_jsonb(r) FROM green_intelligence.stock r;

    DELETE FROM dw.fact_ventas;
    DELETE FROM dw.fact_compras;
    DELETE FROM dw.fact_inventario;
    DELETE FROM dw.dim_fecha;
    DELETE FROM dw.dim_cliente;
    DELETE FROM dw.dim_producto;

    INSERT INTO dw.dim_fecha (fecha, anio, mes, dia)
    SELECT fecha, extract(year FROM fecha), extract(month FROM fecha), extract(day FROM fecha)
    FROM (
        SELECT actual.as_of AS fecha
        UNION SELECT date FROM silver.ventas WHERE revision = actual.revision
        UNION SELECT date FROM silver.compras WHERE revision = actual.revision
        UNION SELECT date FROM silver.inventario WHERE revision = actual.revision
    ) calendario;

    INSERT INTO dw.dim_cliente (id, nombre, segmento, ciudad, activo)
    SELECT id, name, segment, city, active FROM silver.clientes WHERE revision = actual.revision;

    INSERT INTO dw.dim_producto (id, nombre, unidad, categoria, activo, eliminado_en)
    SELECT id, name, unit, category, active, deleted_at FROM silver.productos WHERE revision = actual.revision;

    INSERT INTO dw.fact_ventas (id, revision, fecha, cliente_id, producto_id, cantidad,
                               precio_unitario, moneda, descuento, estado, trm_aplicada, importe_cop)
    SELECT id, revision, date, client_id, product_id, quantity, unit_price, currency, discount,
           status, rate, quantity * unit_price * (1 - discount * 0.01) * coalesce(rate, 1)
    FROM silver.ventas WHERE revision = actual.revision;

    INSERT INTO dw.fact_compras (id, revision, fecha, producto_id, proveedor, cantidad,
                                costo_unitario, moneda, descuento, estado, trm_aplicada, importe_cop)
    SELECT id, revision, date, product_id, supplier, quantity, unit_price, currency, discount,
           status, rate, quantity * unit_price * (1 - discount * 0.01) * coalesce(rate, 1)
    FROM silver.compras WHERE revision = actual.revision;

    INSERT INTO dw.fact_inventario (id, revision, fecha, producto_id, cantidad, eliminado_en)
    SELECT id, revision, date, product_id, quantity, deleted_at
    FROM silver.inventario WHERE revision = actual.revision;

    INSERT INTO dw.actualizacion (id, revision) VALUES (1, actual.revision)
    ON CONFLICT (id) DO UPDATE SET revision = excluded.revision;
    RETURN actual.revision;
END;
$$;

COMMIT;

BEGIN;

SELECT pg_advisory_xact_lock(91321510);
CREATE SCHEMA IF NOT EXISTS green_intelligence;

CREATE TABLE IF NOT EXISTS green_intelligence.metadata (
    id smallint PRIMARY KEY CHECK (id = 1),
    revision bigint NOT NULL CHECK (revision > 0),
    as_of date NOT NULL,
    source text NOT NULL,
    frequent_min smallint NOT NULL CHECK (frequent_min BETWEEN 1 AND 100),
    cold_days smallint NOT NULL CHECK (cold_days BETWEEN 1 AND 730)
);

CREATE TABLE IF NOT EXISTS green_intelligence.clients (
    id text PRIMARY KEY,
    name text NOT NULL,
    segment text NOT NULL,
    city text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    origin text NOT NULL,
    source_file text,
    source_row integer
);

CREATE TABLE IF NOT EXISTS green_intelligence.products (
    id text PRIMARY KEY,
    name text NOT NULL,
    unit text NOT NULL,
    category text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    deleted_at timestamptz,
    origin text NOT NULL,
    source_file text,
    source_row integer
);

CREATE TABLE IF NOT EXISTS green_intelligence.trm_rates (
    date date PRIMARY KEY,
    rate numeric(18,6) NOT NULL CHECK (rate > 0),
    source text NOT NULL,
    origin text NOT NULL,
    source_file text,
    source_row integer
);

CREATE TABLE IF NOT EXISTS green_intelligence.sales (
    id text PRIMARY KEY,
    date date NOT NULL,
    client_id text NOT NULL REFERENCES green_intelligence.clients (id),
    product_id text NOT NULL REFERENCES green_intelligence.products (id),
    quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
    unit_price numeric(18,6) NOT NULL CHECK (unit_price >= 0),
    currency text NOT NULL CHECK (currency IN ('COP', 'USD')),
    discount numeric(9,6) NOT NULL CHECK (discount BETWEEN 0 AND 100),
    status text NOT NULL CHECK (status IN ('confirmed', 'voided')),
    rate numeric(18,6),
    rate_source text,
    rate_reason text,
    origin text NOT NULL,
    source_file text,
    source_row integer,
    CHECK ((currency = 'COP' AND rate IS NULL) OR
           (currency = 'USD' AND rate IS NOT NULL AND rate > 0 AND rate_source IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS green_intelligence.suppliers (
    id text PRIMARY KEY,
    name text NOT NULL CHECK (btrim(name) <> ''),
    deleted_at timestamptz,
    origin text NOT NULL,
    source_file text,
    source_row integer
);

ALTER TABLE green_intelligence.suppliers ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS suppliers_active_name_idx ON green_intelligence.suppliers (lower(btrim(name)))
    WHERE deleted_at IS NULL;
DROP INDEX IF EXISTS green_intelligence.suppliers_name_idx;

CREATE TABLE IF NOT EXISTS green_intelligence.purchases (
    id text PRIMARY KEY,
    date date NOT NULL,
    product_id text NOT NULL REFERENCES green_intelligence.products (id),
    quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
    unit_price numeric(18,6) NOT NULL CHECK (unit_price >= 0),
    currency text NOT NULL CHECK (currency IN ('COP', 'USD')),
    discount numeric(9,6) NOT NULL CHECK (discount BETWEEN 0 AND 100),
    status text NOT NULL CHECK (status IN ('confirmed', 'voided')),
    rate numeric(18,6),
    rate_source text,
    rate_reason text,
    origin text NOT NULL,
    source_file text,
    source_row integer,
    supplier text NOT NULL,
    CHECK ((currency = 'COP' AND rate IS NULL) OR
           (currency = 'USD' AND rate IS NOT NULL AND rate > 0 AND rate_source IS NOT NULL))
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'green_intelligence.purchases'::regclass
          AND NOT attisdropped AND attname = 'supplier_id'
    ) THEN
        ALTER TABLE green_intelligence.purchases
            ADD COLUMN supplier_id text REFERENCES green_intelligence.suppliers (id);

        INSERT INTO green_intelligence.suppliers (id, name, origin)
        SELECT 'SUP-' || md5(lower(btrim(supplier))), min(btrim(supplier)), 'legacy-purchase'
        FROM green_intelligence.purchases
        WHERE btrim(supplier) <> ''
        GROUP BY lower(btrim(supplier))
        ON CONFLICT DO NOTHING;

        UPDATE green_intelligence.purchases AS p SET supplier_id = s.id
        FROM green_intelligence.suppliers AS s
        WHERE lower(btrim(p.supplier)) = lower(btrim(s.name));
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS green_intelligence.stock (
    id text PRIMARY KEY,
    date date NOT NULL,
    product_id text NOT NULL REFERENCES green_intelligence.products (id),
    quantity numeric(18,6) NOT NULL CHECK (quantity >= 0),
    origin text NOT NULL,
    source_file text,
    source_row integer,
    deleted_at timestamptz
);

CREATE TABLE IF NOT EXISTS green_intelligence.roles (
    id text PRIMARY KEY,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    read_permissions jsonb CHECK (read_permissions IS NULL OR jsonb_typeof(read_permissions) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS roles_name_unique ON green_intelligence.roles (lower(name));

INSERT INTO green_intelligence.roles (id, name)
VALUES ('admin', 'Administración'), ('operations', 'Operaciones'), ('commercial', 'Comercial'), ('finance', 'Finanzas')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS green_intelligence.users (
    id text PRIMARY KEY,
    username text NOT NULL UNIQUE CHECK (username = lower(username)),
    display_name text NOT NULL,
    role text NOT NULL,
    active boolean NOT NULL,
    password_hash text NOT NULL
);

ALTER TABLE green_intelligence.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE green_intelligence.users ADD COLUMN IF NOT EXISTS avatar_jpeg text CHECK (octet_length(avatar_jpeg) <= 43692);
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'users_role_fkey' AND conrelid = 'green_intelligence.users'::regclass) THEN
        ALTER TABLE green_intelligence.users ADD CONSTRAINT users_role_fkey
            FOREIGN KEY (role) REFERENCES green_intelligence.roles (id);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS green_intelligence.assistant_conversations (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL REFERENCES green_intelligence.users (id),
    owner_role text NOT NULL,
    owner_scope text NOT NULL DEFAULT '',
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 85),
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE green_intelligence.assistant_conversations ADD COLUMN IF NOT EXISTS owner_scope text NOT NULL DEFAULT '';
ALTER TABLE green_intelligence.assistant_conversations
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS deleted_by text REFERENCES green_intelligence.users (id);

CREATE TABLE IF NOT EXISTS green_intelligence.assistant_turns (
    conversation_id uuid NOT NULL REFERENCES green_intelligence.assistant_conversations (id) ON DELETE CASCADE,
    sequence integer NOT NULL CHECK (sequence > 0),
    request_id uuid NOT NULL,
    question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 700),
    answer jsonb NOT NULL CHECK (jsonb_typeof(answer) = 'object'),
    PRIMARY KEY (conversation_id, sequence),
    UNIQUE (conversation_id, request_id)
);

CREATE INDEX IF NOT EXISTS assistant_conversations_owner_updated
    ON green_intelligence.assistant_conversations (owner_id, owner_role, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS assistant_conversations_audit_order
    ON green_intelligence.assistant_conversations ((COALESCE(deleted_at, updated_at)) DESC, id);

CREATE TABLE IF NOT EXISTS green_intelligence.suggestion_decisions (
    id text PRIMARY KEY,
    client_id text NOT NULL REFERENCES green_intelligence.clients (id),
    product_id text NOT NULL REFERENCES green_intelligence.products (id),
    quantity numeric(19,7) NOT NULL CHECK (quantity > 0),
    expected_date date NOT NULL,
    last_date date NOT NULL,
    sales_count integer NOT NULL CHECK (sales_count >= 3),
    interval_days integer NOT NULL CHECK (interval_days > 0),
    stock numeric,
    stock_status text NOT NULL CHECK (stock_status IN ('unknown', 'insufficient', 'sufficient')),
    reason text NOT NULL,
    status text NOT NULL CHECK (status IN ('confirmed', 'dismissed')),
    decided_at timestamptz NOT NULL,
    external_reference text NOT NULL
);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'green_intelligence' AND table_name = 'suggestion_decisions'
          AND column_name = 'stock' AND numeric_precision IS NOT NULL
    ) THEN
        ALTER TABLE green_intelligence.suggestion_decisions
            DROP CONSTRAINT IF EXISTS suggestion_decisions_stock_check,
            ALTER COLUMN stock TYPE numeric;
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS green_intelligence.audit (
    id text PRIMARY KEY,
    date timestamptz NOT NULL,
    action text NOT NULL,
    resource text NOT NULL,
    record_id text NOT NULL,
    actor text NOT NULL,
    actor_id text REFERENCES green_intelligence.users (id),
    request_id text,
    before_data jsonb,
    after_data jsonb
);

CREATE INDEX IF NOT EXISTS sales_client_date ON green_intelligence.sales (client_id, date);
CREATE INDEX IF NOT EXISTS sales_product_date ON green_intelligence.sales (product_id, date);
CREATE INDEX IF NOT EXISTS purchases_product_date ON green_intelligence.purchases (product_id, date);
CREATE INDEX IF NOT EXISTS purchases_supplier_date ON green_intelligence.purchases (supplier_id, date DESC, id)
    WHERE supplier_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS stock_product_date ON green_intelligence.stock (product_id, date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS audit_date ON green_intelligence.audit (date DESC);

COMMIT;
